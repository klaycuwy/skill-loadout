// Runs one shell command in a workspace through `orca terminal create/read/close`.

import { cancelledError, errorMessageOf, SkillSyncError } from './errors'
import type { OrcaCli } from './orcaCli'
import { worktreeSelector } from './target'
import { cleanTerminalLines, createNonce } from './shell'

export type RemoteTarget = {
  workspaceId: string
  path: string
  /** Saved `orca environment` selector, or null for this machine's own Orca. */
  environment: string | null
}

export type SerialQueue = <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>

export type RunOptions = {
  cli: OrcaCli
  timeoutMs: number
  signal?: AbortSignal
  nonce?: string
  /** Longest wait between two reads; the first waits are shorter (FIRST_POLL_DELAYS_MS). */
  pollIntervalMs?: number
  queue?: SerialQueue
  log?: (message: string) => void
  /** Waits before each retry of a call that could not reach the server; tests pass short ones. */
  connectRetryDelaysMs?: readonly number[]
  /** Waits before each retry of closing the terminal; tests pass short ones. */
  closeRetryDelaysMs?: readonly number[]
  /** Delay before sweeping after `terminal create` timed out; tests pass a short one. */
  sweepAfterCreateTimeoutMs?: number
}

export type RemoteOutput = {
  exitCode: number
  /** Cleaned terminal lines up to and including the completion sentinel. */
  lines: string[]
  /** True when the terminal dropped its oldest output before it could be read. */
  truncated: boolean
}

export const TERMINAL_TITLE = 'skill-loadout'
/**
 * Titles of our own short-lived tabs, for the leftover sweep: `skill-sync` is what versions
 * before v1.1.0 used, and a tab one of them left open should still be cleaned up.
 */
const OWN_TERMINAL_TITLES: readonly unknown[] = [TERMINAL_TITLE, 'skill-sync']
export const DEFAULT_POLL_INTERVAL_MS = 300
/**
 * Waits after the first reads, before settling on the interval above. `list` and `discover` take
 * about 100 ms and often end just after the first read: a full interval would then be most of the
 * total time. Three short waits fit in one interval, so a long command costs at most two more reads.
 */
const FIRST_POLL_DELAYS_MS: readonly number[] = [60, 100, 150]

const SENTINEL_PREFIX = 'OSK_DONE'
const READ_LIMIT = '2000'
// Create is never aborted part-way: its answer is the only way to learn the handle to close.
const CREATE_TIMEOUT_MS = 30_000
const READ_TIMEOUT_MS = 15_000
const CLOSE_TIMEOUT_MS = 15_000
/** A slow relayed link (hundreds of ms per round trip) sometimes fails the CLI's connect. */
const CONNECT_RETRY_DELAYS_MS = [1_500, 3_000, 5_000]
const CLOSE_RETRY_DELAYS_MS = [1_000, 2_500]
const LIST_TIMEOUT_MS = 15_000
/**
 * At most one sweep for leftover `skill-loadout` tabs per workspace in this window. Over a slow
 * relayed link each `orca` call costs seconds, so this stays rare: in practice once per worker.
 */
const SWEEP_INTERVAL_MS = 30 * 60_000
/** How long a closed handle stays ours, since `terminal list` can still show it for a moment. */
const RECENTLY_CLOSED_MS = 60_000
/** A leftover with no completion sentinel is closed only once it has been quiet this long. */
const SWEEP_STALE_MS = 5 * 60_000
const SWEEP_AFTER_CREATE_TIMEOUT_MS = 10_000

/** Handles this worker created and has not finished closing: a sweep never touches them. */
const ownHandles = new Set<string>()
const lastSweepAt = new Map<string, number>()

function isConnectFailure(err: unknown): boolean {
  return err instanceof SkillSyncError && err.code === 'remote_runtime_unavailable'
}

/**
 * Retries a CLI call that failed because the local `orca` could not connect to the server.
 * Such a call never reached the server, so running it again cannot do anything twice.
 */
export function withConnectRetry(
  cli: OrcaCli,
  signal?: AbortSignal,
  delaysMs: readonly number[] = CONNECT_RETRY_DELAYS_MS,
  log?: (message: string) => void
): OrcaCli {
  return {
    async call(args, callOptions) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await cli.call(args, callOptions)
        } catch (err) {
          if (!isConnectFailure(err) || attempt >= delaysMs.length || signal?.aborted) throw err
          log?.(`orca ${args.slice(0, 2).join(' ')}: server unreachable, retry ${attempt + 1}/${delaysMs.length}`)
          await sleep(delaysMs[attempt], signal)
          if (signal?.aborted) throw cancelledError()
        }
      }
    }
  }
}

/** Runs tasks one at a time. A task whose signal aborts while it waits is never started. */
export function createSerialQueue(): SerialQueue {
  let tail: Promise<void> = Promise.resolve()
  return <T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(cancelledError())
        return
      }
      const onAbort = (): void => reject(cancelledError())
      signal?.addEventListener('abort', onAbort, { once: true })
      tail = tail.then(async () => {
        signal?.removeEventListener('abort', onAbort)
        if (signal?.aborted) return
        try {
          resolve(await task())
        } catch (err) {
          reject(err)
        }
      })
    })
}

const defaultQueue = createSerialQueue()

/** The command typed into the terminal. Its echo never contains the joined sentinel. */
export function withSentinel(shellCommand: string, nonce: string): string {
  return `${shellCommand}; printf '%s_%s:%d\\n' ${SENTINEL_PREFIX} ${nonce} $?`
}

export function outputTail(lines: readonly string[], count = 15): string {
  return lines
    .filter((line) => line.trim() !== '')
    .slice(-count)
    .map((line) => (line.length > 300 ? `${line.slice(0, 300)}...` : line))
    .join('\n')
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

type TerminalRead = {
  tail?: string[]
  status?: string
  truncated?: boolean
  limited?: boolean
  nextCursor?: string | number | null
  latestCursor?: string | number | null
}

async function createTerminal(
  target: RemoteTarget,
  environmentArgs: readonly string[],
  command: string,
  options: RunOptions
): Promise<string> {
  const create = async (selector: string): Promise<string> => {
    const result = (await options.cli.call(
      [
        'terminal',
        'create',
        ...environmentArgs,
        '--worktree',
        selector,
        '--title',
        TERMINAL_TITLE,
        '--command',
        command
      ],
      { timeoutMs: CREATE_TIMEOUT_MS }
    )) as { terminal?: { handle?: unknown } } | null
    const handle = result?.terminal?.handle
    if (typeof handle !== 'string' || handle === '') {
      throw new SkillSyncError('orca_cli_failed', '`orca terminal create` returned no handle.')
    }
    return handle
  }

  try {
    try {
      return await create(worktreeSelector(target.workspaceId))
    } catch (err) {
      // Only an explicit refusal is retried: after a timeout a terminal may already exist.
      if (!(err instanceof SkillSyncError) || !err.rejected || options.signal?.aborted) throw err
      return await create(`path:${target.path}`)
    }
  } catch (err) {
    // A timed-out create may still have opened a terminal whose handle never reached us,
    // so nothing would close it. Look for it once its command has had time to finish.
    if (err instanceof SkillSyncError && err.code === 'orca_cli_timeout') {
      const delay = options.sweepAfterCreateTimeoutMs ?? SWEEP_AFTER_CREATE_TIMEOUT_MS
      setTimeout(() => sweepLeftoverTerminals(target, environmentArgs, options, true), delay)
    }
    throw err
  }
}

async function runNow(
  target: RemoteTarget,
  shellCommand: string,
  options: RunOptions
): Promise<RemoteOutput> {
  const { signal, timeoutMs } = options
  const cli = withConnectRetry(options.cli, signal, options.connectRetryDelaysMs, options.log)
  const nonce = options.nonce ?? createNonce()
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const environmentArgs = target.environment ? ['--environment', target.environment] : []
  const sentinel = new RegExp(`${SENTINEL_PREFIX}_${nonce}:(\\d+)\\s*$`)
  const deadline = Date.now() + timeoutMs

  if (signal?.aborted) throw cancelledError()
  const handle = await createTerminal(
    target,
    environmentArgs,
    withSentinel(shellCommand, nonce),
    { ...options, cli }
  )
  ownHandles.add(handle)

  let lines: string[] = []
  try {
    let cursor = '0'
    let truncated = false
    let exitedReads = 0
    let waits = 0
    while (true) {
      if (signal?.aborted) throw cancelledError()
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new SkillSyncError('timeout', `The command did not finish within ${timeoutMs} ms.`, {
          output: outputTail(lines)
        })
      }

      const result = (await cli.call(
        [
          'terminal',
          'read',
          ...environmentArgs,
          '--terminal',
          handle,
          '--cursor',
          cursor,
          '--limit',
          READ_LIMIT
        ],
        { timeoutMs: Math.min(READ_TIMEOUT_MS, Math.max(remaining, 2000)), signal }
      )) as { terminal?: TerminalRead } | null
      const read = result?.terminal ?? {}
      const fresh = cleanTerminalLines(read.tail ?? [])
      if (read.truncated) truncated = true

      let advanced = false
      if (read.nextCursor === null || read.nextCursor === undefined) {
        // A host without line cursors: each read is a whole snapshot.
        lines = fresh
      } else {
        for (const line of fresh) lines.push(line)
        advanced = String(read.nextCursor) !== cursor
        cursor = String(read.nextCursor)
      }

      for (let i = 0; i < lines.length; i++) {
        const match = sentinel.exec(lines[i])
        if (match) {
          return { exitCode: Number(match[1]), lines: lines.slice(0, i + 1), truncated }
        }
      }

      // More retained output is waiting: page on without sleeping.
      if (advanced && read.limited && String(read.latestCursor) !== cursor) continue

      // One extra read after exit, in case the last lines arrived late.
      if (read.status === 'exited' && ++exitedReads >= 2) {
        throw new SkillSyncError('terminal_exited', 'The terminal exited before the command finished.', {
          output: outputTail(lines)
        })
      }
      // After the exit there is only one more read, so its late lines get the full interval.
      const short = exitedReads > 0 ? undefined : FIRST_POLL_DELAYS_MS[waits]
      waits += 1
      await sleep(Math.min(short ?? pollIntervalMs, pollIntervalMs, remaining), signal)
    }
  } catch (err) {
    if (err instanceof SkillSyncError && err.output === undefined) err.output = outputTail(lines)
    throw err
  } finally {
    // Not awaited: the answer is already in hand, and closing costs one more CLI process.
    // `--tab` removes the whole tab: closing only the pane leaves an empty tab on a paired client,
    // which then keeps trying to reconnect to the terminal that is gone.
    // Never pass the caller's AbortSignal: switching workspaces aborts the request, and cleanup
    // must still retry through transient relay/timeout failures so no `skill-loadout` tab is left open.
    closeTerminalInBackground(environmentArgs, handle, options)
    sweepLeftoverTerminals(target, environmentArgs, options, false)
  }
}

function closeTerminalInBackground(
  environmentArgs: readonly string[],
  handle: string,
  options: RunOptions
): void {
  void closeTerminal(environmentArgs, handle, options).finally(() => {
    // `terminal list` can still show a tab for a moment after it closed: keep it ours a while
    // longer so a sweep does not close it a second time.
    const timer = setTimeout(() => ownHandles.delete(handle), RECENTLY_CLOSED_MS)
    ;(timer as { unref?: () => void }).unref?.()
  })
}

async function closeTerminal(
  environmentArgs: readonly string[],
  handle: string,
  options: RunOptions
): Promise<void> {
  const closeCli = withConnectRetry(options.cli, undefined, options.connectRetryDelaysMs, options.log)
  const retryDelays = options.closeRetryDelaysMs ?? CLOSE_RETRY_DELAYS_MS
  for (let attempt = 0; ; attempt += 1) {
    try {
      await closeCli.call(['terminal', 'close', ...environmentArgs, '--terminal', handle, '--tab'], {
        timeoutMs: CLOSE_TIMEOUT_MS
      })
      return
    } catch (err: unknown) {
      const rejected = err instanceof SkillSyncError && err.rejected
      if (rejected || attempt >= retryDelays.length) {
        options.log?.(`skill-loadout: could not close terminal ${handle}: ${errorMessageOf(err)}`)
        return
      }
      await sleep(retryDelays[attempt])
    }
  }
}

type ListedTerminal = { handle?: unknown; preview?: unknown; lastOutputAt?: unknown }
type LayoutNode = { type?: unknown; handle?: unknown; [key: string]: unknown }
type ListResult = {
  terminals?: ListedTerminal[]
  visualLayouts?: { root?: LayoutNode }[]
} | null

const FINISHED = new RegExp(`${SENTINEL_PREFIX}_[0-9a-f]+:\\d+`)

function terminalHandlesIn(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const child of node) terminalHandlesIn(child, out)
    return
  }
  if (!node || typeof node !== 'object') return
  const n = node as LayoutNode
  if (n.type === 'terminal' && typeof n.handle === 'string') out.push(n.handle)
  for (const value of Object.values(n)) {
    if (value && typeof value === 'object') terminalHandlesIn(value, out)
  }
}

/** Handles of every terminal pane inside a tab titled `skill-loadout` (or the older `skill-sync`). */
export function skillSyncTabHandles(layouts: unknown): string[] {
  const handles: string[] = []
  const visitTabs = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visitTabs(child)
      return
    }
    if (!node || typeof node !== 'object') return
    const n = node as Record<string, unknown>
    if (Array.isArray(n.tabs)) {
      for (const tab of n.tabs as Record<string, unknown>[]) {
        if (tab && OWN_TERMINAL_TITLES.includes(tab.title)) terminalHandlesIn(tab.panes, handles)
      }
    }
    for (const [key, value] of Object.entries(n)) {
      if (key !== 'tabs' && value && typeof value === 'object') visitTabs(value)
    }
  }
  visitTabs(layouts)
  return [...new Set(handles)]
}

/**
 * Closes `skill-loadout` / `skill-sync` tabs a past run left behind (a create that timed out after the server
 * had opened the terminal, a close that never got through, a worker that was restarted).
 * Only tabs whose command has finished, or that have been quiet for minutes, are closed, so a
 * run from another client of the same server is never cut short. Never throws.
 */
function sweepLeftoverTerminals(
  target: RemoteTarget,
  environmentArgs: readonly string[],
  options: RunOptions,
  force: boolean
): void {
  const key = `${target.environment ?? ''}\u0000${target.workspaceId}`
  const now = Date.now()
  if (!force && now - (lastSweepAt.get(key) ?? 0) < SWEEP_INTERVAL_MS) return
  lastSweepAt.set(key, now)

  void (async () => {
    const cli = withConnectRetry(options.cli, undefined, options.connectRetryDelaysMs, options.log)
    const result = (await cli.call(
      [
        'terminal',
        'list',
        ...environmentArgs,
        '--worktree',
        worktreeSelector(target.workspaceId),
        '--include-visual-layouts'
      ],
      { timeoutMs: LIST_TIMEOUT_MS }
    )) as ListResult
    const byHandle = new Map<string, ListedTerminal>()
    for (const t of result?.terminals ?? []) {
      if (typeof t.handle === 'string') byHandle.set(t.handle, t)
    }
    for (const handle of skillSyncTabHandles(result?.visualLayouts ?? [])) {
      if (ownHandles.has(handle)) continue
      const info = byHandle.get(handle)
      const finished = typeof info?.preview === 'string' && FINISHED.test(info.preview)
      const quietSince = typeof info?.lastOutputAt === 'number' ? info.lastOutputAt : null
      const stale = quietSince !== null && Date.now() - quietSince > SWEEP_STALE_MS
      if (!finished && !stale) continue
      options.log?.(`skill-loadout: closing leftover terminal ${handle}`)
      await closeTerminal(environmentArgs, handle, options)
    }
  })().catch((err: unknown) => {
    options.log?.(`skill-loadout: could not sweep leftover terminals: ${errorMessageOf(err)}`)
  })
}

/** Tests only: forget sweep throttling and handles from earlier tests. */
export function resetTerminalSweepForTests(): void {
  ownHandles.clear()
  lastSweepAt.clear()
}

export function runInWorkspace(
  target: RemoteTarget,
  shellCommand: string,
  options: RunOptions
): Promise<RemoteOutput> {
  const queue = options.queue ?? defaultQueue
  return queue(() => runNow(target, shellCommand, options), options.signal)
}
