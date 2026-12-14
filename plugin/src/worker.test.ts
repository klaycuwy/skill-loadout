// Unit tests for Skill Sync T0 probe worker and shell/marker helpers.
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildProbeCommand,
  cleanTerminalText,
  extractProbeOutput,
  posixSingleQuote
} from './probe'
import * as main from './worker'

const WORKSPACE_PATH = '/home/klaycuwy/orca/projects/orca skill'

function extractNonceFromCommand(command: string): string {
  const match = /\bn='([^']+)'/.exec(command)
  assert.ok(match, `Expected nonce assignment in command: ${command}`)
  return match[1]
}

test('posixSingleQuote and buildProbeCommand quote spaces/apostrophes and keep markers out of echo', () => {
  assert.equal(posixSingleQuote(WORKSPACE_PATH), `'/home/klaycuwy/orca/projects/orca skill'`)
  assert.equal(posixSingleQuote(`/tmp/user's dir`), `'/tmp/user'\\''s dir'`)

  const nonce = 'deadbeef12345678'
  const cmd = buildProbeCommand(WORKSPACE_PATH, nonce)
  assert.ok(cmd.includes(`cd '/home/klaycuwy/orca/projects/orca skill'`))
  assert.equal(cmd.includes(`OSK_BEGIN_${nonce}`), false)
  assert.equal(cmd.includes(`OSK_END_${nonce}`), false)
})

test('marker extraction ignores echoed command and strips ANSI noise and CR', () => {
  const nonce = 'a1b2c3d4e5f60708'
  const cmd = buildProbeCommand(WORKSPACE_PATH, nonce)
  const raw = [
    `\x1b[36muser@server\x1b[0m:~$ ${cmd}\r`,
    `\x1b]0;skill-sync probe\x07\x1b[32mOSK_BEGIN_${nonce}\x1b[0m\r`,
    `\x1b[1m${WORKSPACE_PATH}\x1b[0m\r`,
    `v24.24.0\r`,
    `klaycuwy-QiTianM520-D198\r`,
    `\x1b[32mOSK_END_${nonce}:0:END\x1b[0m\r`,
    `user@server:~$ `
  ].join('\n')

  const cleaned = cleanTerminalText(raw)
  const extracted = extractProbeOutput(cleaned, nonce)
  assert.deepEqual(extracted, {
    found: true,
    output: `${WORKSPACE_PATH}\nv24.24.0\nklaycuwy-QiTianM520-D198`,
    exitCode: 0
  })
})

test('probe succeeds across two reads, quotes space in path, ignores echo/ANSI, and closes terminal', async () => {
  let createdCommand = ''
  let readCount = 0

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-remote-1',
        branch: 'main',
        displayName: 'orca skill',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-remote-1',
            kind: 'folder',
            name: 'orca skill',
            path: WORKSPACE_PATH,
            branch: null,
            hostId: 'runtime:linux-server'
          }
        ],
        truncated: false
      },
      'terminal.create': (params: { workspaceId: string; title?: string; command?: string }) => {
        assert.equal(params.workspaceId, 'ws-remote-1')
        assert.equal(params.title, 'skill-sync probe')
        assert.ok(typeof params.command === 'string')
        createdCommand = params.command
        return { terminalId: 'term-42' }
      },
      'terminal.read': (params: { terminalId: string; maxLines?: number }) => {
        assert.equal(params.terminalId, 'term-42')
        readCount += 1
        const nonce = extractNonceFromCommand(createdCommand)
        if (readCount === 1) {
          return {
            lines: [
              `\x1b[35muser@server\x1b[0m:~$ ${createdCommand}\r`,
              `\x1b[32mOSK_BEGIN_${nonce}\x1b[0m\r`,
              `${WORKSPACE_PATH}\r`
            ],
            truncated: false
          }
        }
        return {
          lines: [
            `\x1b[35muser@server\x1b[0m:~$ ${createdCommand}\r`,
            `\x1b[32mOSK_BEGIN_${nonce}\x1b[0m\r`,
            `\x1b[1m${WORKSPACE_PATH}\x1b[0m\r`,
            `v24.24.0\r`,
            `klaycuwy-QiTianM520-D198\r`,
            `\x1b[32mOSK_END_${nonce}:0:END\x1b[0m\r`,
            `user@server:~$ `
          ],
          truncated: false
        }
      },
      'terminal.close': { closed: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const result = await worker.request('probe', { pollIntervalMs: 10, timeoutMs: 2000 })

  assert.equal(result.ok, true)
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.workspace, {
    id: 'ws-remote-1',
    name: 'orca skill',
    hostId: 'runtime:linux-server',
    path: WORKSPACE_PATH
  })
  assert.equal(result.output, `${WORKSPACE_PATH}\nv24.24.0\nklaycuwy-QiTianM520-D198`)
  assert.equal(result.exitCode, 0)
  assert.equal(result.error, undefined)
  assert.equal(typeof result.elapsedMs, 'number')
  assert.ok(createdCommand.includes(`cd '${WORKSPACE_PATH}'`))
  assert.equal(readCount, 2)
  assert.deepEqual(host.callsOf('terminal.close'), [{ terminalId: 'term-42' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('timeout path returns timeout status with last output and still calls terminal.close', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-remote-1',
        branch: 'main',
        displayName: 'orca skill',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-remote-1',
            kind: 'folder',
            name: 'orca skill',
            path: WORKSPACE_PATH,
            branch: null,
            hostId: 'runtime:linux-server'
          }
        ],
        truncated: false
      },
      'terminal.create': { terminalId: 'term-timeout' },
      'terminal.read': {
        lines: ['\x1b[33mstill starting shell...\x1b[0m\r'],
        truncated: false
      },
      'terminal.close': { closed: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const result = await worker.request('probe', { pollIntervalMs: 10, timeoutMs: 50 })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'timeout')
  assert.equal(result.error?.code, 'timeout')
  assert.equal(result.output, 'still starting shell...')
  assert.deepEqual(host.callsOf('terminal.close'), [{ terminalId: 'term-timeout' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('terminal.read error still calls terminal.close', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-remote-1',
        branch: 'main',
        displayName: 'orca skill',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-remote-1',
            kind: 'folder',
            name: 'orca skill',
            path: WORKSPACE_PATH,
            branch: null,
            hostId: 'runtime:linux-server'
          }
        ],
        truncated: false
      },
      'terminal.create': { terminalId: 'term-err' },
      'terminal.read': () => {
        throw hostError('action_failed', 'terminal disconnected')
      },
      'terminal.close': { closed: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const result = await worker.request('probe', { pollIntervalMs: 10, timeoutMs: 500 })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'error')
  assert.equal(result.error?.code, 'action_failed')
  assert.match(result.error?.message ?? '', /terminal disconnected/)
  assert.deepEqual(host.callsOf('terminal.close'), [{ terminalId: 'term-err' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('no focused workspace returns a clear error without opening a terminal', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null
    }
  })

  const worker = await mountWorker(main, { host })
  const result = await worker.request('probe')

  assert.equal(result.ok, false)
  assert.equal(result.status, 'error')
  assert.equal(result.workspace, null)
  assert.equal(result.error?.code, 'no_focused_workspace')
  assert.equal(host.callsOf('terminal.create').length, 0)
  assert.equal(host.callsOf('terminal.close').length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('non-zero exit status returns command_failed error with captured output and closes terminal', async () => {
  let createdCommand = ''
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-remote-1',
        branch: 'main',
        displayName: 'orca skill',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-remote-1',
            kind: 'folder',
            name: 'orca skill',
            path: '/nonexistent/path',
            branch: null,
            hostId: 'runtime:linux-server'
          }
        ],
        truncated: false
      },
      'terminal.create': (params: { command?: string }) => {
        createdCommand = params.command ?? ''
        return { terminalId: 'term-exit1' }
      },
      'terminal.read': () => {
        const nonce = extractNonceFromCommand(createdCommand)
        return {
          lines: [
            `OSK_BEGIN_${nonce}`,
            `sh: cd: /nonexistent/path: No such file or directory`,
            `OSK_END_${nonce}:1:END`
          ],
          truncated: false
        }
      },
      'terminal.close': { closed: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const result = await worker.request('probe', { pollIntervalMs: 10, timeoutMs: 500 })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'error')
  assert.equal(result.exitCode, 1)
  assert.equal(result.error?.code, 'command_failed')
  assert.equal(result.output, 'sh: cd: /nonexistent/path: No such file or directory')
  assert.deepEqual(host.callsOf('terminal.close'), [{ terminalId: 'term-exit1' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('matchWorkspace falls back from id to path carried in the id', () => {
  const focused = '429bc7e6-4094-491c-b608-ec89900df349::/home/klaycuwy/orca/projects/orca skill'
  const remote = {
    id: 'runtime:env1:429bc7e6-4094-491c-b608-ec89900df349::/home/klaycuwy/orca/projects/orca skill',
    name: 'main',
    path: WORKSPACE_PATH,
    hostId: 'runtime:env1'
  }
  const other = { id: 'x::/tmp/other', name: 'other', path: '/tmp/other', hostId: 'local' }
  assert.equal(main.pathFromWorkspaceId(focused), WORKSPACE_PATH)
  assert.equal(main.pathFromWorkspaceId('folder:5de15df3'), null)
  assert.equal(main.matchWorkspace(focused, [other, remote]).how, 'id suffix')
  const byPath = main.matchWorkspace(focused, [other, { ...remote, id: 'renamed-id' }])
  assert.equal(byPath.how, 'path from id')
  assert.equal(byPath.found?.id, 'renamed-id')
  assert.equal(main.matchWorkspace(focused, [other]).found, null)
  assert.ok(main.describeMatch(focused, main.matchWorkspace(focused, [other]), [other], false).includes('x::/tmp/other'))
})
