// Test double for the local `orca` CLI: a CliRunner that plays `environment list` and
// `terminal create/read/close` with scripted terminal output.

import type { CliRunner } from './orcaCli'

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
  onRead?: (count: number) => void | Promise<void>
}

export type FakeOrca = {
  runner: CliRunner
  calls: string[][]
  commands: string[]
  closed: string[]
  verbs(): string[]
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
    if (!terminal) return refuse('terminal_handle_stale')
    if (verb === 'terminal close') {
      closed.push(handle)
      return reply({ close: { handle, ptyKilled: true } })
    }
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
