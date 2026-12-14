// Trusted worker for Skill Sync T0 probe.
// Runs on the Orca desktop client host and uses terminal.create/read/close
// to execute commands on whichever host owns the focused workspace.

import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildProbeCommand,
  cleanTerminalText,
  createNonce,
  extractProbeOutput
} from './probe'
import type { ProbeRequestInput, ProbeResult, ProbeWorkspaceInfo } from './protocol'

const DEFAULT_POLL_INTERVAL_MS = 300
const DEFAULT_TIMEOUT_MS = 20_000
const READ_MAX_LINES = 500

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function errorCodeOf(err: unknown, aborted: boolean): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  if (aborted) {
    return 'cancelled'
  }
  return 'action_failed'
}

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}


type ListedWorkspace = {
  id: string
  name: string
  path: string
  hostId: string | null
  kind?: string
  branch?: string | null
}

type WorkspaceMatch = { found: ListedWorkspace | null; how: string }

/** Workspace ids often look like "<repoId>::<path>"; returns the path part, or null. */
export function pathFromWorkspaceId(id: string): string | null {
  const at = id.lastIndexOf('::')
  if (at === -1) return null
  const p = id.slice(at + 2)
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p : null
}

/** Finds the focused workspace in workspace.list: exact id, then id suffix, then path. */
export function matchWorkspace(focusedId: string, list: readonly ListedWorkspace[]): WorkspaceMatch {
  const exact = list.find((w) => w.id === focusedId)
  if (exact) return { found: exact, how: 'exact id' }
  const suffix = list.filter((w) => w.id.endsWith(focusedId) || focusedId.endsWith(w.id))
  if (suffix.length === 1) return { found: suffix[0], how: 'id suffix' }
  const idPath = pathFromWorkspaceId(focusedId)
  if (idPath) {
    const byPath = list.filter((w) => w.path === idPath)
    if (byPath.length === 1) return { found: byPath[0], how: 'path from id' }
    if (byPath.length > 1) {
      const remote = byPath.filter((w) => w.hostId && w.hostId !== 'local')
      if (remote.length === 1) return { found: remote[0], how: 'path from id (remote host)' }
      return { found: null, how: `path from id matched ${byPath.length} workspaces` }
    }
  }
  return { found: null, how: 'no match' }
}

export function describeMatch(
  focusedId: string,
  match: WorkspaceMatch,
  list: readonly ListedWorkspace[],
  truncated: boolean
): string {
  const lines = [
    `focused id: ${focusedId}`,
    `match: ${match.how}`,
    `workspace.list: ${list.length} rows${truncated ? ' (truncated)' : ''}`
  ]
  for (const w of list.slice(0, 25)) {
    lines.push(`- ${w.id} | ${w.name} | host=${w.hostId ?? 'null'} | ${w.path}`)
  }
  if (list.length > 25) lines.push(`... ${list.length - 25} more`)
  return lines.join('\n')
}

async function runProbe(
  orca: OrcaWorkerApi,
  input: ProbeRequestInput | undefined,
  signal: AbortSignal
): Promise<ProbeResult> {
  const diag: { text?: string } = {}
  const result = await runProbeInner(orca, input, signal, diag)
  return diag.text && result.diagnostics === undefined ? { ...result, diagnostics: diag.text } : result
}

async function runProbeInner(
  orca: OrcaWorkerApi,
  input: ProbeRequestInput | undefined,
  signal: AbortSignal,
  diag: { text?: string }
): Promise<ProbeResult> {
  const startedAt = Date.now()
  const pollIntervalMs =
    typeof input?.pollIntervalMs === 'number' && input.pollIntervalMs > 0
      ? input.pollIntervalMs
      : DEFAULT_POLL_INTERVAL_MS
  const timeoutMs =
    typeof input?.timeoutMs === 'number' && input.timeoutMs > 0
      ? input.timeoutMs
      : DEFAULT_TIMEOUT_MS

  let workspace: ProbeWorkspaceInfo | null = null
  let terminalId: string | null = null
  let lastOutput = ''

  try {
    const context = await orca.host.call('workspace.readContext', undefined, { signal })
    if (!context || !context.workspaceId) {
      return {
        ok: false,
        status: 'error',
        workspace: null,
        elapsedMs: Date.now() - startedAt,
        output: '',
        error: {
          code: 'no_focused_workspace',
          message: 'No focused workspace. Focus a workspace in Orca and run the probe again.'
        }
      }
    }

    const listed = await orca.host.call('workspace.list', undefined, { signal })
    const match = matchWorkspace(context.workspaceId, listed.workspaces)
    const diagnostics = describeMatch(context.workspaceId, match, listed.workspaces, listed.truncated)
    diag.text = diagnostics

    if (match.found) {
      workspace = {
        id: match.found.id,
        name: match.found.name || context.displayName,
        hostId: match.found.hostId,
        path: match.found.path
      }
    } else {
      // Not in workspace.list: still try the focused id with the path its id carries
      // ("<repoId>::<path>"), so the probe can tell whether terminal.create works at all.
      const idPath = pathFromWorkspaceId(context.workspaceId)
      if (!idPath) {
        return {
          ok: false,
          status: 'error',
          workspace: { id: context.workspaceId, name: context.displayName, hostId: null, path: '' },
          elapsedMs: Date.now() - startedAt,
          output: '',
          diagnostics,
          error: {
            code: 'workspace_not_found',
            message: `Focused workspace "${context.workspaceId}" was not found in workspace.list and its id carries no path.`
          }
        }
      }
      workspace = { id: context.workspaceId, name: context.displayName, hostId: null, path: idPath }
    }

    const nonce = createNonce()
    const command = buildProbeCommand(workspace.path, nonce)
    const created = await orca.host.call(
      'terminal.create',
      {
        workspaceId: workspace.id,
        title: 'skill-sync probe',
        command
      },
      { signal }
    )
    terminalId = created.terminalId

    const deadline = Date.now() + timeoutMs
    while (true) {
      if (signal.aborted) {
        return {
          ok: false,
          status: 'error',
          workspace,
          elapsedMs: Date.now() - startedAt,
          output: lastOutput,
          error: {
            code: 'cancelled',
            message: 'Probe request was cancelled.'
          }
        }
      }

      const readResult = await orca.host.call(
        'terminal.read',
        { terminalId, maxLines: READ_MAX_LINES },
        { signal }
      )
      const cleaned = cleanTerminalText(readResult.lines.join('\n'))
      lastOutput = cleaned

      const extracted = extractProbeOutput(cleaned, nonce)
      if (extracted.found) {
        if (extracted.exitCode === 0) {
          return {
            ok: true,
            status: 'ok',
            workspace,
            elapsedMs: Date.now() - startedAt,
            output: extracted.output,
            exitCode: extracted.exitCode
          }
        }
        return {
          ok: false,
          status: 'error',
          workspace,
          elapsedMs: Date.now() - startedAt,
          output: extracted.output,
          exitCode: extracted.exitCode,
          error: {
            code: 'command_failed',
            message: `Probe command exited with status ${extracted.exitCode}.`
          }
        }
      }

      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        return {
          ok: false,
          status: 'timeout',
          workspace,
          elapsedMs: Date.now() - startedAt,
          output: lastOutput,
          error: {
            code: 'timeout',
            message: `Timed out after ${timeoutMs} ms waiting for probe output.`
          }
        }
      }

      await sleep(Math.min(pollIntervalMs, remainingMs), signal)
    }
  } catch (err) {
    const code = errorCodeOf(err, signal.aborted)
    return {
      ok: false,
      status: code === 'timeout' ? 'timeout' : 'error',
      workspace,
      elapsedMs: Date.now() - startedAt,
      output: lastOutput,
      error: {
        code,
        message: errorMessageOf(err)
      }
    }
  } finally {
    if (terminalId !== null) {
      try {
        await orca.host.call('terminal.close', { terminalId })
      } catch (closeErr) {
        orca.log(`skill-sync probe: failed to close terminal ${terminalId}: ${errorMessageOf(closeErr)}`)
      }
    }
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('probe', async (input, { signal }) => runProbe(orca, input, signal))
}
