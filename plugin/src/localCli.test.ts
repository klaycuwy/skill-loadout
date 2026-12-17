import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import {
  resolveLocalCliScript,
  resolveNodeExecutable,
  runLocalSkillCommand
} from './localCli'
import { buildSkillArgv } from './skills'

test('resolveNodeExecutable finds node.exe on Windows PATH, standard folders, or falls back to Electron', () => {
  const foundPath = 'C:\\Program Files\\nodejs\\node.exe'
  assert.deepEqual(
    resolveNodeExecutable({
      platform: 'win32',
      env: { Path: 'C:\\Windows\\System32;C:\\Program Files\\nodejs' },
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\Orca.exe',
      isExecutable: (p) => p === foundPath
    }),
    { executable: foundPath }
  )

  // Falls back to ProgramFiles\nodejs\node.exe when PATH lacks node
  assert.deepEqual(
    resolveNodeExecutable({
      platform: 'win32',
      env: { Path: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' },
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\Orca.exe',
      isExecutable: (p) => p === foundPath
    }),
    { executable: foundPath }
  )

  // Falls back to Electron binary with ELECTRON_RUN_AS_NODE=1 when no system node exists
  const orcaExe = 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
  assert.deepEqual(
    resolveNodeExecutable({
      platform: 'win32',
      env: { Path: 'C:\\Windows\\System32' },
      execPath: orcaExe,
      isExecutable: (p) => p === orcaExe
    }),
    { executable: orcaExe, envOverrides: { ELECTRON_RUN_AS_NODE: '1' } }
  )

  // Throws node_not_found when nothing is runnable
  assert.throws(
    () =>
      resolveNodeExecutable({
        platform: 'win32',
        env: { Path: '' },
        execPath: '',
        isExecutable: () => false
      }),
    (err: { code?: string }) => err.code === 'node_not_found'
  )
})

test('resolveLocalCliScript prefers explicit setting, then installed library bin, then repo cli/orca-skill.mjs', () => {
  const explicit = 'D:\\tools\\orca-skill.mjs'
  assert.equal(
    resolveLocalCliScript({
      platform: 'win32',
      localCliPath: `"${explicit}"`,
      env: { USERPROFILE: 'C:\\Users\\alice' },
      isFile: (p) => p === explicit
    }),
    explicit
  )

  // Explicit setting never silently falls back
  assert.throws(
    () =>
      resolveLocalCliScript({
        platform: 'win32',
        localCliPath: 'D:\\missing\\orca-skill.mjs',
        env: { USERPROFILE: 'C:\\Users\\alice' },
        isFile: () => false
      }),
    (err: { code?: string }) => err.code === 'local_cli_not_installed'
  )

  // Installed copy under %USERPROFILE%\.orca-skill-library\bin\orca-skill.mjs
  const installed = 'C:\\Users\\alice\\.orca-skill-library\\bin\\orca-skill.mjs'
  assert.equal(
    resolveLocalCliScript({
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\alice' },
      moduleDir: null,
      cwd: 'C:\\Other',
      isFile: (p) => p === installed
    }),
    installed
  )

  // Bundled cli/orca-skill.mjs inside plugin repo root
  const repoRoot = 'C:\\Users\\alice\\orca-skill-sync'
  const bundled = `${repoRoot}\\cli\\orca-skill.mjs`
  const manifest = `${repoRoot}\\plugin\\orca-plugin.json`
  const existing = new Set([`${repoRoot}\\.git`, manifest, bundled])
  assert.equal(
    resolveLocalCliScript({
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\alice' },
      moduleDir: `${repoRoot}\\plugin\\src`,
      cwd: 'C:\\Other',
      exists: (p) => existing.has(p),
      isFile: (p) => p === bundled,
      readFile: () => JSON.stringify({ id: 'skill-sync' })
    }),
    bundled
  )

  // Regression (v1.0.0 review D4): cwd inside another repo must never be used to load cli/orca-skill.mjs.
  const untrustedRoot = 'C:\\untrusted\\repo'
  const untrustedBundled = `${untrustedRoot}\\cli\\orca-skill.mjs`
  const untrustedExisting = new Set([
    `${untrustedRoot}\\.git`,
    `${untrustedRoot}\\plugin\\orca-plugin.json`,
    untrustedBundled
  ])
  assert.throws(
    () =>
      resolveLocalCliScript({
        platform: 'win32',
        env: { USERPROFILE: 'C:\\Users\\alice' },
        moduleDir: null,
        cwd: `${untrustedRoot}\\workspace`,
        exists: (p) => untrustedExisting.has(p),
        isFile: (p) => p === untrustedBundled,
        readFile: () => JSON.stringify({ id: 'skill-sync' })
      }),
    (err: { code?: string }) => err.code === 'local_cli_not_installed'
  )
})

test('buildSkillArgv builds clean unquoted argv arrays for all subcommands', () => {
  const ws = "C:\\Users\\alice\\OneDrive\\综合 & bob's"
  assert.deepEqual(buildSkillArgv({ subcommand: 'list' }, { workspacePath: ws }), [
    'list',
    '--workspace',
    ws,
    '--json'
  ])
  assert.deepEqual(
    buildSkillArgv({ subcommand: 'enable', names: ['a', 'b'], agents: ['codex', 'claude'] }, { workspacePath: ws }),
    ['enable', '--agents', 'claude,codex', '--workspace', ws, '--json', '--', 'a', 'b']
  )
  assert.deepEqual(
    buildSkillArgv({ subcommand: 'global', action: 'set', category: '01 常用', global: true }, { workspacePath: ws }),
    ['global', 'set', '--workspace', ws, '--json', '--', '01 常用', 'on']
  )
  assert.deepEqual(
    buildSkillArgv({ subcommand: 'doctor', fix: true }, { workspacePath: ws }),
    ['doctor', '--fix', '--workspace', ws, '--json']
  )
  assert.deepEqual(
    buildSkillArgv(
      { subcommand: 'install', from: '0123456789abcdef01234567', names: ['my-skill'], replace: true },
      { workspacePath: ws }
    ),
    [
      'install',
      '--from',
      '0123456789abcdef01234567',
      '--replace',
      '--workspace',
      ws,
      '--json',
      '--',
      'my-skill'
    ]
  )
})

test('runLocalSkillCommand executes the real cli/orca-skill.mjs end-to-end (including non-zero conflict JSON)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loadout-local-cli-'))
  try {
    const library = join(root, 'library')
    const home = join(root, 'home')
    const workspace = join(root, 'workspace with spaces')
    mkdirSync(join(library, 'skills', 'alpha'), { recursive: true })
    mkdirSync(home, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    writeFileSync(
      join(library, 'skills', 'alpha', 'SKILL.md'),
      '---\nname: Alpha\ndescription: Local test skill\n---\n# Alpha\n',
      'utf8'
    )

    const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
    const cliScript = join(repoRoot, 'cli', 'orca-skill.mjs')
    const nodeEnv = {
      ...process.env,
      ORCA_SKILL_HOME: home,
      ORCA_SKILL_LINK_MODE: 'mirror'
    }

    const enableRes = await runLocalSkillCommand(
      { path: workspace },
      { subcommand: 'enable', names: ['alpha'] },
      {
        timeoutMs: 15_000,
        libraryPath: library,
        resolveCliOptions: { localCliPath: cliScript },
        resolveNodeOptions: { env: nodeEnv }
      }
    )
    assert.equal(enableRes.ok, true)

    const listRes = await runLocalSkillCommand(
      { path: workspace },
      { subcommand: 'list' },
      {
        timeoutMs: 15_000,
        libraryPath: library,
        resolveCliOptions: { localCliPath: cliScript },
        resolveNodeOptions: { env: nodeEnv }
      }
    )
    assert.equal(listRes.ok, true)
    assert.equal((listRes as { skills?: { name: string; enabled: boolean }[] }).skills?.[0]?.enabled, true)

    // Non-zero exit (LINK_CONFLICT = exit 2) still returns parsed JSON payload instead of throwing
    mkdirSync(join(workspace, '.claude', 'skills', 'beta'), { recursive: true })
    mkdirSync(join(library, 'skills', 'beta'), { recursive: true })
    writeFileSync(join(library, 'skills', 'beta', 'SKILL.md'), '# Beta\n', 'utf8')
    const conflictRes = await runLocalSkillCommand(
      { path: workspace },
      { subcommand: 'enable', names: ['beta'], agents: ['claude'] },
      {
        timeoutMs: 15_000,
        libraryPath: library,
        resolveCliOptions: { localCliPath: cliScript },
        resolveNodeOptions: { env: nodeEnv }
      }
    )
    assert.equal(conflictRes.ok, false)
    assert.equal(conflictRes.errors[0]?.code, 'LINK_CONFLICT')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('quick commands run in-process and answer exactly as a separate Node process does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loadout-inproc-'))
  const savedHome = process.env.ORCA_SKILL_HOME
  try {
    const library = join(root, 'library')
    const home = join(root, 'home')
    const workspace = join(root, 'workspace')
    for (const name of ['alpha', 'beta']) {
      mkdirSync(join(library, 'skills', name), { recursive: true })
      writeFileSync(join(library, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n`, 'utf8')
    }
    mkdirSync(home, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    process.env.ORCA_SKILL_HOME = home

    const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
    const cliScript = join(repoRoot, 'cli', 'orca-skill.mjs')
    const logs: string[] = []
    const run = (command: Parameters<typeof runLocalSkillCommand>[1], inProcess?: boolean) =>
      runLocalSkillCommand({ path: workspace }, command, {
        timeoutMs: 15_000,
        libraryPath: library,
        inProcess,
        log: (m) => logs.push(m),
        resolveCliOptions: { localCliPath: cliScript }
      })

    const enabled = await run({ subcommand: 'enable', names: ['alpha'], agents: ['claude'] })
    assert.equal(enabled.ok, true)
    const fast = await run({ subcommand: 'list' })
    const slow = await run({ subcommand: 'list' }, false)
    assert.deepEqual(fast, slow)
    const skills = (fast as { skills?: { name: string; enabled: boolean }[] }).skills ?? []
    assert.deepEqual(skills.map((s) => [s.name, s.enabled]), [['alpha', true], ['beta', false]])
    assert.match(logs[0], /enable \(in-process\)/)
    assert.match(logs[1], /list \(in-process\)/)
    assert.match(logs[2], /list \(node\)/)
  } finally {
    if (savedHome === undefined) delete process.env.ORCA_SKILL_HOME
    else process.env.ORCA_SKILL_HOME = savedHome
    rmSync(root, { recursive: true, force: true })
  }
})

// v1.1.0: a catalog install has only the plugin folder, so the CLI copy shipped inside it
// (<plugin>/cli/orca-skill.mjs) is found first, ahead of an older library copy.
test('resolveLocalCliScript prefers the CLI shipped inside the plugin folder', () => {
  const pluginDir = 'C:\\Users\\alice\\AppData\\Roaming\\orca\\plugins\\klaycuwy.skill-loadout'
  const shipped = `${pluginDir}\\cli\\orca-skill.mjs`
  const installed = 'C:\\Users\\alice\\.orca-skill-library\\bin\\orca-skill.mjs'
  assert.equal(
    resolveLocalCliScript({
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\alice' },
      moduleDir: `${pluginDir}\\src`,
      isFile: (p) => p === shipped || p === installed
    }),
    shipped
  )
})
