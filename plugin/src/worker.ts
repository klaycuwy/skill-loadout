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

async function runProbe(
  orca: OrcaWorkerApi,
  input: ProbeRequestInput | undefined,
  signal: AbortSignal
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
    const found = listed.workspaces.find((item) => item.id === context.workspaceId)
    if (!found) {
      return {
        ok: false,
        status: 'error',
        workspace: {
          id: context.workspaceId,
          name: context.displayName,
          hostId: null,
          path: ''
        },
        elapsedMs: Date.now() - startedAt,
        output: '',
        error: {
          code: 'workspace_not_found',
          message: `Focused workspace "${context.workspaceId}" was not found in workspace.list.`
        }
      }
    }

    workspace = {
      id: found.id,
      name: found.name || context.displayName,
      hostId: found.hostId,
      path: found.path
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
