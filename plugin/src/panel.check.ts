// Scenarios for `orca plugin check` covering initial, success, error, and timeout states.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  succeeded: {
    storage: {
      lastProbeResult: {
        ok: true,
        status: 'ok',
        workspace: {
          id: 'ws-remote-1',
          name: 'orca skill',
          hostId: 'runtime:linux-server',
          path: '/home/klaycuwy/orca/projects/orca skill'
        },
        elapsedMs: 412,
        output:
          '/home/klaycuwy/orca/projects/orca skill\nv24.24.0\nklaycuwy-QiTianM520-D198',
        exitCode: 0
      }
    }
  },
  failed: {
    storage: {
      lastProbeResult: {
        ok: false,
        status: 'error',
        workspace: {
          id: 'ws-remote-1',
          name: 'orca skill',
          hostId: 'runtime:linux-server',
          path: '/home/klaycuwy/orca/projects/orca skill'
        },
        elapsedMs: 120,
        output: 'bash: cd: /missing: No such file or directory',
        exitCode: 1,
        error: {
          code: 'command_failed',
          message: 'Probe command exited with status 1.'
        }
      }
    }
  },
  timedOut: {
    storage: {
      lastProbeResult: {
        ok: false,
        status: 'timeout',
        workspace: {
          id: 'ws-remote-1',
          name: 'orca skill',
          hostId: 'runtime:linux-server',
          path: '/home/klaycuwy/orca/projects/orca skill'
        },
        elapsedMs: 20001,
        output: 'OSK_BEGIN_abc123\n/home/klaycuwy/orca/projects/orca skill',
        error: {
          code: 'timeout',
          message: 'Timed out after 20000 ms waiting for probe output.'
        }
      }
    }
  }
})
