import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliProc,
  runCliJson,
  parseFramedOutput,
  runGit,
  assertManagedEntry,
  IS_WINDOWS,
  deleteEntry,
  fileId,
  linkDir,
  readLinkDir,
} from './helpers.mjs';

const GLOBAL_DIRS = ['~/.claude/skills', '~/.codebuddy/skills', '~/.agents/skills'];

function plantOrcaBuiltins(homeDir) {
  // Simulate Orca's own global skills in ~/.claude/skills, ~/.codebuddy/skills, ~/.agents/skills
  const builtins = ['orca-cli', 'orca-computer-use', 'orchestration'];
  for (const rel of ['.claude/skills', '.codebuddy/skills', '.agents/skills']) {
    for (const name of builtins) {
      const dir = path.join(homeDir, rel, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `# Builtin ${name}\n`, 'utf8');
    }
  }
}

function assertOrcaBuiltinsIntact(homeDir) {
  const builtins = ['orca-cli', 'orca-computer-use', 'orchestration'];
  for (const rel of ['.claude/skills', '.codebuddy/skills', '.agents/skills']) {
    for (const name of builtins) {
      const p = path.join(homeDir, rel, name, 'SKILL.md');
      assert.equal(fs.readFileSync(p, 'utf8'), `# Builtin ${name}\n`, `builtin ${rel}/${name} must stay untouched`);
    }
  }
}

describe('orca-skill global categories & global sync', () => {
  let root;
  let library;
  let workspace;
  let home;

  beforeEach(() => {
    root = makeTempRoot('orca-global-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    home = path.join(root, 'home');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    plantOrcaBuiltins(home);
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('global set on/off/sync manages global symlinks + mirror, leaves Orca builtins and foreign same-name conflicts untouched', () => {
    const g1Dir = createLibrarySkill(library, 'common-a', '---\nname: Common A\n---\n# A\n', { 'a.txt': 'hello\n' });
    createLibrarySkill(library, 'clash-global', '---\nname: Clash\n---\n# Clash\n');
    createLibrarySkill(library, 'local-only', '---\nname: Local\n---\n# Local\n');

    runCliJson(['tags', 'common-a', '00 通用辅助'], { library, home });
    runCliJson(['tags', 'clash-global', '00 通用辅助'], { library, home });
    runCliJson(['tags', 'local-only', 'project'], { library, home });

    // Plant a foreign same-name directory in ~/.claude/skills/clash-global and foreign symlink in ~/.codebuddy/skills/clash-global
    const foreignClaudeDir = path.join(home, '.claude/skills/clash-global');
    fs.mkdirSync(foreignClaudeDir, { recursive: true });
    fs.writeFileSync(path.join(foreignClaudeDir, 'FOREIGN.txt'), 'do not touch\n', 'utf8');

    const foreignTarget = path.join(root, 'external-clash');
    fs.mkdirSync(foreignTarget, { recursive: true });
    const foreignCodebuddyLink = path.join(home, '.codebuddy/skills/clash-global');
    linkDir(foreignTarget, foreignCodebuddyLink);

    // Preserve unknown key in meta.json
    const metaPath = path.join(library, 'meta.json');
    const metaBefore = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    metaBefore.customTop = 'keep-me';
    fs.writeFileSync(metaPath, JSON.stringify(metaBefore, null, 2) + '\n', 'utf8');

    // 1. global set "00 通用辅助" on
    const setOn = runCliJson(['global', 'set', '00 通用辅助', 'on'], { library, home });
    assert.equal(setOn.status, 2); // partial due to clash-global foreign conflicts
    assert.equal(setOn.json.ok, false);
    assert.equal(setOn.json.command, 'global');
    assert.equal(setOn.json.action, 'set');
    assert.deepEqual(setOn.json.globalCategories, ['00 通用辅助']);
    assert.equal(setOn.json.conflicts.length, 2);
    assert.ok(setOn.json.conflicts.some((c) => c.name === 'clash-global' && c.dir === '~/.claude/skills'));
    assert.ok(setOn.json.conflicts.some((c) => c.name === 'clash-global' && c.dir === '~/.codebuddy/skills'));

    // common-a is symlinked in ~/.claude/skills & ~/.codebuddy/skills, mirrored in ~/.agents/skills
    const realG1 = fs.realpathSync(g1Dir);
    assertManagedEntry(path.join(home, '.claude/skills/common-a'), realG1);
    assertManagedEntry(path.join(home, '.codebuddy/skills/common-a'), realG1);
    const globalMirror = path.join(home, '.agents/skills/common-a');
    assert.equal(fs.lstatSync(globalMirror).isDirectory(), true);
    assert.equal(fs.lstatSync(globalMirror).isSymbolicLink(), false);
    // An independent copy, never the library's own file (see mirror-isolation.test.mjs)
    assert.notEqual(fileId(path.join(globalMirror, 'SKILL.md')), fileId(path.join(realG1, 'SKILL.md')));
    // clash-global got its mirror in ~/.agents/skills while foreign ~/.claude & ~/.codebuddy were untouched
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/clash-global/SKILL.md')), true);
    assert.equal(fs.readFileSync(path.join(foreignClaudeDir, 'FOREIGN.txt'), 'utf8'), 'do not touch\n');
    assert.equal(readLinkDir(foreignCodebuddyLink), foreignTarget);
    // local-only is NOT in any global dir
    assert.equal(fs.existsSync(path.join(home, '.claude/skills/local-only')), false);
    // Orca's own builtins completely untouched
    assertOrcaBuiltinsIntact(home);

    // meta.json preserved unknown top-level key and skills
    const metaAfterOn = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(metaAfterOn.customTop, 'keep-me');
    assert.deepEqual(metaAfterOn.globalCategories, ['00 通用辅助']);
    assert.deepEqual(metaAfterOn.skills['common-a'].tags, ['00 通用辅助']);

    // 2. `global --json` status output + `list --json` global flags & globalLinks
    const gStatus = runCliJson(['global'], { library, home });
    assert.equal(gStatus.status, 0);
    assert.equal(gStatus.json.ok, true);
    assert.deepEqual(gStatus.json.globalCategories, ['00 通用辅助']);
    assert.deepEqual(
      gStatus.json.skills.map((s) => s.name),
      ['clash-global', 'common-a']
    );
    assert.equal(gStatus.json.conflicts.length, 2);

    const li = runCliJson(['list', '--workspace', workspace], { library, home });
    assert.equal(li.status, 0);
    assert.deepEqual(li.json.globalCategories, ['00 通用辅助']);
    const commonItem = li.json.skills.find((s) => s.name === 'common-a');
    const localItem = li.json.skills.find((s) => s.name === 'local-only');
    assert.equal(commonItem.global, true);
    assert.equal(localItem.global, false);
    for (const gKey of GLOBAL_DIRS) {
      assert.equal(commonItem.globalLinks[gKey].status, 'linked');
      assert.equal(localItem.globalLinks[gKey].status, 'missing');
    }

    // 3. global set "00 通用辅助" off -> removes ONLY OUR global entries, NEVER foreign conflicts or Orca builtins
    const setOff = runCliJson(['global', 'set', '00 通用辅助', 'off'], { library, home });
    assert.equal(setOff.status, 0);
    assert.equal(setOff.json.ok, true);
    assert.deepEqual(setOff.json.globalCategories, []);
    assert.equal(setOff.json.removed.length, 4); // 3 for common-a + 1 mirror for clash-global

    assert.throws(() => fs.lstatSync(path.join(home, '.claude/skills/common-a')));
    assert.throws(() => fs.lstatSync(path.join(home, '.codebuddy/skills/common-a')));
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/common-a')), false);
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/clash-global')), false);

    // Foreign entries and Orca builtins MUST still be intact
    assert.equal(fs.readFileSync(path.join(foreignClaudeDir, 'FOREIGN.txt'), 'utf8'), 'do not touch\n');
    assert.equal(readLinkDir(foreignCodebuddyLink), foreignTarget);
    assertOrcaBuiltinsIntact(home);
  });

  // Regression (v1.0.0 review A#5): a foreign entry with the same name in a global folder made
  // `global set` clean the workspace although nothing global replaced it.
  it('keeps workspace enablement while a global folder still has a conflicting entry', () => {
    createLibrarySkill(library, 'g-conf', '---\nname: g-conf\n---\n');
    runCliJson(['tags', 'g-conf', 'gcat'], { library, home });
    assert.equal(runCliJson(['enable', 'g-conf', '--workspace', workspace], { library, home }).status, 0);
    const userDir = path.join(home, '.claude/skills/g-conf');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'SKILL.md'), 'user\n', 'utf8');

    const on = runCliJson(['global', 'set', 'gcat', 'on'], { library, home });
    assert.equal(on.status, 2);
    assert.deepEqual(on.json.workspacesCleaned, []);
    assertManagedEntry(path.join(workspace, '.claude/skills/g-conf'));
    assert.equal(fs.readFileSync(path.join(userDir, 'SKILL.md'), 'utf8'), 'user\n');

    // Once the conflict is gone, the next sync makes it global and cleans the workspace.
    fs.rmSync(userDir, { recursive: true });
    const sync = runCliJson(['global', 'sync'], { library, home });
    assert.equal(sync.status, 0);
    assert.equal(sync.json.workspacesCleaned.length, 1);
    assert.equal(fs.existsSync(path.join(workspace, '.claude/skills/g-conf')), false);
  });

  it('rejects enabling global skills with SKILL_IS_GLOBAL while letting non-global skills proceed', () => {
    createLibrarySkill(library, 'g-skill', '---\nname: G\n---\n');
    createLibrarySkill(library, 'p-skill', '---\nname: P\n---\n');
    runCliJson(['tags', 'g-skill', 'global-cat'], { library, home });
    runCliJson(['global', 'set', 'global-cat', 'on'], { library, home });

    // Single global skill -> SKILL_IS_GLOBAL, record not created
    const r1 = runCliJson(['enable', 'g-skill', '--workspace', workspace], { library, home });
    assert.equal(r1.status, 2);
    assert.equal(r1.json.ok, false);
    assert.equal(r1.json.errors[0].code, 'SKILL_IS_GLOBAL');
    assert.equal(r1.json.results[0].ok, false);
    assert.equal(fs.existsSync(path.join(workspace, '.orca-skills.json')), false);

    // Mixed: g-skill fails with SKILL_IS_GLOBAL, p-skill still succeeds!
    const r2 = runCliJson(['enable', 'g-skill', 'p-skill', '--agents', 'claude', '--workspace', workspace], {
      library,
      home,
    });
    assert.equal(r2.status, 2);
    assert.equal(r2.json.ok, false);
    assert.equal(r2.json.errors.length, 1);
    assert.equal(r2.json.errors[0].code, 'SKILL_IS_GLOBAL');
    assert.equal(r2.json.errors[0].name, 'g-skill');

    const resG = r2.json.results.find((r) => r.name === 'g-skill');
    const resP = r2.json.results.find((r) => r.name === 'p-skill');
    assert.equal(resG.ok, false);
    assert.equal(resP.ok, true);
    assert.deepEqual(resP.agents, ['claude']);
    assert.deepEqual(r2.json.record.enabled, { 'p-skill': ['claude'] });
    assertManagedEntry(path.join(workspace, '.claude/skills/p-skill'));
    assert.equal(fs.existsSync(path.join(workspace, '.claude/skills/g-skill')), false);
  });

  it('cleans project-level enablement of now-global skills across registered workspaces', () => {
    createLibrarySkill(library, 'promoted', '---\nname: Promoted\n---\n');
    createLibrarySkill(library, 'stay-local', '---\nname: Stay\n---\n');
    runCliJson(['tags', 'promoted', 'templates'], { library, home });

    const ws1 = path.join(root, 'ws-one');
    const ws2 = path.join(root, 'ws-two');
    fs.mkdirSync(ws1, { recursive: true });
    fs.mkdirSync(ws2, { recursive: true });
    runGit(ws1, ['init']);

    // Enable promoted (antigravity-only in ws1, all agents in ws2) and stay-local in ws1
    assert.equal(
      runCliJson(['enable', 'promoted', '--agents', 'antigravity', '--workspace', ws1], { library, home }).status,
      0
    );
    assert.equal(
      runCliJson(['enable', 'stay-local', '--agents', 'claude', '--workspace', ws1], { library, home }).status,
      0
    );
    assert.equal(runCliJson(['enable', 'promoted', '--workspace', ws2], { library, home }).status, 0);

    // Promote category "templates" to global
    const setOn = runCliJson(['global', 'set', 'templates', 'on'], { library, home });
    assert.equal(setOn.status, 0);
    assert.equal(setOn.json.ok, true);
    assert.deepEqual(setOn.json.workspacesCleaned, [
      { workspace: fs.realpathSync(ws1), skills: ['promoted'] },
      { workspace: fs.realpathSync(ws2), skills: ['promoted'] },
    ]);

    // Project links for promoted are gone in both ws1 (.agent/skills) and ws2 (.claude/.agents/.codebuddy)
    assert.equal(fs.existsSync(path.join(ws1, '.agent/skills/promoted')), false);
    assert.equal(fs.existsSync(path.join(ws2, '.claude/skills/promoted')), false);
    assert.equal(fs.existsSync(path.join(ws2, '.agents/skills/promoted')), false);
    assert.equal(fs.existsSync(path.join(ws2, '.codebuddy/skills/promoted')), false);

    // stay-local in ws1 is untouched!
    assertManagedEntry(path.join(ws1, '.claude/skills/stay-local'));
    const rec1 = JSON.parse(fs.readFileSync(path.join(ws1, '.orca-skills.json'), 'utf8'));
    assert.deepEqual(rec1, { version: 2, enabled: { 'stay-local': ['claude'] } });
    const rec2 = JSON.parse(fs.readFileSync(path.join(ws2, '.orca-skills.json'), 'utf8'));
    assert.deepEqual(rec2, { version: 2, enabled: {} });

    // ws1 git exclude refreshed
    const ex1 = fs.readFileSync(path.join(ws1, '.git/info/exclude'), 'utf8');
    assert.equal(ex1.includes('promoted'), false);
    assert.ok(ex1.includes('/.claude/skills/stay-local\n'));
  });

  it('triggers global sync automatically from tags and remove (including deleting global links before trashing)', () => {
    const sDir = createLibrarySkill(library, 'dyn-skill', '---\nname: Dyn\n---\n');
    createLibrarySkill(library, 'multi-tag', '---\nname: Multi\n---\n');

    // Enable category "core" as global first (currently empty)
    assert.equal(runCliJson(['global', 'set', 'core', 'on'], { library, home }).status, 0);
    assert.equal(runCliJson(['global', 'set', 'extra', 'on'], { library, home }).status, 0);

    // Enable dyn-skill in workspace before tagging it as "core"
    assert.equal(runCliJson(['enable', 'dyn-skill', '--workspace', workspace], { library, home }).status, 0);
    assert.equal(fs.existsSync(path.join(workspace, '.claude/skills/dyn-skill')), true);

    // `tags dyn-skill core` triggers global sync -> links globally AND cleans workspace!
    const t1 = runCliJson(['tags', 'dyn-skill', 'core'], { library, home });
    assert.equal(t1.status, 0);
    assert.equal(t1.json.globalSync.linked.length, 3);
    assert.equal(t1.json.globalSync.workspacesCleaned.length, 1);
    assertManagedEntry(path.join(home, '.claude/skills/dyn-skill'));
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/dyn-skill/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(workspace, '.claude/skills/dyn-skill')), false);

    // Multi-tag skill stays global when one of two global tags is removed, un-globals when both removed
    runCliJson(['tags', 'multi-tag', 'core', 'extra'], { library, home });
    assertManagedEntry(path.join(home, '.claude/skills/multi-tag'));
    runCliJson(['tags', 'multi-tag', 'extra'], { library, home });
    assertManagedEntry(path.join(home, '.claude/skills/multi-tag'));
    runCliJson(['tags', 'multi-tag'], { library, home });
    assert.throws(() => fs.lstatSync(path.join(home, '.claude/skills/multi-tag')));
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/multi-tag')), false);

    // If user modifies global mirror of dyn-skill, remove blocks with REMOVE_BLOCKED without trashing library
    const modFile = path.join(home, '.agents/skills/dyn-skill/user-note.txt');
    fs.writeFileSync(modFile, 'keep\n', 'utf8');
    const remBlocked = runCliJson(['remove', 'dyn-skill', '--workspace', workspace], { library, home });
    assert.equal(remBlocked.status, 4);
    assert.equal(remBlocked.json.errors[0].code, 'REMOVE_BLOCKED');
    assert.equal(fs.existsSync(sDir), true);
    assert.equal(fs.readFileSync(modFile, 'utf8'), 'keep\n');

    // Clean up user edit -> remove deletes global links BEFORE trashing library skill
    fs.unlinkSync(modFile);
    const remOk = runCliJson(['remove', 'dyn-skill', '--workspace', workspace], { library, home });
    assert.equal(remOk.status, 0);
    assert.equal(remOk.json.ok, true);
    assert.ok(remOk.json.trashedTo);
    assert.equal(fs.existsSync(sDir), false);
    assert.throws(() => fs.lstatSync(path.join(home, '.claude/skills/dyn-skill')));
    assert.throws(() => fs.lstatSync(path.join(home, '.codebuddy/skills/dyn-skill')));
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/dyn-skill')), false);
    assertOrcaBuiltinsIntact(home);
  });

  it('doctor checks global dirs (missing/broken/stale/foreign) and doctor --fix runs global sync safely', () => {
    const gDir = createLibrarySkill(library, 'doc-global', '---\nname: DocG\n---\n# v1\n');
    const sDir = createLibrarySkill(library, 'stale-global', '---\nname: Stale\n---\n');
    runCliJson(['tags', 'doc-global', 'gcat'], { library, home });
    runCliJson(['global', 'set', 'gcat', 'on'], { library, home });

    // Healthy right after sync (Orca builtins are NOT flagged!)
    const d0 = runCliJson(['doctor', '--workspace', workspace], { library, home });
    assert.equal(d0.status, 0);
    assert.equal(d0.json.healthy, true);
    assert.deepEqual(d0.json.issues, []);

    // 1. Delete ~/.claude/skills/doc-global -> missing_link
    deleteEntry(path.join(home, '.claude/skills/doc-global'));

    // 2. Replace ~/.codebuddy/skills/doc-global with a foreign dir -> conflict (never touched by --fix)
    deleteEntry(path.join(home, '.codebuddy/skills/doc-global'));
    const foreignDir = path.join(home, '.codebuddy/skills/doc-global');
    fs.mkdirSync(foreignDir, { recursive: true });
    fs.writeFileSync(path.join(foreignDir, 'KEEP.txt'), 'foreign\n', 'utf8');

    // 3. Make ~/.agents/skills/doc-global mirror out of date (add a file in library) -> broken_link
    fs.writeFileSync(path.join(gDir, 'new-file.md'), 'added\n', 'utf8');

    // 4. Plant a stale managed entry (a mirror on Windows) for stale-global in ~/.claude/skills -> unrecorded_link
    if (IS_WINDOWS) {
      const other = path.join(root, 'other-workspace');
      fs.mkdirSync(other);
      assert.equal(runCliJson(['enable', 'stale-global', '--workspace', other], { library, home }).status, 0);
      fs.renameSync(path.join(other, '.claude/skills/stale-global'), path.join(home, '.claude/skills/stale-global'));
      assert.equal(runCliJson(['disable', 'stale-global', '--workspace', other], { library, home }).status, 0);
    } else {
      linkDir(fs.realpathSync(sDir), path.join(home, '.claude/skills/stale-global'));
    }

    const d1 = runCliJson(['doctor', '--workspace', workspace], { library, home });
    assert.equal(d1.status, 2);
    assert.equal(d1.json.healthy, false);
    const types = d1.json.issues.map((i) => `${i.target}:${i.type}`).sort();
    assert.deepEqual(types, [
      '~/.agents/skills:broken_link',
      '~/.claude/skills:missing_link',
      '~/.claude/skills:unrecorded_link',
      '~/.codebuddy/skills:conflict',
    ]);

    // doctor --fix repairs missing/broken/stale global entries while leaving foreign conflict & Orca builtins untouched
    const fix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library, home });
    assert.equal(fix.status, 2); // foreign conflict remains
    assert.equal(fix.json.issues.length, 1);
    assert.equal(fix.json.issues[0].target, '~/.codebuddy/skills');
    assert.equal(fix.json.issues[0].type, 'conflict');

    assertManagedEntry(path.join(home, '.claude/skills/doc-global'));
    assert.equal(fs.readFileSync(path.join(home, '.agents/skills/doc-global/new-file.md'), 'utf8'), 'added\n');
    assert.throws(() => fs.lstatSync(path.join(home, '.claude/skills/stale-global')));
    assert.equal(fs.readFileSync(path.join(foreignDir, 'KEEP.txt'), 'utf8'), 'foreign\n');
    assertOrcaBuiltinsIntact(home);
  });

  it('validates category tag rules in global set and supports --frame for global commands', () => {
    createLibrarySkill(library, 'framed-g', '---\nname: Framed G\n---\n');
    runCliJson(['tags', 'framed-g', '00 通用辅助'], { library, home });

    // Invalid categories -> INVALID_TAG (exit 1)
    for (const bad of ['', '   ', 'a,b', 'a\nb', '中'.repeat(33)]) {
      const res = runCliJson(['global', 'set', bad, 'on'], { library, home });
      assert.equal(res.status, 1, `expected exit 1 for ${JSON.stringify(bad)}`);
      assert.equal(res.json.errors[0].code, 'INVALID_TAG');
    }

    // Invalid mode -> USAGE_ERROR (exit 1)
    const badMode = runCliJson(['global', 'set', '00 通用辅助', 'yes'], { library, home });
    assert.equal(badMode.status, 1);
    assert.equal(badMode.json.errors[0].code, 'USAGE_ERROR');

    // Framed output for `global set`, `global`, and `global sync`
    const nonce1 = 'glb_set_001';
    const fSet = runCliProc(['--frame', nonce1, 'global', 'set', '00 通用辅助', 'on'], { library, home });
    assert.equal(fSet.status, 0);
    assert.equal(fSet.stderr, '');
    const pSet = parseFramedOutput(fSet.stdout, nonce1);
    assert.equal(pSet.frameExitCode, 0);
    assert.equal(pSet.json.ok, true);
    assert.equal(pSet.json.command, 'global');
    assert.equal(pSet.json.action, 'set');
    assert.deepEqual(pSet.json.globalCategories, ['00 通用辅助']);
    for (const line of pSet.b64Lines) {
      assert.ok(line.length <= 64);
    }

    const nonce2 = 'glb_status_002';
    const fStatus = runCliProc(['--frame', nonce2, 'global'], { library, home });
    assert.equal(fStatus.status, 0);
    assert.equal(fStatus.stderr, '');
    const pStatus = parseFramedOutput(fStatus.stdout, nonce2);
    assert.equal(pStatus.frameExitCode, 0);
    assert.equal(pStatus.json.command, 'global');
    assert.equal(pStatus.json.skills.length, 1);
    assert.equal(pStatus.json.skills[0].name, 'framed-g');

    const nonce3 = 'glb_sync_003';
    const fSync = runCliProc(['--frame', nonce3, 'global', 'sync'], { library, home });
    assert.equal(fSync.status, 0);
    assert.equal(fSync.stderr, '');
    const pSync = parseFramedOutput(fSync.stdout, nonce3);
    assert.equal(pSync.frameExitCode, 0);
    assert.equal(pSync.json.command, 'global');
    assert.equal(pSync.json.action, 'sync');
    assert.deepEqual(pSync.json.linked, []);
    assert.deepEqual(pSync.json.removed, []);

    // Human-readable output for global, global sync, and list with [glb]
    const hStatus = runCliProc(['global'], { library, home });
    assert.equal(hStatus.status, 0);
    assert.match(hStatus.stdout, /Global categories: 00 通用辅助/);
    assert.match(hStatus.stdout, /framed-g/);

    const hList = runCliProc(['list', '--workspace', workspace], { library, home });
    assert.equal(hList.status, 0);
    assert.match(hList.stdout, /\[glb\]\s+framed-g/);
  });

  it('remove --dry-run detects global user-modified mirror blocker without touching disk, and global sync upgrades v1 registry workspaces', () => {
    createLibrarySkill(library, 'g-v1', '---\nname: GV1\n---\n');
    createLibrarySkill(library, 'keep-v1', '---\nname: KeepV1\n---\n');

    // Enable both in workspace, then rewrite workspace record as legacy v1
    assert.equal(runCliJson(['enable', 'g-v1', 'keep-v1', '--workspace', workspace], { library, home }).status, 0);
    fs.writeFileSync(
      path.join(workspace, '.orca-skills.json'),
      JSON.stringify({ version: 1, enabled: ['g-v1', 'keep-v1'] }, null, 2) + '\n',
      'utf8'
    );

    // Promote g-v1 to global via tag + global set
    runCliJson(['tags', 'g-v1', 'shared'], { library, home });
    const setOn = runCliJson(['global', 'set', 'shared', 'on'], { library, home });
    assert.equal(setOn.status, 0);
    assert.deepEqual(setOn.json.workspacesCleaned, [{ workspace: fs.realpathSync(workspace), skills: ['g-v1'] }]);

    // Workspace record was upgraded to v2 with g-v1 removed and keep-v1 preserved as all-4 agents
    const recAfter = JSON.parse(fs.readFileSync(path.join(workspace, '.orca-skills.json'), 'utf8'));
    assert.deepEqual(recAfter, {
      version: 2,
      enabled: { 'keep-v1': ['claude', 'antigravity', 'codebuddy', 'codex'] },
    });

    // User modifies global mirror of g-v1 -> remove --dry-run blocks with REMOVE_BLOCKED and touches nothing
    const notePath = path.join(home, '.agents/skills/g-v1/user.txt');
    fs.writeFileSync(notePath, 'important\n', 'utf8');
    const dryBlocked = runCliJson(['remove', 'g-v1', '--dry-run', '--workspace', workspace], { library, home });
    assert.equal(dryBlocked.status, 4);
    assert.equal(dryBlocked.json.errors[0].code, 'REMOVE_BLOCKED');
    assert.equal(fs.readFileSync(notePath, 'utf8'), 'important\n');
    assertManagedEntry(path.join(home, '.claude/skills/g-v1'));
  });
});
