import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { assert, test } from 'orca/testing'
import { createFakeOrca, sentinel } from './fakeOrca'
import { createOrcaCli } from './orcaCli'
import { createSerialQueue, runInWorkspace, withSentinel } from './remote'
import { buildSkillCommand, parseFrame } from './skills'
import { cleanTerminalLines } from './shell'
import { frameLines } from './fakeOrca'

const TARGET = { workspaceId: 'r::/srv/w', path: '/srv/w', environment: 'e' }

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (err) {
    return (err as { code?: string }).code ?? String(err)
  }
  return 'resolved'
}

test('frame markers match whole lines only, through ANSI, CR and prompt noise', () => {
  const nonce = 'abc123'
  const payload = { ok: true, text: 'héllo '.repeat(30) }
  const command = withSentinel(
    buildSkillCommand({ subcommand: 'list' }, { workspacePath: '/srv/w', nonce }),
    nonce
  )
  assert.ok(!command.includes(`OSK_DONE_${nonce}`))
  assert.ok(!command.includes(`ORCA-SKILL-BEGIN ${nonce}`))

  const frame = frameLines(nonce, payload, 2)
  const lines = cleanTerminalLines([
    `\x1b[36muser@server\x1b[0m:~$ ${command}\r`,
    `\x1b]0;skill-sync\x07\x1b[32m${frame[0]}\x1b[0m\r`,
    `${frame[1]}\r\n${frame[2]}`,
    '[1]+  Done   some job',
    ...frame.slice(3),
    'user@server:~$ '
  ])
  assert.deepEqual(parseFrame(lines, nonce), { kind: 'ok', exitCode: 2, payload })
  assert.deepEqual(parseFrame(lines.slice(0, 3), nonce), { kind: 'none' })
  assert.deepEqual(parseFrame([command], nonce), { kind: 'none' })
  assert.deepEqual(parseFrame(lines.slice(2), nonce), { kind: 'truncated' })
})

test('bash receives a path with spaces, an apostrophe and shell syntax unchanged', () => {
  const workspacePath = "/srv/bob's work space/$(rm -rf x); %y & `z` \"q\" !"
  const command = buildSkillCommand(
    { subcommand: 'enable', names: ['alpha'] },
    { workspacePath, nonce: 'abc123' }
  )
  const out = execFileSync('bash', ['-c', `printf '%s\\n' ${command}`], {
    encoding: 'utf8',
    env: { HOME: '/home/a b', PATH: process.env.PATH }
  })
  assert.deepEqual(out.split('\n').slice(0, -1), [
    '/home/a b/.orca-skill-library/bin/orca-skill',
    'enable',
    '--workspace',
    workspacePath,
    '--frame',
    'abc123',
    '--gzip',
    '--',
    'alpha'
  ])
})

test('bash receives global set category with spaces, CJK, apostrophe and shell syntax unchanged', () => {
  const category = "00 通用辅助 'quoted' $(echo hi)"
  const command = buildSkillCommand(
    { subcommand: 'global', action: 'set', category, global: true },
    { workspacePath: '/srv/w', nonce: 'abc123' }
  )
  const out = execFileSync('bash', ['-c', `printf '%s\\n' ${command}`], {
    encoding: 'utf8',
    env: { HOME: '/home/u', PATH: process.env.PATH }
  })
  assert.deepEqual(out.split('\n').slice(0, -1), [
    '/home/u/.orca-skill-library/bin/orca-skill',
    'global',
    'set',
    '--workspace',
    '/srv/w',
    '--frame',
    'abc123',
    '--gzip',
    '--',
    category,
    'on'
  ])
})

test('control characters and oversized commands are refused', () => {
  const build = (workspacePath: string, names: string[]) => () =>
    buildSkillCommand({ subcommand: 'enable', names }, { workspacePath, nonce: 'n' })
  assert.throws(build('/a\nb', ['x']), /control characters/)
  assert.throws(build('/a\tb', ['x']), /control characters/)
  assert.throws(build('/a', Array.from({ length: 30 }, (_, i) => `${'n'.repeat(200)}${i}`)), /Too many/)
})

test('abort while polling closes the terminal and retries close even after abort', async () => {
  const controller = new AbortController()
  let closeAttempts = 0
  const fake = createFakeOrca({ onRead: (count) => void (count === 2 && controller.abort()) })
  const code = await codeOf(
    runInWorkspace(TARGET, 'true', {
      cli: createOrcaCli(async (args, options) => {
        if (args[1] === 'close') {
          closeAttempts += 1
          if (closeAttempts === 1) {
            return {
              stdout: JSON.stringify({
                ok: false,
                error: { code: 'remote_runtime_unavailable', message: 'relay hiccup' }
              }),
              stderr: '',
              exitCode: 1
            }
          }
        }
        return fake.runner(args, options)
      }),
      timeoutMs: 5000,
      pollIntervalMs: 5,
      connectRetryDelaysMs: [1, 1],
      signal: controller.signal
    })
  )
  assert.equal(code, 'cancelled')
  // Wait briefly for the detached retry to finish closing the tab.
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(closeAttempts, 2)
  assert.deepEqual(fake.closed, ['term_1'])
})

test('abort during terminal create still learns the handle and closes it', async () => {
  const controller = new AbortController()
  const fake = createFakeOrca()
  const code = await codeOf(
    runInWorkspace(TARGET, 'true', {
      cli: createOrcaCli(async (args, options) => {
        if (args[1] === 'create') {
          assert.equal(options.signal, undefined)
          controller.abort()
        }
        return fake.runner(args, options)
      }),
      timeoutMs: 5000,
      signal: controller.signal
    })
  )
  assert.equal(code, 'cancelled')
  assert.deepEqual(fake.verbs(), ['terminal create', 'terminal close'])
})

test('a failing read still closes the terminal', async () => {
  const fake = createFakeOrca()
  const code = await codeOf(
    runInWorkspace(TARGET, 'true', {
      cli: createOrcaCli(async (args, options) => {
        if (args[1] === 'read') return { stdout: 'garbage', stderr: 'boom', exitCode: 1 }
        return fake.runner(args, options)
      }),
      timeoutMs: 5000
    })
  )
  assert.equal(code, 'orca_cli_failed')
  assert.deepEqual(fake.closed, ['term_1'])
})

test('a create that times out is not retried', async () => {
  let creates = 0
  const code = await codeOf(
    runInWorkspace(TARGET, 'true', {
      cli: {
        call: async () => {
          creates += 1
          throw Object.assign(new Error('slow'), { code: 'orca_cli_timeout' })
        }
      },
      timeoutMs: 100
    })
  )
  assert.equal(code, 'orca_cli_timeout')
  assert.equal(creates, 1)
})

test('the queue runs one task at a time and drops tasks aborted while waiting', async () => {
  const queue = createSerialQueue()
  const log: string[] = []
  let release = (): void => {}
  const first = queue(async () => {
    log.push('first start')
    await new Promise<void>((resolve) => (release = resolve))
    log.push('first end')
    throw new Error('first failed')
  })
  const controller = new AbortController()
  const second = queue(async () => log.push('second ran'), controller.signal)
  const third = queue(async () => log.push('third ran'))
  controller.abort()
  assert.equal(await codeOf(second), 'cancelled')
  assert.deepEqual(log, ['first start'])
  release()
  await codeOf(first)
  await third
  assert.deepEqual(log, ['first start', 'first end', 'third ran'])
})

test('a command without a trailing newline still completes', async () => {
  const fake = createFakeOrca({ script: ({ nonce }) => [{ tail: [`partial${sentinel(nonce, 3)}`] }] })
  const output = await runInWorkspace(TARGET, 'printf partial', {
    cli: createOrcaCli(fake.runner),
    timeoutMs: 1000
  })
  assert.equal(output.exitCode, 3)
})

test('a call that could not reach the server is retried; other failures are not', async () => {
  const { SkillSyncError } = await import('./errors')
  const { withConnectRetry } = await import('./remote')
  let calls = 0
  const flaky = withConnectRetry(
    {
      async call() {
        calls += 1
        if (calls < 3) throw new SkillSyncError('remote_runtime_unavailable', 'host did not answer')
        return { ok: true }
      }
    },
    undefined,
    [1, 1, 1]
  )
  assert.deepEqual(await flaky.call(['terminal', 'create'], { timeoutMs: 10 }), { ok: true })
  assert.equal(calls, 3)

  let downCalls = 0
  const down = withConnectRetry(
    {
      async call() {
        downCalls += 1
        throw new SkillSyncError('remote_runtime_unavailable', 'host did not answer')
      }
    },
    undefined,
    [1, 1]
  )
  assert.equal(await codeOf(down.call(['terminal', 'create'], { timeoutMs: 10 })), 'remote_runtime_unavailable')
  assert.equal(downCalls, 3)

  let otherCalls = 0
  const other = withConnectRetry(
    {
      async call() {
        otherCalls += 1
        throw new SkillSyncError('orca_cli_failed', 'refused')
      }
    },
    undefined,
    [1, 1]
  )
  assert.equal(await codeOf(other.call(['terminal', 'create'], { timeoutMs: 10 })), 'orca_cli_failed')
  assert.equal(otherCalls, 1)
})

test('parseFrame reads gzipped (--gzip) and plain frames alike', () => {
  const payload = { ok: true, command: 'list', note: '中文 skill' }
  const lines = (body: Buffer) => [
    'ORCA-SKILL-BEGIN n1',
    ...(body.toString('base64').match(/.{1,64}/g) ?? []),
    'ORCA-SKILL-END n1 0'
  ]
  const json = Buffer.from(JSON.stringify(payload))
  for (const body of [json, gzipSync(json)]) {
    const frame = parseFrame(lines(body), 'n1')
    assert.equal(frame.kind, 'ok')
    if (frame.kind === 'ok') assert.deepEqual(frame.payload, payload)
  }
})

test('install commands pass the link and chosen names as single words', () => {
  const url = "https://github.com/acme/skills/tree/main/a b'$(x)"
  const scan = buildSkillCommand({ subcommand: 'install', url }, { workspacePath: '/w', nonce: 'n1' })
  const scanOut = execFileSync('bash', ['-c', `printf '%s\\n' ${scan}`], {
    encoding: 'utf8',
    env: { HOME: '/h', PATH: process.env.PATH }
  })
  assert.deepEqual(scanOut.split('\n').slice(-3, -1), ['--', url])

  const token = 'a'.repeat(24)
  const inst = buildSkillCommand(
    { subcommand: 'install', from: token, names: ['alpha', 'beta'], replace: true },
    { workspacePath: '/w', nonce: 'n1' }
  )
  const instOut = execFileSync('bash', ['-c', `printf '%s\\n' ${inst}`], {
    encoding: 'utf8',
    env: { HOME: '/h', PATH: process.env.PATH }
  })
  assert.deepEqual(instOut.split('\n').slice(1, 5), ['install', '--from', token, '--replace'])
  assert.deepEqual(instOut.split('\n').slice(-4, -1), ['--', 'alpha', 'beta'])

  assert.throws(
    () => buildSkillCommand({ subcommand: 'install', url: 'a\nb' }, { workspacePath: '/w', nonce: 'n' }),
    /GitHub link/
  )
  assert.throws(
    () =>
      buildSkillCommand(
        { subcommand: 'install', from: '../x', names: ['a'] },
        { workspacePath: '/w', nonce: 'n' }
      ),
    /token/
  )
})
