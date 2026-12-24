#!/usr/bin/env node
/**
 * End-to-end verification script for local Windows workspaces (also runnable on Linux in
 * ORCA_SKILL_LINK_MODE=mirror mode).
 *
 * Exercises the plugin's real local execution path (`plugin/src/localCli.ts` -> `runLocalSkillCommand`,
 * which runs quick commands in-process via `plugin/cli/orca-skill.mjs` and spawns Node for slower
 * commands such as `install` and `import-local`).
 *
 * Safety: everything runs inside a freshly created directory under `os.tmpdir()`.
 * `ORCA_SKILL_HOME`, `ORCA_SKILL_LIBRARY`, `HOME`, and `USERPROFILE` are all redirected to that
 * temporary directory before loading the CLI so real user skills/configs are never touched.
 *
 * Usage (from repository root):
 *   node plugin/scripts/e2e-windows.mjs
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { holdOpen } from '../../cli/test/support/hold-open.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '../..')
const pluginSrcDir = path.join(repoRoot, 'plugin', 'src')
const expectedCliPath = path.join(repoRoot, 'plugin', 'cli', 'orca-skill.mjs')

// Create isolated temporary root before importing any plugin/CLI code.
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'osk-win-e2e-'))
const tmpHome = path.join(tempRoot, 'home')
const tmpLibrary = path.join(tempRoot, 'library')
// Deliberately include spaces and CJK characters to cover Windows path quoting/Unicode handling.
const wsA = path.join(tempRoot, '工作 区 A')
const wsB = path.join(tempRoot, '工作 区 B')
const wsDoctor = path.join(tempRoot, '工作 区 体检')

fs.mkdirSync(tmpHome, { recursive: true })
fs.mkdirSync(tmpLibrary, { recursive: true })
fs.mkdirSync(wsA, { recursive: true })
fs.mkdirSync(wsB, { recursive: true })
fs.mkdirSync(wsDoctor, { recursive: true })

// Redirect every home/library lookup inside this process and any spawned child process.
// Setting process.env (instead of resolveNodeOptions.env) also lets runLocalSkillCommand take
// its real in-process fast path for quick commands, matching Windows production behavior.
process.env.ORCA_SKILL_HOME = tmpHome
process.env.ORCA_SKILL_LIBRARY = tmpLibrary
process.env.HOME = tmpHome
process.env.USERPROFILE = tmpHome
if (process.platform === 'win32') {
  // Ensure os.homedir() resolves USERPROFILE instead of falling back to real HOMEDRIVE/HOMEPATH.
  delete process.env.HOMEDRIVE
  delete process.env.HOMEPATH
} else {
  // Simulate Windows all-mirror mode on Linux before plugin/cli/orca-skill.mjs is imported.
  process.env.ORCA_SKILL_LINK_MODE = 'mirror'
}

// The plugin sources use extensionless TS imports, which plain Node does not resolve directly.
if (typeof registerHooks !== 'function') {
  console.error(`需要 Node.js 22.15+（当前为 ${process.version}）以直接加载 plugin/src/*.ts。`)
  fs.rmSync(tempRoot, { recursive: true, force: true })
  process.exit(1)
}
registerHooks({
  resolve(specifier, context, next) {
    if (
      /^\.\.?\//.test(specifier) &&
      !path.extname(specifier) &&
      context.parentURL &&
      context.parentURL.endsWith('.ts')
    ) {
      return next(`${specifier}.ts`, context)
    }
    return next(specifier, context)
  }
})

let runLocalSkillCommand
let resolveLocalCliScript
try {
  ;({ runLocalSkillCommand, resolveLocalCliScript } = await import('../src/localCli.ts'))
} catch (err) {
  console.error(`无法直接加载 plugin/src/localCli.ts（当前 Node ${process.version}，建议 Node 22.18+ / 24+）：`, err)
  fs.rmSync(tempRoot, { recursive: true, force: true })
  process.exit(1)
}

const resolvedCli = resolveLocalCliScript({ moduleDir: pluginSrcDir })

console.log('============================================================')
console.log('Skill Loadout 本地镜像 / Windows 真机端到端实测')
console.log('============================================================')
console.log(`仓库路径:   ${repoRoot}`)
console.log(`运行平台:   ${process.platform} (${process.arch}) | Node ${process.version}`)
console.log(`链接模式:   ${process.platform === 'win32' ? 'Windows 默认全镜像' : `ORCA_SKILL_LINK_MODE=${process.env.ORCA_SKILL_LINK_MODE}`}`)
console.log(`CLI 脚本:   ${resolvedCli}`)
console.log(`临时根目录: ${tempRoot}`)
console.log(`临时 HOME:  ${tmpHome}`)
console.log(`临时库路径: ${tmpLibrary}`)
console.log('============================================================\n')

assert.equal(
  path.resolve(resolvedCli).toLowerCase(),
  path.resolve(expectedCliPath).toLowerCase(),
  `Expected plugin bundled CLI at ${expectedCliPath}, got ${resolvedCli}`
)

// Helper: execute a SkillCommand through the plugin's real runLocalSkillCommand path and record
// whether it ran in-process or in a spawned Node subprocess.
async function runCmd(workspacePath, command, { timeoutMs = 60_000, modes } = {}) {
  const result = await runLocalSkillCommand(
    { path: workspacePath },
    command,
    {
      libraryPath: tmpLibrary,
      timeoutMs,
      resolveCliOptions: { moduleDir: pluginSrcDir },
      log: (msg) => {
        if (!modes) return
        if (msg.includes('(in-process)')) modes.add('in-process')
        else if (msg.includes('(node)')) modes.add('node')
      }
    }
  )
  return result
}

function createLibrarySkill(name, body, extraFiles = {}) {
  const dir = path.join(tmpLibrary, 'skills', name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf8')
  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(dir, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }
  return dir
}

// Simulate editor atomic save (write temp file + rename over destination), with brief Windows
// EPERM/EBUSY retry in case Defender/indexer briefly touches the newly written temp file.
function atomicReplaceFile(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  fs.writeFileSync(tmp, content, 'utf8')
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, filePath)
      return
    } catch (err) {
      if (process.platform === 'win32' && attempt < 4 && (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES')) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1))
        continue
      }
      throw err
    }
  }
}

function assertMirrorDir(mirrorDir, expectedSkillName) {
  const st = fs.lstatSync(mirrorDir)
  assert.equal(st.isSymbolicLink(), false, `${mirrorDir} should be a real directory, not a symlink`)
  assert.equal(st.isDirectory(), true, `${mirrorDir} should be a directory`)
  const markerPath = path.join(mirrorDir, '.orca-skill-managed.json')
  assert.equal(fs.existsSync(markerPath), true, `Missing marker at ${markerPath}`)
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
  assert.equal(marker.managedBy, 'orca-skill')
  assert.equal(marker.skill, expectedSkillName)
  return marker
}

/** The mirror must be its own file: a hard link would let an edit in one place change the library. */
function assertIndependentCopy(mirrorFile, libFile, label) {
  const m = fs.statSync(mirrorFile, { bigint: true })
  const l = fs.statSync(libFile, { bigint: true })
  assert.ok(m.ino !== 0n, `${label}: expected non-zero inode`)
  assert.ok(m.dev !== l.dev || m.ino !== l.ino, `${label}: shares its file with the library`)
  assert.ok(fs.readFileSync(mirrorFile).equals(fs.readFileSync(libFile)), `${label}: content differs`)
}

function toggleDriveCase(winPath) {
  if (process.platform !== 'win32' || !/^[A-Za-z]:/.test(winPath)) return winPath
  const drive = winPath[0]
  const toggled = drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()
  return toggled + winPath.slice(1)
}

class SkipScenarioError extends Error {
  constructor(reason) {
    super(reason)
    this.isSkip = true
  }
}

function isNetworkOrGitUnavailable(errOrMessage) {
  const text = typeof errOrMessage === 'string'
    ? errOrMessage
    : `${errOrMessage?.code || ''} ${errOrMessage?.message || ''} ${errOrMessage?.output || ''}`
  return /git is not installed|ENOENT|Could not resolve|unable to access|Failed to connect|Connection (timed out|reset|refused)|TLS|SSL|network|timed out|timeout|RPC failed|Recv failure|OpenSSL|proxy|443|GIT_FAILED|GIT_NOT_FOUND/i.test(text)
}

const results = []

async function runScenario(id, name, fn) {
  const modes = new Set()
  const started = Date.now()
  process.stdout.write(`[${id}/12] ${name} ... `)
  try {
    const detail = (await fn(modes)) || ''
    const ms = Date.now() - started
    const modeLabel = modes.size > 0 ? Array.from(modes).join('+') : 'runLocalSkillCommand'
    console.log(`PASS (${ms} ms)`)
    results.push({ id, name, status: 'PASS', ms, mode: modeLabel, detail })
  } catch (err) {
    const ms = Date.now() - started
    const modeLabel = modes.size > 0 ? Array.from(modes).join('+') : 'runLocalSkillCommand'
    if (err && err.isSkip) {
      console.log(`SKIP (${ms} ms) — ${err.message}`)
      results.push({ id, name, status: 'SKIP', ms, mode: modeLabel, detail: err.message })
    } else {
      const msg = err && err.stack ? err.stack : String(err)
      console.log(`FAIL (${ms} ms)`)
      results.push({ id, name, status: 'FAIL', ms, mode: modeLabel, detail: err?.message || String(err), stack: msg })
    }
  }
}

// ---------------------------------------------------------------------------
// Seed initial skills in the temporary library
// ---------------------------------------------------------------------------
const alphaLib = createLibrarySkill(
  'alpha',
  '---\nname: Alpha Skill\ndescription: Basic mirror test skill\n---\n# Alpha v1\n',
  { 'notes.txt': 'alpha-notes-v1\n' }
)

// ---------------------------------------------------------------------------
// Scenario 1: list
// ---------------------------------------------------------------------------
await runScenario(1, 'list 列出库中 skill 与 installedAgents', async (modes) => {
  const res = await runCmd(wsA, { subcommand: 'list' }, { modes })
  assert.equal(res.ok, true, `list failed: ${JSON.stringify(res.errors)}`)
  assert.ok(Array.isArray(res.skills), 'skills should be an array')
  assert.ok(res.skills.some((s) => s.name === 'alpha'), 'alpha should appear in list')
  assert.ok(Array.isArray(res.installedAgents), 'installedAgents should be present as an array')
  assert.ok(Array.isArray(res.staleMirrors), 'staleMirrors should be present as an array')

  // On Windows, also verify case-toggled drive letter resolves cleanly.
  let extra = ''
  if (process.platform === 'win32') {
    const altRes = await runCmd(toggleDriveCase(wsA), { subcommand: 'list' }, { modes })
    assert.equal(altRes.ok, true, 'list with toggled Windows drive letter case should succeed')
    extra = '，已验证盘符大小写兼容'
  }
  return `发现 ${res.skills.length} 个 skill，installedAgents=[${res.installedAgents.join(',')}]${extra}`
})

// ---------------------------------------------------------------------------
// Scenario 2: enable / disable across all 4 agents (all 4 mirror directories)
// ---------------------------------------------------------------------------
await runScenario(2, '启用 / 停用（四智能体镜像 + 独立副本校验）', async (modes) => {
  // 2a. Enable all four agents: creates mirrors in .claude/skills, .agents/skills, .codebuddy/skills.
  const enAll = await runCmd(
    wsA,
    { subcommand: 'enable', names: ['alpha'], agents: ['claude', 'antigravity', 'codebuddy', 'codex'] },
    { modes }
  )
  assert.equal(enAll.ok, true, `enable all failed: ${JSON.stringify(enAll.errors)}`)

  for (const relDir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) {
    const mirrorDir = path.join(wsA, relDir, 'alpha')
    assertMirrorDir(mirrorDir, 'alpha')
    assertIndependentCopy(path.join(mirrorDir, 'SKILL.md'), path.join(alphaLib, 'SKILL.md'), `${relDir}/alpha/SKILL.md`)
    assertIndependentCopy(path.join(mirrorDir, 'notes.txt'), path.join(alphaLib, 'notes.txt'), `${relDir}/alpha/notes.txt`)
  }
  assert.equal(fs.existsSync(path.join(wsA, '.agent/skills/alpha')), false, '.agent/skills should stay absent when codex is also on')

  // 2b. Switch to antigravity-only: creates mirror in .agent/skills and removes the other three.
  const enAg = await runCmd(
    wsA,
    { subcommand: 'enable', names: ['alpha'], agents: ['antigravity'] },
    { modes }
  )
  assert.equal(enAg.ok, true, `enable antigravity-only failed: ${JSON.stringify(enAg.errors)}`)
  const agMirror = path.join(wsA, '.agent/skills/alpha')
  assertMirrorDir(agMirror, 'alpha')
  assertIndependentCopy(path.join(agMirror, 'SKILL.md'), path.join(alphaLib, 'SKILL.md'), '.agent/skills/alpha/SKILL.md')
  for (const relDir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) {
    assert.equal(fs.existsSync(path.join(wsA, relDir, 'alpha')), false, `${relDir}/alpha should be removed`)
  }

  // 2c. Disable: every target directory is cleaned up.
  const dis = await runCmd(wsA, { subcommand: 'disable', names: ['alpha'] }, { modes })
  assert.equal(dis.ok, true, `disable failed: ${JSON.stringify(dis.errors)}`)
  for (const relDir of ['.claude/skills', '.agents/skills', '.agent/skills', '.codebuddy/skills']) {
    assert.equal(fs.existsSync(path.join(wsA, relDir, 'alpha')), false, `${relDir}/alpha should be removed after disable`)
  }
  return '四个目录（.claude/.agents/.agent/.codebuddy）均验证为独立副本并在停用后清除'
})

// ---------------------------------------------------------------------------
// Scenario 3: two workspaces + editor-style save (in-place -> rename replace + new file)
// ---------------------------------------------------------------------------
const syncLib = createLibrarySkill(
  'sync-demo',
  '---\nname: sync-demo\ndescription: Editor save sync test\n---\nv1\n'
)

await runScenario(3, '双工作区 + 编辑器式保存（原地改→rename覆盖→新增文件）自动同步', async (modes) => {
  assert.equal(
    (await runCmd(wsA, { subcommand: 'enable', names: ['sync-demo'], agents: ['claude', 'codex'] }, { modes })).ok,
    true
  )
  assert.equal(
    (await runCmd(wsB, { subcommand: 'enable', names: ['sync-demo'], agents: ['claude', 'codex'] }, { modes })).ok,
    true
  )

  const libMd = path.join(syncLib, 'SKILL.md')
  // Trigger the exact cascade: in-place edit (v3) -> atomic temp+rename replace (v4) -> new file extra.md.
  fs.writeFileSync(libMd, '---\nname: sync-demo\ndescription: Editor save sync test\n---\nv3\n', 'utf8')
  const v4 = '---\nname: sync-demo\ndescription: Editor save sync test\n---\nv4\n'
  atomicReplaceFile(libMd, v4)
  fs.writeFileSync(path.join(syncLib, 'extra.md'), 'extra-from-library\n', 'utf8')

  const liBefore = await runCmd(wsA, { subcommand: 'list' }, { modes })
  assert.equal(liBefore.ok, true)
  assert.ok(liBefore.staleMirrors.includes('sync-demo'), `Expected staleMirrors to include sync-demo, got ${JSON.stringify(liBefore.staleMirrors)}`)

  const rs = await runCmd(wsA, { subcommand: 'resync', stale: true }, { modes })
  assert.equal(rs.ok, true, `resync --stale failed: ${JSON.stringify(rs.errors)}`)
  assert.ok(rs.synced.includes('sync-demo'), `Expected synced to include sync-demo, got ${JSON.stringify(rs.synced)}`)
  assert.deepEqual(rs.errors, [])

  for (const ws of [wsA, wsB]) {
    for (const relDir of ['.claude/skills', '.agents/skills']) {
      const mDir = path.join(ws, relDir, 'sync-demo')
      assertMirrorDir(mDir, 'sync-demo')
      assert.equal(fs.readFileSync(path.join(mDir, 'SKILL.md'), 'utf8'), v4, `${ws} ${relDir} SKILL.md`)
      assert.equal(fs.readFileSync(path.join(mDir, 'extra.md'), 'utf8'), 'extra-from-library\n', `${ws} ${relDir} extra.md`)
      assertIndependentCopy(path.join(mDir, 'SKILL.md'), libMd, `${ws} ${relDir} SKILL.md`)
    }
  }

  const liAfter = await runCmd(wsB, { subcommand: 'list' }, { modes })
  assert.deepEqual(liAfter.staleMirrors, [], 'staleMirrors should be empty after resync')
  return '工作区 A/B 均更新至 v4 并含 extra.md，无 LINK_CONFLICT'
})

// ---------------------------------------------------------------------------
// Scenario 4: protect user-modified mirror while refreshing other workspace
// ---------------------------------------------------------------------------
const guardLib = createLibrarySkill(
  'guard-demo',
  '---\nname: guard-demo\ndescription: User edit protection test\n---\nv1\n'
)

await runScenario(4, '用户手改镜像保护（不被覆盖、不反复报 stale）', async (modes) => {
  assert.equal(
    (await runCmd(wsA, { subcommand: 'enable', names: ['guard-demo'], agents: ['codex'] }, { modes })).ok,
    true
  )
  assert.equal(
    (await runCmd(wsB, { subcommand: 'enable', names: ['guard-demo'], agents: ['codex'] }, { modes })).ok,
    true
  )

  // User edits wsA's mirror via rename.
  const userEdited = '---\nname: guard-demo\n---\nuser custom edit in wsA\n'
  const wsAMirrorMd = path.join(wsA, '.agents/skills/guard-demo/SKILL.md')
  atomicReplaceFile(wsAMirrorMd, userEdited)

  // Library updates to v2 via rename replace.
  const v2 = '---\nname: guard-demo\ndescription: User edit protection test\n---\nv2\n'
  atomicReplaceFile(path.join(guardLib, 'SKILL.md'), v2)

  // list detects guard-demo is stale (wsB) and flags conflict on wsA.
  const li1 = await runCmd(wsA, { subcommand: 'list' }, { modes })
  assert.ok(li1.staleMirrors.includes('guard-demo'), 'guard-demo should be stale because wsB lags behind')
  const card1 = li1.skills.find((s) => s.name === 'guard-demo')
  assert.equal(card1.links['.agents/skills'].status, 'conflict')
  assert.equal(card1.links['.agents/skills'].detail, 'mirror modified by user')

  // resync --stale updates wsB, preserves wsA's edits, and reports LINK_CONFLICT.
  const rs = await runCmd(wsA, { subcommand: 'resync', stale: true }, { modes })
  assert.equal(rs.ok, false, 'resync --stale should report partial conflict for protected wsA mirror')
  assert.ok(rs.errors.some((e) => e.code === 'LINK_CONFLICT'), `Expected LINK_CONFLICT, got ${JSON.stringify(rs.errors)}`)
  assert.equal(fs.readFileSync(wsAMirrorMd, 'utf8'), userEdited, 'wsA user edit must not be overwritten')
  assert.equal(fs.readFileSync(path.join(wsB, '.agents/skills/guard-demo/SKILL.md'), 'utf8'), v2, 'wsB should update to v2')

  // Subsequent list must NOT report guard-demo as stale again (no refresh loop).
  const li2 = await runCmd(wsA, { subcommand: 'list' }, { modes })
  assert.equal(li2.staleMirrors.includes('guard-demo'), false, 'user-modified mirror must not keep triggering staleMirrors')

  // Clean up test workspaces' guard-demo state so later scenarios stay uncluttered.
  fs.rmSync(path.join(wsA, '.agents/skills/guard-demo'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  await runCmd(wsA, { subcommand: 'disable', names: ['guard-demo'] }, { modes })
  await runCmd(wsB, { subcommand: 'disable', names: ['guard-demo'] }, { modes })
  return '工作区 A 手改内容完好且报 LINK_CONFLICT，工作区 B 更新至 v2，再次 list 不再报 stale'
})

// ---------------------------------------------------------------------------
// Scenario 5: global category on -> mirrors in tmpHome -> off -> cleaned up
// ---------------------------------------------------------------------------
const globalLib = createLibrarySkill(
  'glob-demo',
  '---\nname: glob-demo\ndescription: Global category test\n---\nv1\n'
)

await runScenario(5, '全局分类开关（临时 HOME 下三大全局目录镜像创建与清理）', async (modes) => {
  const tagRes = await runCmd(wsA, { subcommand: 'tags', name: 'glob-demo', tags: ['01 全局实测'] }, { modes })
  assert.equal(tagRes.ok, true, `tags failed: ${JSON.stringify(tagRes.errors)}`)

  const onRes = await runCmd(
    wsA,
    { subcommand: 'global', action: 'set', category: '01 全局实测', global: true },
    { modes }
  )
  assert.equal(onRes.ok, true, `global set on failed: ${JSON.stringify(onRes.errors)}`)

  const globalRelDirs = ['.claude/skills', '.codebuddy/skills', '.agents/skills']
  for (const relDir of globalRelDirs) {
    const gDir = path.join(tmpHome, relDir, 'glob-demo')
    assertMirrorDir(gDir, 'glob-demo')
    assertIndependentCopy(path.join(gDir, 'SKILL.md'), path.join(globalLib, 'SKILL.md'), `home/${relDir}/glob-demo`)
  }

  // Update library skill and verify resync --stale refreshes all 3 global mirrors too.
  const v2 = '---\nname: glob-demo\ndescription: Global category test\n---\nv2\n'
  atomicReplaceFile(path.join(globalLib, 'SKILL.md'), v2)
  const li = await runCmd(wsA, { subcommand: 'list' }, { modes })
  assert.ok(li.staleMirrors.includes('glob-demo'), 'staleMirrors should detect stale global mirrors')
  const rs = await runCmd(wsA, { subcommand: 'resync', stale: true }, { modes })
  assert.equal(rs.ok, true, `global resync failed: ${JSON.stringify(rs.errors)}`)
  for (const relDir of globalRelDirs) {
    assert.equal(fs.readFileSync(path.join(tmpHome, relDir, 'glob-demo/SKILL.md'), 'utf8'), v2)
  }

  const offRes = await runCmd(
    wsA,
    { subcommand: 'global', action: 'set', category: '01 全局实测', global: false },
    { modes }
  )
  assert.equal(offRes.ok, true, `global set off failed: ${JSON.stringify(offRes.errors)}`)
  for (const relDir of globalRelDirs) {
    assert.equal(fs.existsSync(path.join(tmpHome, relDir, 'glob-demo')), false, `${relDir}/glob-demo should be removed`)
  }
  return '临时 HOME 下 .claude/.codebuddy/.agents 镜像创建、热更新及关闭清理均正常'
})

// ---------------------------------------------------------------------------
// Scenario 6: discover & import-local from tmpHome/.codex/skills/local-foo
// ---------------------------------------------------------------------------
await runScenario(6, '导入本地 skill（discover → import-local → 镜像替换与原件进回收站）', async (modes) => {
  const localFooDir = path.join(tmpHome, '.codex', 'skills', 'local-foo')
  const localBody = '---\nname: local-foo\ndescription: Discovered local Codex skill\n---\n# Local Foo\n'
  fs.mkdirSync(localFooDir, { recursive: true })
  fs.writeFileSync(path.join(localFooDir, 'SKILL.md'), localBody, 'utf8')

  const disc = await runCmd(wsA, { subcommand: 'discover' }, { modes })
  assert.equal(disc.ok, true, `discover failed: ${JSON.stringify(disc.errors)}`)
  const row = (disc.skills || []).find((s) => s.name === 'local-foo')
  assert.ok(row, `local-foo not discovered: ${JSON.stringify(disc.skills)}`)
  assert.ok(row.sources.some((src) => src.folder === '~/.codex/skills'), 'Expected source in ~/.codex/skills')

  const choice = JSON.stringify({ name: 'local-foo', revision: row.revision, main: 0 })
  const imp = await runCmd(wsA, { subcommand: 'import-local', choices: [choice] }, { modes })
  assert.equal(imp.ok, true, `import-local failed: ${JSON.stringify(imp.errors)}`)

  // 1. Imported into library
  const libFooMd = path.join(tmpLibrary, 'skills', 'local-foo', 'SKILL.md')
  assert.equal(fs.readFileSync(libFooMd, 'utf8'), localBody)

  // 2. Original ~/.codex/skills/local-foo replaced with managed mirror
  assertMirrorDir(localFooDir, 'local-foo')
  assertIndependentCopy(path.join(localFooDir, 'SKILL.md'), libFooMd, '~/.codex/skills/local-foo/SKILL.md')

  // 3. Original copy moved to library recycle bin
  const trashRes = await runCmd(wsA, { subcommand: 'trash', action: 'list' }, { modes })
  assert.equal(trashRes.ok, true)
  assert.ok(
    trashRes.items.some((item) => item.name === 'local-foo'),
    `Expected original local-foo in trash, got ${JSON.stringify(trashRes.items)}`
  )
  return '已发现并导入库，原位置替换为受管镜像，原件进入回收站'
})

// ---------------------------------------------------------------------------
// Scenario 7: install from GitHub + reinstall with --replace (SKIP on network failure)
// ---------------------------------------------------------------------------
await runScenario(7, '从 GitHub 扫描安装小 skill 并 --replace 重装同步双工作区', async (modes) => {
  const repoUrl = 'https://github.com/anthropics/skills/tree/main/skills'
  let scan
  try {
    scan = await runCmd(wsA, { subcommand: 'install', url: repoUrl }, { timeoutMs: 120_000, modes })
  } catch (err) {
    if (isNetworkOrGitUnavailable(err)) {
      throw new SkipScenarioError(`网络或 git 不可用: ${err.message}`)
    }
    throw err
  }
  if (!scan.ok) {
    const errText = (scan.errors || []).map((e) => `${e.code}: ${e.message}`).join('; ')
    if (isNetworkOrGitUnavailable(errText)) {
      throw new SkipScenarioError(`网络或 git 不可用: ${errText}`)
    }
    assert.fail(`install scan failed unexpectedly: ${errText}`)
  }

  const eligible = (scan.candidates || [])
    .filter((c) => !c.problem && c.name !== 'pdf')
    .sort((a, b) => a.fileCount - b.fileCount || a.totalBytes - b.totalBytes || (a.name < b.name ? -1 : 1))
  assert.ok(eligible.length > 0, 'No eligible skills found in anthropics/skills')
  const picked = eligible[0]

  const inst1 = await runCmd(
    wsA,
    { subcommand: 'install', from: scan.token, names: [picked.name] },
    { timeoutMs: 120_000, modes }
  )
  assert.equal(inst1.ok, true, `install failed: ${JSON.stringify(inst1.errors)}`)
  assert.equal(inst1.installed[0]?.name, picked.name)

  // Enable the installed skill in both workspaces.
  assert.equal(
    (await runCmd(wsA, { subcommand: 'enable', names: [picked.name], agents: ['claude', 'codex'] }, { modes })).ok,
    true
  )
  assert.equal(
    (await runCmd(wsB, { subcommand: 'enable', names: [picked.name], agents: ['claude', 'codex'] }, { modes })).ok,
    true
  )

  // Mutate the library copy + mirrors with a marker line so we can prove --replace overwrites them.
  const sentinel = '\n<!-- e2e-before-reinstall -->\n'
  const libSkillMd = path.join(tmpLibrary, 'skills', picked.name, 'SKILL.md')
  const origContent = fs.readFileSync(libSkillMd, 'utf8')
  atomicReplaceFile(libSkillMd, origContent + sentinel)
  assert.equal((await runCmd(wsA, { subcommand: 'resync', stale: true }, { modes })).ok, true)
  for (const ws of [wsA, wsB]) {
    assert.ok(fs.readFileSync(path.join(ws, '.agents/skills', picked.name, 'SKILL.md'), 'utf8').includes(sentinel))
  }

  // Scan again (network check) and reinstall with --replace.
  let scan2
  try {
    scan2 = await runCmd(wsA, { subcommand: 'install', url: repoUrl }, { timeoutMs: 120_000, modes })
  } catch (err) {
    if (isNetworkOrGitUnavailable(err)) {
      throw new SkipScenarioError(`重装扫描时网络不可用: ${err.message}`)
    }
    throw err
  }
  if (!scan2.ok) {
    const errText = (scan2.errors || []).map((e) => `${e.code}: ${e.message}`).join('; ')
    if (isNetworkOrGitUnavailable(errText)) {
      throw new SkipScenarioError(`重装扫描时网络不可用: ${errText}`)
    }
    assert.fail(`second install scan failed: ${errText}`)
  }

  const inst2 = await runCmd(
    wsA,
    { subcommand: 'install', from: scan2.token, names: [picked.name], replace: true },
    { timeoutMs: 120_000, modes }
  )
  assert.equal(inst2.ok, true, `install --replace failed: ${JSON.stringify(inst2.errors)}`)
  assert.equal(inst2.installed[0]?.replaced, true)
  assert.ok(inst2.installed[0]?.trashedPath && fs.existsSync(inst2.installed[0].trashedPath), 'old copy should be in trash')

  // Confirm all enabled workspace mirrors were automatically refreshed back to the clean GitHub version.
  for (const ws of [wsA, wsB]) {
    for (const relDir of ['.claude/skills', '.agents/skills']) {
      const text = fs.readFileSync(path.join(ws, relDir, picked.name, 'SKILL.md'), 'utf8')
      assert.equal(text.includes(sentinel), false, `${ws} ${relDir} should have refreshed after --replace`)
    }
  }
  return `选中最小 skill "${picked.name}"（${picked.fileCount} 文件），安装并 --replace 重装后双工作区镜像同步更新`
})

// ---------------------------------------------------------------------------
// Scenario 8: doctor (healthy -> delete a mirror file -> reports error -> doctor --fix repairs)
// ---------------------------------------------------------------------------
const docLib = createLibrarySkill(
  'doc-demo',
  '---\nname: doc-demo\ndescription: Doctor health check test\n---\n# Doctor Body\n',
  { 'helper.txt': 'doctor-helper\n' }
)

await runScenario(8, 'doctor 体检与 --fix 自动修复缺失镜像文件', async (modes) => {
  assert.equal(
    (await runCmd(wsDoctor, { subcommand: 'enable', names: ['doc-demo'], agents: ['claude', 'codex'] }, { modes })).ok,
    true
  )

  const docHealthy = await runCmd(wsDoctor, { subcommand: 'doctor', fix: false }, { modes })
  assert.equal(docHealthy.ok, true, `doctor should be healthy initially: ${JSON.stringify(docHealthy.issues)}`)
  assert.equal(docHealthy.healthy, true)
  assert.deepEqual(docHealthy.issues, [])

  // Manually delete a file inside one mirror directory.
  const victim = path.join(wsDoctor, '.agents/skills/doc-demo/helper.txt')
  fs.unlinkSync(victim)
  assert.equal(fs.existsSync(victim), false)

  const docBroken = await runCmd(wsDoctor, { subcommand: 'doctor', fix: false }, { modes })
  assert.equal(docBroken.ok, false, 'doctor should report unhealthy after deleting mirror file')
  assert.equal(docBroken.healthy, false)
  assert.ok(
    docBroken.issues.some((i) => i.name === 'doc-demo' && i.target === '.agents/skills'),
    `Expected issue for doc-demo/.agents/skills, got ${JSON.stringify(docBroken.issues)}`
  )

  const docFixed = await runCmd(wsDoctor, { subcommand: 'doctor', fix: true }, { modes })
  assert.equal(docFixed.ok, true, `doctor --fix failed: ${JSON.stringify(docFixed.errors)}`)
  assert.equal(docFixed.healthy, true)
  assert.equal(fs.readFileSync(victim, 'utf8'), 'doctor-helper\n')
  assertIndependentCopy(victim, path.join(docLib, 'helper.txt'), 'repaired doc-demo/helper.txt')
  return '初始 healthy → 删除镜像文件后报异常 → doctor --fix 成功补回'
})

// ---------------------------------------------------------------------------
// Scenario 9: recycle bin (remove -> trash list -> trash restore)
// ---------------------------------------------------------------------------
const trashBody = '---\nname: trash-demo\ndescription: Recycle bin test\n---\n# Trash Body\n'
createLibrarySkill('trash-demo', trashBody)

await runScenario(9, '回收站（remove → trash list → trash restore 还原）', async (modes) => {
  assert.equal(
    (await runCmd(wsDoctor, { subcommand: 'tags', name: 'trash-demo', tags: ['待删分类'] }, { modes })).ok,
    true
  )
  assert.equal(
    (await runCmd(wsDoctor, { subcommand: 'enable', names: ['trash-demo'], agents: ['codex'] }, { modes })).ok,
    true
  )

  const rm = await runCmd(wsDoctor, { subcommand: 'remove', name: 'trash-demo' }, { modes })
  assert.equal(rm.ok, true, `remove failed: ${JSON.stringify(rm.errors)}`)
  assert.ok(rm.trashedTo && fs.existsSync(rm.trashedTo), 'removed skill should exist in trash')
  assert.equal(fs.existsSync(path.join(tmpLibrary, 'skills/trash-demo')), false, 'library skill should be removed')
  assert.equal(fs.existsSync(path.join(wsDoctor, '.agents/skills/trash-demo')), false, 'workspace mirror should be removed')

  const listed = await runCmd(wsDoctor, { subcommand: 'trash', action: 'list' }, { modes })
  assert.equal(listed.ok, true)
  const item = listed.items.find((it) => it.name === 'trash-demo')
  assert.ok(item, `trash-demo should appear in trash list: ${JSON.stringify(listed.items)}`)

  const restored = await runCmd(wsDoctor, { subcommand: 'trash', action: 'restore', id: item.id }, { modes })
  assert.equal(restored.ok, true, `trash restore failed: ${JSON.stringify(restored.errors)}`)
  assert.equal(fs.readFileSync(path.join(tmpLibrary, 'skills/trash-demo/SKILL.md'), 'utf8'), trashBody)
  assert.deepEqual(restored.tags, ['待删分类'])
  return `移入回收站 (${item.id}) 后成功还原内容与分类`
})

// ---------------------------------------------------------------------------
// Scenario 10: a mirror edited in place, then both ways to settle it
// ---------------------------------------------------------------------------
const settleLib = createLibrarySkill('settle-demo', '---\nname: settle-demo\ndescription: Edited copy test\n---\nv1\n')

await runScenario(10, '原地手改镜像：不串改库，停用需选择回收站/保留', async (modes) => {
  const copyIn = (ws) => path.join(ws, '.agents/skills/settle-demo')
  for (const ws of [wsA, wsB]) {
    assert.equal((await runCmd(ws, { subcommand: 'enable', names: ['settle-demo'], agents: ['codex'] }, { modes })).ok, true)
  }
  const original = fs.readFileSync(path.join(settleLib, 'SKILL.md'), 'utf8')
  fs.appendFileSync(path.join(copyIn(wsA), 'SKILL.md'), 'edited in place\n')
  assert.equal(fs.readFileSync(path.join(settleLib, 'SKILL.md'), 'utf8'), original, 'the library must not change')
  assert.equal(fs.readFileSync(path.join(copyIn(wsB), 'SKILL.md'), 'utf8'), original, 'the other workspace must not change')
  fs.appendFileSync(path.join(copyIn(wsB), 'SKILL.md'), 'edited in B\n')

  const asked = await runCmd(wsA, { subcommand: 'disable', names: ['settle-demo'] }, { modes })
  assert.equal(asked.errors[0]?.code, 'MIRROR_MODIFIED')
  assert.equal(asked.results[0].enabled, true, 'nothing changes without a choice')

  const trashed = await runCmd(wsA, { subcommand: 'disable', names: ['settle-demo'], modified: 'trash' }, { modes })
  assert.equal(trashed.ok, true, JSON.stringify(trashed.errors))
  assert.equal(fs.existsSync(copyIn(wsA)), false)
  const bin = await runCmd(wsA, { subcommand: 'trash', action: 'list' }, { modes })
  const item = bin.items.find((it) => it.name === 'settle-demo')
  assert.match(fs.readFileSync(path.join(tmpLibrary, '.trash', item.id, 'SKILL.md'), 'utf8'), /edited in place/)

  const kept = await runCmd(wsB, { subcommand: 'remove', name: 'settle-demo', modified: 'keep' }, { modes })
  assert.equal(kept.ok, true, JSON.stringify(kept.errors))
  assert.match(fs.readFileSync(path.join(copyIn(wsB), 'SKILL.md'), 'utf8'), /edited in B/)
  assert.equal(fs.existsSync(path.join(copyIn(wsB), '.orca-skill-managed.json')), false)
  return '库与另一工作区不受影响；未选择时不动，回收站可找回，保留后不阻塞删除'
})

// ---------------------------------------------------------------------------
// Scenario 11: separate processes changing the library at the same time
// ---------------------------------------------------------------------------
await runScenario(11, '8 个进程同时启用不同 skill 并改分类，不丢更新', async () => {
  const names = Array.from({ length: 8 }, (_, i) => `parallel-${i}`)
  for (const name of names) createLibrarySkill(name, `---\nname: ${name}\ndescription: p\n---\n`)
  const run = (args) => new Promise((resolve, reject) => {
    execFile(process.execPath, [expectedCliPath, ...args, '--workspace', wsDoctor, '--json'], (err, stdout) =>
      err ? reject(new Error(`${args.join(' ')}: ${stdout || err.message}`)) : resolve())
  })
  await Promise.all(names.map((name) => run(['enable', name, '--agents', 'codex'])))
  await Promise.all(names.map((name) => run(['tags', name, `t-${name}`])))
  const record = JSON.parse(fs.readFileSync(path.join(wsDoctor, '.orca-skills.json'), 'utf8'))
  const meta = JSON.parse(fs.readFileSync(path.join(tmpLibrary, 'meta.json'), 'utf8'))
  assert.deepEqual(names.filter((name) => !record.enabled[name]), [], 'every enable must be recorded')
  assert.deepEqual(names.filter((name) => meta.skills[name]?.tags?.[0] !== `t-${name}`), [], 'every tag must be saved')
  assert.equal(fs.existsSync(path.join(tmpLibrary, '.orca-skill.lock')), false, 'no lock left behind')
  return '记录与分类均 8/8，无残留锁'
})

// ---------------------------------------------------------------------------
// Scenario 12: another program has a file of a managed copy open (real Windows file locking)
// ---------------------------------------------------------------------------
createLibrarySkill('held-demo', '---\nname: held-demo\ndescription: Open file test\n---\nv1\n', { 'ref/more.txt': 'more\n' })

await runScenario(12, '文件被占用时停用：副本保持完整，释放后重试即可完成', async (modes) => {
  if (process.platform !== 'win32') throw new SkipScenarioError('只有 Windows 会锁住打开的文件')
  const names = ['held-demo']
  const copy = path.join(wsA, '.agents/skills/held-demo')
  const recorded = () => JSON.parse(fs.readFileSync(path.join(wsA, '.orca-skills.json'), 'utf8')).enabled['held-demo']
  for (const rel of ['SKILL.md', 'ref/more.txt', '.orca-skill-managed.json']) {
    assert.equal((await runCmd(wsA, { subcommand: 'enable', names }, { modes })).ok, true)
    const before = fs.readdirSync(copy, { recursive: true }).sort()
    // As the CLI spells it: the temp folder can be given as a short name (RUNNER~1).
    const file = path.join(fs.realpathSync.native(copy), ...rel.split('/'))
    const release = await holdOpen(file)
    let res
    try {
      res = await runCmd(wsA, { subcommand: 'disable', names }, { modes })
    } finally {
      await release()
    }
    assert.equal(res.errors[0]?.code, 'FILE_IN_USE', JSON.stringify(res.errors))
    assert.ok(res.errors[0].message.includes(file), `the open file is named: ${res.errors[0].message}`)
    assert.deepEqual(fs.readdirSync(copy, { recursive: true }).sort(), before, 'nothing in the copy was deleted')
    assert.deepEqual(recorded(), ['antigravity', 'codex'], 'the record says what is still on disk')
    assert.equal(fs.existsSync(path.join(wsA, '.claude/skills/held-demo')), false)

    const again = await runCmd(wsA, { subcommand: 'disable', names }, { modes })
    assert.equal(again.ok, true, JSON.stringify(again.errors))
    assert.equal(fs.existsSync(copy), false)
    assert.equal(recorded(), undefined)
    assert.deepEqual(fs.readdirSync(path.dirname(copy)).filter((n) => n.includes('.orca-skill-')), [], 'nothing hidden left')
  }
  return 'SKILL.md、子目录文件、管理标记三种占用都不留半截，重试成功'
})

// ---------------------------------------------------------------------------
// Summary table & cleanup
// ---------------------------------------------------------------------------
const passed = results.filter((r) => r.status === 'PASS').length
const skipped = results.filter((r) => r.status === 'SKIP').length
const failed = results.filter((r) => r.status === 'FAIL').length

console.log('\n==================== 实测汇总 ====================')
for (const r of results) {
  const tag = r.status.padEnd(4)
  console.log(`[${r.id}] ${tag} | ${String(r.ms).padStart(5)} ms | ${r.mode.padEnd(15)} | ${r.name}`)
  if (r.detail) {
    console.log(`       说明: ${r.detail}`)
  }
}
console.log('--------------------------------------------------')
console.log(`总计: ${results.length} 项 | PASS: ${passed} | SKIP: ${skipped} | FAIL: ${failed}`)
console.log('==================================================')

if (failed > 0) {
  console.error('\n失败详情:')
  for (const r of results.filter((x) => x.status === 'FAIL')) {
    console.error(`\n--- [${r.id}] ${r.name} ---`)
    console.error(r.stack || r.detail)
  }
  console.error(`\n由于存在失败项，临时根目录已保留便于排查: ${tempRoot}`)
  process.exit(1)
}

try {
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  console.log(`\n全部通过，已自动清理临时根目录: ${tempRoot}`)
} catch (err) {
  console.warn(`\n警告: 清理临时根目录失败 (${tempRoot}): ${err.message}`)
}
process.exit(0)
