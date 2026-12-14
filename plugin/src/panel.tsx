import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  on,
  plugin,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  update,
  type HostError,
  type PanelContext
} from 'orca'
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
  type SkillError,
  type SkillsResponse,
  type TargetInfo,
  type ToggleResult,
  type UpdateCommit,
  type UpdateResult
} from './protocol'
import {
  collectTagCounts,
  computeNextAgents,
  COUPLED_CODEX_ANTIGRAVITY_HINT,
  DEFAULT_AGENTS,
  formatDoctorIssue,
  formatGlobalEnableConfirm,
  formatRemoveConfirm,
  formatSkillError,
  formatTargetLine,
  formatToggleConflict,
  GLOBAL_DISABLE_CONFIRM,
  GLOBAL_INSTALLED_TEXT,
  GLOBAL_SWITCH_LABEL,
  parseTagInput,
  summarizeGlobalLinks,
  summarizeMissingEntry,
  summarizeSkillStatus,
  tagTone,
  truncateDescription
} from './ui/messages'

const busyAtom = atom<boolean>(false)
const previewBusyAtom = atom<boolean>('previewBusy', false, { persist: 'plugin' })
const pendingSkillAtom = atom<string | null>(null)
const targetAtom = atom<TargetInfo | null>(null)
const listAtom = atom<ListResult | null>(null)
const errorAtom = atom<SkillError | null>(null)
const doctorAtom = atom<DoctorResult | null>(null)
const skillNoticesAtom = atom<Record<string, string>>({})
const selectedTagAtom = atom<string | null>(null)
const previewSelectedTagAtom = atom<string | null>('previewSelectedTag', null, { persist: 'plugin' })
const pendingGlobalConfirmAtom = atom<{ category: string; targetGlobal: boolean } | null>(null)
const previewGlobalConfirmAtom = atom<{ category: string; targetGlobal: boolean } | null>(
  'previewGlobalConfirm',
  null,
  { persist: 'plugin' }
)
const coupledHintAtom = atom<{ shown: boolean; skill: string | null }>({ shown: false, skill: null })
const editingTagsAtom = atom<{ name: string; input: string; error: string | null } | null>(null)
const pendingDeleteAtom = atom<{ name: string; preview: RemoveResult } | null>(null)
const previewPendingDeleteAtom = atom<{ name: string; preview: RemoveResult } | null>(
  'previewPendingDelete',
  null,
  { persist: 'plugin' }
)

const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const updateCheckAtom = atom<{ checkedAt: number; result: CheckUpdateResult } | null>(
  'skill-sync.updateCheck',
  null,
  { persist: 'storage' }
)
const updateBusyAtom = atom<boolean>(false)
type PluginUpdateUiState =
  | { kind: 'idle' }
  | { kind: 'upToDate'; head: string }
  | { kind: 'updated'; from: string; to: string; commits: UpdateCommit[] }
  | { kind: 'reloading' }
  | { kind: 'error'; error: SkillError }
const updateStateAtom = atom<PluginUpdateUiState>({ kind: 'idle' })

let panelSignal: AbortSignal | undefined
let knownWorkspaceId: string | null | undefined
let queuedRefresh = false

function failure<T extends OrcaSkillResult>(err: unknown): SkillsResponse<T> {
  const code = (err as Partial<HostError>)?.code
  return {
    ok: false,
    target: null,
    error: {
      code: typeof code === 'string' ? code : 'request_failed',
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

async function fetchList(signal?: AbortSignal): Promise<void> {
  let response: SkillsResponse<ListResult>
  try {
    response = await plugin.request('skills.list', undefined, { signal, timeoutMs: 60_000 })
  } catch (err) {
    response = failure<ListResult>(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) {
    set(targetAtom, response.target)
  }
  if (knownWorkspaceId === undefined) {
    knownWorkspaceId = response.target?.workspaceId ?? null
  }

  if (response.result) {
    set(listAtom, response.result)
    set(errorAtom, response.ok ? null : (response.error ?? null))
  } else {
    set(listAtom, null)
    set(errorAtom, response.error ?? null)
  }
}

async function refreshList(): Promise<void> {
  if (read(busyAtom)) {
    queuedRefresh = true
    return
  }
  const signal = panelSignal
  set(busyAtom, true)
  set(errorAtom, null)
  set(doctorAtom, null)
  set(skillNoticesAtom, {})
  set(pendingGlobalConfirmAtom, null)
  update(coupledHintAtom, (prev) => (prev.skill ? { ...prev, skill: null } : prev))
  try {
    await fetchList(signal)
  } finally {
    if (!signal?.aborted) {
      set(busyAtom, false)
      if (queuedRefresh) {
        queuedRefresh = false
        void refreshList()
      }
    }
  }
}

function selectTag(tag: string | null): void {
  set(selectedTagAtom, tag)
  set(pendingGlobalConfirmAtom, null)
}

async function setSkillAgents(
  name: string,
  nextAgents: AgentId[],
  coupled: boolean
): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(pendingSkillAtom, name)
  set(errorAtom, null)

  let response: SkillsResponse<ToggleResult>
  try {
    response = await plugin.request(
      'skills.setAgents',
      { name, agents: nextAgents },
      { signal, timeoutMs: 60_000 }
    )
  } catch (err) {
    response = failure<ToggleResult>(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) {
    set(targetAtom, response.target)
  }

  const currentList = read(listAtom)
  if (response.result && currentList) {
    const updated = response.result.results.find((r) => r.name === name)
    if (updated) {
      const updatedAgents = updated.agents ?? (updated.enabled ? nextAgents : [])
      set(listAtom, {
        ...currentList,
        record: response.result.record,
        skills: currentList.skills.map((s) =>
          s.name === name
            ? { ...s, enabled: updated.enabled, agents: updatedAgents, links: updated.links }
            : s
        )
      })
      const conflictNote = formatToggleConflict(updated, currentList.targets, response.result.errors)
      update(skillNoticesAtom, (prev) => {
        const next = { ...prev }
        if (conflictNote) next[name] = conflictNote
        else delete next[name]
        return next
      })
    }
    update(coupledHintAtom, (prev) => {
      if (coupled && !prev.shown) {
        return { shown: true, skill: name }
      }
      return prev.skill ? { ...prev, skill: null } : prev
    })
    if (response.error && response.error.code !== 'LINK_CONFLICT') {
      set(errorAtom, response.error)
    }
  } else if (response.error) {
    set(errorAtom, response.error)
  }

  set(pendingSkillAtom, null)
  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

async function confirmGlobalCategory(category: string, targetGlobal: boolean): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(errorAtom, null)

  let response: SkillsResponse<GlobalResult>
  try {
    response = await plugin.request(
      'skills.setGlobalCategory',
      { category, global: targetGlobal },
      { signal, timeoutMs: 60_000 }
    )
  } catch (err) {
    response = failure<GlobalResult>(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) {
    set(targetAtom, response.target)
  }

  set(pendingGlobalConfirmAtom, null)
  if (response.ok) {
    await fetchList(signal)
    if (signal?.aborted) return
  } else if (response.result) {
    await fetchList(signal)
    if (signal?.aborted) return
    if (response.error && response.error.code !== 'LINK_CONFLICT') {
      set(errorAtom, response.error)
    }
  } else if (response.error) {
    set(errorAtom, response.error)
  }

  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

async function disableMissing(name: string): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(pendingSkillAtom, name)
  set(errorAtom, null)

  let response: SkillsResponse<Awaited<ReturnType<typeof plugin.request<'skills.disable'>>>>
  try {
    response = await plugin.request('skills.disable', { names: [name] }, { signal, timeoutMs: 60_000 })
  } catch (err) {
    response = failure(err)
  }
  if (signal?.aborted) return

  const currentList = read(listAtom)
  if (response.result && currentList) {
    const updated = response.result.results.find((r) => r.name === name)
    set(listAtom, {
      ...currentList,
      record: response.result.record,
      missingFromLibrary: currentList.missingFromLibrary
        .filter((entry) => !(entry.name === name && updated && !updated.enabled))
        .map((entry) =>
          entry.name === name && updated ? { ...entry, links: updated.links } : entry
        )
    })
    if (response.error && response.error.code !== 'LINK_CONFLICT') {
      set(errorAtom, response.error)
    }
  } else if (response.error) {
    set(errorAtom, response.error)
  }

  set(pendingSkillAtom, null)
  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

async function runDoctor(fix: boolean): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(errorAtom, null)

  let response: SkillsResponse<DoctorResult>
  try {
    response = await plugin.request(
      'skills.doctor',
      fix ? { fix: true } : undefined,
      { signal, timeoutMs: 60_000 }
    )
  } catch (err) {
    response = failure<DoctorResult>(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) {
    set(targetAtom, response.target)
  }
  if (response.result) {
    set(doctorAtom, response.result)
    if (fix && response.result.fixed.length > 0) {
      await fetchList(signal)
      if (signal?.aborted) return
    }
  } else if (response.error) {
    set(errorAtom, response.error)
  }

  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

function openTagEditor(name: string, tags: readonly string[]): void {
  if (read(busyAtom)) return
  set(pendingDeleteAtom, null)
  set(editingTagsAtom, { name, input: tags.join(', '), error: null })
}

function updateTagInput(value: string): void {
  update(editingTagsAtom, (prev) => (prev ? { ...prev, input: value, error: null } : null))
}

function cancelTagEditor(): void {
  set(editingTagsAtom, null)
}

async function saveTags(name: string): Promise<void> {
  if (read(busyAtom)) return
  const current = read(editingTagsAtom)
  if (!current || current.name !== name) return

  const parsed = parseTagInput(current.input)
  if (parsed.error) {
    set(editingTagsAtom, { ...current, error: parsed.error })
    return
  }

  const signal = panelSignal
  set(busyAtom, true)
  set(pendingSkillAtom, name)
  set(errorAtom, null)

  let response: SkillsResponse<Awaited<ReturnType<typeof plugin.request<'skills.setTags'>>>>
  try {
    response = await plugin.request(
      'skills.setTags',
      { name, tags: parsed.tags },
      { signal, timeoutMs: 60_000 }
    )
  } catch (err) {
    response = failure(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) set(targetAtom, response.target)
  if (response.ok) {
    set(editingTagsAtom, null)
    await fetchList(signal)
    if (signal?.aborted) return
  } else if (response.error) {
    set(errorAtom, response.error)
  }

  set(pendingSkillAtom, null)
  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

async function startDelete(name: string): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(pendingSkillAtom, name)
  set(editingTagsAtom, null)
  set(pendingDeleteAtom, null)
  set(errorAtom, null)

  let response: SkillsResponse<RemoveResult>
  try {
    response = await plugin.request(
      'skills.remove',
      { name, dryRun: true },
      { signal, timeoutMs: 60_000 }
    )
  } catch (err) {
    response = failure<RemoveResult>(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) set(targetAtom, response.target)
  if (response.ok && response.result) {
    set(pendingDeleteAtom, { name, preview: response.result })
  } else if (response.error) {
    set(errorAtom, response.error)
  }

  set(pendingSkillAtom, null)
  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

function cancelDelete(): void {
  set(pendingDeleteAtom, null)
}

async function confirmDelete(name: string): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(pendingSkillAtom, name)
  set(errorAtom, null)

  let response: SkillsResponse<RemoveResult>
  try {
    response = await plugin.request('skills.remove', { name }, { signal, timeoutMs: 60_000 })
  } catch (err) {
    response = failure<RemoveResult>(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) set(targetAtom, response.target)
  if (response.ok) {
    set(pendingDeleteAtom, null)
    await fetchList(signal)
    if (signal?.aborted) return
  } else {
    set(pendingDeleteAtom, null)
    if (response.error) set(errorAtom, response.error)
  }

  set(pendingSkillAtom, null)
  set(busyAtom, false)
  if (queuedRefresh) {
    queuedRefresh = false
    void refreshList()
  }
}

async function checkPluginUpdate(): Promise<void> {
  const signal = panelSignal
  try {
    const response = await plugin.request('plugin.checkUpdate', undefined, {
      signal,
      timeoutMs: 65_000
    })
    if (signal?.aborted) return
    if (response.ok && response.result) {
      set(updateCheckAtom, { checkedAt: Date.now(), result: response.result })
    }
  } catch {
    // Background check on open stays silent if unavailable.
  }
}

async function updatePlugin(): Promise<void> {
  if (read(updateBusyAtom)) return
  const signal = panelSignal
  set(updateBusyAtom, true)
  set(updateStateAtom, { kind: 'idle' })

  let response: PluginActionResponse<UpdateResult>
  try {
    response = await plugin.request('plugin.update', undefined, { signal, timeoutMs: 65_000 })
  } catch (err) {
    if (signal?.aborted) return
    const code = (err as Partial<HostError>)?.code
    if (code === 'unavailable' || code === 'timeout') {
      set(updateStateAtom, { kind: 'reloading' })
      set(updateBusyAtom, false)
      return
    }
    set(updateStateAtom, {
      kind: 'error',
      error: {
        code: typeof code === 'string' ? code : 'request_failed',
        message: err instanceof Error ? err.message : String(err)
      }
    })
    set(updateBusyAtom, false)
    return
  }
  if (signal?.aborted) return

  if (response.ok && response.result) {
    const res = response.result
    const prev = read(updateCheckAtom)
    if (res.updated) {
      set(updateStateAtom, {
        kind: 'updated',
        from: res.from,
        to: res.to,
        commits: res.commits
      })
      if (prev) {
        set(updateCheckAtom, {
          checkedAt: Date.now(),
          result: { ...prev.result, head: res.to, behind: 0 }
        })
      }
    } else {
      set(updateStateAtom, { kind: 'upToDate', head: res.head })
      if (prev) {
        set(updateCheckAtom, {
          checkedAt: Date.now(),
          result: { ...prev.result, head: res.head, behind: 0 }
        })
      }
    }
  } else if (response.error) {
    set(updateStateAtom, { kind: 'error', error: response.error })
  }

  set(updateBusyAtom, false)
}

export function setup(ctx: PanelContext): () => void {
  panelSignal = ctx.signal
  knownWorkspaceId = undefined
  queuedRefresh = false

  const sub = on('workspace.changed', (payload) => {
    const nextId = payload.context?.workspaceId ?? null
    if (knownWorkspaceId === undefined) {
      knownWorkspaceId = nextId
      return
    }
    if (nextId !== knownWorkspaceId) {
      knownWorkspaceId = nextId
      void refreshList()
    }
  })
  ctx.subscriptions.push(sub)

  void refreshList()

  const cachedUpdate = read(updateCheckAtom)
  if (!cachedUpdate || Date.now() - cachedUpdate.checkedAt >= UPDATE_CHECK_INTERVAL_MS) {
    void checkPluginUpdate()
  }

  return () => {
    panelSignal = undefined
    knownWorkspaceId = undefined
    queuedRefresh = false
  }
}

function ErrorBanner({ error }: { error: SkillError }) {
  const formatted = formatSkillError(error)
  return (
    <Callout tone="danger" title={formatted.title}>
      <Stack gap="xs">
        <Text size="sm">{formatted.message}</Text>
        {formatted.showDetails && formatted.detailsText ? (
          <Collapsible title="详细信息">
            <CodeView code={formatted.detailsText} wrap maxHeight="sm" />
          </Collapsible>
        ) : null}
      </Stack>
    </Callout>
  )
}

function DoctorBanner({
  doctor,
  targets,
  isBusy
}: {
  doctor: DoctorResult
  targets: ListResult['targets']
  isBusy: boolean
}) {
  const hasFixable = doctor.issues.some((i) => i.fixable)
  if (doctor.healthy && doctor.issues.length === 0) {
    return (
      <Callout tone="success" title="体检通过">
        <Text size="sm">
          {doctor.fixed.length > 0
            ? `已自动修复 ${doctor.fixed.length} 项问题，当前工作区状态正常。`
            : '当前工作区的 Skill 链接状态正常，没有发现问题。'}
        </Text>
      </Callout>
    )
  }

  return (
    <Callout tone="warning" title={`体检发现 ${doctor.issues.length} 个问题`}>
      <Stack gap="xs">
        {doctor.fixed.length > 0 ? (
          <Text size="xs" tone="success">
            本次已修复 {doctor.fixed.length} 项问题，以下问题仍需留意：
          </Text>
        ) : null}
        {doctor.issues.map((issue, idx) => (
          <Text key={`${issue.type}-${issue.name}-${issue.target ?? idx}`} size="xs">
            • {formatDoctorIssue(issue, targets)}
          </Text>
        ))}
        {hasFixable ? (
          <Row gap="xs">
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              disabled={isBusy}
              onPress={() => void runDoctor(true)}
            >
              修复
            </Button>
          </Row>
        ) : null}
      </Stack>
    </Callout>
  )
}

export default function Panel() {
  const isBusy = read(busyAtom) || read(previewBusyAtom)
  const pendingSkill = read(pendingSkillAtom)
  const target = read(targetAtom)
  const list = read(listAtom)
  const error = read(errorAtom)
  const doctor = read(doctorAtom)
  const notices = read(skillNoticesAtom)
  const selectedTag = read(selectedTagAtom) ?? read(previewSelectedTagAtom)
  const pendingGlobalConfirm = read(pendingGlobalConfirmAtom) ?? read(previewGlobalConfirmAtom)
  const coupledHint = read(coupledHintAtom)
  const editingTags = read(editingTagsAtom)
  const pendingDelete = read(pendingDeleteAtom) ?? read(previewPendingDeleteAtom)
  const updateCheck = read(updateCheckAtom)
  const updateBusy = read(updateBusyAtom)
  const updateState = read(updateStateAtom)

  const targets = list?.targets ?? []
  const agents = DEFAULT_AGENTS.map((def) => list?.agents?.find((a) => a.id === def.id) ?? def)
  const globalCategories = list?.globalCategories ?? []
  const globalCategorySet = new Set(globalCategories)
  const selectedIsGlobal = selectedTag !== null && globalCategorySet.has(selectedTag)
  const tagCounts = list ? collectTagCounts(list.skills) : []
  const filteredSkills = list
    ? selectedTag
      ? list.skills.filter((s) => s.tags?.includes(selectedTag))
      : list.skills
    : []

  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="sm">
          <Heading level={2}>Skill 同步</Heading>
          <Row gap="xs" align="center">
            {isBusy ? <Spinner label="正在同步" labelHidden /> : null}
            <IconButton
              icon="refresh"
              label="刷新"
              tooltip="刷新"
              variant="ghost"
              size="sm"
              disabled={isBusy}
              onPress={() => void refreshList()}
            />
            <IconButton
              icon="wrench"
              label="体检"
              tooltip="体检"
              variant="ghost"
              size="sm"
              disabled={isBusy}
              onPress={() => void runDoctor(false)}
            />
          </Row>
        </Row>

        {target ? (
          <Row gap="xs" align="center" wrap>
            <Text size="sm" weight="medium">
              {target.name || '未命名工作区'}
            </Text>
            <Badge tone={target.location === 'local' ? 'neutral' : 'accent'}>
              {formatTargetLine(target)}
            </Badge>
          </Row>
        ) : null}
      </Stack>

      {error ? <ErrorBanner error={error} /> : null}

      {doctor ? <DoctorBanner doctor={doctor} targets={targets} isBusy={isBusy} /> : null}

      {list ? (
        list.skills.length === 0 && list.missingFromLibrary.length === 0 ? (
          <EmptyState
            icon="package"
            title="Skill 仓库为空"
            description="请将 Skill 放到服务器的 ~/.orca-skill-library/skills/ 目录中，或在服务器运行 orca-skill import <路径> 导入后再点刷新。"
          />
        ) : (
          <Stack gap="sm">
            {tagCounts.length > 0 || selectedTag !== null ? (
              <Stack gap="xs">
                <Row gap="xs" align="center" wrap>
                  <Button
                    size="xs"
                    variant={selectedTag === null ? 'solid' : 'ghost'}
                    tone={selectedTag === null ? 'accent' : 'neutral'}
                    onPress={() => selectTag(null)}
                  >
                    全部
                  </Button>
                  {tagCounts.map(({ tag, count }) => {
                    const active = selectedTag === tag
                    const isGlobalCategory = globalCategorySet.has(tag)
                    return (
                      <Button
                        key={tag}
                        size="xs"
                        icon={isGlobalCategory ? 'globe' : undefined}
                        variant={active ? 'solid' : 'ghost'}
                        tone={active ? 'accent' : 'neutral'}
                        onPress={() => selectTag(active ? null : tag)}
                      >
                        {`${tag} (${count})`}
                      </Button>
                    )
                  })}
                </Row>

                {selectedTag !== null ? (
                  <Switch
                    label={GLOBAL_SWITCH_LABEL}
                    checked={selectedIsGlobal}
                    disabled={isBusy}
                    onChange={(next) =>
                      set(pendingGlobalConfirmAtom, { category: selectedTag, targetGlobal: next })
                    }
                  />
                ) : null}

                {selectedTag !== null &&
                pendingGlobalConfirm &&
                pendingGlobalConfirm.category === selectedTag ? (
                  <Callout
                    tone="warning"
                    title={pendingGlobalConfirm.targetGlobal ? '确认设为全局' : '确认取消全局'}
                  >
                    <Stack gap="xs">
                      <Text size="xs">
                        {pendingGlobalConfirm.targetGlobal
                          ? formatGlobalEnableConfirm(selectedTag, filteredSkills.length)
                          : GLOBAL_DISABLE_CONFIRM}
                      </Text>
                      <Row gap="xs">
                        <Button
                          size="xs"
                          variant="solid"
                          tone={pendingGlobalConfirm.targetGlobal ? 'accent' : 'warning'}
                          disabled={isBusy}
                          onPress={() =>
                            void confirmGlobalCategory(
                              pendingGlobalConfirm.category,
                              pendingGlobalConfirm.targetGlobal
                            )
                          }
                        >
                          {pendingGlobalConfirm.targetGlobal ? '确认设为全局' : '确认取消全局'}
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onPress={() => set(pendingGlobalConfirmAtom, null)}
                        >
                          取消
                        </Button>
                      </Row>
                    </Stack>
                  </Callout>
                ) : null}
              </Stack>
            ) : null}

            <Stack gap="xs">
              {filteredSkills.map((skill) => {
                const title = skill.displayName || skill.name
                const isGlobal = skill.global === true
                const activeAgents: AgentId[] = isGlobal
                  ? []
                  : (skill.agents ?? (skill.enabled ? [...AGENT_IDS] : []))
                const allAgentsOn = !isGlobal && AGENT_IDS.every((id) => activeAgents.includes(id))
                const status = isGlobal
                  ? summarizeGlobalLinks(skill.globalLinks)
                  : summarizeSkillStatus(activeAgents, skill.links, targets)
                const visibleTags = (skill.tags ?? []).filter((tag) => tag !== selectedTag)
                const hasMeta = visibleTags.length > 0 || status !== null
                const notice = notices[skill.name]
                const showCoupledHint = !isGlobal && coupledHint.skill === skill.name
                const rowDisabled = isBusy || pendingSkill === skill.name
                const isEditing = editingTags?.name === skill.name
                const isConfirmingDelete = pendingDelete?.name === skill.name
                return (
                  <Stack key={skill.name} gap="xs">
                    <Box
                      padding="sm"
                      border
                      radius="md"
                      background="card"
                      gap="xs"
                    >
                      <Row justify="between" align="center" gap="xs">
                        <Text weight="semibold" truncate>
                          {title}
                        </Text>
                        {isGlobal ? (
                          <Badge tone="accent">全局</Badge>
                        ) : (
                          <Button
                            size="xs"
                            variant={allAgentsOn ? 'solid' : 'ghost'}
                            tone={allAgentsOn ? 'accent' : 'neutral'}
                            tooltip={allAgentsOn ? '全部取消' : '给所有 Agent 安装'}
                            disabled={rowDisabled}
                            onPress={() =>
                              void setSkillAgents(
                                skill.name,
                                allAgentsOn ? [] : [...AGENT_IDS],
                                false
                              )
                            }
                          >
                            全部
                          </Button>
                        )}
                      </Row>

                      {skill.description ? (
                        <Text size="sm" muted truncate>
                          {truncateDescription(skill.description)}
                        </Text>
                      ) : null}

                      <Row justify="between" align="center" gap="xs" wrap>
                        {isGlobal ? (
                          <Text size="xs" muted>
                            {GLOBAL_INSTALLED_TEXT}
                          </Text>
                        ) : (
                          <Row gap="xs" align="center" wrap>
                            {agents.map((agent) => {
                              const on = activeAgents.includes(agent.id)
                              return (
                                <Button
                                  key={agent.id}
                                  size="xs"
                                  variant={on ? 'solid' : 'ghost'}
                                  tone={on ? 'accent' : 'neutral'}
                                  tooltip={on ? `从 ${agent.label} 移除` : `安装到 ${agent.label}`}
                                  disabled={rowDisabled}
                                  onPress={() => {
                                    const { next, coupled } = computeNextAgents(
                                      activeAgents,
                                      agent.id
                                    )
                                    void setSkillAgents(skill.name, next, coupled)
                                  }}
                                >
                                  {agent.label}
                                </Button>
                              )
                            })}
                          </Row>
                        )}
                        <Row gap="xs" align="center">
                          <IconButton
                            icon="edit"
                            label="改分类"
                            tooltip="改分类"
                            variant="ghost"
                            size="xs"
                            disabled={rowDisabled}
                            onPress={() => openTagEditor(skill.name, skill.tags ?? [])}
                          />
                          <IconButton
                            icon="delete"
                            label="删除"
                            tooltip="删除"
                            variant="ghost"
                            size="xs"
                            disabled={rowDisabled}
                            onPress={() => void startDelete(skill.name)}
                          />
                        </Row>
                      </Row>

                      {hasMeta ? (
                        <Row gap="xs" align="center" wrap>
                          {visibleTags.map((tag) => (
                            <Badge key={tag} tone={tagTone(tag)}>
                              {tag}
                            </Badge>
                          ))}
                          {status ? (
                            <Text size="xs" tone={status.tone}>
                              {status.text}
                            </Text>
                          ) : null}
                        </Row>
                      ) : null}

                      {isEditing && editingTags ? (
                        <Stack gap="xs">
                          <Input
                            label={`修改 ${title} 的分类`}
                            labelHidden
                            value={editingTags.input}
                            placeholder="分类名，例如：04 网页与界面（多个用逗号分隔）"
                            disabled={isBusy}
                            onChange={(val) => updateTagInput(val)}
                            onSubmit={() => void saveTags(skill.name)}
                          />
                          {editingTags.error ? (
                            <Text size="xs" tone="danger">
                              {editingTags.error}
                            </Text>
                          ) : null}
                          <Row gap="xs">
                            <Button
                              size="xs"
                              variant="solid"
                              tone="accent"
                              disabled={isBusy}
                              onPress={() => void saveTags(skill.name)}
                            >
                              保存
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={isBusy}
                              onPress={cancelTagEditor}
                            >
                              取消
                            </Button>
                          </Row>
                        </Stack>
                      ) : null}

                      {isConfirmingDelete && pendingDelete ? (
                        <Callout tone="warning" title="确认删除">
                          <Stack gap="xs">
                            <Text size="xs">
                              {formatRemoveConfirm(skill.name, pendingDelete.preview)}
                            </Text>
                            <Row gap="xs">
                              <Button
                                size="xs"
                                variant="solid"
                                tone="danger"
                                disabled={isBusy}
                                onPress={() => void confirmDelete(skill.name)}
                              >
                                确认删除
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={isBusy}
                                onPress={cancelDelete}
                              >
                                取消
                              </Button>
                            </Row>
                          </Stack>
                        </Callout>
                      ) : null}

                      {notice ? (
                        <Text size="xs" tone="warning">
                          {notice}
                        </Text>
                      ) : null}
                    </Box>

                    {showCoupledHint ? (
                      <Text size="xs" muted>
                        {COUPLED_CODEX_ANTIGRAVITY_HINT}
                      </Text>
                    ) : null}
                  </Stack>
                )
              })}
            </Stack>

            {list.missingFromLibrary.length > 0 ? (
              <Stack gap="xs">
                <Separator />
                <Heading level={3}>仓库里已不存在</Heading>
                <Text size="xs" muted>
                  以下 Skill 已不在服务器仓库中，可点击停用以清理残留链接与记录。
                </Text>
                {list.missingFromLibrary.map((entry) => (
                  <Box
                    key={entry.name}
                    padding="sm"
                    border
                    radius="md"
                    background="card"
                    gap="xs"
                  >
                    <Row justify="between" align="center" gap="sm">
                      <Stack gap="none">
                        <Text weight="medium">{entry.name}</Text>
                        <Text size="xs" tone="warning">
                          {summarizeMissingEntry(entry.links, targets)}
                        </Text>
                      </Stack>
                      <Button
                        size="xs"
                        variant="outline"
                        tone="danger"
                        disabled={isBusy || pendingSkill === entry.name}
                        onPress={() => void disableMissing(entry.name)}
                      >
                        停用
                      </Button>
                    </Row>
                  </Box>
                ))}
              </Stack>
            ) : null}
          </Stack>
        )
      ) : null}

      <Separator />

      <Stack gap="xs">
        <Text size="xs" muted>
          开关后，新开的对话才会生效。
        </Text>

        <Row justify={updateCheck ? 'between' : 'end'} align="center" gap="sm" wrap>
          {updateCheck ? (
            <Row gap="xs" align="center" wrap>
              <Code>{updateCheck.result.head}</Code>
              <Badge tone={updateCheck.result.behind > 0 ? 'accent' : 'success'}>
                {updateCheck.result.behind > 0
                  ? `有新版本（${updateCheck.result.behind} 个更新）`
                  : '已是最新'}
              </Badge>
            </Row>
          ) : null}
          <Row gap="xs" align="center">
            {updateBusy ? <Spinner label="正在更新插件" labelHidden /> : null}
            <IconButton
              icon="download"
              label="更新插件"
              tooltip="更新插件"
              variant="ghost"
              size="xs"
              tone={updateCheck && updateCheck.result.behind > 0 ? 'accent' : 'neutral'}
              disabled={updateBusy}
              onPress={() => void updatePlugin()}
            />
          </Row>
        </Row>

        {updateState.kind === 'upToDate' ? (
          <Text size="xs" tone="success">
            {`已是最新（${updateState.head}）`}
          </Text>
        ) : null}

        {updateState.kind === 'reloading' ? (
          <Callout tone="accent" title="插件正在重新加载">
            <Text size="xs">插件正在重新加载，请稍候再打开面板查看</Text>
          </Callout>
        ) : null}

        {updateState.kind === 'updated' ? (
          <Callout tone="success" title={`已更新：${updateState.from} → ${updateState.to}`}>
            <Stack gap="xs">
              {updateState.commits.map((c) => (
                <Text key={c.hash} size="xs">
                  {`• ${c.hash} ${c.subject}`}
                </Text>
              ))}
              <Text size="xs" muted>
                插件会自动重新加载；如果几秒后界面没有变化，请关闭再打开这个面板。
              </Text>
            </Stack>
          </Callout>
        ) : null}

        {updateState.kind === 'error'
          ? (() => {
              const formatted = formatSkillError(updateState.error)
              return (
                <Callout tone="danger" title={formatted.title}>
                  <Stack gap="xs">
                    <Text size="xs">{formatted.message}</Text>
                    {formatted.showDetails && formatted.detailsText ? (
                      <CodeView code={formatted.detailsText} wrap maxHeight="sm" />
                    ) : null}
                  </Stack>
                </Callout>
              )
            })()
          : null}
      </Stack>
    </Stack>
  )
}
