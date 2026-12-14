// Shared panel <-> worker protocol for the Skill Sync T0 probe plugin.

export type ProbeStatus = 'ok' | 'error' | 'timeout'

export type ProbeWorkspaceInfo = {
  id: string
  name: string
  hostId: string | null
  path: string
}

export type ProbeErrorInfo = {
  code: string
  message: string
}

export type ProbeRequestInput = {
  timeoutMs?: number
  pollIntervalMs?: number
}

export type ProbeResult = {
  ok: boolean
  status: ProbeStatus
  workspace: ProbeWorkspaceInfo | null
  elapsedMs: number
  output: string
  exitCode?: number | null
  error?: ProbeErrorInfo
  /** How the focused workspace was matched in workspace.list, plus what the list held. */
  diagnostics?: string
}

declare module 'orca' {
  interface PluginRequests {
    /** Runs a shell probe in the focused workspace and captures its output. */
    probe: {
      input: ProbeRequestInput | undefined
      output: ProbeResult
    }
  }
}
