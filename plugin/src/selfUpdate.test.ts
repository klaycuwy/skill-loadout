import { assert, test } from 'orca/testing'
import type { CliRunner } from './orcaCli'
import {
  checkUpdate,
  findPluginRepoRoot,
  getInstallInfo,
  resolveGitExecutable,
  runUpdate
} from './selfUpdate'

function makeFs(repos: string[], extra: Record<string, string> = {}) {
  const files = new Map<string, string>()
  for (const repo of repos) {
    const sep = repo.includes('\\') ? '\\' : '/'
    files.set(`${repo}${sep}.git`, '')
    files.set(
      `${repo}${sep}plugin${sep}orca-plugin.json`,
      JSON.stringify({ id: 'skill-sync' })
    )
  }
  for (const [k, v] of Object.entries(extra)) files.set(k, v)
  return {
    exists: (p: string) => files.has(p),
    readFile: (p: string) => files.get(p) ?? ''
  }
}

function makeFakeGit(handlers: Record<string, { stdout?: string; stderr?: string; exitCode?: number }>) {
  const calls: string[][] = []
  const runner: CliRunner = async (args) => {
    calls.push([...args])
    // Strip `-C <root>` prefix
    const cmd = args[0] === '-C' ? args.slice(2) : [...args]
    const key = cmd.join(' ')
    for (const [pattern, reply] of Object.entries(handlers)) {
      if (key === pattern || key.startsWith(pattern)) {
        return {
          stdout: reply.stdout ?? '',
          stderr: reply.stderr ?? '',
          exitCode: reply.exitCode ?? 0
        }
      }
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  }
  return { calls, runner }
}

test('findPluginRepoRoot respects discovery order: setting > moduleDir > USERPROFILE/HOME and ignores cwd', () => {
  const fs = makeFs([
    'C:\\custom\\repo',
    'C:\\from-module',
    'C:\\from-cwd',
    'C:\\Users\\alice\\orca-skill-sync'
  ])
  const env = { USERPROFILE: 'C:\\Users\\alice' }

  assert.equal(
    findPluginRepoRoot({
      ...fs,
      platform: 'win32',
      env,
      pluginRepoPath: '"C:\\custom\\repo"',
      moduleDir: 'C:\\from-module\\plugin\\src',
      cwd: 'C:\\from-cwd\\plugin'
    }),
    'C:\\custom\\repo'
  )

  assert.equal(
    findPluginRepoRoot({
      ...fs,
      platform: 'win32',
      env,
      moduleDir: 'C:\\from-module\\plugin\\src',
      cwd: 'C:\\from-cwd\\plugin'
    }),
    'C:\\from-module'
  )

  // Regression (v1.0.0 review D4): cwd inside another repo is ignored and falls through to USERPROFILE.
  assert.equal(
    findPluginRepoRoot({
      ...fs,
      platform: 'win32',
      env,
      moduleDir: null,
      cwd: 'C:\\from-cwd\\plugin'
    }),
    'C:\\Users\\alice\\orca-skill-sync'
  )

  // Prefers new skill-loadout folder when both skill-loadout and legacy orca-skill-sync exist.
  const bothFs = makeFs([
    'C:\\Users\\alice\\skill-loadout',
    'C:\\Users\\alice\\orca-skill-sync'
  ])
  assert.equal(
    findPluginRepoRoot({
      ...bothFs,
      platform: 'win32',
      env,
      moduleDir: null
    }),
    'C:\\Users\\alice\\skill-loadout'
  )

  // Regression (v1.0.0 review D4): when only cwd points to a repo, it must not be recognized.
  const cwdOnlyFs = makeFs(['C:\\from-cwd'])
  assert.throws(
    () =>
      findPluginRepoRoot({
        ...cwdOnlyFs,
        platform: 'win32',
        env,
        moduleDir: null,
        cwd: 'C:\\from-cwd\\plugin'
      }),
    (err: Error & { code?: string }) => err.code === 'plugin_repo_not_found'
  )

  assert.throws(
    () =>
      findPluginRepoRoot({
        exists: () => false,
        readFile: () => '',
        platform: 'win32',
        env,
        moduleDir: null,
        cwd: 'C:\\other'
      }),
    (err: Error & { code?: string }) => err.code === 'plugin_repo_not_found'
  )
})

test('resolveGitExecutable falls back to ProgramFiles\\Git\\cmd\\git.exe on Windows', () => {
  const winGit = 'C:\\Program Files\\Git\\cmd\\git.exe'
  assert.equal(
    resolveGitExecutable({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' },
      isExecutable: (p) => p === winGit
    }),
    winGit
  )

  assert.throws(
    () =>
      resolveGitExecutable({
        platform: 'win32',
        env: { PATH: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' },
        isExecutable: () => false
      }),
    (err: Error & { code?: string }) => err.code === 'git_not_found'
  )
})

test('checkUpdate rejects mismatched origin remote', async () => {
  const fs = makeFs(['/srv/repo'])
  const { runner } = makeFakeGit({
    'remote get-url origin': { stdout: 'https://github.com/other/project.git\n' }
  })
  await assert.rejects(
    () =>
      checkUpdate({
        ...fs,
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        isExecutable: (p) => p === '/usr/bin/git',
        pluginRepoPath: '/srv/repo',
        moduleDir: null,
        createRunner: () => runner
      }),
    (err: Error & { code?: string }) => err.code === 'plugin_repo_mismatch'
  )

  // Accepts the renamed skill-loadout remote as well as legacy orca-skill-sync.
  const renamedGit = makeFakeGit({
    'remote get-url origin': { stdout: 'https://github.com/klaycuwy/skill-loadout.git\n' },
    'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
    'config --get -- branch.main.remote': { stdout: 'origin\n' },
    'rev-parse --short HEAD': { stdout: 'abc1234\n' },
    'rev-parse --abbrev-ref @{u}': { stdout: 'origin/main\n' },
    'rev-list --left-right --count HEAD...@{u}': { stdout: '0\t0\n' },
    'status --porcelain': { stdout: '' }
  })
  const okStatus = await checkUpdate({
    ...fs,
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: (p) => p === '/usr/bin/git',
    pluginRepoPath: '/srv/repo',
    moduleDir: null,
    createRunner: () => renamedGit.runner
  })
  assert.equal(okStatus.head, 'abc1234')
})

test('runUpdate refuses dirty repo with changed files and never pulls', async () => {
  const fs = makeFs(['/srv/repo'])
  const { calls, runner } = makeFakeGit({
    'remote get-url origin': { stdout: 'https://github.com/klaycuwy/ORCA-SKILL-SYNC.git\n' },
    'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
    'config --get -- branch.main.remote': { stdout: 'origin\n' },
    'rev-parse --short HEAD': { stdout: 'abc1234\n' },
    'rev-parse --abbrev-ref @{u}': { stdout: 'origin/main\n' },
    'rev-list --left-right --count HEAD...@{u}': { stdout: '0\t2\n' },
    'status --porcelain': { stdout: ' M plugin/src/panel.tsx\n?? notes.txt\n' }
  })

  await assert.rejects(
    () =>
      runUpdate({
        ...fs,
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        isExecutable: (p) => p === '/usr/bin/git',
        pluginRepoPath: '/srv/repo',
        moduleDir: null,
        createRunner: () => runner
      }),
    (err: Error & { code?: string; output?: string }) =>
      err.code === 'plugin_repo_dirty' &&
      (err.output ?? '').includes('plugin/src/panel.tsx') &&
      (err.output ?? '').includes('notes.txt')
  )
  assert.equal(calls.some((c) => c.includes('pull')), false)
})

test('runUpdate refuses diverged repo and never pulls', async () => {
  const fs = makeFs(['/srv/repo'])
  const { calls, runner } = makeFakeGit({
    'remote get-url origin': { stdout: 'https://github.com/klaycuwy/orca-skill-sync\n' },
    'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
    'config --get -- branch.main.remote': { stdout: 'origin\n' },
    'rev-parse --short HEAD': { stdout: 'abc1234\n' },
    'rev-parse --abbrev-ref @{u}': { stdout: 'origin/main\n' },
    'rev-list --left-right --count HEAD...@{u}': { stdout: '1\t1\n' },
    'status --porcelain': { stdout: '' }
  })

  await assert.rejects(
    () =>
      runUpdate({
        ...fs,
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        isExecutable: (p) => p === '/usr/bin/git',
        pluginRepoPath: '/srv/repo',
        moduleDir: null,
        createRunner: () => runner
      }),
    (err: Error & { code?: string }) => err.code === 'plugin_repo_diverged'
  )
  assert.equal(calls.some((c) => c.includes('pull')), false)
})

test('runUpdate returns updated: false when up to date, and pulls --ff-only with commits when behind', async () => {
  const fs = makeFs(['/srv/repo'])
  const upToDate = makeFakeGit({
    'remote get-url origin': { stdout: 'https://github.com/klaycuwy/orca-skill-sync.git\n' },
    'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
    'config --get -- branch.main.remote': { stdout: 'origin\n' },
    'rev-parse --short HEAD': { stdout: 'abc1234\n' },
    'rev-parse --abbrev-ref @{u}': { stdout: 'origin/main\n' },
    'rev-list --left-right --count HEAD...@{u}': { stdout: '0\t0\n' },
    'status --porcelain': { stdout: '' }
  })
  const res1 = await runUpdate({
    ...fs,
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: (p) => p === '/usr/bin/git',
    pluginRepoPath: '/srv/repo',
    moduleDir: null,
    createRunner: () => upToDate.runner
  })
  assert.deepEqual(res1, { updated: false, head: 'abc1234' })
  assert.equal(upToDate.calls.some((c) => c.includes('pull')), false)

  let headCalls = 0
  const behindCalls: string[][] = []
  const behindRunner: CliRunner = async (args) => {
    behindCalls.push([...args])
    const cmd = args.slice(2).join(' ')
    if (cmd === 'remote get-url origin') return { stdout: 'https://github.com/klaycuwy/orca-skill-sync.git\n', stderr: '', exitCode: 0 }
    if (cmd === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main\n', stderr: '', exitCode: 0 }
    if (cmd === 'config --get -- branch.main.remote') return { stdout: 'origin\n', stderr: '', exitCode: 0 }
    if (cmd === 'rev-parse --short HEAD') {
      headCalls += 1
      return { stdout: headCalls === 1 ? 'abc1234\n' : 'def5678\n', stderr: '', exitCode: 0 }
    }
    if (cmd === 'rev-parse --abbrev-ref @{u}') return { stdout: 'origin/main\n', stderr: '', exitCode: 0 }
    if (cmd === 'rev-list --left-right --count HEAD...@{u}') return { stdout: '0\t2\n', stderr: '', exitCode: 0 }
    if (cmd.startsWith('log ')) return { stdout: 'def5678\tfeat: second\nccc1111\tfix: first\n', stderr: '', exitCode: 0 }
    return { stdout: '', stderr: '', exitCode: 0 }
  }
  const res2 = await runUpdate({
    ...fs,
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: (p) => p === '/usr/bin/git',
    pluginRepoPath: '/srv/repo',
    moduleDir: null,
    createRunner: () => behindRunner
  })
  assert.deepEqual(res2, {
    updated: true,
    from: 'abc1234',
    to: 'def5678',
    commits: [
      { hash: 'def5678', subject: 'feat: second' },
      { hash: 'ccc1111', subject: 'fix: first' }
    ]
  })
  assert.ok(
    behindCalls.some(
      (c) => c.includes('pull') && c.includes('--ff-only') && c.includes('origin') && c.includes('main')
    )
  )
})

// Regression (v1.0.0 review D4): reject when branch upstream remote is not `origin` (or unset / detached HEAD).
test('checkUpdate and runUpdate reject when branch upstream remote is not origin', async () => {
  const fs = makeFs(['/srv/repo'])
  const baseOpts = {
    ...fs,
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: (p: string) => p === '/usr/bin/git',
    pluginRepoPath: '/srv/repo'
  }

  for (const handlers of [
    {
      'remote get-url origin': { stdout: 'https://github.com/klaycuwy/orca-skill-sync.git\n' },
      'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
      'config --get -- branch.main.remote': { stdout: 'evil\n' }
    },
    {
      'remote get-url origin': { stdout: 'https://github.com/klaycuwy/orca-skill-sync.git\n' },
      'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
      'config --get -- branch.main.remote': { stdout: '', exitCode: 1 }
    },
    {
      'remote get-url origin': { stdout: 'https://github.com/klaycuwy/orca-skill-sync.git\n' },
      'rev-parse --abbrev-ref HEAD': { stdout: 'HEAD\n' }
    }
  ]) {
    const { calls, runner } = makeFakeGit(handlers)
    await assert.rejects(
      () => checkUpdate({ ...baseOpts, moduleDir: null, createRunner: () => runner }),
      (err: Error & { code?: string }) => err.code === 'plugin_repo_upstream_mismatch'
    )
    await assert.rejects(
      () => runUpdate({ ...baseOpts, moduleDir: null, createRunner: () => runner }),
      (err: Error & { code?: string }) => err.code === 'plugin_repo_upstream_mismatch'
    )
    assert.equal(calls.some((c) => c.includes('fetch') || c.includes('pull')), false)
  }
})

// The pull names the remote branch the local branch tracks, which may have another name
// (local `dev` tracking `origin/main`) (v1.0.0 review D4 follow-up).
test('runUpdate pulls the tracked remote branch when it is named differently', async () => {
  const fs = makeFs(['/srv/repo'])
  const calls: string[][] = []
  let headCalls = 0
  const runner: CliRunner = async (args) => {
    calls.push([...args])
    const cmd = args.slice(2).join(' ')
    if (cmd === 'remote get-url origin') return { stdout: 'https://github.com/acme/orca-skill-sync.git\n', stderr: '', exitCode: 0 }
    if (cmd === 'rev-parse --abbrev-ref HEAD') return { stdout: 'dev\n', stderr: '', exitCode: 0 }
    if (cmd === 'config --get -- branch.dev.remote') return { stdout: 'origin\n', stderr: '', exitCode: 0 }
    if (cmd === 'rev-parse --short HEAD') {
      headCalls += 1
      return { stdout: headCalls === 1 ? 'abc1234\n' : 'def5678\n', stderr: '', exitCode: 0 }
    }
    if (cmd === 'rev-parse --abbrev-ref @{u}') return { stdout: 'origin/main\n', stderr: '', exitCode: 0 }
    if (cmd === 'rev-list --left-right --count HEAD...@{u}') return { stdout: '0\t1\n', stderr: '', exitCode: 0 }
    return { stdout: '', stderr: '', exitCode: 0 }
  }
  await runUpdate({
    ...fs,
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: (p) => p === '/usr/bin/git',
    pluginRepoPath: '/srv/repo',
    moduleDir: null,
    createRunner: () => runner
  })
  const pull = calls.find((c) => c.includes('pull'))
  assert.deepEqual(pull?.slice(-4), ['--ff-only', '--', 'origin', 'main'])
})

// v1.1.0: a copy Orca installed from its plugin catalog is not inside a git clone. It must report
// selfUpdate: false and refuse to `git pull` some other clone found in the home folder.
test('getInstallInfo tells a dev clone from a catalog install, and catalog installs never pull', async () => {
  const fs = makeFs(['/home/u/skill-loadout'], {
    '/home/u/skill-loadout/plugin/orca-plugin.json': JSON.stringify({ id: 'skill-loadout', version: '1.1.0' }),
    '/opt/orca/plugins/klaycuwy.skill-loadout/orca-plugin.json': JSON.stringify({ id: 'skill-loadout', version: '1.1.0' })
  })

  assert.deepEqual(
    getInstallInfo({ ...fs, platform: 'linux', moduleDir: '/home/u/skill-loadout/plugin/src' }),
    { selfUpdate: true, version: '1.1.0' }
  )
  const catalog = { ...fs, platform: 'linux', moduleDir: '/opt/orca/plugins/klaycuwy.skill-loadout/src' }
  assert.deepEqual(getInstallInfo(catalog), { selfUpdate: false, version: '1.1.0' })
  // Unknown module folder: keep the old self-update behaviour.
  assert.deepEqual(getInstallInfo({ ...fs, platform: 'linux', moduleDir: null }), {
    selfUpdate: true,
    version: null
  })

  const { runner, calls } = makeFakeGit({})
  await assert.rejects(
    () =>
      runUpdate({
        ...catalog,
        env: { HOME: '/home/u', PATH: '/usr/bin' },
        isExecutable: (p) => p === '/usr/bin/git',
        createRunner: () => runner
      }),
    (err: Error & { code?: string }) => err.code === 'plugin_managed_by_orca'
  )
  assert.equal(calls.length, 0)
})
