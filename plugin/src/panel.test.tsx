// Component panel tests for Skill Sync T0 probe UI.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

test('runs probe and displays workspace details and captured output', async () => {
  const host = mockHost({
    requests: {
      probe: () => ({
        ok: true,
        status: 'ok' as const,
        workspace: {
          id: 'ws-remote-1',
          name: 'orca skill',
          hostId: 'runtime:linux-server',
          path: '/home/klaycuwy/orca/projects/orca skill'
        },
        elapsedMs: 321,
        output: '/home/klaycuwy/orca/projects/orca skill\nv24.24.0\nklaycuwy-QiTianM520-D198',
        exitCode: 0
      })
    }
  })

  view = await mount(panel, { host })
  assert.ok(view.find({ text: /No probe run yet/ }))

  await view.press({ text: 'Run probe' })

  assert.ok(view.find({ text: 'ok' }))
  assert.ok(view.find({ text: /runtime:linux-server/ }))
  assert.ok(view.find({ text: /321 ms/ }))
  assert.ok(view.find({ type: 'CodeView' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows error code, message, and last terminal output on failure', async () => {
  const host = mockHost({
    requests: {
      probe: () => ({
        ok: false,
        status: 'timeout' as const,
        workspace: {
          id: 'ws-remote-1',
          name: 'orca skill',
          hostId: 'runtime:linux-server',
          path: '/home/klaycuwy/orca/projects/orca skill'
        },
        elapsedMs: 20001,
        output: 'partial shell output',
        error: {
          code: 'timeout',
          message: 'Timed out after 20000 ms waiting for probe output.'
        }
      })
    }
  })

  view = await mount(panel, { host })
  await view.press({ text: 'Run probe' })

  assert.ok(view.find({ type: 'Callout', text: /Timed out after 20000 ms/ }))
  assert.ok(view.find({ type: 'CodeView' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})
