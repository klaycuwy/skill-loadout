// Scenarios for `orca plugin check`. Requests are stubbed so no `orca` process is started.
import { defineCheck } from 'orca/testing'

const target = {
  workspaceId: 'r::/home/klaycuwy/orca/projects/orca skill',
  name: 'orca skill',
  path: '/home/klaycuwy/orca/projects/orca skill',
  location: 'remote',
  environment: '07275649-590d-4845-b861-a9623e026425',
  environmentName: '100.119.10.86'
} as const

export default defineCheck({
  ready: {
    requests: { 'skills.target': () => ({ ok: true, target }) }
  },
  ambiguous: {
    requests: {
      'skills.target': () => ({
        ok: false,
        target: { ...target, environment: null, environmentName: null },
        error: { code: 'environment_ambiguous', message: 'Several Orca servers are saved (a, b).' }
      })
    }
  },
  noWorkspace: {
    results: { 'workspace.readContext': null }
  }
})
