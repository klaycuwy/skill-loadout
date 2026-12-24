import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { assert, test } from 'orca/testing'
import { createFakeOrca, sentinel } from './fakeOrca'
import { createOrcaCli } from './orcaCli'
import {
  createSerialQueue,
  resetTerminalSweepForTests,
  runInWorkspace,
  skillSyncTabHandles,
  withSentinel
} from './remote'
import { SkillSyncError } from './errors'
import { buildSkillCommand, parseFrame } from './skills'
import { cleanTerminalLines } from './shell'
import { frameLines } from './fakeOrca'

/**
 * The bash that checks our quoting; the server that receives these commands always has one. Git for
 * Windows ships bash but does not put it on PATH, and a bare `bash` there may be WSL, which sees
 * neither the arguments nor the environment the same way. Null when there is none.
 */
function findBash(): string | null {
  if (process.platform !== 'win32') return 'bash'
  try {
    // <Git>/mingw64/libexec/git-core
    const core = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
    const bash = path.resolve(core, '../../../bin/bash.exe')
    return existsSync(bash) ? bash : null
  } catch {
    return null
  }
}
const BASH = findBash()
const NEEDS_BASH = { skip: BASH === null && 'no bash: install Git for Windows to run it' }

const TARGET = { workspaceId: 'r::/srv/w', path: '/srv/w', environment: 'e' }

async function waitFor(check: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time')
    await new Promise((r) => setTimeout(r, 2))
  }
}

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

test('bash receives a path with spaces, an apostrophe and shell syntax unchanged', NEEDS_BASH, () => {
  const workspacePath = "/srv/bob's work space/$(rm -rf x); %y & `z` \"q\" !"
  const command = buildSkillCommand(
    { subcommand: 'enable', names: ['alpha'] },
    { workspacePath, nonce: 'abc123' }
  )
  const out = execFileSync(BASH!, ['-c', `printf '%s\\n' ${command}`], {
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

test('bash receives global set category with spaces, CJK, apostrophe and shell syntax unchanged', NEEDS_BASH, () => {
  const category = "00 通用辅助 'quoted' $(echo hi)"
  const command = buildSkillCommand(
    { subcommand: 'global', action: 'set', category, global: true },
    { workspacePath: '/srv/w', nonce: 'abc123' }
  )
  const out = execFileSync(BASH!, ['-c', `printf '%s\\n' ${command}`], {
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

test('abort while polling closes the terminal, retrying a close that failed in transit', async () => {
  resetTerminalSweepForTests()
  const controller = new AbortController()
  let closeAttempts = 0
  const fake = createFakeOrca({ onRead: (count) => void (count === 2 && controller.abort()) })
  const code = await codeOf(
    runInWorkspace(TARGET, 'true', {
      cli: createOrcaCli(async (args, options) => {
        if (args[1] === 'close' && ++closeAttempts === 1) {
          // No JSON envelope: the request may never have arrived, so it is worth another try.
          return { stdout: '', stderr: 'connection reset', exitCode: 1 }
        }
        return fake.runner(args, options)
      }),
      timeoutMs: 5000,
      pollIntervalMs: 5,
      connectRetryDelaysMs: [],
      closeRetryDelaysMs: [1],
      signal: controller.signal
    })
  )
  assert.equal(code, 'cancelled')
  await waitFor(() => fake.closed.length === 1)
  assert.equal(closeAttempts, 2)
  assert.deepEqual(fake.closed, ['term_1'])
})

/** One `skill-sync` tab per handle, plus an unrelated shell tab, as `terminal list` shows them. */
function listing(rows: { handle: string; title?: string; preview?: string; lastOutputAt?: number }[]) {
  return {
    terminals: rows.map((r) => ({
      handle: r.handle,
      title: 'user@server: ~',
      preview: r.preview ?? '',
      lastOutputAt: r.lastOutputAt ?? Date.now()
    })),
    visualLayouts: [
      {
        worktreeId: TARGET.workspaceId,
        root: {
          type: 'group',
          tabs: rows.map((r) => ({
            tabId: `tab_${r.handle}`,
            title: r.title ?? 'skill-sync',
            panes: { type: 'terminal', handle: r.handle, title: 'user@server: ~' }
          }))
        }
      }
    ]
  }
}

test('leftover skill-sync tabs are closed once finished or long quiet; running ones and other tabs stay', async () => {
  resetTerminalSweepForTests()
  const old = Date.now() - 10 * 60_000
  const fake = createFakeOrca({
    script: ({ nonce }) => [{ tail: [sentinel(nonce)] }],
    leftovers: ['done', 'quiet', 'busy', 'shell'],
    terminalList: () =>
      listing([
        { handle: 'done', preview: `$ x\nOSK_DONE_abc123:0\nuser@server:~$` },
        { handle: 'quiet', preview: 'stuck', lastOutputAt: old },
        { handle: 'busy', preview: 'still working' },
        { handle: 'shell', title: 'bash', preview: 'OSK_DONE_abc123:0', lastOutputAt: old }
      ])
  })
  const run = () =>
    runInWorkspace(TARGET, 'true', { cli: createOrcaCli(fake.runner), timeoutMs: 5000, pollIntervalMs: 5 })

  await run()
  await waitFor(() => fake.closed.length === 3)
  assert.deepEqual([...fake.closed].sort(), ['done', 'quiet', 'term_1'])
  const list = fake.calls.find((a) => a[1] === 'list')
  assert.deepEqual(list, [
    'terminal', 'list', '--environment', 'e', '--worktree', `id:${TARGET.workspaceId}`,
    '--include-visual-layouts', '--json'
  ])

  // A second run soon after does not list again.
  await run()
  await waitFor(() => fake.closed.includes('term_2'))
  assert.equal(fake.calls.filter((a) => a[1] === 'list').length, 1)
})

test('a terminal whose create timed out is found by title and closed later', async () => {
  resetTerminalSweepForTests()
  let leaked = ''
  const fake = createFakeOrca({
    terminalList: () => (leaked ? listing([{ handle: leaked, preview: 'OSK_DONE_ffff:0' }]) : listing([]))
  })
  const code = await codeOf(
    runInWorkspace(TARGET, 'true', {
      cli: createOrcaCli(async (args, options) => {
        if (args[1] === 'create') {
          // The server opened the terminal, but its answer came too late.
          await fake.runner(args, options)
          leaked = 'term_1'
          throw new SkillSyncError('orca_cli_timeout', '`orca` did not answer within 30000 ms.')
        }
        return fake.runner(args, options)
      }),
      timeoutMs: 5000,
      pollIntervalMs: 5,
      sweepAfterCreateTimeoutMs: 1
    })
  )
  assert.equal(code, 'orca_cli_timeout')
  await waitFor(() => fake.closed.length === 1)
  assert.deepEqual(fake.closed, ['term_1'])
})

test('skill-sync tabs are found inside split panes', () => {
  const handles = skillSyncTabHandles([
    {
      root: {
        type: 'split',
        children: [
          { type: 'group', tabs: [{ title: 'skill-sync', panes: { type: 'split', children: [
            { type: 'terminal', handle: 'a' }, { type: 'terminal', handle: 'b' }
          ] } }] },
          { type: 'group', tabs: [{ title: 'bash', panes: { type: 'terminal', handle: 'c' } }] },
          // v1.1.0 renamed the tab; both the new and the old title are ours.
          { type: 'group', tabs: [{ title: 'skill-loadout', panes: { type: 'terminal', handle: 'd' } }] }
        ]
      }
    }
  ])
  assert.deepEqual(handles, ['a', 'b', 'd'])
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

test('install commands pass the link and chosen names as single words', NEEDS_BASH, () => {
  const url = "https://github.com/acme/skills/tree/main/a b'$(x)"
  const scan = buildSkillCommand({ subcommand: 'install', url }, { workspacePath: '/w', nonce: 'n1' })
  const scanOut = execFileSync(BASH!, ['-c', `printf '%s\\n' ${scan}`], {
    encoding: 'utf8',
    env: { HOME: '/h', PATH: process.env.PATH }
  })
  assert.deepEqual(scanOut.split('\n').slice(-3, -1), ['--', url])

  const token = 'a'.repeat(24)
  const inst = buildSkillCommand(
    { subcommand: 'install', from: token, names: ['alpha', 'beta'], replace: true },
    { workspacePath: '/w', nonce: 'n1' }
  )
  const instOut = execFileSync(BASH!, ['-c', `printf '%s\\n' ${inst}`], {
    encoding: 'utf8',
    env: { HOME: '/h', PATH: process.env.PATH }
  })
  assert.deepEqual(instOut.split('\n').slice(1, 5), ['install', '--from', token, '--replace'])
  assert.deepEqual(instOut.split('\n').slice(-4, -1), ['--', 'alpha', 'beta'])
})

test('install commands refuse links and tokens that are not single safe words', () => {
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

/**
 * Runs one command that finishes `readyAtMs` after its terminal opened, on a clock that only the
 * waits between reads move forward, so the numbers do not depend on how busy this machine is.
 */
async function pollingOf(
  readyAtMs: number,
  exited = false
): Promise<{ reads: number; doneAtMs: number; waits: number[]; code: string }> {
  resetTerminalSweepForTests()
  const realSetTimeout = globalThis.setTimeout
  const waits: number[] = []
  let now = 0
  let reads = 0
  let nonce = ''
  // Only the waits between reads are this short; cleanup timers are longer and stay real.
  globalThis.setTimeout = ((fn: () => void, ms = 0, ...rest: unknown[]) => {
    if (ms > 300) return (realSetTimeout as (...a: unknown[]) => unknown)(fn, ms, ...rest)
    waits.push(ms)
    now += ms
    return realSetTimeout(fn, 0)
  }) as typeof setTimeout
  try {
    const fake = createFakeOrca({ script: (run) => ((nonce = run.nonce), []) })
    const code = await codeOf(
      runInWorkspace(TARGET, 'true', {
        cli: createOrcaCli(async (args, options) => {
          if (args[1] !== 'read') return fake.runner(args, options)
          reads += 1
          const terminal = {
            tail: now >= readyAtMs ? [sentinel(nonce)] : [],
            nextCursor: '0',
            latestCursor: '0',
            status: exited ? 'exited' : 'running'
          }
          return { stdout: JSON.stringify({ id: '1', ok: true, result: { terminal } }), stderr: '', exitCode: 0 }
        }),
        timeoutMs: 60_000
      })
    )
    return { reads, doneAtMs: now, waits, code }
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
}

test('a command that just misses the first read is picked up soon, not a whole interval later', async () => {
  const missed = await pollingOf(5)
  assert.equal(missed.code, 'resolved')
  assert.ok(missed.doneAtMs <= 60, `answered after ${missed.doneAtMs} ms`)
  // Wherever a short command ends, it waits at most 150 ms more than it needed.
  for (const ready of [61, 100, 161, 250, 310]) {
    const { doneAtMs } = await pollingOf(ready)
    assert.ok(doneAtMs - ready <= 150, `ready at ${ready} ms, answered at ${doneAtMs} ms`)
  }
})

test('a long command costs at most two more reads than one read every 300 ms', async () => {
  for (const ready of [3_000, 30_000]) {
    const { reads, waits } = await pollingOf(ready)
    const steady = Math.ceil(ready / 300) + 1
    assert.ok(reads <= steady + 2, `${ready} ms: ${reads} reads, ${steady} at a steady 300 ms`)
    assert.ok(waits.slice(3).every((ms) => ms === 300), waits.join(' '))
  }
})

test('after the terminal exited, its last lines still get the full 300 ms to arrive', async () => {
  const late = await pollingOf(290, true)
  assert.equal(late.code, 'resolved')
  assert.deepEqual(late.waits, [300])
  assert.equal((await pollingOf(5_000, true)).code, 'terminal_exited')
})
