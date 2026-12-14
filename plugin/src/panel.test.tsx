import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'

let view: TestPanel | undefined
afterEach(async () => {
  await view?.unmount()
  view = undefined
})

const target = {
  workspaceId: 'r::/srv/w',
  name: 'orca skill',
  path: '/srv/w',
  location: 'remote' as const,
  environment: 'env-1',
  environmentName: '100.119.10.86'
}

test('shows the resolved target, then the raw skills.list result', async () => {
  const host = mockHost({
    requests: {
      'skills.target': () => ({ ok: true, target }),
      'skills.list': () => ({
        ok: true,
        target,
        result: { ok: true, command: 'list', workspace: '/srv/w', library: '/lib', errors: [] }
      })
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: /100\.119\.10\.86/ }))
  assert.equal(view.find({ type: 'CodeView' }), null)

  await view.press({ text: 'List skills' })
  assert.ok(view.find({ type: 'CodeView' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows the error code and message', async () => {
  const host = mockHost({
    requests: {
      'skills.target': () => ({
        ok: false,
        target: null,
        error: { code: 'no_focused_workspace', message: 'No workspace is focused in Orca.' }
      })
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout', text: /No workspace is focused/ }))
  assert.deepEqual(view.errors, [])
})
