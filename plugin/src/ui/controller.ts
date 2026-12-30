import {
  type AgentId,
  type CheckUpdateResult,
  type CliError,
  type DoctorResult,
  type Discovery,
  type LocalResult,
  type LocalAction,
  type LocalChoice,
  type GlobalResolveResult,
  type GlobalSkillResult,
  type GlobalResult,
  type InstallResult,
  type InstallScanResult,
  type ListResult,
  type ModifiedChoice,
  type OrcaSkillResult,
  type PluginActionResponse,
  type PluginInfo,
  type RemoveResult,
  type ResyncResult,
  type SkillError,
  type SkillSearchEntry,
  type SkillSearchResult,
  type SkillsResponse,
  type TargetInfo,
  type ToggleResult,
  type TrashDeleteResult,
  type TrashEmptyResult,
  type TrashListResult,
  type TrashRestoreResult,
  type UpdateResult
} from '../protocol'
import {
  COPY_RESTORED_NOTICE,
  GLOBAL_RESTORED_NOTICE,
  computeNextAgents,
  sharedAgentGroup,
  formatInstallDone,
  formatSearchCandidateProblem,
  formatSearchSkillNotFound,
  formatTrashDeletedNotice,
  formatTrashEmptiedNotice,
  formatTrashRestoredNotice
} from './messages'
import { L } from './i18n'
import {
  ALL_EXPANDED_SECTIONS,
  applyDisableMissingSuccess,
  applySetAgentsSuccess,
  CATEGORY_ORDER_STORAGE_KEY,
  COLLAPSED_SECTIONS_STORAGE_KEY,
  createEmptyInstallState,
  createInitialState,
  defaultInstallSelection,
  getInstallOverwrites,
  getSkillActiveAgents,
  cliNoticeKey,
  getVisibleSkills,
  getOrderedTagCounts,
  hasSearchableQuery,
  activeCardAgents,
  selectableAgents,
  isCategoryGlobal,
  isGithubLinkInput,
  isGithubRepoSource,
  isPanelBusy,
  isPromptedLocalSkill,
  isValidCachedUpdateCheck,
  openCategoryRenameState,
  openTagEditorState,
  parseCategoryOrder,
  parseCollapsedSections,
  parseSkillSummaries,
  renameCategoryInOrder,
  reorderCategories,
  searchEntryKey,
  selectCategory,
  shouldAutoCheckUpdate,
  SKILL_SUMMARIES_STORAGE_KEY,
  toggleGlobalConfirm,
  toggleInstallSelection,
  UPDATE_CHECK_STORAGE_KEY,
  updateCategoryRenameInputState,
  usesSavedSections,
  updateSummaryInputState,
  updateTagInputState,
  validateCategoryRenameState,
  validateTagEditorState,
  type PanelState,
  type SectionId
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

function failure<T = OrcaSkillResult>(err: unknown): SkillsResponse<T> {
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

/**
 * A failure whose server-side outcome is unknown: the request timed out, the connection dropped,
 * or the bridge failed. CLI errors are UPPER_SNAKE codes and say exactly what happened; panel and
 * transport errors are lower_snake. For these the panel reloads, so it shows what the server did.
 */
function isUncertainFailure(error: SkillError | undefined): boolean {
  return error !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(error.code)
}

/**
 * Whether a failed library change only reported LINK_CONFLICTs. Older server CLIs fail `remove`
 * and `tags` with the conflicts of *unrelated* skills after the change was already made; the
 * conflicted skill's card shows its own conflict note, so the panel shows no error for these.
 */
function onlyLinkConflicts(response: SkillsResponse<unknown>): boolean {
  const errors = (response.result as { errors?: CliError[] } | undefined)?.errors
  if (Array.isArray(errors) && errors.length > 0) return errors.every((e) => e.code === 'LINK_CONFLICT')
  return response.error?.code === 'LINK_CONFLICT'
}

export const LIST_CACHE_STORAGE_KEY = 'skill-sync.listCache'
const LIST_CACHE_MAX = 30

/**
 * Runs `fn` after `ms` and returns a function that cancels it. Injected so tests can drive the
 * "no workspace focused" retries without real timers.
 */
export type Scheduler = (fn: () => void, ms: number) => () => void

const defaultScheduler: Scheduler = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  return () => clearTimeout(timer)
}

/**
 * While the panel shows "未选中 Workspace", how often and how many times it asks Orca again.
 *
 * Why: a paired client answers "which workspace is focused" from its cached copy of the server's
 * workspace list. A workspace created a moment ago is not in that copy yet, so Orca answers
 * "none" even though one is open. When the copy catches up Orca sends no event, so without these
 * retries the panel stayed on "未选中 Workspace" until the user pressed 刷新.
 * Each retry is only the cheap `skills.target` id check (no process, no terminal). 10 × 3 s
 * covers the catch-up; after that the user really has nothing focused and polling would be waste.
 */
export const NO_WORKSPACE_RETRY_MS = 3_000
export const NO_WORKSPACE_RETRY_MAX = 10
/** Debounce delay before querying skills.sh as the user types in the install box. */
export const SEARCH_DEBOUNCE_MS = 300

function withSkillAgents(
  list: ListResult | null,
  name: string,
  agents: AgentId[] | undefined,
  enabled: boolean
): ListResult | null {
  if (!list) return list
  return {
    ...list,
    skills: list.skills.map((s) => (s.name === name ? { ...s, agents, enabled } : s))
  }
}

export class PanelController {
  private readonly bridge: FrameBridge
  private readonly now: () => number
  private state: PanelState
  private readonly listeners = new Set<StateListener>()
  private readonly disposables: FrameDisposable[] = []
  private readonly abortController = new AbortController()
  /** Workspace the current list belongs to; sent with changes so the worker can refuse stale ones. */
  private listWorkspaceId: string | null = null
  /** Workspaces whose local-skills banner was closed, remembered each on its own. */
  private readonly localDismissedIn = new Set<string>()
  /** Skills the shown `installNotice` is about. */
  private installNoticeSkills: string[] = []
  /** Last list seen per workspace id, shown at once when that workspace is focused again. */
  private readonly listCache = new Map<string, ListResult>()
  /** Aborts the list load in flight, so a workspace switch does not wait for the old one. */
  private listAbort: AbortController | null = null
  /** workspace.changed is ignored until the first load has picked the workspace. */
  private ready = false
  private lastFocusCheckAt = 0
  /** A focus check was asked for while busy; run it (a cheap id check, not a reload) once idle. */
  private pendingFocusCheck = false
  private focusCheckInFlight = false
  private queuedRefresh = false
  /** A background reload was dropped for a change; run it again once the panel is idle. */
  private queuedBackgroundRefresh = false
  private disposed = false
  private readonly schedule: Scheduler
  /** Cancels the pending "no workspace focused" retry; null when none is waiting. */
  private noWorkspaceRetryCancel: (() => void) | null = null
  /** Retries used in the current round; a load the user or Orca starts begins a new round. */
  private noWorkspaceRetryCount = 0
  /** Cancels the pending skills.sh search debounce timer. */
  private searchDebounceCancel: (() => void) | null = null
  /** Aborts the in-flight skills.sh search request when a newer query supersedes it. */
  private searchAbort: AbortController | null = null
  /** Monotonic counter so stale skills.sh responses never overwrite a newer query. */
  private searchSeq = 0

  constructor(
    bridge: FrameBridge,
    initialState?: Partial<PanelState>,
    now: () => number = () => Date.now(),
    schedule: Scheduler = defaultScheduler
  ) {
    this.bridge = bridge
    this.now = now
    this.schedule = schedule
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
    // Any change the user starts drops a background reload: its answer predates the change, and
    // the worker runs one command at a time, so the change would otherwise wait behind it.
    if (next.revalidating && next.pendingAction && next.pendingAction.kind !== 'refresh') {
      this.listAbort?.abort()
      this.listAbort = null
      next = { ...next, revalidating: false }
      // The rest of the cached list still needs its reload once the change is done.
      this.queuedBackgroundRefresh = true
    }
    if (this.state.install !== null && next.install === null) {
      this.cancelInstallSearch()
    }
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
    } else if (this.queuedBackgroundRefresh) {
      void this.refreshList({ background: true })
    }
  }

  start(options?: { skipInitialLoad?: boolean }): void {
    const sub = this.bridge.on('workspace.changed', (rawPayload) => {
      if (!this.ready) return
      const payload = rawPayload as { context?: { workspaceId?: string | null } | null } | undefined
      const id = payload?.context?.workspaceId
      // The panel's own terminals fire this event too; an id that matches the list needs nothing.
      if (id && id === this.listWorkspaceId) return
      // Otherwise ask which workspace is focused. The check starts no process and opens no
      // terminal, and a paired client may leave the id out or share a name ("main") between
      // workspaces, so the event alone cannot tell.
      void this.checkWorkspace({ force: true })
    })
    this.disposables.push(sub)

    if (!options?.skipInitialLoad) {
      void this.initialLoad()
      void this.initUpdateCheck()
    } else {
      this.ready = true
    }
  }

  private async initialLoad(): Promise<void> {
    await Promise.all([
      this.loadListCache(),
      this.loadCollapsedSections(),
      this.loadAgentPreference(),
      this.loadCategoryOrder(),
      this.loadSkillSummaries()
    ])
    if (this.disposed) return
    this.ready = true
    await this.checkWorkspace({ force: true })
  }

  private async loadSkillSummaries(): Promise<void> {
    if (!this.bridge.storage) return
    try {
      const stored = await this.bridge.storage.get(SKILL_SUMMARIES_STORAGE_KEY)
      if (stored != null) this.patchState({ skillSummaries: parseSkillSummaries(stored) })
    } catch {
      // Unreadable: keep empty map.
    }
  }

  private saveSkillSummaries(summaries: Record<string, string>): void {
    void this.bridge.storage?.set(SKILL_SUMMARIES_STORAGE_KEY, summaries).catch(() => undefined)
  }

  private async loadCategoryOrder(): Promise<void> {
    if (!this.bridge.storage) return
    try {
      const stored = await this.bridge.storage.get(CATEGORY_ORDER_STORAGE_KEY)
      if (stored != null) this.patchState({ categoryOrder: parseCategoryOrder(stored) })
    } catch {
      // Unreadable: keep default order.
    }
  }

  private saveCategoryOrder(order: string[]): void {
    void this.bridge.storage?.set(CATEGORY_ORDER_STORAGE_KEY, order).catch(() => undefined)
  }

  private async loadCollapsedSections(): Promise<void> {
    if (!this.bridge.storage) return
    try {
      const stored = await this.bridge.storage.get(COLLAPSED_SECTIONS_STORAGE_KEY)
      if (stored != null) this.patchState({ collapsedSections: parseCollapsedSections(stored) })
    } catch {
      // Unreadable: keep the defaults.
    }
  }

  /** Folds or unfolds a list section. Remembered in the "全部" view; transient inside a category. */
  toggleSection(id: SectionId): void {
    if (!usesSavedSections(this.state)) {
      const categoryCollapsedSections = {
        ...this.state.categoryCollapsedSections,
        [id]: !this.state.categoryCollapsedSections[id]
      }
      this.patchState({ categoryCollapsedSections })
      return
    }
    const collapsedSections = { ...this.state.collapsedSections, [id]: !this.state.collapsedSections[id] }
    this.patchState({ collapsedSections })
    void this.bridge.storage?.set(COLLAPSED_SECTIONS_STORAGE_KEY, collapsedSections).catch(() => undefined)
  }

  /** Expands or collapses a skill's full description below its title row. */
  toggleSkillDescription(name: string): void {
    const current = this.state.expandedSkills
    const expandedSkills = current.includes(name)
      ? current.filter((n) => n !== name)
      : [...current, name]
    this.patchState({ expandedSkills })
  }

  private async loadListCache(): Promise<void> {
    if (!this.bridge.storage) return
    try {
      const stored = (await this.bridge.storage.get(LIST_CACHE_STORAGE_KEY)) as {
        entries?: [string, ListResult][]
      } | null
      for (const [id, list] of stored?.entries ?? []) {
        if (typeof id === 'string' && list && Array.isArray(list.skills)) this.listCache.set(id, list)
      }
    } catch {
      // A cache that cannot be read is simply empty.
    }
  }

  private rememberList(workspaceId: string | null | undefined, list: ListResult | null): void {
    if (!workspaceId || !list) return
    this.listCache.delete(workspaceId)
    this.listCache.set(workspaceId, list)
    while (this.listCache.size > LIST_CACHE_MAX) {
      const oldest = this.listCache.keys().next().value
      if (oldest === undefined) break
      this.listCache.delete(oldest)
    }
    const entries = [...this.listCache.entries()]
    void this.bridge.storage?.set(LIST_CACHE_STORAGE_KEY, { entries }).catch(() => undefined)
  }

  /**
   * Boxes, forms and notes that belong to the workspace shown so far. They are dropped when another
   * one is shown, so that nothing answered there can be sent to the new one.
   */
  private resetWorkspaceTransientState(): Partial<PanelState> {
    this.cancelInstallSearch()
    return {
      localSkills: [],
      localOpen: false,
      localMain: {},
      localPicked: [],
      doctor: null,
      skillNotices: {},
      editingTags: null,
      categoryMenu: null,
      skillCategoryMenu: null,
      renamingCategory: null,
      expandedSkills: [],
      pendingDelete: null,
      pendingModified: null,
      moreMenuOpen: false,
      pendingGlobalConfirm: null,
      install: null,
      trash: null,
      trashNotice: null,
      installNotice: null,
      cliCheck: null,
      coupledHint: { ...this.state.coupledHint, skill: null }
    }
  }

  /** Shows `target` at once, from the cache when it has been listed before, then reloads it. */
  private showWorkspace(target: TargetInfo): void {
    // A workspace is known now: no more "no workspace focused" retries are needed.
    this.stopNoWorkspaceRetry()
    this.listWorkspaceId = target.workspaceId
    // The quick focus check names the workspace but not its server; until the list arrives, keep
    // the server already known for a workspace in the same place, instead of showing "未指定".
    const known = this.state.target
    const shown =
      !target.environmentName && known?.environmentName && known.location === target.location
        ? { ...target, environment: known.environment, environmentName: known.environmentName }
        : target
    this.patchState({
      ...this.resetWorkspaceTransientState(),
      target: shown,
      list: this.listCache.get(target.workspaceId) ?? null,
      error: null,
      localDismissed: this.localDismissedIn.has(target.workspaceId)
    })
    void this.refreshList({ restart: true, background: true })
  }

  dispose(): void {
    this.disposed = true
    this.stopNoWorkspaceRetry()
    this.cancelInstallSearch()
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

  private async fetchList(signal: AbortSignal = this.signal): Promise<void> {
    let response: SkillsResponse<ListResult>
    try {
      response = (await this.bridge.plugin.request('skills.list', undefined, {
        signal,
        timeoutMs: 60_000
      })) as SkillsResponse<ListResult>
    } catch (err) {
      response = failure<ListResult>(err)
    }
    if (signal.aborted || this.signal.aborted || this.disposed) return

    const nextTarget = response.target !== undefined ? response.target : this.state.target
    this.listWorkspaceId = nextTarget?.workspaceId ?? null
    // A reload can also be what finds out that another Bot or project is focused now.
    if (this.state.target && nextTarget?.workspaceId !== this.state.target.workspaceId) {
      this.patchState(this.resetWorkspaceTransientState())
    }
    this.patchState({ localDismissed: this.localDismissedIn.has(nextTarget?.workspaceId ?? '') })

    if (response.result) {
      this.rememberList(nextTarget?.workspaceId, response.result)
      this.patchState({
        target: nextTarget,
        list: response.result,
        error: response.ok ? null : (response.error ?? null)
      })
    } else {
      this.patchState({
        target: nextTarget,
        list: null,
        error: response.error ?? null
      })
    }

    // Older host CLIs omit `staleMirrors`. When the CLI reports stale mirrors, silently resync
    // them across all registered workspaces and global directories once, then reload the list.
    const staleMirrors = response.result?.staleMirrors
    if (Array.isArray(staleMirrors) && staleMirrors.length > 0) {
      let resync: SkillsResponse<ResyncResult>
      try {
        resync = (await this.bridge.plugin.request(
          'skills.resync',
          { stale: true, ...this.workspaceGuard() },
          { signal, timeoutMs: 60_000 }
        )) as SkillsResponse<ResyncResult>
      } catch (err) {
        resync = failure<ResyncResult>(err)
      }
      if (signal.aborted || this.signal.aborted || this.disposed) return

      // Refresh the list once after resync (never re-triggering auto-resync in this cycle).
      let refreshed: SkillsResponse<ListResult>
      try {
        refreshed = (await this.bridge.plugin.request('skills.list', undefined, {
          signal,
          timeoutMs: 60_000
        })) as SkillsResponse<ListResult>
      } catch (err) {
        refreshed = failure<ListResult>(err)
      }
      if (signal.aborted || this.signal.aborted || this.disposed) return

      const refreshedTarget = refreshed.target !== undefined ? refreshed.target : nextTarget
      this.listWorkspaceId = refreshedTarget?.workspaceId ?? null

      // Surface per-skill resync failures (e.g. protected copies in another workspace or I/O
      // errors) on the matching skill card using the existing card notice slot.
      const resyncNotices: Record<string, string> = { ...this.state.skillNotices }
      for (const err of resync.result?.errors ?? []) {
        if (err.name && err.message) {
          resyncNotices[err.name] = err.message
        }
      }

      if (refreshed.result) {
        this.rememberList(refreshedTarget?.workspaceId, refreshed.result)
        const topError = refreshed.ok
          ? !resync.ok &&
            resync.error &&
            resync.error.code !== 'LINK_CONFLICT' &&
            resync.error.code !== 'WORKSPACE_CHANGED' &&
            !(resync.result?.errors?.some((e) => Boolean(e.name)))
            ? resync.error
            : null
          : (refreshed.error ?? null)
        this.patchState({
          target: refreshedTarget,
          list: refreshed.result,
          skillNotices: resyncNotices,
          error: topError
        })
        response = refreshed
      } else {
        this.patchState({
          target: refreshedTarget,
          skillNotices: resyncNotices,
          error: refreshed.error ?? resync.error ?? null
        })
      }
    }

    // Only a list just fetched says which tool is installed; a cached one may predate an update.
    if (response.result) this.patchState({ cliCheck: { version: response.result.cliVersion ?? null } })

    // Older host CLIs have no discovery command. Keep their list usable.
    if (response.result?.canDiscover) {
      let discovery: SkillsResponse<Discovery>
      try {
        discovery = await this.bridge.plugin.request('skills.discover', this.workspaceGuard(), { signal, timeoutMs: 60_000 }) as SkillsResponse<Discovery>
      } catch (err) {
        discovery = failure<Discovery>(err)
      }
      if (signal.aborted || this.signal.aborted || this.disposed) return
      const localSkills = discovery.result?.skills ?? []
      const moved = discovery.error?.code === 'WORKSPACE_CHANGED'
      // The focus moved between the list and this call: load what is focused now (it only reloads
      // when the id really differs, so this cannot loop). Otherwise the list's own error stays.
      if (moved) this.pendingFocusCheck = true
      this.patchState({
        localSkills, localMain: {}, localPicked: [],
        localOpen: this.state.localOpen && localSkills.length > 0,
        error: this.state.error ?? (moved ? null : (discovery.error ?? null))
      })
    } else {
      this.patchState({ localSkills: [], localOpen: false })
    }

    // Orca said nothing is focused: keep asking for a while (see NO_WORKSPACE_RETRY_MS). Each load
    // reaching here was started by the user (刷新) or by Orca (focus change, panel shown), so it
    // starts a fresh round; the retries themselves go through checkWorkspace and never land here
    // unless they found a workspace.
    if (response.error?.code === 'no_focused_workspace' && !nextTarget?.workspaceId) {
      this.stopNoWorkspaceRetry()
      this.scheduleNoWorkspaceRetry()
    } else {
      this.stopNoWorkspaceRetry()
    }
  }

  /** Queues the next quiet focus check, unless this round has used up its retries. */
  private scheduleNoWorkspaceRetry(): void {
    if (this.disposed || this.noWorkspaceRetryCancel) return
    if (this.noWorkspaceRetryCount >= NO_WORKSPACE_RETRY_MAX) return
    this.noWorkspaceRetryCount += 1
    this.noWorkspaceRetryCancel = this.schedule(() => {
      this.noWorkspaceRetryCancel = null
      void this.checkWorkspace({ force: true, retry: true })
    }, NO_WORKSPACE_RETRY_MS)
  }

  private stopNoWorkspaceRetry(): void {
    this.noWorkspaceRetryCancel?.()
    this.noWorkspaceRetryCancel = null
    this.noWorkspaceRetryCount = 0
  }

  /**
   * `restart` drops a list load already in flight (it is for another workspace) and starts over.
   * `background` keeps a shown list usable while it reloads; without a list it loads as usual.
   */
  async refreshList(options?: { restart?: boolean; background?: boolean }): Promise<void> {
    if (options?.restart && this.state.pendingAction?.kind === 'refresh') {
      this.listAbort?.abort()
    } else if (isPanelBusy(this.state)) {
      this.queuedRefresh = true
      return
    } else if (this.state.revalidating) {
      // A new load supersedes the background one.
      this.listAbort?.abort()
    }
    const load = new AbortController()
    this.listAbort = load
    this.queuedBackgroundRefresh = false
    const background = options?.background === true && this.state.list !== null
    this.patchState({
      pendingAction: background ? null : { kind: 'refresh' },
      revalidating: background,
      error: null,
      doctor: null,
      skillNotices: {},
      pendingGlobalConfirm: null,
      coupledHint: this.state.coupledHint.skill
        ? { ...this.state.coupledHint, skill: null }
        : this.state.coupledHint
    })
    try {
      await this.fetchList(AbortSignal.any([this.signal, load.signal]))
    } finally {
      // A restarted load leaves the pending state to the one that replaced it.
      if (this.listAbort === load) {
        this.listAbort = null
        if (!this.signal.aborted && !this.disposed) {
          this.patchState({ pendingAction: null, revalidating: false })
          this.drainQueuedRefresh()
        }
      }
    }
  }

  /**
   * Asks the worker which workspace is focused now and reloads the list if it is not the one
   * shown. Called when the panel becomes visible or the window regains focus, in case a
   * `workspace.changed` event never reached the panel.
   */
  async checkWorkspace(options?: { force?: boolean; retry?: boolean }): Promise<void> {
    if (this.disposed) return
    // A list load can be switched away from; any other change must finish on its own workspace.
    const changing = isPanelBusy(this.state) && this.state.pendingAction?.kind !== 'refresh'
    if (changing || this.focusCheckInFlight) {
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
    if (this.signal.aborted || this.disposed) return
    const target = response?.target
    // v1.0.0 review B#3: the busy check at the top ran before awaiting `skills.target`. A change
    // the user started meanwhile (the buttons are enabled while the id check runs) would be torn
    // down by showWorkspace, and its rollback written into the newly shown workspace's list.
    // Check again now; if a change is running, re-run the id check once it has finished
    // (drainQueuedRefresh picks up pendingFocusCheck).
    const changingNow = isPanelBusy(this.state) && this.state.pendingAction?.kind !== 'refresh'
    if (target?.workspaceId && target.workspaceId !== this.listWorkspaceId && changingNow) {
      this.pendingFocusCheck = true
      return
    }
    if (target?.workspaceId) {
      if (target.workspaceId !== this.listWorkspaceId) this.showWorkspace(target)
    } else if (options?.retry) {
      // A "no workspace focused" retry that still found nothing: try again later, quietly. A full
      // reload here would flash the loading state every few seconds for the same error.
      if (this.listWorkspaceId === null) this.scheduleNoWorkspaceRetry()
    } else if (this.listWorkspaceId === null && !isPanelBusy(this.state)) {
      // No id to go on (nothing focused, or an older worker): a plain load shows why.
      void this.refreshList()
    }
    if (this.pendingFocusCheck) {
      void this.checkWorkspace({ force: true })
    } else if (this.queuedBackgroundRefresh && !isPanelBusy(this.state) && !this.listAbort) {
      void this.refreshList({ background: true })
    }
  }

  /** A change came back for a workspace other than the listed one: reload and say so. */
  private async recoverFromWorkspaceChange(response: SkillsResponse): Promise<boolean> {
    const changed =
      response.error?.code === 'WORKSPACE_CHANGED' ||
      (response.target != null && response.target.workspaceId !== this.listWorkspaceId)
    if (!changed) return false
    this.patchState({ ...this.resetWorkspaceTransientState(), pendingAction: null })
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

  openCategoryMenu(tag: string, x: number, y: number): void {
    if (isPanelBusy(this.state)) return
    this.patchState({ categoryMenu: { tag, x, y }, skillCategoryMenu: null })
  }

  /** Expands the inline category picker under one skill's category badge. */
  openSkillCategoryMenu(skill: string, tag: string): void {
    if (isPanelBusy(this.state)) return
    this.patchState({ skillCategoryMenu: { skill, tag }, categoryMenu: null, editingTags: null, pendingDelete: null, pendingModified: null })
  }

  closeSkillCategoryMenu(): void {
    if (this.state.skillCategoryMenu !== null) {
      this.patchState({ skillCategoryMenu: null })
    }
  }

  /**
   * Moves `name` out of `fromTag` into `toTag`, keeping its other categories.
   * An empty `fromTag` means the skill has no category yet: `toTag` is added.
   */
  async moveSkillToCategory(name: string, fromTag: string, toTag: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({ skillCategoryMenu: null })
    if (!toTag || fromTag === toTag) return
    const currentTags = this.state.list?.skills.find((s) => s.name === name)?.tags ?? []
    let nextTags: string[]
    if (fromTag === '') {
      if (currentTags.includes(toTag)) return
      nextTags = [...currentTags, toTag]
    } else {
      if (!currentTags.includes(fromTag)) return
      nextTags = []
      for (const tag of currentTags) {
        const mapped = tag === fromTag ? toTag : tag
        if (!nextTags.includes(mapped)) nextTags.push(mapped)
      }
    }
    await this.requestSetTags(name, nextTags)
  }

  closeCategoryMenu(): void {
    if (this.state.categoryMenu !== null) {
      this.patchState({ categoryMenu: null })
    }
  }

  startCategoryRename(tag: string): void {
    this.setState(openCategoryRenameState(this.state, tag))
  }

  updateCategoryRenameInput(value: string): void {
    const hadError = Boolean(this.state.renamingCategory?.error)
    const next = updateCategoryRenameInputState(this.state, value)
    this.setState(next, { inputOnly: !hadError })
  }

  cancelCategoryRename(): void {
    if (this.state.renamingCategory !== null) {
      this.patchState({ renamingCategory: null })
    }
  }

  /** Moves `fromTag` to `toTag`'s slot and saves the resulting order locally. */
  reorderCategory(fromTag: string, toTag: string): void {
    if (fromTag === toTag) return
    const visibleTags = getOrderedTagCounts(this.state.list, this.state.categoryOrder).map(
      (c) => c.tag
    )
    const nextOrder = reorderCategories(visibleTags, this.state.categoryOrder, fromTag, toTag)
    this.patchState({ categoryOrder: nextOrder, categoryMenu: null })
    this.saveCategoryOrder(nextOrder)
  }

  async saveCategoryRename(): Promise<void> {
    if (isPanelBusy(this.state)) return
    const { state: validatedState, oldTag, newTag } = validateCategoryRenameState(this.state)
    if (newTag === null) {
      this.setState(validatedState)
      return
    }
    if (newTag === oldTag) {
      this.patchState({ renamingCategory: null })
      return
    }

    const list = this.state.list
    const affectedSkills = (list?.skills ?? []).filter((s) => s.tags?.includes(oldTag))
    const wasGlobal = isCategoryGlobal(list, oldTag)
    const targetAlreadyGlobal = isCategoryGlobal(list, newTag)

    this.patchState({
      pendingAction: { kind: 'renameCategory', category: oldTag },
      categoryMenu: null,
      error: null
    })

    let firstError: SkillsResponse['error'] | null = null
    // Requests that already changed something, to say so if a focus switch stops the rest.
    let written = 0
    try {
      // Enable the new global category BEFORE moving skills so global symlinks are never dropped.
      if (wasGlobal && !targetAlreadyGlobal) {
        const res = (await this.bridge.plugin.request(
          'skills.setGlobalCategory',
          { category: newTag, global: true, ...this.workspaceGuard() },
          { signal: this.signal, timeoutMs: 60_000 }
        )) as SkillsResponse<GlobalResult>
        if (this.signal.aborted || this.disposed) return
        if (!res.ok && res.error && res.error.code !== 'LINK_CONFLICT') {
          firstError = res.error
        } else {
          written += 1
        }
      }

      if (!firstError) {
        for (const skill of affectedSkills) {
          const nextTags: string[] = []
          for (const t of skill.tags ?? []) {
            const mapped = t === oldTag ? newTag : t
            if (!nextTags.includes(mapped)) nextTags.push(mapped)
          }
          const res = (await this.bridge.plugin.request(
            'skills.setTags',
            { name: skill.name, tags: nextTags, ...this.workspaceGuard() },
            { signal: this.signal, timeoutMs: 60_000 }
          )) as SkillsResponse
          if (this.signal.aborted || this.disposed) return
          if (!res.ok && res.error && res.error.code !== 'LINK_CONFLICT') {
            firstError = res.error
            break
          }
          written += 1
        }
      }

      if (!firstError && wasGlobal) {
        const res = (await this.bridge.plugin.request(
          'skills.setGlobalCategory',
          { category: oldTag, global: false, ...this.workspaceGuard() },
          { signal: this.signal, timeoutMs: 60_000 }
        )) as SkillsResponse<GlobalResult>
        if (this.signal.aborted || this.disposed) return
        if (!res.ok && res.error && res.error.code !== 'LINK_CONFLICT') {
          firstError = res.error
        }
      }
    } catch (err) {
      firstError = failure(err).error ?? null
    }

    if (this.signal.aborted || this.disposed) return

    if (firstError?.code === 'WORKSPACE_CHANGED') {
      this.patchState(this.resetWorkspaceTransientState())
      if (written > 0) firstError = { code: 'WORKSPACE_CHANGED_PARTIAL', message: firstError.message }
    }

    if (!firstError) {
      const visibleTags = getOrderedTagCounts(list, this.state.categoryOrder).map((c) => c.tag)
      const baseOrder = this.state.categoryOrder.length > 0 ? this.state.categoryOrder : visibleTags
      const nextOrder = renameCategoryInOrder(baseOrder, oldTag, newTag)
      this.patchState({
        categoryOrder: nextOrder,
        selectedTag: this.state.selectedTag === oldTag ? newTag : this.state.selectedTag,
        renamingCategory: null
      })
      this.saveCategoryOrder(nextOrder)
    }

    await this.fetchList()
    if (this.signal.aborted || this.disposed) return

    this.patchState({
      pendingAction: null,
      ...(firstError ? { error: firstError } : {})
    })
    this.drainQueuedRefresh()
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
        { category, global: targetGlobal, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<GlobalResult>
    } catch (err) {
      response = failure<GlobalResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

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
      const notices = { ...this.state.skillNotices }
      for (const error of response.result.errors ?? []) {
        if (error.name && error.code !== 'LINK_CONFLICT') notices[error.name] = error.message
      }
      this.patchState({ skillNotices: notices })
      if (response.error && response.error.code !== 'LINK_CONFLICT') {
        this.patchState({ error: response.error })
      }
    } else if (isUncertainFailure(response.error)) {
      await this.showRealState(response.error)
      return
    } else if (response.error) {
      this.patchState({ error: response.error })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  /**
   * A change that timed out or lost its connection may or may not have happened: read what the
   * folders really hold (instead of guessing the old state), then show the error.
   */
  private async showRealState(error: SkillError | undefined): Promise<void> {
    await this.fetchList()
    if (this.signal.aborted || this.disposed) return
    // fetchList sets its own error, so ours goes on afterwards.
    this.patchState({ pendingAction: null, ...(error ? { error } : {}) })
    this.drainQueuedRefresh()
  }

  private async loadAgentPreference(): Promise<void> {
    if (!this.bridge.storage) return
    try {
      const stored = await this.bridge.storage.get('showAllAgents')
      if (stored === true) this.patchState({ showAllAgents: true })
    } catch {
      // Keep automatic detection when storage is unavailable.
    }
  }

  dismissCliNotice(): void {
    if (!this.state.target) return
    this.patchState({ cliNoticeDismissed: [...this.state.cliNoticeDismissed, cliNoticeKey(this.state.target)] })
  }

  toggleShowAllAgents(): void {
    const showAllAgents = !this.state.showAllAgents
    this.patchState({ showAllAgents, moreMenuOpen: false })
    void this.bridge.storage?.set('showAllAgents', showAllAgents).catch(() => undefined)
  }

  toggleMoreMenu(): void {
    this.patchState({ moreMenuOpen: !this.state.moreMenuOpen })
  }

  closeMoreMenu(): void {
    if (this.state.moreMenuOpen) this.patchState({ moreMenuOpen: false })
  }

  updateFilter(value: string): void {
    if (value === this.state.filterText) return
    const next = { ...this.state, filterText: value }
    // A new filter starts with every section open, so no match hides in a folded one.
    if (usesSavedSections(this.state) && !usesSavedSections(next)) {
      next.categoryCollapsedSections = { ...ALL_EXPANDED_SECTIONS }
    }
    this.setState(next)
  }

  /** Opens the two choices for copies the user edited, from the warning on a card. */
  askAboutModified(name: string, scope: 'agents' | 'global'): void {
    if (isPanelBusy(this.state)) return
    const skill = this.state.list?.skills.find((s) => s.name === name)
    if (!skill) return
    this.patchState({
      pendingModified:
        scope === 'global' ? { scope, name } : { scope, name, agents: getSkillActiveAgents(skill) },
      pendingDelete: null,
      editingTags: null
    })
  }

  cancelModified(): void {
    if (this.state.pendingModified !== null) this.patchState({ pendingModified: null })
  }

  /** Repeats the change that was waiting, now with the user's decision about the edited copies. */
  async settleModified(choice: ModifiedChoice): Promise<void> {
    const pending = this.state.pendingModified
    if (!pending || isPanelBusy(this.state)) return
    if (pending.scope === 'agents') await this.setSkillAgents(pending.name, pending.agents, false, 'all', choice)
    else if (pending.scope === 'missing') await this.disableMissing(pending.name, choice)
    else if (pending.scope === 'globalOff') await this.setSkillGlobal(pending.name, false, choice)
    else await this.resolveGlobalCopies(pending.name, choice)
  }

  /**
   * One click: the edited copies in use go to the recycle bin and the library version takes their
   * place; no switch changes. `global` is for the copies in the global folders.
   */
  async restoreLibraryCopy(name: string, scope: 'agents' | 'global'): Promise<void> {
    if (isPanelBusy(this.state)) return
    const { list } = this.state
    if (!list?.canRestore || !list.skills.some((s) => s.name === name)) return
    const workspaceId = this.listWorkspaceId
    const notices = { ...this.state.skillNotices }
    delete notices[name]
    this.patchState({
      pendingAction: { kind: 'resolveModified', skill: name, restore: scope },
      pendingModified: null,
      pendingDelete: null,
      editingTags: null,
      skillNotices: notices,
      error: null
    })
    let response: SkillsResponse<ToggleResult | GlobalResolveResult>
    try {
      const options = { signal: this.signal, timeoutMs: 60_000 }
      response = (await (scope === 'global'
        ? this.bridge.plugin.request('skills.resolveGlobal', { name, modified: 'restore', ...this.workspaceGuard() }, options)
        : this.bridge.plugin.request('skills.enable', { names: [name], modified: 'restore', ...this.workspaceGuard() }, options)
      )) as SkillsResponse<ToggleResult | GlobalResolveResult>
    } catch (err) {
      response = failure<ToggleResult | GlobalResolveResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return
    // Always show what is on disk now, also when it failed or no answer came back.
    await this.fetchList()
    if (this.signal.aborted || this.disposed) return
    if (this.listWorkspaceId === workspaceId) {
      this.patchState({
        ...(response.result?.settled?.length
          ? { skillNotices: { ...this.state.skillNotices, [name]: COPY_RESTORED_NOTICE(response.ok) } }
          : {}),
        ...(!response.ok && response.error ? { error: { ...response.error, skill: name } } : {})
      })
    }
    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  /** Turns one skill of a global category off everywhere, or back on. */
  async setSkillGlobal(name: string, on: boolean, modified?: ModifiedChoice): Promise<void> {
    if (isPanelBusy(this.state)) return
    const { list } = this.state
    if (!list?.canGlobalOff || !list.skills.some((s) => s.name === name)) return
    const workspaceId = this.listWorkspaceId
    const notices = { ...this.state.skillNotices }
    delete notices[name]
    this.patchState({
      pendingAction: { kind: 'skillGlobal', skill: name },
      pendingModified: null,
      pendingDelete: null,
      editingTags: null,
      skillNotices: notices,
      error: null
    })
    let response: SkillsResponse<GlobalSkillResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.globalSkill',
        { name, on, ...(modified ? { modified } : {}), ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<GlobalSkillResult>
    } catch (err) {
      response = failure<GlobalSkillResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return
    // The folders may have changed even when part of it failed, so always show the real state.
    await this.fetchList()
    if (this.signal.aborted || this.disposed) return
    // Focus moved while the list reloaded: the question and the notice belong to the old target.
    if (this.listWorkspaceId !== workspaceId) {
      this.patchState({ pendingAction: null })
      this.drainQueuedRefresh()
      return
    }
    // An edited global copy: nothing was changed, the user decides what happens to it first.
    const ask = !on && !modified && response.error?.code === 'MIRROR_MODIFIED'
    // A same-name folder is in the way: the card says which and what to do, as after making a
    // category global.
    const failed = !response.ok && response.error && !onlyLinkConflicts(response)
    this.patchState({
      pendingAction: null,
      ...(ask
        ? { pendingModified: { scope: 'globalOff', name } }
        : failed && response.error
          ? { error: { ...response.error, skill: name } }
          // A healthy global skill leaves 全部; the notice keeps the card where it was clicked.
          : on ? { skillNotices: { ...this.state.skillNotices, [name]: GLOBAL_RESTORED_NOTICE() } } : {})
    })
    this.drainQueuedRefresh()
  }

  dismissSkillNotice(name: string): void {
    const notices = { ...this.state.skillNotices }
    delete notices[name]
    this.patchState({ skillNotices: notices })
  }

  private async resolveGlobalCopies(name: string, modified: ModifiedChoice): Promise<void> {
    this.patchState({ pendingAction: { kind: 'resolveModified', skill: name }, error: null })
    let response: SkillsResponse<GlobalResolveResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.resolveGlobal',
        { name, modified, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<GlobalResolveResult>
    } catch (err) {
      response = failure<GlobalResolveResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return
    // The folders may have changed even when part of it failed, so always show the real state.
    this.patchState({ pendingModified: null })
    await this.fetchList()
    if (this.signal.aborted || this.disposed) return
    this.patchState({
      pendingAction: null,
      ...(!response.ok && response.error ? { error: { ...response.error, skill: name } } : {})
    })
    this.drainQueuedRefresh()
  }

  async toggleSkillAgent(skillName: string, agent: AgentId): Promise<void> {
    if (isPanelBusy(this.state)) return
    const skill = this.state.list?.skills.find((s) => s.name === skillName)
    if (!skill || skill.global) return
    const choices = selectableAgents(this.state)
    const current = activeCardAgents(skill, choices)
    const group = sharedAgentGroup(agent, skill.links)
    // Switching on adds only agents the card offers; switching off takes hidden ones along.
    const together = current.includes(agent) ? group : group.filter((id) => id === agent || choices.includes(id))
    const { next, coupled } = computeNextAgents(current, agent, choices.includes('antigravity'), together)
    await this.setSkillAgents(skillName, next, coupled, agent)
  }

  async toggleAllSkillAgents(skillName: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    const skill = this.state.list?.skills.find((s) => s.name === skillName)
    if (!skill || skill.global) return
    const choices = selectableAgents(this.state)
    const current = activeCardAgents(skill, choices)
    const allOn = choices.every((id) => current.includes(id))
    await this.setSkillAgents(skillName, allOn ? [] : choices, false, 'all')
  }

  private async setSkillAgents(
    name: string,
    nextAgents: AgentId[],
    coupled: boolean,
    clickedAgent: AgentId | 'all',
    modified?: ModifiedChoice
  ): Promise<void> {
    if (isPanelBusy(this.state)) return
    const before = this.state.list?.skills.find((s) => s.name === name)
    // Shown as on/off at once, and moved to its new section; put back below if the change fails.
    this.patchState({
      pendingAction: { kind: 'skillAgent', skill: name, agent: clickedAgent },
      error: null,
      list: withSkillAgents(this.state.list, name, nextAgents, nextAgents.length > 0)
    })

    let response: SkillsResponse<ToggleResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.setAgents',
        { name, agents: nextAgents, ...(modified ? { modified } : {}), ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<ToggleResult>
    } catch (err) {
      response = failure<ToggleResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return
    if (!response.result && isUncertainFailure(response.error)) {
      await this.showRealState(response.error)
      return
    }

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
      nextState = {
        ...nextState,
        error: response.error,
        list: before
          ? withSkillAgents(nextState.list, name, before.agents, before.enabled)
          : nextState.list
      }
    }

    if (modified && response.result) {
      // The recycle bin count changed too, and only a fresh list knows it.
      this.setState(nextState)
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      this.patchState({ pendingAction: null, ...(nextState.error ? { error: nextState.error } : {}) })
      this.drainQueuedRefresh()
      return
    }
    this.setState({ ...nextState, pendingAction: null })
    if (response.result) this.rememberList(this.listWorkspaceId, nextState.list)
    this.drainQueuedRefresh()
  }

  async disableMissing(name: string, modified?: ModifiedChoice): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'disableMissing', skill: name },
      error: null
    })

    let response: SkillsResponse<ToggleResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.disable',
        { names: [name], ...(modified ? { modified } : {}), ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<ToggleResult>
    } catch (err) {
      response = failure<ToggleResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return
    if (!response.result && isUncertainFailure(response.error)) {
      await this.showRealState(response.error)
      return
    }

    let nextState = this.state
    if (response.result) {
      nextState = applyDisableMissingSuccess(nextState, name, response.result, response.error)
    } else if (response.error) {
      nextState = { ...nextState, error: response.error }
    }

    if (modified && response.result) {
      this.setState(nextState)
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      this.patchState({ pendingAction: null, ...(nextState.error ? { error: nextState.error } : {}) })
      this.drainQueuedRefresh()
      return
    }
    this.setState({ ...nextState, pendingAction: null })
    this.drainQueuedRefresh()
  }

  async runDoctor(fix: boolean, modified?: ModifiedChoice): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'doctor', fix },
      moreMenuOpen: false,
      error: null
    })

    let response: SkillsResponse<DoctorResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.doctor',
        { ...(fix ? { fix: true } : {}), ...(modified ? { modified } : {}), ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<DoctorResult>
    } catch (err) {
      response = failure<DoctorResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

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
    this.setState({
      ...openTagEditorState(this.state, name, skill.tags ?? [], this.state.skillSummaries[name] ?? ''),
      skillCategoryMenu: null
    })
  }

  updateTagInput(value: string): void {
    const hadError = Boolean(this.state.editingTags?.error)
    const next = updateTagInputState(this.state, value)
    this.setState(next, { inputOnly: !hadError })
  }

  updateSummaryInput(value: string): void {
    const hadError = Boolean(this.state.editingTags?.error)
    const next = updateSummaryInputState(this.state, value)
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

    const prevSummary = this.state.skillSummaries[name] ?? ''
    const nextSummary = (this.state.editingTags?.summary ?? '').replace(/\s+/g, ' ').trim()
    const summaryChanged = nextSummary !== prevSummary
    if (summaryChanged) {
      const nextSummaries = { ...this.state.skillSummaries }
      if (nextSummary) nextSummaries[name] = nextSummary
      else delete nextSummaries[name]
      this.patchState({ skillSummaries: nextSummaries })
      this.saveSkillSummaries(nextSummaries)
    }

    const currentTags = this.state.list?.skills.find((s) => s.name === name)?.tags ?? []
    const tagsSame =
      currentTags.length === tags.length && currentTags.every((t, i) => t === tags[i])
    if (summaryChanged && tagsSame) {
      this.patchState({ editingTags: null })
      return
    }

    await this.requestSetTags(name, tags)
  }

  private async requestSetTags(name: string, tags: string[]): Promise<void> {
    this.patchState({
      pendingAction: { kind: 'saveTags', skill: name },
      error: null
    })

    let response: SkillsResponse
    try {
      response = (await this.bridge.plugin.request(
        'skills.setTags',
        { name, tags, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse
    } catch (err) {
      response = failure(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    const conflictsOnly = !response.ok && onlyLinkConflicts(response)
    if (response.ok || conflictsOnly) {
      // An older server CLI reports ok:false when an unrelated skill has a global conflict, but
      // the tags are already written: treat it as saved, or the change looks like it did nothing.
      this.patchState({ editingTags: null })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
    } else if (isUncertainFailure(response.error)) {
      // Timed out or disconnected: the tags may or may not be saved, so show the server's state.
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      // fetchList clears `error`, so set it afterwards.
      if (response.error) this.patchState({ error: { ...response.error, skill: name } })
    } else if (response.error) {
      this.patchState({ error: { ...response.error, skill: name } })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  async startDelete(name: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'deletePreview', skill: name },
      editingTags: null,
      categoryMenu: null,
      renamingCategory: null,
      expandedSkills: [],
      pendingDelete: null,
      pendingModified: null,
      error: null
    })

    let response: SkillsResponse<RemoveResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.remove',
        { name, dryRun: true, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<RemoveResult>
    } catch (err) {
      response = failure<RemoveResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    // Edited copies block a plain delete; `preview.modified` makes the card ask what to do with them.
    if (response.result && (response.ok || response.result.modified?.length)) {
      this.patchState({ pendingDelete: { name, preview: response.result } })
    } else if (response.error?.code === 'SKILL_NOT_FOUND') {
      // Already gone (deleted in another window, or an earlier delete the panel missed): reload so
      // the stale card disappears, then say why. fetchList clears `error`, so set it afterwards.
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      this.patchState({ error: { ...response.error, skill: name } })
    } else if (response.error) {
      this.patchState({ error: { ...response.error, skill: name } })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  cancelDelete(): void {
    if (this.state.pendingDelete !== null) {
      this.patchState({ pendingDelete: null })
    }
  }

  async confirmDelete(name: string, modified?: ModifiedChoice): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'deleteConfirm', skill: name },
      error: null
    })

    let response: SkillsResponse<RemoveResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.remove',
        { name, ...(modified ? { modified } : {}), ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<RemoveResult>
    } catch (err) {
      response = failure<RemoveResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    // `trashedTo` is the fact: once set, the skill is in .trash/ whatever `ok` says (older server
    // CLIs answer ok:false when an unrelated skill has a global conflict). A missing skill or an
    // unknown outcome (timeout, disconnect) also reloads, so the list matches the server.
    const deleted = response.ok || Boolean(response.result?.trashedTo)
    const gone = response.error?.code === 'SKILL_NOT_FOUND'
    // With a choice about edited copies, some may already be settled even if the delete failed.
    if (deleted || gone || modified !== undefined || isUncertainFailure(response.error)) {
      this.patchState({
        pendingDelete: null,
        // "Installed X, turn it on below" is wrong once X is gone.
        ...((deleted || gone) && this.installNoticeSkills.includes(name) ? { installNotice: null } : {})
      })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      if (this.state.trash !== null) {
        const recovered = await this.fetchTrashList()
        if (recovered || this.signal.aborted || this.disposed) return
      }
      // Report what is left only after reloading, because fetchList clears `error`. Conflicts of
      // other skills are not this delete's problem; their cards already show them.
      if (!response.ok && response.error && !(deleted && onlyLinkConflicts(response))) {
        this.patchState({ error: { ...response.error, skill: name } })
      }
    } else if (!modified && response.result?.modified?.length) {
      // A copy was edited after the preview: ask now instead of only reporting "blocked".
      this.patchState({ pendingDelete: { name, preview: response.result } })
    } else {
      this.patchState({
        pendingDelete: null,
        ...(response.error ? { error: { ...response.error, skill: name } } : {})
      })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  localView(action: string, name: string, index: number): void {
    if (isPanelBusy(this.state)) return
    const { localPicked, localMain } = this.state
    if (action === 'local-open') this.patchState({ localOpen: true, install: null, trash: null, installNotice: null })
    if (action === 'local-close') this.patchState({ localOpen: false })
    if (action === 'local-dismiss') {
      this.localDismissedIn.add(this.state.target?.workspaceId ?? '')
      this.patchState({ localDismissed: true })
    }
    if (action === 'local-main') this.patchState({ localMain: { ...localMain, [name]: index } })
    if (action === 'local-pick') this.patchState({
      localPicked: localPicked.includes(name) ? localPicked.filter((n) => n !== name) : [...localPicked, name]
    })
  }

  async updateLocal(action: LocalAction, name?: string, undo = false): Promise<void> {
    if (isPanelBusy(this.state)) return
    const { localSkills, localPicked, localMain } = this.state
    const choices: LocalChoice[] = action === 'clear-global' && name ? [{ name, target: 'all' }] :
      localSkills.filter((r) => action === 'import-local' ? localPicked.includes(r.name) :
        name ? r.name === name : isPromptedLocalSkill(r)).map((r) => {
          const main = localMain[r.name]
          return { name: r.name, revision: r.revision, ...(typeof main === 'number' ? { main } : {}), undo }
        })
    if (!choices.length) return
    const skill = action === 'clear-global' ? name : undefined
    this.patchState({ pendingAction: { kind: 'local', skill }, error: null, installNotice: null })
    const imported: string[] = []
    let error = null
    // Keep each quoted command below the remote terminal line limit.
    while (choices.length) {
      let response: SkillsResponse<LocalResult>
      try {
        response = await this.bridge.plugin.request('skills.local',
          { action, choices: choices.splice(0, 6), ...this.workspaceGuard() },
          { signal: this.signal, timeoutMs: 180_000 }) as SkillsResponse<LocalResult>
      } catch (err) {
        response = failure<LocalResult>(err)
      }
      if (this.signal.aborted || this.disposed || await this.recoverFromWorkspaceChange(response)) return
      for (const r of response.result?.results ?? []) if (r.ok) imported.push(r.name)
      if (response.error) {
        error = skill ? { ...response.error, skill } : response.error
        if (!response.result) break
      }
    }
    await this.fetchList()
    if (this.signal.aborted || this.disposed) return
    const count = imported.length
    this.installNoticeSkills = imported
    const view: Partial<PanelState> = {}
    let installNotice = null
    if (action === 'import-local' && count) {
      const { list } = this.state
      const all = { ...this.state, selectedTag: null, filterText: '' }
      const visible = new Set(getVisibleSkills(all).map((skill) => skill.name))
      const importedSkills = list?.skills.filter((skill) => imported.includes(skill.name)) ?? []
      const hidden = importedSkills.filter((skill) => !visible.has(skill.name))
      const sharedCategory = hidden[0]?.tags?.find((tag) =>
        isCategoryGlobal(list, tag) && importedSkills.every((skill) => skill.tags?.includes(tag)))

      view.selectedTag = sharedCategory ?? null
      view.filterText = ''
      view.collapsedSections = { ...this.state.collapsedSections, global: false, enabled: false }
      if (sharedCategory) view.categoryCollapsedSections = { ...ALL_EXPANDED_SECTIONS }

      installNotice = L(
        `已导入 ${count} 个 skill，原位置已由插件管理`,
        `Imported ${count} skill${count === 1 ? '' : 's'}. Skill Loadout now manages the original locations.`
      )
      if (!sharedCategory && hidden.length) {
        const locations = hidden.map((skill) =>
          `${skill.name} → ${skill.tags?.find((tag) => isCategoryGlobal(list, tag)) ?? L('搜索', 'Search')}`).join(' · ')
        installNotice += L(`。在分类中查看：${locations}`, ` Find them under: ${locations}`)
      }
    }
    this.patchState({
      ...view,
      pendingAction: null, error: error ?? this.state.error,
      localOpen: this.state.localOpen && (!!error || (action === 'ignore-local' && !!name)),
      installNotice
    })
    this.drainQueuedRefresh()
  }

  private cancelInstallSearch(): void {
    if (this.searchDebounceCancel) {
      this.searchDebounceCancel()
      this.searchDebounceCancel = null
    }
    if (this.searchAbort) {
      this.searchAbort.abort()
      this.searchAbort = null
    }
    this.searchSeq += 1
  }

  openInstall(): void {
    if (this.state.install !== null) return
    this.cancelInstallSearch()
    this.patchState({
      localOpen: false,
      install: createEmptyInstallState(),
      installNotice: null,
      trash: null
    })
  }

  closeInstall(): void {
    const kind = this.state.pendingAction?.kind
    if (kind === 'installScan' || kind === 'install' || kind === 'installSearch') {
      return
    }
    this.cancelInstallSearch()
    if (this.state.install !== null) this.patchState({ install: null })
  }

  updateInstallUrl(value: string): void {
    const install = this.state.install
    if (!install) return
    this.cancelInstallSearch()

    if (hasSearchableQuery(value)) {
      // Search mode: drop any old GitHub scan/error/overwrite prompt and schedule a debounced search.
      const clearVisual =
        install.scan !== null ||
        install.error !== null ||
        install.searchError ||
        install.searchLoading ||
        install.quickConfirm !== null
      const nextInstall = {
        ...install,
        url: value,
        ...(clearVisual
          ? {
              scan: null,
              selected: [],
              error: null,
              searchError: false,
              searchLoading: false,
              quickConfirm: null
            }
          : {})
      }
      this.setState({ ...this.state, install: nextInstall }, { inputOnly: !clearVisual })
      const query = value.trim()
      const seq = this.searchSeq
      this.searchDebounceCancel = this.schedule(() => {
        this.searchDebounceCancel = null
        void this.runSkillsSearch(query, seq)
      }, SEARCH_DEBOUNCE_MS)
      return
    }

    // GitHub link mode or too-short input: drop any old scan, error, or search results.
    const reset =
      install.scan !== null ||
      install.error !== null ||
      install.searchQuery !== null ||
      install.searchResults !== null ||
      install.searchLoading ||
      install.searchError ||
      install.quickConfirm !== null
    this.setState(
      {
        ...this.state,
        install: {
          ...install,
          url: value,
          ...(reset
            ? {
                scan: null,
                selected: [],
                error: null,
                searchQuery: null,
                searchResults: null,
                searchLoading: false,
                searchError: false,
                quickConfirm: null
              }
            : {})
        }
      },
      { inputOnly: !reset }
    )
  }

  private async runSkillsSearch(query: string, seq: number): Promise<void> {
    if (this.disposed || this.signal.aborted || seq !== this.searchSeq) return
    const install = this.state.install
    if (!install || install.url.trim() !== query || !hasSearchableQuery(query)) return

    const searchAbort = new AbortController()
    this.searchAbort = searchAbort
    this.patchState({
      install: {
        ...install,
        scan: null,
        selected: [],
        error: null,
        searchLoading: true,
        searchError: false,
        quickConfirm: null
      }
    })

    let response: SkillsResponse<SkillSearchResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.search',
        { query },
        { signal: searchAbort.signal, timeoutMs: 15_000 }
      )) as SkillsResponse<SkillSearchResult>
    } catch (err) {
      response = failure<SkillSearchResult>(err)
    } finally {
      if (this.searchAbort === searchAbort) this.searchAbort = null
    }

    // Ignore stale replies from older queries, closed boxes, or disposed controllers.
    if (this.disposed || this.signal.aborted || seq !== this.searchSeq) return
    const current = this.state.install
    if (!current) return

    if (response.ok && response.result) {
      this.patchState({
        install: {
          ...current,
          searchQuery: response.result.query,
          searchResults: response.result.results,
          searchLoading: false,
          searchError: false
        }
      })
    } else {
      this.patchState({
        install: {
          ...current,
          searchQuery: query,
          searchResults: null,
          searchLoading: false,
          searchError: true
        }
      })
    }
  }

  toggleInstallPick(name: string): void {
    if (isPanelBusy(this.state)) return
    this.setState(toggleInstallSelection(this.state, name))
  }

  dismissInstallNotice(): void {
    if (this.state.installNotice !== null) this.patchState({ installNotice: null })
  }

  async scanInstall(): Promise<void> {
    const install = this.state.install
    if (!install || isPanelBusy(this.state)) return
    const url = install.url.trim()
    if (!url) return

    // Non-GitHub text runs an immediate skills.sh search instead of scanning as a repo URL.
    if (!isGithubLinkInput(url)) {
      if (hasSearchableQuery(url)) {
        this.cancelInstallSearch()
        await this.runSkillsSearch(url, this.searchSeq)
      }
      return
    }

    this.cancelInstallSearch()
    this.patchState({
      pendingAction: { kind: 'installScan' },
      install: {
        ...install,
        scan: null,
        selected: [],
        error: null,
        searchQuery: null,
        searchResults: null,
        searchLoading: false,
        searchError: false,
        quickConfirm: null
      }
    })

    let response: SkillsResponse<InstallScanResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.installScan',
        { url, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 180_000 }
      )) as SkillsResponse<InstallScanResult>
    } catch (err) {
      response = failure<InstallScanResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

    const current = this.state.install
    if (current) {
      const scan = response.ok && response.result ? response.result : null
      this.patchState({
        install: {
          ...current,
          scan,
          selected: scan ? defaultInstallSelection(scan) : [],
          error: scan ? null : (response.error ?? { code: 'request_failed', message: 'No reply.' })
        }
      })
    }
    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  /**
   * Clicking "+" on a skills.sh result scans its GitHub repo, finds the matching skill, and either
   * installs it straight away or asks for overwrite confirmation when the library already has it.
   */
  async installFromSearch(entry: SkillSearchEntry): Promise<void> {
    const install = this.state.install
    if (!install || isPanelBusy(this.state) || !isGithubRepoSource(entry.source)) return
    this.cancelInstallSearch()
    const key = searchEntryKey(entry)
    this.patchState({
      pendingAction: { kind: 'installSearch', key },
      install: { ...install, error: null, quickConfirm: null, searchLoading: false }
    })

    let scanRes: SkillsResponse<InstallScanResult>
    try {
      scanRes = (await this.bridge.plugin.request(
        'skills.installScan',
        { url: `https://github.com/${entry.source}`, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 180_000 }
      )) as SkillsResponse<InstallScanResult>
    } catch (err) {
      scanRes = failure<InstallScanResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(scanRes)) return

    const current = this.state.install
    if (!current) {
      this.patchState({ pendingAction: null })
      this.drainQueuedRefresh()
      return
    }

    if (!scanRes.ok || !scanRes.result) {
      this.patchState({
        pendingAction: null,
        install: {
          ...current,
          error: scanRes.error ?? { code: 'request_failed', message: 'No reply.' }
        }
      })
      this.drainQueuedRefresh()
      return
    }

    const scan = scanRes.result
    const candidate =
      scan.candidates.find((c) => c.name === entry.skillId) ??
      scan.candidates.find((c) => c.name === entry.name) ??
      null

    if (!candidate || !scan.token) {
      this.patchState({
        pendingAction: null,
        install: {
          ...current,
          error: {
            code: 'SEARCH_SKILL_NOT_FOUND',
            message: formatSearchSkillNotFound(entry.skillId || entry.name, entry.source, scan.truncated === true)
          }
        }
      })
      this.drainQueuedRefresh()
      return
    }

    if (candidate.problem !== null) {
      this.patchState({
        pendingAction: null,
        install: {
          ...current,
          error: {
            code: 'SEARCH_CANDIDATE_PROBLEM',
            message: formatSearchCandidateProblem(candidate.name, candidate.problem)
          }
        }
      })
      this.drainQueuedRefresh()
      return
    }

    if (candidate.exists) {
      // Ask before replacing an existing library copy, keeping the scan token for the confirm click.
      this.patchState({
        pendingAction: null,
        install: {
          ...current,
          quickConfirm: {
            key,
            token: scan.token,
            name: candidate.name,
            source: entry.source
          }
        }
      })
      this.drainQueuedRefresh()
      return
    }

    await this.finishSingleSearchInstall(scan.token, candidate.name, false)
  }

  async confirmSearchInstall(): Promise<void> {
    const install = this.state.install
    const confirm = install?.quickConfirm
    if (!install || !confirm || isPanelBusy(this.state)) return
    this.patchState({
      pendingAction: { kind: 'installSearch', key: confirm.key },
      install: { ...install, error: null }
    })
    await this.finishSingleSearchInstall(confirm.token, confirm.name, true)
  }

  cancelSearchInstallConfirm(): void {
    const install = this.state.install
    if (!install?.quickConfirm || isPanelBusy(this.state)) return
    this.patchState({ install: { ...install, quickConfirm: null } })
  }

  private async finishSingleSearchInstall(
    token: string,
    name: string,
    replace: boolean
  ): Promise<void> {
    let response: SkillsResponse<InstallResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.install',
        { token, names: [name], replace, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 180_000 }
      )) as SkillsResponse<InstallResult>
    } catch (err) {
      response = failure<InstallResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return

    const installed = response.result?.installed.map((i) => i.name) ?? []
    if (installed.length > 0) {
      this.installNoticeSkills = installed
      this.patchState({
        install: null,
        installNotice: formatInstallDone(installed),
        ...(response.error ? { error: response.error } : {})
      })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
    } else if (this.state.install) {
      this.patchState({
        install: {
          ...this.state.install,
          quickConfirm: null,
          error: response.error ?? { code: 'request_failed', message: 'Nothing was installed.' }
        }
      })
    }
    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  async installSelected(): Promise<void> {
    const install = this.state.install
    const token = install?.scan?.token
    if (!install || !token || install.selected.length === 0 || isPanelBusy(this.state)) return
    const names = [...install.selected]
    const replace = getInstallOverwrites(install).length > 0
    this.patchState({ pendingAction: { kind: 'install' }, install: { ...install, error: null } })

    let response: SkillsResponse<InstallResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.install',
        { token, names, replace, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 180_000 }
      )) as SkillsResponse<InstallResult>
    } catch (err) {
      response = failure<InstallResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    // v1.0.0 review B#1: library-level changes (tags, categories, remove, install, doctor) carry
    // the workspace id too, so a focus change between the click and the run (possibly to a
    // workspace on another host, with another library) changes nothing and reloads the panel.
    if (await this.recoverFromWorkspaceChange(response)) return

    const installed = response.result?.installed.map((i) => i.name) ?? []
    if (installed.length > 0) {
      this.installNoticeSkills = installed
      // The download is used up: close the box even if some failed, and say why below.
      this.patchState({
        install: null,
        installNotice: formatInstallDone(installed),
        ...(response.error ? { error: response.error } : {})
      })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
    } else if (this.state.install) {
      this.patchState({
        // The server drops the download after any install attempt: check the link again.
        install: {
          ...this.state.install,
          scan: null,
          selected: [],
          error: response.error ?? { code: 'request_failed', message: 'Nothing was installed.' }
        }
      })
    }
    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  private updateCachedTrashCountForLibrary(library: string, trashCount: number): void {
    let changed = false
    for (const [id, cached] of this.listCache.entries()) {
      if (cached.library === library && cached.trashCount !== trashCount) {
        this.listCache.set(id, { ...cached, trashCount })
        changed = true
      }
    }
    if (changed) {
      const entries = [...this.listCache.entries()]
      void this.bridge.storage?.set(LIST_CACHE_STORAGE_KEY, { entries }).catch(() => undefined)
    }
  }

  private async fetchTrashList(): Promise<boolean> {
    let response: SkillsResponse<TrashListResult>
    try {
      response = (await this.bridge.plugin.request('skills.trashList', this.workspaceGuard(), {
        signal: this.signal,
        timeoutMs: 60_000
      })) as SkillsResponse<TrashListResult>
    } catch (err) {
      response = failure<TrashListResult>(err)
    }
    if (this.signal.aborted || this.disposed) return false
    if (await this.recoverFromWorkspaceChange(response)) return true

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }
    const current = this.state.trash
    if (!current) return false

    if (response.ok && response.result) {
      const items = response.result.items ?? []
      const nextList = this.state.list
        ? { ...this.state.list, trashCount: items.length }
        : this.state.list
      if (nextList) {
        this.rememberList(this.listWorkspaceId, nextList)
        this.updateCachedTrashCountForLibrary(nextList.library, items.length)
      }
      this.patchState({
        list: nextList,
        trash: { items, error: null, confirm: null }
      })
    } else {
      this.patchState({
        trash: {
          ...current,
          error: response.error ?? { code: 'request_failed', message: L('无法读取回收站列表。', 'Could not read the recycle bin.') },
          confirm: null
        }
      })
    }
    return false
  }

  async openTrash(): Promise<void> {
    if (isPanelBusy(this.state)) return
    this.patchState({
      localOpen: false,
      install: null,
      pendingDelete: null,
      categoryMenu: null,
      moreMenuOpen: false,
      trashNotice: null,
      trash: { items: this.state.trash?.items ?? null, error: null, confirm: null },
      pendingAction: { kind: 'trashList' }
    })
    const recovered = await this.fetchTrashList()
    if (recovered || this.signal.aborted || this.disposed) return
    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  closeTrash(): void {
    const kind = this.state.pendingAction?.kind
    if (kind === 'trashList' || kind === 'trashRestore' || kind === 'trashDelete' || kind === 'trashEmpty') {
      return
    }
    if (this.state.trash !== null) this.patchState({ trash: null })
  }

  cancelTrashConfirm(): void {
    if (this.state.trash?.confirm) {
      this.patchState({ trash: { ...this.state.trash, confirm: null } })
    }
  }

  dismissTrashNotice(): void {
    if (this.state.trashNotice !== null) this.patchState({ trashNotice: null })
  }

  async requestTrashRestore(id: string): Promise<void> {
    if (isPanelBusy(this.state)) return
    const item = this.state.trash?.items?.find((i) => i.id === id)
    if (!item || !this.state.trash) return
    if (item.existsInLibrary) {
      this.patchState({
        trash: { ...this.state.trash, error: null, confirm: { kind: 'restoreReplace', id: item.id, name: item.name } }
      })
      return
    }
    await this.restoreFromTrash(id, false)
  }

  async restoreFromTrash(id: string, replace: boolean): Promise<void> {
    if (isPanelBusy(this.state) || !this.state.trash) return
    const item = this.state.trash.items?.find((i) => i.id === id)
    this.patchState({
      pendingAction: { kind: 'trashRestore', id },
      trash: { ...this.state.trash, error: null, confirm: null },
      trashNotice: null
    })

    let response: SkillsResponse<TrashRestoreResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.trashRestore',
        { id, ...(replace ? { replace: true } : {}), ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<TrashRestoreResult>
    } catch (err) {
      response = failure<TrashRestoreResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }

    if (response.ok && response.result) {
      const restoredName = response.result.name ?? id
      this.patchState({
        trashNotice: formatTrashRestoredNotice(restoredName, response.result.replaced)
      })
      await this.fetchList()
      if (this.signal.aborted || this.disposed) return
      const recovered = await this.fetchTrashList()
      if (recovered || this.signal.aborted || this.disposed) return
    } else if (!replace && response.error?.code === 'SKILL_EXISTS' && this.state.trash) {
      // Cached existsInLibrary was stale (another skill of the same name was created meanwhile):
      // switch straight into the overwrite confirmation prompt.
      const conflictName = response.result?.name ?? item?.name ?? id
      const nextItems = this.state.trash.items
        ? this.state.trash.items.map((entry) =>
            entry.id === id ? { ...entry, existsInLibrary: true } : entry
          )
        : this.state.trash.items
      this.patchState({
        trash: {
          items: nextItems,
          error: null,
          confirm: { kind: 'restoreReplace', id, name: conflictName }
        }
      })
    } else if (this.state.trash) {
      this.patchState({
        trash: {
          ...this.state.trash,
          error: response.error ?? { code: 'request_failed', message: L('还原失败。', 'Restore failed.') },
          confirm: null
        }
      })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  requestTrashDelete(id: string): void {
    if (isPanelBusy(this.state) || !this.state.trash) return
    const item = this.state.trash.items?.find((i) => i.id === id)
    if (!item) return
    this.patchState({
      trash: { ...this.state.trash, error: null, confirm: { kind: 'delete', id: item.id, name: item.name } }
    })
  }

  async confirmTrashDelete(id: string): Promise<void> {
    if (isPanelBusy(this.state) || !this.state.trash) return
    const item = this.state.trash.items?.find((i) => i.id === id)
    this.patchState({
      pendingAction: { kind: 'trashDelete', id },
      trash: { ...this.state.trash, error: null, confirm: null },
      trashNotice: null
    })

    let response: SkillsResponse<TrashDeleteResult>
    try {
      response = (await this.bridge.plugin.request(
        'skills.trashDelete',
        { id, ...this.workspaceGuard() },
        { signal: this.signal, timeoutMs: 60_000 }
      )) as SkillsResponse<TrashDeleteResult>
    } catch (err) {
      response = failure<TrashDeleteResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }

    if (response.ok) {
      const deletedName = response.result?.name ?? item?.name ?? id
      this.patchState({ trashNotice: formatTrashDeletedNotice(deletedName) })
      const recovered = await this.fetchTrashList()
      if (recovered || this.signal.aborted || this.disposed) return
    } else if (this.state.trash) {
      this.patchState({
        trash: {
          ...this.state.trash,
          error: response.error ?? { code: 'request_failed', message: L('永久删除失败。', 'Delete failed.') },
          confirm: null
        }
      })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  requestTrashEmpty(): void {
    if (isPanelBusy(this.state) || !this.state.trash) return
    if (!this.state.trash.items || this.state.trash.items.length === 0) return
    this.patchState({
      trash: { ...this.state.trash, error: null, confirm: { kind: 'empty' } }
    })
  }

  async confirmTrashEmpty(): Promise<void> {
    if (isPanelBusy(this.state) || !this.state.trash) return
    this.patchState({
      pendingAction: { kind: 'trashEmpty' },
      trash: { ...this.state.trash, error: null, confirm: null },
      trashNotice: null
    })

    let response: SkillsResponse<TrashEmptyResult>
    try {
      response = (await this.bridge.plugin.request('skills.trashEmpty', this.workspaceGuard(), {
        signal: this.signal,
        timeoutMs: 60_000
      })) as SkillsResponse<TrashEmptyResult>
    } catch (err) {
      response = failure<TrashEmptyResult>(err)
    }
    if (this.signal.aborted || this.disposed) return
    if (await this.recoverFromWorkspaceChange(response)) return

    if (response.target !== undefined) {
      this.patchState({ target: response.target })
    }

    if (response.ok && response.result) {
      this.patchState({ trashNotice: formatTrashEmptiedNotice(response.result.deletedCount) })
      const recovered = await this.fetchTrashList()
      if (recovered || this.signal.aborted || this.disposed) return
    } else if (this.state.trash) {
      this.patchState({
        trash: {
          ...this.state.trash,
          error: response.error ?? { code: 'request_failed', message: L('清空回收站失败。', 'Emptying the recycle bin failed.') },
          confirm: null
        }
      })
    }

    this.patchState({ pendingAction: null })
    this.drainQueuedRefresh()
  }

  private async initUpdateCheck(): Promise<void> {
    // A catalog install is updated by Orca itself: skip the git check entirely.
    const info = await this.loadPluginInfo()
    if (this.signal.aborted || this.disposed) return
    if (info && !info.selfUpdate) return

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

  /**
   * Asks the worker how this copy was installed. An older worker without `plugin.info` (or any
   * odd answer) leaves `pluginInfo` null, which keeps the git self-update as before.
   */
  private async loadPluginInfo(): Promise<PluginInfo | null> {
    try {
      const res = (await this.bridge.plugin.request('plugin.info', undefined, {
        signal: this.signal,
        timeoutMs: 10_000
      })) as Partial<PluginInfo> | null
      if (!res || typeof res.selfUpdate !== 'boolean') return null
      const info: PluginInfo = {
        selfUpdate: res.selfUpdate,
        version: typeof res.version === 'string' ? res.version : null
      }
      if (!this.signal.aborted && !this.disposed) this.patchState({ pluginInfo: info })
      return info
    } catch {
      return null
    }
  }

  async checkPluginUpdate(options?: { silent?: boolean }): Promise<void> {
    if (this.state.updateChecking || this.state.updateBusy) return
    if (this.state.pluginInfo?.selfUpdate === false) return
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
    if (this.state.pluginInfo?.selfUpdate === false) return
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
