import {
  AGENT_IDS,
  type AgentId,
  type CheckUpdateResult,
  type DoctorResult,
  type GlobalResult,
  type ListResult,
  type OrcaSkillResult,
  type PluginActionResponse,
  type RemoveResult,
  type SkillsResponse,
  type ToggleResult,
  type UpdateResult
} from '../protocol'
import { computeNextAgents } from './messages'
import {
  applyDisableMissingSuccess,
  applySetAgentsSuccess,
  createInitialState,
  enabledFirstOrder,
  getSkillActiveAgents,
  isPanelBusy,
  isValidCachedUpdateCheck,
  openTagEditorState,
  selectCategory,
  shouldAutoCheckUpdate,
  toggleGlobalConfirm,
  UPDATE_CHECK_STORAGE_KEY,
  updateTagInputState,
  validateTagEditorState,
  type PanelState
} from './state'

export type FrameDisposable = { dispose(): void }

export type FrameBridge = {
  plugin: {
    request(
      name: string,
      input?: unknown,
      options?: { signal?: AbortSignal; timeoutMs?: number }
    ): Promise<unknown>
  }
  on(event: string, handler: (payload: unknown) => unknown): FrameDisposable
  storage?: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
  }
}

export type StateListener = (state: PanelState, meta?: { inputOnly?: boolean }) => void

function failure<T extends OrcaSkillResult>(err: unknown): SkillsResponse<T> {
  const code = (err as { code?: unknown } | null)?.code
  return {
    ok: false,
    target: null,
    error: {
      code: typeof code === 'string' ? code : 'request_failed',
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

export class PanelController {
  private readonly bridge: FrameBridge
  private readonly now: () => number
  private state: PanelState
  private readonly listeners = new Set<StateListener>()
  private readonly disposables: FrameDisposable[] = []
  private readonly abortController = new AbortController()
  /** Last focus key seen in `workspace.changed`: the workspace id, or its name when no id came. */
  private knownWorkspaceKey: string | null | undefined = undefined
  /** Workspace the current list belongs to; sent with changes so the worker can refuse stale ones. */
  private listWorkspaceId: string | null = null
  private lastFocusCheckAt = 0
  /** A focus check was asked for while busy; run it (a cheap id check, not a reload) once idle. */
  private pendingFocusCheck = false
  private focusCheckInFlight = false
  private queuedRefresh = false
  private disposed = false

  constructor(
    bridge: FrameBridge,
    initialState?: Partial<PanelState>,
    now: () => number = () => Date.now()
  ) {
    this.bridge = bridge
    this.now = now
    this.state = { ...createInitialState(), ...initialState }
  }

  private workspaceGuard(): { workspaceId?: string } {
    return this.listWorkspaceId ? { workspaceId: this.listWorkspaceId } : {}
  }

  getState(): PanelState {
    return this.state
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setState(next: PanelState, meta?: { inputOnly?: boolean }): void {
    if (this.disposed) return
    this.state = next
    for (const listener of this.listeners) {
      listener(this.state, meta)
    }
  }

  private patchState(partial: Partial<PanelState>, meta?: { inputOnly?: boolean }): void {
    this.setState({ ...this.state, ...partial }, meta)
  }

  private get signal(): AbortSignal {
    return this.abortController.signal
  }

  private drainQueuedRefresh(): void {
    if (this.disposed) return
    if (this.queuedRefresh) {
      this.queuedRefresh = false
      this.pendingFocusCheck = false
      void this.refreshList()
    } else if (this.pendingFocusCheck) {
      void this.checkWorkspace({ force: true })
    }
  }

  start(options?: { skipInitialLoad?: boolean }): void {
    const sub = this.bridge.on('workspace.changed', (rawPayload) => {
      const payload = rawPayload as
        | { context?: { workspaceId?: string | null; displayName?: string | null } | null }
        | undefined
      const context = payload?.context
      // A paired client may leave workspaceId out for server workspaces; fall back to the name.
      const nextKey = context
        ? context.workspaceId || (context.displayName ? `name:${context.displayName}` : null)
        : null
      if (this.knownWorkspaceKey === undefined) {
        this.knownWorkspaceKey = nextKey
        return
      }
      if (nextKey !== this.knownWorkspaceKey) {
        this.knownWorkspaceKey = nextKey
        void this.refreshList()
        return
      }
      // Same key is not proof of the same workspace: a name fallback ("name:main") is shared by
      // every repo's main worktree. Ask the worker for the real focused id.
      void this.checkWorkspace({ force: true })
    })
    this.disposables.push(sub)

    if (!options?.skipInitialLoad) {
      void this.refreshList()
      void this.initUpdateCheck()
    }
  }

  dispose(): void {
    this.disposed = true
    this.abortController.abort()
    for (const d of this.disposables) {
      try {
        d.dispose()
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.disposables.length = 0
    this.listeners.clear()
  }

  /** `reorder` re-sorts the 全部 view (enabled first); changes keep the order the user sees. */
  private async fetchList(options?: { reorder?: boolean }): Promise<void> {
    let response: SkillsResponse<ListResult>
    try {
      response = (await this.bridge.plugin.request('skills.list', undefined, {
        signal: this.signal,
        timeoutMs: 60_000
      })) as SkillsResponse<ListResult>
    } catch (err) {
      response = failure<ListResult>(err)
    }
    if (this.signal.aborted || this.disposed) return

    const nextTarget = response.target !== undefined ? response.target : this.state.target
    this.listWorkspaceId = nextTarget?.workspaceId ?? null

    if (response.result) {
      this.patchState({
        target: nextTarget,
        list: response.result,
        ...(options?.reorder || this.state.skillOrder === null
          ? { skillOrder: enabledFirstOrder(response.result.skills) }
          : {}),
        error: response.ok ? null : (response.error ?? null)
      })
    } else {
      this.patchState({
        target: nextTarget,
        list: null,
        error: response.error ?? null
      })
    }
  }

  async refreshList(): Promise<void> {
    if (isPanelBusy(this.state)) {
      this.queuedRefresh = true
      return
    }
    this.patchState({
      pendingAction: { kind: 'refresh' },
      error: null,
      doctor: null,
      skillNotices: {},
      pendingGlobalConfirm: null,
      coupledHint: this.state.coupledHint.skill
        ? { ...this.state.coupledHint, skill: null }
        : this.state.coupledHint
    })
    try {
      await this.fetchList({ reorder: true })
    } finally {
      if (!this.signal.aborted && !this.disposed) {
        this.patchState({ pendingAction: null })
        this.drainQueuedRefresh()
      }
    }
  }

  /**
   * Asks the worker which workspace is focused now and reloads the list if it is not the one
   * shown. Called when the panel becomes visible or the window regains focus, in case a
   * `workspace.changed` event never reached the panel.
   */
  async checkWorkspace(options?: { force?: boolean }): Promise<void> {
    if (this.disposed) return
    if (isPanelBusy(this.state) || this.focusCheckInFlight) {
      // The panel's own terminals fire workspace.changed while it works. Queue only the id check:
      // queuing a reload here would open another terminal, fire another event, and never stop.
      if (options?.force) this.pendingFocusCheck = true
      return
    }
    const at = this.now()
    if (!options?.force && at - this.lastFocusCheckAt < 2_000) return
    this.lastFocusCheckAt = at
    this.pendingFocusCheck = false
    this.focusCheckInFlight = true
    let response: SkillsResponse | undefined
    try {
      response = (await this.bridge.plugin.request('skills.target', undefined, {
        signal: this.signal,
        timeoutMs: 20_000
      })) as SkillsResponse
    } catch {
      response = undefined
    } finally {
      this.focusCheckInFlight = false
    }
    if (this.signal.aborted || this.disposed || !response) return
    const focusedId = response.target?.workspaceId ?? null
    if (focusedId !== this.listWorkspaceId) {
      void this.refreshList()
    } else if (this.pendingFocusCheck) {
      void this.checkWorkspace({ force: true })
    }
  }

  /** A change came back for a workspace other than the listed one: reload and say so. */
  private async recoverFromWorkspaceChange(response: SkillsResponse): Promise<boolean> {
    const changed =
      response.error?.code === 'WORKSPACE_CHANGED' ||
      (response.target != null && response.target.workspaceId !== this.listWorkspaceId)
    if (!changed) return false
    this.patchState({ pendingAction: null })
    await this.refreshList()
    if (!this.signal.aborted && !this.disposed && response.error?.code === 'WORKSPACE_CHANGED') {
      this.patchState({ error: response.error })
    }
    return true
  }

  selectCategory(tag: string | null): void {
    this.setState(selectCategory(this.state, tag))
  }

  toggleGlobalCategoryConfirm(category: string): void {
    this.setState(toggleGlobalConfirm(this.state, category))
  }

  cancelGlobalCategoryConfirm(): void {
    if (this.state.pendingGlobalConfirm !== null) {
      this.patchState({ pendingGlobalConfirm: null })
    }
  }

  async confirmGlobalCategory(category: string, targetGlobal: boolean): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'globalCategory', category },
      error: null
    })

    let response: SkillsResponse<GlobalResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.setGlobalCategory',
        { category, global: targetGlobal },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<GlobalResult>
    } catch (err) {
      response = failure<GlobalResult>(err)
    }
    if (this.signal.aborted || this.disposed) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }

    this.patchState({ pendingGlobalConfirm: null })
    if (response.ok) {
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
    } else if (response.result) {
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      if (response.error && response.error.code !== 'LINK_CONFLICT') {
        this.patchState({ error: response.error })
      }
    } else if (response.error) {
      this.patchState({ error: response.error })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  async toggleSkillAgent(skillName: string, agent: AgentId): Promise<void> {
    if (isPanelBusy(this.state)) return
    const skill = this.state.list?.skills.find((s) => s.name === skillName)
    if (!skill || skill.global) return
    const current = getSkillActiveAgents(skill)
    const { next, coupled } = computeNextAgents(current, agent)
    await this.setSkillAgents(skillName, next, coupled, agent)
  }

  async toggleAllSkillAgents(skillName: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    const skill = this.state.list?.skills.find((s) => s.name === skillName)
    if (!skill || skill.global) return
    const current = getSkillActiveAgents(skill)
    const allOn = AGENT_IDS.every((id) => current.includes(id))
    await this.setSkillAgents(skillName, allOn ? [] : [...AGENT_IDS], false, 'all')
  }

  private async setSkillAgents(
    name: string,
    nextAgents: AgentId[],
    coupled: boolean,
    clickedAgent: AgentId | 'all'
  ): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'skillAgent', skill: name, agent: clickedAgent },
      error: null
    })

    let response: SkillsResponse<ToggleResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.setAgents',
        { name, agents: nextAgents, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<ToggleResult>
    } catch (err) {
      response = failure<ToggleResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return

    let nextState = this.state
    if (response.target !== undefined) {
      nextState = { ...nextState, target: response.target }
    }
    if (response.result) {
      nextState = applySetAgentsSuccess(
        nextState,
        name,
        nextAgents,
        coupled,
        response.result,
        response.error
      )
    } else if (response.error) {
      nextState = { ...nextState, error: response.error }
    }

    this.setState({ ...nextState, pendingAction: null })
    this.drainQueuedRefresh()
  }

  async disableMissing(name: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'disableMissing', skill: name },
      error: null
    })

    let response: SkillsResponse<ToggleResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.disable',
        { names: [name], ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<ToggleResult>
    } catch (err) {
      response = failure<ToggleResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return

    let nextState = this.state
    if (response.result) {
      nextState = applyDisableMissingSuccess(nextState, name, response.result, response.error)
    } else if (response.error) {
      nextState = { ...nextState, error: response.error }
    }

    this.setState({ ...nextState, pendingAction: null })
    this.drainQueuedRefresh()
  }

  async runDoctor(fix: boolean): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'doctor', fix },
      error: null
    })

    let response: SkillsResponse<DoctorResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.doctor',
        fix ? { fix: true } : undefined,
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<DoctorResult>
    } catch (err) {
      response = failure<DoctorResult>(err)
    }
    if (this.signal.aborted || this.disposed) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    if (response.result) {
      this.patchState({ doctor: response.result })
      if (fix && response.result.fixed.length > 0) {
        await this.fetchList()
        if (this.signal.aborted || this.disposed) return
      }
    } else if (response.error) {
      this.patchState({ error: response.error })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  dismissDoctor(): void {
    if (this.state.doctor !== null) {
      this.patchState({ doctor: null })
    }
  }

  openTagEditor(name: string): void {
    const skill = this.state.list?.skills.find((s) => s.name === name)
    if (!skill) return
    this.setState(openTagEditorState(this.state, name, skill.tags ?? []))
  }

  updateTagInput(value: string): void {
    const hadError = Boolean(this.state.editingTags?.error)
    const next = updateTagInputState(this.state, value)
    this.setState(next, { inputOnly: !hadError })
  }

  cancelTagEditor(): void {
    if (this.state.editingTags !== null) {
      this.patchState({ editingTags: null })
    }
  }

  async saveTags(name: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    const { state: validatedState, tags } = validateTagEditorState(this.state, name)
    if (tags === null) {
      this.setState(validatedState)
      return
    }

    this.patchState({
      pendingAction: { kind: 'saveTags', skill: name },
      error: null
    })

    let response: SkillsResponse
    try {
      response = (await this.bridge.plugin.request(
        'skills.setTags',
        { name, tags },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse
    } catch (err) {
      response = failure(err)
    }
    if (this.signal.aborted || this.disposed) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    if (response.ok) {
      this.patchState({ editingTags: null })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
    } else if (response.error) {
      this.patchState({ error: response.error })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  async startDelete(name: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'deletePreview', skill: name },
      editingTags: null,
      pendingDelete: null,
      error: null
    })

    let response: SkillsResponse<RemoveResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.remove',
        { name, dryRun: true },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<RemoveResult>
    } catch (err) {
      response = failure<RemoveResult>(err)
    }
    if (this.signal.aborted || this.disposed) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    if (response.ok && response.result) {
      this.patchState({ pendingDelete: { name, preview: response.result } })
    } else if (response.error) {
      this.patchState({ error: response.error })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  cancelDelete(): void {
    if (this.state.pendingDelete !== null) {
      this.patchState({ pendingDelete: null })
    }
  }

  async confirmDelete(name: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'deleteConfirm', skill: name },
      error: null
    })

    let response: SkillsResponse<RemoveResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.remove',
        { name },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<RemoveResult>
    } catch (err) {
      response = failure<RemoveResult>(err)
    }
    if (this.signal.aborted || this.disposed) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    if (response.ok) {
      this.patchState({ pendingDelete: null })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
    } else {
      this.patchState({
        pendingDelete: null,
        ...(response.error ? { error: response.error } : {})
      })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  private async initUpdateCheck(): Promise<void> {
    let cached = this.state.updateCheck
    if (!cached && this.bridge.storage) {
      try {
        const stored = await this.bridge.storage.get(UPDATE_CHECK_STORAGE_KEY)
        if (this.signal.aborted || this.disposed) return
        if (isValidCachedUpdateCheck(stored)) {
          cached = stored
          this.patchState({ updateCheck: cached })
        }
      } catch {
        // Ignore storage read failures on open.
      }
    }
    if (shouldAutoCheckUpdate(cached, this.now())) {
      await this.checkPluginUpdate({ silent: true })
    }
  }

  async checkPluginUpdate(options?: { silent?: boolean }): Promise<void> {
    if (this.state.updateChecking || this.state.updateBusy) return
    const silent = options?.silent === true
    this.patchState({
      updateChecking: true,
      ...(silent ? {} : { updateState: { kind: 'idle' } })
    })

    let response: PluginActionResponse<CheckUpdateResult>
    try {
      response = (await this.bridge.plugin.request('plugin.checkUpdate', undefined, {
        signal: this.signal,
        timeoutMs: 65_000
      })) as PluginActionResponse<CheckUpdateResult>
    } catch (err) {
      if (this.signal.aborted || this.disposed) return
      if (!silent) {
        const code = (err as { code?: unknown } | null)?.code
        this.patchState({
          updateChecking: false,
          updateState: {
            kind: 'error',
            error: {
              code: typeof code === 'string' ? code : 'request_failed',
              message: err instanceof Error ? err.message : String(err)
            }
          }
        })
      } else {
        this.patchState({ updateChecking: false })
      }
      return
    }
    if (this.signal.aborted || this.disposed) return

    if (response.ok && response.result) {
      const nextCheck = { checkedAt: this.now(), result: response.result }
      this.patchState({
        updateCheck: nextCheck,
        updateChecking: false,
        ...(silent ? {} : { updateState: { kind: 'idle' } })
      })
      if (this.bridge.storage) {
        try {
          await this.bridge.storage.set(UPDATE_CHECK_STORAGE_KEY, nextCheck)
        } catch {
          // Ignore storage persistence errors.
        }
      }
    } else {
      this.patchState({
        updateChecking: false,
        ...(!silent && response.error
          ? { updateState: { kind: 'error', error: response.error } }
          : {})
      })
    }
  }

  async updatePlugin(): Promise<void> {
    if (this.state.updateBusy || this.state.updateChecking) return
    this.patchState({
      updateBusy: true,
      updateState: { kind: 'idle' }
    })

    let response: PluginActionResponse<UpdateResult>
    try {
      response = (await this.bridge.plugin.request('plugin.update', undefined, {
        signal: this.signal,
        timeoutMs: 65_000
      })) as PluginActionResponse<UpdateResult>
    } catch (err) {
      if (this.signal.aborted || this.disposed) return
      const code = (err as { code?: unknown } | null)?.code
      if (code === 'unavailable' || code === 'timeout') {
        this.patchState({
          updateState: { kind: 'reloading' },
          updateBusy: false
        })
        return
      }
      this.patchState({
        updateState: {
          kind: 'error',
          error: {
            code: typeof code === 'string' ? code : 'request_failed',
            message: err instanceof Error ? err.message : String(err)
          }
        },
        updateBusy: false
      })
      return
    }
    if (this.signal.aborted || this.disposed) return

    if (response.ok && response.result) {
      const res = response.result
      const prev = this.state.updateCheck
      if (res.updated) {
        const nextCheck = prev
          ? { checkedAt: this.now(), result: { ...prev.result, head: res.to, behind: 0 } }
          : null
        this.patchState({
          updateState: {
            kind: 'updated',
            from: res.from,
            to: res.to,
            commits: res.commits
          },
          ...(nextCheck ? { updateCheck: nextCheck } : {}),
          updateBusy: false
        })
        if (nextCheck && this.bridge.storage) {
          try {
            await this.bridge.storage.set(UPDATE_CHECK_STORAGE_KEY, nextCheck)
          } catch {
            // Ignore storage persistence errors.
          }
        }
      } else {
        const nextCheck = prev
          ? { checkedAt: this.now(), result: { ...prev.result, head: res.head, behind: 0 } }
          : null
        this.patchState({
          updateState: { kind: 'idle' },
          ...(nextCheck ? { updateCheck: nextCheck } : {}),
          updateBusy: false
        })
        if (nextCheck && this.bridge.storage) {
          try {
            await this.bridge.storage.set(UPDATE_CHECK_STORAGE_KEY, nextCheck)
          } catch {
            // Ignore storage persistence errors.
          }
        }
      }
    } else if (response.error) {
      this.patchState({
        updateState: { kind: 'error', error: response.error },
        updateBusy: false
      })
    } else {
      this.patchState({ updateBusy: false })
    }
  }
}
