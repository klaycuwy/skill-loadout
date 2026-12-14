import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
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
import type {
  DoctorResult,
  ListResult,
  OrcaSkillResult,
  SkillError,
  SkillsResponse,
  TargetInfo
} from './protocol'
import {
  formatDoctorIssue,
  formatSkillError,
  formatTargetLine,
  formatToggleConflict,
  summarizeMissingEntry,
  summarizeSkillStatus,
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

async function toggleSkill(name: string, nextEnabled: boolean): Promise<void> {
  if (read(busyAtom)) return
  const signal = panelSignal
  set(busyAtom, true)
  set(pendingSkillAtom, name)
  set(errorAtom, null)

  let response: SkillsResponse<Awaited<ReturnType<typeof plugin.request<'skills.enable'>>>>
  try {
    response = await plugin.request(
      nextEnabled ? 'skills.enable' : 'skills.disable',
      { names: [name] },
      { signal, timeoutMs: 60_000 }
    )
  } catch (err) {
    response = failure(err)
  }
  if (signal?.aborted) return

  if (response.target !== undefined) {
    set(targetAtom, response.target)
  }

  const currentList = read(listAtom)
  if (response.result && currentList) {
    const updated = response.result.results.find((r) => r.name === name)
    if (updated) {
      set(listAtom, {
        ...currentList,
        record: response.result.record,
        skills: currentList.skills.map((s) =>
          s.name === name ? { ...s, enabled: updated.enabled, links: updated.links } : s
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
  const targets = list?.targets ?? []

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="sm">
          <Heading level={2}>Skill 同步</Heading>
          <Row gap="xs" align="center">
            {isBusy ? <Spinner label="正在同步" /> : null}
            <Button
              variant="outline"
              size="sm"
              icon="refresh"
              disabled={isBusy}
              onPress={() => void refreshList()}
            >
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon="wrench"
              disabled={isBusy}
              onPress={() => void runDoctor(false)}
            >
              体检
            </Button>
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
            {list.skills.map((skill) => {
              const title = skill.displayName || skill.name
              const status = summarizeSkillStatus(skill.enabled, skill.links, targets)
              const notice = notices[skill.name]
              const switchDisabled = isBusy || pendingSkill === skill.name
              return (
                <Box
                  key={skill.name}
                  padding="sm"
                  border
                  radius="md"
                  background="card"
                  gap="xs"
                >
                  <Row justify="between" align="center" gap="sm">
                    <Text weight="semibold" truncate>
                      {title}
                    </Text>
                    <Switch
                      label={`开关 ${title}`}
                      checked={skill.enabled}
                      disabled={switchDisabled}
                      onChange={(next) => void toggleSkill(skill.name, next)}
                    />
                  </Row>
                  {skill.description ? (
                    <Text size="sm" muted truncate>
                      {truncateDescription(skill.description)}
                    </Text>
                  ) : null}
                  <Text size="xs" tone={status.tone}>
                    {status.text}
                  </Text>
                  {notice ? (
                    <Text size="xs" tone="warning">
                      {notice}
                    </Text>
                  ) : null}
                </Box>
              )
            })}

            {list.missingFromLibrary.length > 0 ? (
              <Stack gap="xs">
                <Separator />
                <Heading level={3}>仓库里已不存在</Heading>
                <Text size="xs" muted>
                  以下 Skill 已不在服务器仓库中，可点击停用以清理残留链接与记录。
                </Text>
                {list.missingFromLibrary.map((entry) => (
                  <Box key={entry.name} padding="sm" border radius="md" gap="xs">
                    <Row justify="between" align="center" gap="sm">
                      <Stack gap="none">
                        <Text weight="medium">{entry.name}</Text>
                        <Text size="xs" tone="warning">
                          {summarizeMissingEntry(entry.links, targets)}
                        </Text>
                      </Stack>
                      <Button
                        size="sm"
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
      <Text size="xs" muted>
        开关后，新开的对话才会生效。
      </Text>
    </Stack>
  )
}
