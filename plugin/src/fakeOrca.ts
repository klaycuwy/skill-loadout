// Test double for the local `orca` CLI: a CliRunner that plays `environment list` and
// `terminal create/read/close` with scripted terminal output, plus shared v2 protocol fixtures.

import type { CliRunner } from './orcaCli'
import {
  AGENT_IDS,
  type AgentDef,
  type AgentId,
  type GlobalResult,
  type LinkInfo,
  type ListResult,
  type SkillItem
} from './protocol'

export type ReadStep = {
  tail: string[]
  status?: string
  limited?: boolean
  latestCursor?: string
  truncated?: boolean
}

export type FakeOrcaOptions = {
  environments?: { id?: string; name?: string }[]
  /** One entry per `terminal read`; further reads return nothing new. */
  script?: (run: { command: string; nonce: string }) => ReadStep[]
  /** Return an error code to make `terminal create` refuse this selector. */
  rejectCreate?: (selector: string) => string | undefined
  /** `orca worktree show` answers, by --worktree selector; any other selector is refused. */
  worktreePaths?: Record<string, string>
  onRead?: (count: number) => void | Promise<void>
  /** What `terminal list --include-visual-layouts` answers; defaults to no terminals. */
  terminalList?: () => unknown
  /** Handles of terminals a past run left open: `terminal close` accepts them. */
  leftovers?: string[]
}

export type FakeOrca = {
  runner: CliRunner
  calls: string[][]
  commands: string[]
  closed: string[]
  verbs(): string[]
}

export const TARGETS_V2: ListResult['targets'] = [
  { id: 'claude', dir: '.claude/skills', mode: 'symlink', agents: ['Claude Code'] },
  { id: 'agents', dir: '.agents/skills', mode: 'mirror', agents: ['Codex', 'Antigravity'] },
  { id: 'agent', dir: '.agent/skills', mode: 'mirror', agents: ['Antigravity'] },
  { id: 'codebuddy', dir: '.codebuddy/skills', mode: 'symlink', agents: ['CodeBuddy'] }
]

export const AGENTS_V2: AgentDef[] = [
  { id: 'claude', label: 'Claude', dirs: ['.claude/skills'] },
  { id: 'antigravity', label: 'Antigravity', dirs: ['.agent/skills', '.agents/skills'] },
  { id: 'codebuddy', label: 'CodeBuddy', dirs: ['.codebuddy/skills'] },
  { id: 'codex', label: 'Codex', dirs: ['.agents/skills'] }
]

export function makeProjectLinks(
  workspace: string,
  name: string,
  agents: readonly AgentId[],
  overrides: Partial<Record<string, Partial<LinkInfo>>> = {}
): Record<string, LinkInfo> {
  const active = new Set<AgentId>(agents)
  if (active.has('codex')) active.add('antigravity')
  const linkedDirs = new Set<string>()
  if (active.has('claude')) linkedDirs.add('.claude/skills')
  if (active.has('codebuddy')) linkedDirs.add('.codebuddy/skills')
  if (active.has('codex')) linkedDirs.add('.agents/skills')
  else if (active.has('antigravity')) linkedDirs.add('.agent/skills')

  const links: Record<string, LinkInfo> = {}
  for (const target of TARGETS_V2) {
    links[target.dir] = {
      status: linkedDirs.has(target.dir) ? 'linked' : 'missing',
      mode: target.mode,
      path: `${workspace}/${target.dir}/${name}`,
      ...overrides[target.dir]
    }
  }
  return links
}

export function makeGlobalLinks(
  name: string,
  isGlobal: boolean,
  overrides: Partial<Record<string, Partial<LinkInfo>>> = {}
): Record<string, LinkInfo> {
  const defs = [
    { dir: '~/.claude/skills', mode: 'symlink' as const },
    { dir: '~/.codebuddy/skills', mode: 'symlink' as const },
    { dir: '~/.agents/skills', mode: 'mirror' as const }
  ]
  const links: Record<string, LinkInfo> = {}
  for (const def of defs) {
    links[def.dir] = {
      status: isGlobal ? 'linked' : 'missing',
      mode: def.mode,
      path: `${def.dir}/${name}`,
      ...overrides[def.dir]
    }
  }
  return links
}

export function makeSkillFixture(
  workspace: string,
  library: string,
  name: string,
  overrides: Partial<SkillItem> = {}
): SkillItem {
  const isGlobal = overrides.global === true
  const agents = isGlobal ? [] : (overrides.agents ?? [])
  return {
    name,
    path: `${library}/skills/${name}`,
    enabled: agents.length > 0,
    agents,
    global: isGlobal,
    globalLinks: overrides.globalLinks ?? makeGlobalLinks(name, isGlobal),
    links: overrides.links ?? makeProjectLinks(workspace, name, agents),
    ...overrides
  }
}

export function makeListResultFixture(
  workspace: string,
  library: string,
  skills: SkillItem[],
  overrides: Partial<ListResult> = {}
): ListResult {
  const enabledMap: Record<string, AgentId[]> = {}
  for (const s of skills) {
    const ids = AGENT_IDS.filter((id) => (s.agents ?? []).includes(id))
    if (!s.global && ids.length > 0) enabledMap[s.name] = ids
  }
  return {
    ok: true,
    command: 'list',
    workspace,
    library,
    targets: TARGETS_V2,
    agents: AGENTS_V2,
    globalCategories: [],
    record: {
      path: `${workspace}/.orca-skills.json`,
      exists: true,
      version: 2,
      enabled: enabledMap
    },
    skills,
    missingFromLibrary: [],
    errors: [],
    ...overrides
  }
}

export function makeGlobalResultFixture(
  workspace: string,
  library: string,
  overrides: Partial<GlobalResult> = {}
): GlobalResult {
  return {
    ok: true,
    command: 'global',
    action: 'set',
    workspace,
    library,
    globalCategories: [],
    linked: [],
    removed: [],
    conflicts: [],
    workspacesCleaned: [],
    errors: [],
    ...overrides
  }
}

export function flag(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

export function nonceOf(command: string): string {
  const match = /OSK_DONE ([0-9a-f]+) \$\?$/.exec(command)
  if (!match) throw new Error(`no sentinel in command: ${command}`)
  return match[1]
}

/** What `orca-skill --frame` prints for `payload`. */
export function frameLines(nonce: string, payload: unknown, exitCode = 0): string[] {
  const base64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  return [
    `ORCA-SKILL-BEGIN ${nonce}`,
    ...(base64.match(/.{1,64}/g) ?? []),
    `ORCA-SKILL-END ${nonce} ${exitCode}`
  ]
}

export function sentinel(nonce: string, status = 0): string {
  return `OSK_DONE_${nonce}:${status}`
}

export function createFakeOrca(options: FakeOrcaOptions = {}): FakeOrca {
  const calls: string[][] = []
  const commands: string[] = []
  const closed: string[] = []
  const terminals = new Map<string, { steps: ReadStep[]; reads: number; cursor: number }>()

  const reply = (result: unknown) => ({
    stdout: JSON.stringify({ id: '1', ok: true, result }),
    stderr: '',
    exitCode: 0
  })
  const refuse = (code: string) => ({
    stdout: JSON.stringify({ id: '1', ok: false, error: { code, message: code } }),
    stderr: '',
    exitCode: 1
  })

  const runner: CliRunner = async (args) => {
    calls.push([...args])
    const verb = `${args[0]} ${args[1]}`
    if (verb === 'environment list') return reply({ environments: options.environments ?? [] })
    if (verb === 'worktree show') {
      const path = options.worktreePaths?.[flag(args, '--worktree') ?? '']
      return path ? reply({ worktree: { path } }) : refuse('selector_not_found')
    }
    if (verb === 'terminal list') {
      return reply(options.terminalList?.() ?? { terminals: [], visualLayouts: [] })
    }
    if (verb === 'terminal create') {
      const code = options.rejectCreate?.(flag(args, '--worktree') ?? '')
      if (code) return refuse(code)
      const command = flag(args, '--command') ?? ''
      commands.push(command)
      const handle = `term_${commands.length}`
      const steps = options.script?.({ command, nonce: nonceOf(command) }) ?? []
      terminals.set(handle, { steps, reads: 0, cursor: 0 })
      return reply({ terminal: { handle } })
    }
    const handle = flag(args, '--terminal') ?? ''
    const terminal = terminals.get(handle)
    if (verb === 'terminal close' && options.leftovers?.includes(handle)) {
      closed.push(handle)
      return reply({ close: { handle, ptyKilled: true } })
    }
    if (verb === 'terminal close') {
      if (!terminal) return refuse('terminal_handle_stale')
      closed.push(handle)
      return reply({ close: { handle, ptyKilled: true } })
    }
    if (!terminal) return refuse('terminal_handle_stale')
    const step = terminal.steps[terminal.reads] ?? { tail: [] }
    terminal.reads += 1
    await options.onRead?.(terminal.reads)
    terminal.cursor += step.tail.length
    return reply({
      terminal: {
        handle,
        status: step.status ?? 'running',
        tail: step.tail,
        truncated: step.truncated ?? false,
        limited: step.limited ?? false,
        nextCursor: String(terminal.cursor),
        latestCursor: step.latestCursor ?? String(terminal.cursor)
      }
    })
  }

  return { runner, calls, commands, closed, verbs: () => calls.map((a) => `${a[0]} ${a[1]}`) }
}
