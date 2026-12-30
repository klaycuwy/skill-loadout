import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  createFakeOrca,
  flag,
  frameLines,
  makeGlobalResultFixture,
  makeListResultFixture,
  makeSkillFixture,
  sentinel,
  type FakeOrcaOptions
} from './fakeOrca'
import { createActivate, isUsableFailedResult, type WorkerDeps } from './worker'
import { createOrcaCli } from './orcaCli'
import { pathFromWorkspaceId, resolveTarget } from './target'
import { resetTerminalSweepForTests } from './remote'

const PATH = "/home/alice/projects/bob's orca skill"
const REPO = '429bc7e6-4094-491c-b608-ec89900df349'
const ID = `${REPO}::${PATH}`
const LIST = { ok: true, command: 'list', skills: [{ name: 'alpha', enabled: false }], errors: [] }

type Row = { id: string; path: string; hostId: string | null }

async function start(
  fakeOptions: FakeOrcaOptions = {},
  setup: {
    rows?: Row[]
    focused?: string | null
    settings?: Record<string, string>
    deps?: WorkerDeps
  } = {}
) {
  resetTerminalSweepForTests()
  const fake = createFakeOrca({ environments: [{ id: 'env-1', name: 'server' }], ...fakeOptions })
  const focused = setup.focused === undefined ? ID : setup.focused
  const host = mockHost({
    settings: setup.settings ?? {},
    results: {
      'workspace.readContext':
        focused === null
          ? null
          : { workspaceId: focused, branch: 'main', displayName: 'orca skill', terminals: [] },
      'workspace.list': {
        workspaces: (setup.rows ?? []).map((row) => ({
          ...row,
          kind: 'folder',
          name: 'row',
          branch: null
        })),
        truncated: false
      }
    }
  })
  const module = {
    default: createActivate({ createRunner: () => fake.runner, pollIntervalMs: 5, ...setup.deps })
  }
  const worker = await mountWorker(module, { host })
  return { fake, host, worker }
}

/** A well-behaved server: echo, frame and sentinel in one read. */
const answers = (payload: unknown, status = 0): FakeOrcaOptions => ({
  script: ({ command, nonce }) => [
    { tail: [`$ ${command}`, ...frameLines(nonce, payload, status), sentinel(nonce, status)] }
  ]
})

test('skills.list sends the documented argument arrays and returns the decoded JSON', async () => {
  const { fake, worker } = await start(answers(LIST))
  const response = await worker.request('skills.list')

  assert.equal(response.ok, true)
  assert.deepEqual(response.result, LIST)
  assert.deepEqual(response.target, {
    workspaceId: ID,
    name: 'orca skill',
    path: PATH,
    location: 'remote',
    environment: 'env-1',
    environmentName: 'server'
  })
  const command = fake.commands[0]
  const nonce = /--frame '([0-9a-f]{24})'/.exec(command)?.[1] ?? ''
  assert.equal(
    command,
    `"$HOME/.orca-skill-library/bin/orca-skill" list --workspace '/home/alice/projects/bob'\\''s orca skill' --frame '${nonce}' --gzip; printf '%s_%s:%d\\n' OSK_DONE ${nonce} $?`
  )
  const env = ['--environment', 'env-1']
  assert.deepEqual(fake.calls, [
    ['environment', 'list', '--json'],
    ['terminal', 'create', ...env, '--worktree', `id:${ID}`, '--title', 'skill-loadout', '--command', command, '--json'],
    ['terminal', 'read', ...env, '--terminal', 'term_1', '--cursor', '0', '--limit', '2000', '--json'],
    ['terminal', 'close', ...env, '--terminal', 'term_1', '--tab', '--json'],
    // The first run in a workspace also looks for `skill-loadout` tabs a past run left open.
    ['terminal', 'list', ...env, '--worktree', `id:${ID}`, '--include-visual-layouts', '--json']
  ])
  assert.deepEqual(worker.refusals, [])
})

test('collects a reply that arrives over several reads and cursor pages, with terminal noise', async () => {
  const payload = { ...LIST, skills: [{ name: 'alpha', description: 'x'.repeat(400) }] }
  const { fake, worker } = await start({
    script: ({ command, nonce }) => {
      const frame = frameLines(nonce, payload)
      return [
        { tail: [] },
        { tail: [`\x1b]0;title\x07\x1b[32muser@server\x1b[0m:~$ ${command}\r`] },
        { tail: [`${frame[0]}\r`, frame[1]], limited: true, latestCursor: '99' },
        { tail: [`\x1b[1m${frame[2]}\x1b[0m`, ...frame.slice(3, 5)] },
        { tail: [...frame.slice(5), `${sentinel(nonce)}\r`, 'user@server:~$ '] }
      ]
    }
  })
  const response = await worker.request('skills.list')

  assert.equal(response.ok, true)
  assert.deepEqual(response.result, payload)
  const cursors = fake.calls.filter((a) => a[1] === 'read').map((a) => flag(a, '--cursor'))
  assert.deepEqual(cursors, ['0', '0', '1', '3', '6'])
  assert.deepEqual(fake.closed, ['term_1'])
})

test('a sentinel with exit 127 and no frame means the server CLI is not installed', async () => {
  const { fake, worker } = await start({
    script: ({ nonce }) => [
      { tail: ['bash: /home/x/.orca-skill-library/bin/orca-skill: No such file', sentinel(nonce, 127)] }
    ]
  })
  const response = await worker.request('skills.list')

  assert.equal(response.ok, false)
  assert.equal(response.error?.code, 'server_cli_not_installed')
  assert.match(response.error?.output ?? '', /No such file/)
  assert.equal(response.target?.path, PATH)
  assert.deepEqual(fake.closed, ['term_1'])
})

test('other frameless exits report the status and last lines', async () => {
  const { worker } = await start({
    script: ({ nonce }) => [{ tail: ['SyntaxError: boom', sentinel(nonce, 1)] }]
  })
  const response = await worker.request('skills.list')
  assert.equal(response.error?.code, 'remote_command_failed')
  assert.match(response.error?.message ?? '', /status 1/)
  assert.match(response.error?.output ?? '', /SyntaxError: boom/)
})

test('a frame whose beginning was dropped by the terminal is reported as truncated', async () => {
  const { worker } = await start({
    script: ({ nonce }) => [
      { tail: [...frameLines(nonce, LIST).slice(1), sentinel(nonce)], truncated: true }
    ]
  })
  assert.equal((await worker.request('skills.list')).error?.code, 'output_truncated')
})

test('timeout closes the terminal and reports the last lines', async () => {
  const { fake, worker } = await start(
    { script: () => [{ tail: ['still starting shell...'] }] },
    { deps: { timeoutMs: 40 } }
  )
  const response = await worker.request('skills.list')
  assert.equal(response.error?.code, 'timeout')
  assert.equal(response.error?.output, 'still starting shell...')
  assert.deepEqual(fake.closed, ['term_1'])
})

test('a terminal that exits early is reported and closed', async () => {
  const { fake, worker } = await start({
    script: () => [{ tail: ['logout'], status: 'exited' }, { tail: [], status: 'exited' }]
  })
  assert.equal((await worker.request('skills.list')).error?.code, 'terminal_exited')
  assert.deepEqual(fake.closed, ['term_1'])
})

test('a refused id: selector is retried once with path:', async () => {
  const { fake, worker } = await start({
    ...answers(LIST),
    rejectCreate: (selector) => (selector.startsWith('id:') ? 'selector_not_found' : undefined)
  })
  assert.equal((await worker.request('skills.list')).ok, true)
  const selectors = fake.calls.filter((a) => a[1] === 'create').map((a) => flag(a, '--worktree'))
  assert.deepEqual(selectors, [`id:${ID}`, `path:${PATH}`])
  assert.deepEqual(fake.closed, ['term_1'])
})

test('terminal create failure is returned after the one retry, with nothing to close', async () => {
  const { fake, worker } = await start({ rejectCreate: () => 'runtime_unavailable' })
  const response = await worker.request('skills.list')
  assert.equal(response.error?.code, 'runtime_unavailable')
  assert.deepEqual(fake.verbs(), ['environment list', 'terminal create', 'terminal create'])
})

test('the environment setting is used without listing environments', async () => {
  const { fake, worker } = await start(answers(LIST), {
    settings: { environment: ' my-server ' }
  })
  const response = await worker.request('skills.list')
  assert.equal(response.target?.environment, 'my-server')
  assert.ok(!fake.verbs().includes('environment list'))
  assert.equal(flag(fake.calls[0], '--environment'), 'my-server')
})

test('several or no saved environments are errors that open no terminal', async () => {
  const many = await start({ environments: [{ id: 'a', name: 'alpha' }, { id: 'b', name: 'beta' }] })
  const ambiguous = await many.worker.request('skills.list')
  assert.equal(ambiguous.error?.code, 'environment_ambiguous')
  assert.match(ambiguous.error?.message ?? '', /alpha, beta/)
  assert.equal(ambiguous.target?.path, PATH)
  assert.deepEqual(many.fake.verbs(), ['environment list'])
  await many.worker.deactivate()

  const none = await start({ environments: [] })
  assert.equal((await none.worker.request('skills.list')).error?.code, 'environment_not_found')
})

test('skills.target starts no process, and one saved environment is listed once', async () => {
  const { fake, worker } = await start(answers(LIST))
  const target = await worker.request('skills.target')
  assert.equal(target.ok, true)
  assert.equal(target.target?.workspaceId, ID)
  assert.deepEqual(fake.calls, [])

  assert.equal((await worker.request('skills.list')).ok, true)
  assert.equal((await worker.request('skills.list')).ok, true)
  assert.equal(fake.verbs().filter((v) => v === 'environment list').length, 1)
})

test('a local workspace runs without --environment, using the listed path', async () => {
  const { fake, worker } = await start(answers(LIST), {
    focused: 'ws-local',
    rows: [{ id: 'ws-local', path: '/home/me/project', hostId: 'local' }]
  })
  const response = await worker.request('skills.list')
  assert.equal(response.ok, true)
  assert.equal(response.target?.location, 'local')
  assert.equal(response.target?.environment, null)
  assert.ok(fake.calls.every((args) => !args.includes('--environment')))
  assert.equal(flag(fake.calls[0], '--worktree'), 'id:ws-local')
  assert.ok(fake.commands[0].includes("--workspace '/home/me/project'"))
})

test('1.3.4 #10: with several servers, a runtime: workspace uses its own saved environment', async () => {
  const servers = [{ id: 'env-1', name: 'alpha' }, { id: 'env-2', name: 'beta' }]
  const rows = [{ id: ID, path: PATH, hostId: 'runtime:env-2' }]
  const own = await start({ ...answers(LIST), environments: servers }, { rows })
  const response = await own.worker.request('skills.list')
  assert.equal(response.ok, true)
  assert.equal(response.target?.environment, 'env-2')
  assert.equal(response.target?.environmentName, 'beta')
  assert.equal(flag(own.fake.calls.at(-1)!, '--environment'), 'env-2')
  await own.worker.deactivate()

  const set = await start({ ...answers(LIST), environments: servers }, { rows, settings: { environment: 'alpha' } })
  assert.equal((await set.worker.request('skills.list')).target?.environment, 'alpha')
  await set.worker.deactivate()

  const unknown = await start({ environments: servers }, { rows: [{ id: ID, path: PATH, hostId: 'runtime:env-9' }] })
  assert.equal((await unknown.worker.request('skills.list')).error?.code, 'environment_ambiguous')
})

test('1.3.4 rework #4: a server paired after the list was cached is read again, once', async () => {
  const environments = [{ id: 'env-1', name: 'alpha' }, { id: 'env-2', name: 'beta' }]
  const fake = createFakeOrca({ environments })
  const cli = createOrcaCli(fake.runner)
  const environmentCache = { current: null }
  let hostId = 'runtime:env-1'
  const host = {
    call: async (method: string) =>
      method === 'workspace.readContext'
        ? { workspaceId: ID, displayName: 'bot' }
        : { workspaces: [{ id: ID, path: PATH, hostId, name: 'bot' }] }
  } as never
  const resolve = () => resolveTarget({ host, cli, environmentCache })
  const reads = () => fake.verbs().filter((verb) => verb === 'environment list').length

  assert.equal((await resolve()).target?.environment, 'env-1')
  assert.equal((await resolve()).target?.environment, 'env-1')
  assert.equal(reads(), 1, 'a known server comes from the cache')

  environments.push({ id: 'env-3', name: 'gamma' })
  hostId = 'runtime:env-3'
  assert.equal((await resolve()).target?.environment, 'env-3')
  assert.equal(reads(), 2)

  // A server that is not saved at all: one more read, not a loop.
  hostId = 'runtime:env-9'
  assert.equal((await resolve()).error?.code, 'environment_ambiguous')
  assert.equal(reads(), 3)
})

test('a listed runtime: workspace is remote; local Windows runs directly; remote Windows is unsupported', async () => {
  const remote = await start(answers(LIST), {
    rows: [{ id: ID, path: PATH, hostId: 'runtime:env-1' }]
  })
  assert.equal((await remote.worker.request('skills.list')).target?.environment, 'env-1')
  await remote.worker.deactivate()

  const localCalls: { scriptPath: string; args: readonly string[] }[] = []
  const windows = await start(
    {},
    {
      focused: 'w1',
      rows: [{ id: 'w1', path: 'C:\\Users\\alice\\综合', hostId: null }],
      deps: {
        localRunner: async (scriptPath, args) => {
          localCalls.push({ scriptPath, args })
          return { stdout: JSON.stringify(LIST), stderr: '', exitCode: 0 }
        }
      }
    }
  )
  const localRes = await windows.worker.request('skills.list')
  assert.equal(localRes.ok, true)
  assert.equal(localRes.target?.location, 'local')
  assert.equal(localRes.target?.environment, null)
  assert.equal(localRes.target?.path, 'C:\\Users\\alice\\综合')
  assert.deepEqual(windows.fake.calls, [])
  assert.equal(localCalls.length, 1)
  assert.deepEqual(localCalls[0].args, ['list', '--workspace', 'C:\\Users\\alice\\综合', '--json'])

  const enableRes = await windows.worker.request('skills.setAgents', {
    name: 'alpha',
    agents: ['claude', 'codex'],
    workspaceId: 'w1'
  })
  assert.equal(enableRes.ok, true)
  assert.deepEqual(localCalls[1].args, [
    'enable',
    '--agents',
    'claude,codex',
    '--workspace',
    'C:\\Users\\alice\\综合',
    '--json',
    '--',
    'alpha'
  ])
  assert.deepEqual(windows.fake.calls, [])
  await windows.worker.deactivate()

  const remoteWin = await start(
    {},
    {
      focused: 'r::C:\\Users\\admin\\proj',
      rows: [{ id: 'r::C:\\Users\\admin\\proj', path: 'C:\\Users\\admin\\proj', hostId: 'runtime:env-1' }]
    }
  )
  const remoteWinRes = await remoteWin.worker.request('skills.list')
  assert.equal(remoteWinRes.error?.code, 'unsupported_workspace')
  assert.deepEqual(remoteWin.fake.calls, [])
  await remoteWin.worker.deactivate()
})

test('no focused workspace, and an id without a path, are clear errors', async () => {
  const none = await start({}, { focused: null })
  const response = await none.worker.request('skills.list')
  assert.equal(response.error?.code, 'no_focused_workspace')
  assert.equal(response.target, null)
  await none.worker.deactivate()

  const folder = await start({}, { focused: 'folder:5de15df3' })
  assert.equal((await folder.worker.request('skills.list')).error?.code, 'workspace_path_unknown')
  assert.equal(flag(folder.fake.calls[1], '--worktree'), 'folder:5de15df3')
  assert.equal(pathFromWorkspaceId(ID), PATH)
  assert.equal(pathFromWorkspaceId('folder:5de15df3'), null)
})

test('a new identity: workspace looks up its path on the server once, and opens it by identity', async () => {
  const NEW = 'identity:wt2:local:ea867836-034f-4dcc-acc8-6dd44557009a'
  const NEW_PATH = '/home/alice/workspaces/orca skill/new one'
  const { fake, worker } = await start(
    { ...answers(LIST), worktreePaths: { [NEW]: NEW_PATH } },
    { focused: NEW }
  )
  const target = await worker.request('skills.target')
  assert.equal(target.ok, true)
  assert.equal(target.target?.workspaceId, NEW)
  assert.deepEqual(fake.calls, [])

  const response = await worker.request('skills.list')
  assert.equal(response.ok, true)
  assert.equal(response.target?.path, NEW_PATH)
  assert.equal(response.target?.environment, 'env-1')
  assert.deepEqual(fake.calls[1], ['worktree', 'show', '--environment', 'env-1', '--worktree', NEW, '--json'])
  assert.ok(fake.commands[0].includes(`--workspace '${NEW_PATH}'`))
  const selectors = fake.calls.filter((a) => a[1] === 'create').map((a) => flag(a, '--worktree'))
  assert.deepEqual(selectors, [NEW])

  assert.equal((await worker.request('skills.list')).ok, true)
  assert.equal(fake.verbs().filter((v) => v === 'worktree show').length, 1)
})

test('a workspace the server does not know is workspace_path_unknown and opens no terminal', async () => {
  const { fake, worker } = await start({}, { focused: 'identity:wt2:local:gone' })
  assert.equal((await worker.request('skills.list')).error?.code, 'workspace_path_unknown')
  assert.deepEqual(fake.verbs(), ['environment list', 'worktree show'])
})

test('enable, disable and doctor pass quoted arguments and the server CLI override', async () => {
  const toggled = { ok: true, command: 'enable', results: [], errors: [] }
  const { fake, worker } = await start(answers(toggled), {
    settings: { serverCliPath: "~/tools/o'skill" }
  })
  assert.equal((await worker.request('skills.enable', { names: ['a.b', 'a.b', 'c_d-1'] })).ok, true)
  await worker.request('skills.disable', { names: ['alpha'] })
  await worker.request('skills.doctor', { fix: true })
  await worker.request('skills.doctor')

  const starts = fake.commands.map((c) => c.split(' --workspace ')[0])
  const cli = `"$HOME"'/tools/o'\\''skill'`
  assert.deepEqual(starts, [`${cli} enable`, `${cli} disable`, `${cli} doctor --fix`, `${cli} doctor`])
  assert.match(fake.commands[0], / -- 'a\.b' 'c_d-1'; printf /)
  assert.match(fake.commands[1], / -- 'alpha'; printf /)
  assert.equal(fake.closed.length, 4)
})

test('a failed orca-skill reply keeps the result and surfaces its errors', async () => {
  const conflict = {
    ok: false,
    command: 'enable',
    results: [{ name: 'alpha', status: 'partial', agents: ['claude'], links: {} }],
    errors: [{ code: 'LINK_CONFLICT', message: 'existing directory' }]
  }
  const { worker } = await start(answers(conflict, 2))
  const response = await worker.request('skills.enable', { names: ['alpha'] })
  assert.equal(response.ok, false)
  assert.deepEqual(response.result, conflict)
  assert.deepEqual(response.error, { code: 'LINK_CONFLICT', message: 'existing directory' })
})

// Regression (v1.0.0 review B#2): a top-level CLI failure has no per-item arrays; passing it on
// as `result` crashed the panel or left it stuck busy. Only the error must reach the panel.
test('a top-level orca-skill failure is sent as an error without a result', async () => {
  const notFound = {
    ok: false,
    command: 'list',
    workspace: '/gone',
    library: '/lib',
    errors: [{ code: 'WORKSPACE_NOT_FOUND', message: 'Workspace path does not exist: /gone' }]
  }
  const { worker } = await start(answers(notFound, 3))
  const response = await worker.request('skills.list')
  assert.equal(response.ok, false)
  assert.equal(response.result, undefined)
  assert.equal(response.error?.code, 'WORKSPACE_NOT_FOUND')
})

test('an all-or-nothing failure with empty results is sent as an error without a result', async () => {
  const invalidRecord = {
    ok: false,
    command: 'enable',
    results: [],
    errors: [{ code: 'INVALID_RECORD', message: 'Invalid JSON in .orca-skills.json' }]
  }
  const { worker } = await start(answers(invalidRecord, 2))
  const response = await worker.request('skills.enable', { names: ['alpha'] })
  assert.equal(response.ok, false)
  assert.equal(response.result, undefined)
  assert.equal(response.error?.code, 'INVALID_RECORD')
})

test('invalid skill names are refused before anything runs', async () => {
  const { fake, host, worker } = await start()
  for (const names of [[], ['-x'], ['a..b'], ['a/b'], ['a b'], ['$(x)'], ["a'"], ['x'.repeat(256)], [5]]) {
    const response = await worker.request('skills.enable', { names: names as string[] })
    assert.equal(response.error?.code, 'invalid_name', JSON.stringify(names))
  }
  assert.equal((await worker.request('skills.disable')).error?.code, 'invalid_name')
  assert.deepEqual(fake.calls, [])
  assert.deepEqual(host.calls, [])
})

test('concurrent requests run one terminal at a time', async () => {
  const { fake, worker } = await start({
    script: ({ nonce }) => [
      { tail: [] },
      { tail: [...frameLines(nonce, LIST), sentinel(nonce)] }
    ]
  })
  const responses = await Promise.all([
    worker.request('skills.list'),
    worker.request('skills.list'),
    worker.request('skills.list')
  ])
  assert.ok(responses.every((r) => r.ok))
  // The background sweep for leftover tabs is not part of a run.
  const terminalVerbs = fake.verbs().filter((v) => v.startsWith('terminal') && v !== 'terminal list')
  const one = ['terminal create', 'terminal read', 'terminal read', 'terminal close']
  assert.deepEqual(terminalVerbs, [...one, ...one, ...one])
})

test('skills.setTags quotes Chinese tags and tags with spaces or apostrophes, and empty clears', async () => {
  const { fake, worker } = await start(
    answers({ ok: true, command: 'tags', workspace: PATH, library: '/lib', name: 'alpha', tags: [], errors: [] })
  )
  await worker.request('skills.setTags', {
    name: 'alpha',
    tags: ['代码审查', 'my tag', "bob's", '代码审查']
  })
  await worker.request('skills.setTags', { name: 'alpha', tags: [] })

  assert.match(fake.commands[0], / tags --workspace /)
  assert.match(fake.commands[0], / -- 'alpha' '代码审查' 'my tag' 'bob'\\''s'; printf /)
  assert.match(fake.commands[1], / -- 'alpha'; printf /)
})

test('skills.setTags and skills.remove validate name and tags before running anything', async () => {
  const { fake, host, worker } = await start()

  assert.equal((await worker.request('skills.setTags', { name: '../bad', tags: ['ok'] })).error?.code, 'invalid_name')
  assert.equal((await worker.request('skills.remove', { name: 'bad/name' })).error?.code, 'invalid_name')

  for (const tags of [
    'not-an-array',
    [''],
    ['   '],
    ['x'.repeat(33)],
    ['a,b'],
    ['a\nb'],
    Array.from({ length: 21 }, (_, i) => `t${i}`)
  ]) {
    const res = await worker.request('skills.setTags', { name: 'alpha', tags: tags as string[] })
    assert.equal(res.error?.code, 'invalid_tag', JSON.stringify(tags))
  }
  assert.deepEqual(fake.calls, [])
  assert.deepEqual(host.calls, [])
})

test('skills.remove passes --dry-run only when requested', async () => {
  const { fake, worker } = await start(
    answers({
      ok: true,
      command: 'remove',
      workspace: PATH,
      library: '/lib',
      name: 'alpha',
      dryRun: true,
      workspaces: [],
      trashedTo: null,
      errors: []
    })
  )
  await worker.request('skills.remove', { name: 'alpha', dryRun: true })
  await worker.request('skills.remove', { name: 'alpha' })

  assert.match(fake.commands[0], / remove --dry-run --workspace /)
  assert.match(fake.commands[0], / -- 'alpha'; printf /)
  assert.match(fake.commands[1], / remove --workspace /)
  assert.match(fake.commands[1], / -- 'alpha'; printf /)
})

test('skills.list passes through v2 per-agent and global category fields', async () => {
  const payload = makeListResultFixture(
    PATH,
    '/lib',
    [
      makeSkillFixture(PATH, '/lib', 'alpha', {
        agents: ['claude', 'antigravity'],
        tags: ['常用']
      }),
      makeSkillFixture(PATH, '/lib', 'shared-tool', {
        tags: ['00 通用辅助'],
        global: true
      })
    ],
    { globalCategories: ['00 通用辅助'] }
  )
  const { worker } = await start(answers(payload))
  const response = await worker.request('skills.list')

  assert.equal(response.ok, true)
  assert.deepEqual(response.result?.agents?.map((a) => a.id), [
    'claude',
    'antigravity',
    'codebuddy',
    'codex'
  ])
  assert.deepEqual(response.result?.globalCategories, ['00 通用辅助'])
  assert.equal(response.result?.targets.length, 4)
  assert.deepEqual(response.result?.skills[0].agents, ['claude', 'antigravity'])
  assert.equal(response.result?.skills[0].global, false)
  assert.equal(response.result?.skills[1].global, true)
  assert.equal(response.result?.skills[1].globalLinks?.['~/.claude/skills']?.status, 'linked')
})

test('skills.setAgents runs enable --agents in canonical order, and disable when empty', async () => {
  const enableReply = {
    ok: true,
    command: 'enable',
    workspace: PATH,
    library: '/lib',
    results: [
      {
        name: 'alpha',
        ok: true,
        enabled: true,
        agents: ['claude', 'codex'],
        links: {}
      }
    ],
    record: { path: `${PATH}/.orca-skills.json`, exists: true, version: 2, enabled: { alpha: ['claude', 'codex'] } },
    errors: []
  }
  const disableReply = {
    ok: true,
    command: 'disable',
    workspace: PATH,
    library: '/lib',
    results: [{ name: 'alpha', ok: true, enabled: false, agents: [], links: {} }],
    record: { path: `${PATH}/.orca-skills.json`, exists: true, version: 2, enabled: {} },
    errors: []
  }
  let callIdx = 0
  const { fake, worker } = await start({
    script: ({ command, nonce }) => {
      const payload = callIdx++ === 0 ? enableReply : disableReply
      return [{ tail: [`$ ${command}`, ...frameLines(nonce, payload), sentinel(nonce)] }]
    }
  })

  const resOn = await worker.request('skills.setAgents', {
    name: 'alpha',
    agents: ['codex', 'claude', 'codex']
  })
  assert.equal(resOn.ok, true)
  assert.deepEqual(resOn.result?.results[0].agents, ['claude', 'codex'])
  assert.match(fake.commands[0], / enable --agents 'claude,codex' --workspace /)
  assert.match(fake.commands[0], / -- 'alpha'; printf /)

  const resOff = await worker.request('skills.setAgents', { name: 'alpha', agents: [] })
  assert.equal(resOff.ok, true)
  assert.match(fake.commands[1], / disable --workspace /)
  assert.ok(!fake.commands[1].includes('--agents'))
  assert.match(fake.commands[1], / -- 'alpha'; printf /)
})

test('skills.setAgents validates skill name and agent ids before running anything', async () => {
  const { fake, host, worker } = await start()

  assert.equal(
    (await worker.request('skills.setAgents', { name: '../bad', agents: ['claude'] })).error?.code,
    'invalid_name'
  )
  for (const agents of [
    'claude',
    null,
    ['unknown'],
    ['claude', 'cursor'],
    ['CLAUDE'],
    [123]
  ]) {
    const res = await worker.request('skills.setAgents', {
      name: 'alpha',
      agents: agents as never
    })
    assert.equal(res.error?.code, 'invalid_agent', JSON.stringify(agents))
  }
  assert.deepEqual(fake.calls, [])
  assert.deepEqual(host.calls, [])
})

test('skills.setGlobalCategory runs global set on|off with quoted spaces/CJK and validates inputs', async () => {
  const globalReply = makeGlobalResultFixture(PATH, '/lib', {
    globalCategories: ["00 通用辅助 bob's"],
    linked: ['alpha']
  })
  const { fake, host, worker } = await start(answers(globalReply))

  const resOn = await worker.request('skills.setGlobalCategory', {
    category: "00 通用辅助 bob's",
    global: true
  })
  assert.equal(resOn.ok, true)
  assert.deepEqual(resOn.result?.globalCategories, ["00 通用辅助 bob's"])
  assert.match(fake.commands[0], / global set --workspace /)
  assert.match(fake.commands[0], / -- '00 通用辅助 bob'\\''s' 'on'; printf /)

  await worker.request('skills.setGlobalCategory', {
    category: '00 通用辅助',
    global: false
  })
  assert.match(fake.commands[1], / global set --workspace /)
  assert.match(fake.commands[1], / -- '00 通用辅助' 'off'; printf /)

  const callsBeforeInvalid = fake.calls.length
  const hostCallsBeforeInvalid = host.calls.length
  for (const category of ['', '   ', 'a,b', 'a\nb', 'x'.repeat(33), 42]) {
    const res = await worker.request('skills.setGlobalCategory', {
      category: category as never,
      global: true
    })
    assert.equal(res.error?.code, 'invalid_tag', JSON.stringify(category))
  }
  const badBool = await worker.request('skills.setGlobalCategory', {
    category: '00 通用辅助',
    global: 'on' as never
  })
  assert.equal(badBool.error?.code, 'invalid_input')
  assert.equal(fake.calls.length, callsBeforeInvalid)
  assert.equal(host.calls.length, hostCallsBeforeInvalid)

  // Stale workspaceId is refused before running destructive trash commands
  const staleEmpty = await worker.request('skills.trashEmpty', { workspaceId: 'r::/srv/other-ws' })
  assert.equal(staleEmpty.ok, false)
  assert.equal(staleEmpty.error?.code, 'WORKSPACE_CHANGED')
  const staleDelete = await worker.request('skills.trashDelete', {
    id: 'alpha-20261216T083000Z',
    workspaceId: 'r::/srv/other-ws'
  })
  assert.equal(staleDelete.ok, false)
  assert.equal(staleDelete.error?.code, 'WORKSPACE_CHANGED')
  assert.equal(fake.calls.length, callsBeforeInvalid)
})

// Regression (v1.0.0 review B#1): library-level changes were not guarded, so a focus change between
// the delete preview and the confirm could remove the skill from another host's library.
test('library-level changes refuse to run when the focused workspace changed', async () => {
  const { fake, worker } = await start(answers(LIST))
  const stale = { workspaceId: 'r::/srv/some-other-project' }
  const requests: [string, Record<string, unknown>][] = [
    ['skills.remove', { name: 'alpha', ...stale }],
    ['skills.setTags', { name: 'alpha', tags: ['x'], ...stale }],
    ['skills.setGlobalCategory', { category: 'x', global: true, ...stale }],
    ['skills.doctor', { fix: true, ...stale }],
    ['skills.installScan', { url: 'https://github.com/acme/pack', ...stale }],
    ['skills.install', { token: 'f'.repeat(24), names: ['alpha'], ...stale }]
  ]
  for (const [name, input] of requests) {
    const response = await worker.request(name as never, input as never)
    assert.equal(response.error?.code, 'WORKSPACE_CHANGED', name)
  }
  assert.equal(fake.commands.length, 0)
})

test('skills.setAgents refuses when the focused workspace is not the one the panel listed', async () => {
  const { fake, worker } = await start(answers(LIST))
  const response = await worker.request('skills.setAgents', {
    name: 'alpha',
    agents: ['claude'],
    workspaceId: 'r::/srv/some-other-project'
  })
  assert.equal(response.ok, false)
  assert.equal(response.error?.code, 'WORKSPACE_CHANGED')
  assert.equal(response.target?.workspaceId, ID)
  assert.equal(fake.commands.length, 0)

  const same = await worker.request('skills.setAgents', { name: 'alpha', agents: ['claude'], workspaceId: ID })
  assert.equal(same.error?.code === 'WORKSPACE_CHANGED', false)
  assert.equal(fake.commands.length, 1)
})

test('skills.trashList / trashRestore / trashDelete / trashEmpty send expected commands and validate trash ids', async () => {
  const replies = [
    { ok: true, command: 'trash', action: 'list', workspace: PATH, library: '/lib', items: [], errors: [] },
    {
      ok: true,
      command: 'trash',
      action: 'restore',
      workspace: PATH,
      library: '/lib',
      id: 'alpha-20261216T083000Z',
      name: 'alpha',
      replaced: false,
      trashedPath: null,
      tags: [],
      errors: []
    },
    {
      ok: true,
      command: 'trash',
      action: 'restore',
      workspace: PATH,
      library: '/lib',
      id: 'alpha-20261216T083000Z',
      name: 'alpha',
      replaced: true,
      trashedPath: '/lib/.trash/alpha-20261216T083100Z',
      tags: [],
      errors: []
    },
    {
      ok: true,
      command: 'trash',
      action: 'delete',
      workspace: PATH,
      library: '/lib',
      id: 'alpha-20261216T083000Z',
      name: 'alpha',
      errors: []
    },
    {
      ok: true,
      command: 'trash',
      action: 'empty',
      workspace: PATH,
      library: '/lib',
      deletedCount: 2,
      deletedIds: ['a-1', 'b-2'],
      errors: []
    }
  ]
  let idx = 0
  const { fake, host, worker } = await start({
    script: ({ command, nonce }) => {
      const payload = replies[idx++]
      return [{ tail: [`$ ${command}`, ...frameLines(nonce, payload, 0), sentinel(nonce, 0)] }]
    }
  })

  const listed = await worker.request('skills.trashList', undefined)
  assert.equal(listed.ok, true)
  assert.match(fake.commands[0], / trash list --workspace /)

  const restored = await worker.request('skills.trashRestore', { id: 'alpha-20261216T083000Z' })
  assert.equal(restored.ok, true)
  assert.match(fake.commands[1], / trash restore --workspace /)
  assert.doesNotMatch(fake.commands[1], /--replace/)
  assert.match(fake.commands[1], / -- 'alpha-20261216T083000Z'; printf /)

  const replaced = await worker.request('skills.trashRestore', { id: 'alpha-20261216T083000Z', replace: true })
  assert.equal(replaced.ok, true)
  assert.match(fake.commands[2], / trash restore --replace --workspace /)

  const deleted = await worker.request('skills.trashDelete', { id: 'alpha-20261216T083000Z' })
  assert.equal(deleted.ok, true)
  assert.match(fake.commands[3], / trash delete --workspace /)
  assert.match(fake.commands[3], / -- 'alpha-20261216T083000Z'; printf /)

  const emptied = await worker.request('skills.trashEmpty', undefined)
  assert.equal(emptied.ok, true)
  assert.match(fake.commands[4], / trash empty --workspace /)

  const callsBeforeInvalid = fake.calls.length
  const hostCallsBeforeInvalid = host.calls.length
  for (const badId of ['', '../skills', 'a/b', '.meta']) {
    const res = await worker.request('skills.trashDelete', { id: badId })
    assert.equal(res.error?.code, 'invalid_name', JSON.stringify(badId))
  }
  assert.equal(fake.calls.length, callsBeforeInvalid)
  assert.equal(host.calls.length, hostCallsBeforeInvalid)

  // Stale workspaceId is refused before running destructive trash commands
  const staleEmpty = await worker.request('skills.trashEmpty', { workspaceId: 'r::/srv/other-ws' })
  assert.equal(staleEmpty.ok, false)
  assert.equal(staleEmpty.error?.code, 'WORKSPACE_CHANGED')
  const staleDelete = await worker.request('skills.trashDelete', {
    id: 'alpha-20261216T083000Z',
    workspaceId: 'r::/srv/other-ws'
  })
  assert.equal(staleDelete.ok, false)
  assert.equal(staleDelete.error?.code, 'WORKSPACE_CHANGED')
  assert.equal(fake.calls.length, callsBeforeInvalid)
})

test('local discovery and selected imports use the focused host and quote selections', async () => {
  const { worker, fake } = await start(answers({ ok: true, skills: [], results: [], errors: [] }))
  const choice = { name: 'pdf', revision: 'a'.repeat(64), main: 1 }
  await worker.request('skills.discover', { workspaceId: ID })
  await worker.request('skills.local', { action: 'import-local', choices: [choice], workspaceId: ID })
  assert.match(fake.commands[0], / discover --workspace /)
  assert.ok(fake.commands[1].includes(` import-local --workspace `))
  assert.ok(fake.commands[1].includes(` -- '${JSON.stringify(choice)}'`))
  const stale = await worker.request('skills.local', { action: 'ignore-local', choices: [choice], workspaceId: 'other' })
  assert.equal(stale.error?.code, 'WORKSPACE_CHANGED')
  assert.equal(fake.commands.length, 2)
})

test('skills.resync passes --stale, optional names, and workspaceId guard', async () => {
  const { worker, fake } = await start(answers({ ok: true, command: 'resync', stale: true, synced: ['alpha'], errors: [] }))
  const res1 = await worker.request('skills.resync', { stale: true, workspaceId: ID })
  assert.equal(res1.ok, true)
  assert.match(fake.commands[0], / resync --stale --workspace /)

  const res2 = await worker.request('skills.resync', { names: ['alpha'], workspaceId: ID })
  assert.equal(res2.ok, true)
  assert.match(fake.commands[1], / resync --workspace /)
  assert.doesNotMatch(fake.commands[1], /--stale/)
  assert.match(fake.commands[1], / -- 'alpha'; printf /)

  const bad = await worker.request('skills.resync', { names: ['../escape'], workspaceId: ID })
  assert.equal(bad.error?.code, 'invalid_name')

  const changed = await worker.request('skills.resync', { stale: true, workspaceId: 'other' })
  assert.equal(changed.error?.code, 'WORKSPACE_CHANGED')
  assert.equal(fake.commands.length, 2)
})

test('skills.search fetches skills.sh directly, filters duplicates, sorts descending, and honours base URL env', async () => {
  const seenUrls: string[] = []
  const fakeFetch: typeof fetch = (async (input) => {
    seenUrls.push(String(input))
    return new Response(
      JSON.stringify({
        query: 'front end',
        searchType: 'fuzzy',
        skills: [
          { id: 'a/b/low', source: 'a/b', skillId: 'low', name: 'low', installs: 999 },
          { id: 'dup/r/x', source: 'dup/r', skillId: 'dup-one', name: 'dup-one', installs: 999999, isDuplicate: true },
          { id: 'c/d/high', source: 'c/d', skillId: 'high', name: 'high', installs: 1_300_000 },
          { id: 'e/f/bad-count', source: 'e/f', skillId: 'zeroed', name: 'zeroed', installs: 'not-a-number' },
          { id: 'broken', source: 'x/y', name: 'missing-skillId', installs: 500 },
          { id: 'g/h/mid', source: 'g/h', skillId: 'mid', name: 'mid', installs: 53_000 }
        ],
        count: 6
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  }) as typeof fetch

  const savedBase = process.env.ORCA_SKILL_SKILLSSH_BASE
  process.env.ORCA_SKILL_SKILLSSH_BASE = 'https://mock.skills.test/'
  try {
    // No focused workspace and no CLI needed: search runs purely in the worker via fetch.
    const { worker, fake, host } = await start(
      {},
      { focused: null, deps: { fetch: fakeFetch } }
    )
    const res = await worker.request('skills.search', { query: '  front end  ' })
    assert.equal(res.ok, true)
    assert.equal(res.target, null)
    assert.deepEqual(seenUrls, ['https://mock.skills.test/api/search?q=front%20end&limit=20'])
    assert.deepEqual(res.result, {
      query: 'front end',
      results: [
        { name: 'high', source: 'c/d', skillId: 'high', installs: 1_300_000 },
        { name: 'mid', source: 'g/h', skillId: 'mid', installs: 53_000 },
        { name: 'low', source: 'a/b', skillId: 'low', installs: 999 },
        { name: 'zeroed', source: 'e/f', skillId: 'zeroed', installs: 0 }
      ]
    })
    assert.equal(fake.calls.length, 0)
    assert.equal(host.calls.length, 0)
  } finally {
    if (savedBase === undefined) delete process.env.ORCA_SKILL_SKILLSSH_BASE
    else process.env.ORCA_SKILL_SKILLSSH_BASE = savedBase
  }
})

test('skills.search handles bad JSON, unexpected shape, HTTP errors, and unreachable network', async () => {
  const cases: { name: string; fetchFn: typeof fetch; expectedCode: string }[] = [
    {
      name: 'bad JSON',
      fetchFn: (async () => new Response('<html>gateway</html>', { status: 200 })) as typeof fetch,
      expectedCode: 'search_bad_response'
    },
    {
      name: 'missing skills array',
      fetchFn: (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
      expectedCode: 'search_bad_response'
    },
    {
      name: 'HTTP 503',
      fetchFn: (async () => new Response('unavailable', { status: 503 })) as typeof fetch,
      expectedCode: 'search_unreachable'
    },
    {
      name: 'network error',
      fetchFn: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch,
      expectedCode: 'search_unreachable'
    }
  ]

  for (const tc of cases) {
    const { worker, fake } = await start({}, { focused: null, deps: { fetch: tc.fetchFn } })
    const res = await worker.request('skills.search', { query: 'pdf' })
    assert.equal(res.ok, false, tc.name)
    assert.equal(res.target, null, tc.name)
    assert.equal(res.error?.code, tc.expectedCode, tc.name)
    assert.equal(fake.calls.length, 0, tc.name)
  }
})

// Regression (2026-12-24): a failed remove with no registered workspace used to lose its whole
// result, so the panel never learned the skill was already in .trash/.
test('a failed remove that already trashed the skill keeps its result', () => {
  const base = { ok: false, command: 'remove', workspace: '/w', library: '/lib', name: 'a', dryRun: false, workspaces: [], errors: [] }
  assert.equal(isUsableFailedResult({ subcommand: 'remove', name: 'a' }, { ...base, trashedTo: '/lib/.trash/a-1' }), true)
  assert.equal(isUsableFailedResult({ subcommand: 'remove', name: 'a' }, { ...base, trashedTo: null }), false)
})

test('the choice about edited copies reaches the CLI, and anything else is refused', async () => {
  const { fake, worker } = await start(answers(LIST))
  await worker.request('skills.setAgents', { name: 'alpha', agents: ['claude'], modified: 'trash' })
  await worker.request('skills.setAgents', { name: 'alpha', agents: [], modified: 'keep' })
  await worker.request('skills.disable', { names: ['alpha'], modified: 'trash' })
  await worker.request('skills.remove', { name: 'alpha', modified: 'keep' })
  await worker.request('skills.doctor', { fix: true, modified: 'trash' })
  await worker.request('skills.resolveGlobal', { name: 'alpha', modified: 'keep' })
  assert.match(fake.commands[0]!, / enable --modified trash --agents 'claude' .* -- 'alpha'/)
  assert.match(fake.commands[1]!, / disable --modified keep .* -- 'alpha'/)
  assert.match(fake.commands[2]!, / disable --modified trash /)
  assert.match(fake.commands[3]!, / remove --modified keep .* -- 'alpha'/)
  assert.match(fake.commands[4]!, / doctor --fix --modified trash /)
  assert.match(fake.commands[5]!, / global resolve --modified keep .* -- 'alpha'/)
  const bad = await worker.request('skills.remove', { name: 'alpha', modified: 'trash; rm -rf ~' as never })
  assert.equal(bad.error?.code, 'invalid_input')
  const none = await worker.request('skills.resolveGlobal', { name: 'alpha' } as never)
  assert.equal(none.error?.code, 'invalid_input')
  assert.equal(fake.commands.length, 6)
})

test('restoring an edited copy reaches the CLI, for enable and global resolve only', async () => {
  const { fake, worker } = await start(answers(LIST))
  await worker.request('skills.enable', { names: ['alpha'], modified: 'restore' })
  await worker.request('skills.resolveGlobal', { name: 'alpha', modified: 'restore' })
  assert.match(fake.commands[0]!, / enable --modified restore --workspace .* -- 'alpha'/)
  assert.doesNotMatch(fake.commands[0]!, /--agents/)
  assert.match(fake.commands[1]!, / global resolve --modified restore .* -- 'alpha'/)
  for (const [method, input] of [
    ['skills.disable', { names: ['alpha'], modified: 'restore' }],
    ['skills.remove', { name: 'alpha', modified: 'restore' }],
    ['skills.setAgents', { name: 'alpha', agents: ['claude'], modified: 'restore' }]
  ] as const) {
    const bad = await worker.request(method, input as never)
    assert.equal(bad.error?.code, 'invalid_input', method)
  }
  assert.equal(fake.commands.length, 2)
})

test('turning one skill off globally reaches the CLI as global skill, and bad input is refused', async () => {
  const { fake, worker } = await start(answers(LIST))
  await worker.request('skills.globalSkill', { name: 'alpha', on: false })
  await worker.request('skills.globalSkill', { name: 'alpha', on: false, modified: 'keep' })
  await worker.request('skills.globalSkill', { name: 'alpha', on: true })
  assert.match(fake.commands[0]!, / global skill --workspace .* -- 'alpha' 'off'/)
  assert.match(fake.commands[1]!, / global skill --modified keep .* -- 'alpha' 'off'/)
  assert.match(fake.commands[2]!, / global skill --workspace .* -- 'alpha' 'on'/)
  for (const input of [{ name: 'alpha' }, { name: 'alpha', on: 'yes' }, { name: '../x', on: false }, { name: 'alpha', on: false, modified: 'x; rm' }]) {
    const bad = await worker.request('skills.globalSkill', input as never)
    assert.equal(bad.ok, false, JSON.stringify(input))
  }
  assert.equal(fake.commands.length, 3)
  const failed = { ok: false, command: 'global', action: 'skill', name: 'alpha', off: false, settled: [], linked: [], removed: [], conflicts: [], workspacesCleaned: [], errors: [] }
  const touched = { ...failed, removed: [{ name: 'alpha' }] }
  assert.equal(isUsableFailedResult({ subcommand: 'global', action: 'skill', name: 'alpha', off: true }, touched), true)
  // Nothing touched (an edited copy, say): only the error goes to the panel.
  assert.equal(isUsableFailedResult({ subcommand: 'global', action: 'skill', name: 'alpha', off: true }, { ok: false, errors: [] }), false)
})

test('a remove blocked only by an edited global copy still tells the panel which copy', () => {
  const blocked = {
    ok: false, command: 'remove', workspace: '/w', library: '/lib', name: 'a', dryRun: true, workspaces: [], trashedTo: null, errors: [],
    modified: [{ scope: 'global', workspace: null, target: '~/.agents/skills', path: '/h/.agents/skills/a' }]
  }
  assert.equal(isUsableFailedResult({ subcommand: 'remove', name: 'a' }, blocked), true)
  assert.equal(isUsableFailedResult({ subcommand: 'remove', name: 'a' }, { ...blocked, modified: [] }), false)
})
