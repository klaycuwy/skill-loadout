import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliJson,
  runGit,
  assertManagedEntry,
  IS_WINDOWS,
  fileId,
  linkDir,
} from './helpers.mjs';
import { normalizeAgents, dirsForAgents } from '../orca-skill.mjs';

const ALL_AGENTS = ['claude', 'antigravity', 'codebuddy', 'codex'];

describe('normalizeAgents & dirsForAgents resolution', () => {
  it('normalizes canonical order, dedupes, and adds antigravity when codex is included', () => {
    assert.deepEqual(normalizeAgents(['codex']), ['antigravity', 'codex']);
    assert.deepEqual(normalizeAgents(['codex', 'claude', 'codex']), ['claude', 'antigravity', 'codex']);
    assert.deepEqual(normalizeAgents(['codebuddy', 'antigravity']), ['antigravity', 'codebuddy']);
    assert.deepEqual(normalizeAgents([]), []);
  });

  it('resolves project dirs with no duplicate between .agent/skills and .agents/skills', () => {
    assert.deepEqual(dirsForAgents(['antigravity']), ['.agent/skills']);
    assert.deepEqual(dirsForAgents(['codex']), ['.agents/skills']);
    assert.deepEqual(dirsForAgents(['antigravity', 'codex']), ['.agents/skills']);
    assert.deepEqual(dirsForAgents(['claude', 'antigravity']), ['.claude/skills', '.agent/skills']);
    assert.deepEqual(dirsForAgents(['claude', 'codebuddy']), ['.claude/skills', '.codebuddy/skills']);
    assert.deepEqual(dirsForAgents(ALL_AGENTS), ['.claude/skills', '.agents/skills', '.codebuddy/skills']);
    assert.deepEqual(dirsForAgents([]), []);
  });
});

describe('orca-skill v1 -> v2 record migration and per-agent enable', () => {
  let root;
  let library;
  let workspace;
  let home;

  beforeEach(() => {
    root = makeTempRoot('orca-per-agent-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    home = path.join(root, 'home');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('reads v1 .orca-skills.json as all-four agents with zero link churn and upgrades to v2 on next mutation', () => {
    const alphaDir = createLibrarySkill(library, 'alpha', '---\nname: Alpha\n---\n# Alpha\n');
    createLibrarySkill(library, 'beta', '---\nname: Beta\n---\n# Beta\n');

    // Simulate a legacy v1 workspace: enable alpha normally, then rewrite record on disk as v1
    const enAlpha = runCliJson(['enable', 'alpha', '--workspace', workspace], { library, home });
    assert.equal(enAlpha.status, 0);

    const recordPath = path.join(workspace, '.orca-skills.json');
    const v1Raw = JSON.stringify({ version: 1, enabled: ['alpha'] }, null, 2) + '\n';
    fs.writeFileSync(recordPath, v1Raw, 'utf8');

    // list reads v1 as v2 in output, does NOT mutate v1 file on disk
    const li = runCliJson(['list', '--workspace', workspace], { library, home });
    assert.equal(li.status, 0);
    assert.equal(li.json.targets.length, 4);
    assert.deepEqual(
      li.json.targets.map((t) => t.dir),
      ['.claude/skills', '.agents/skills', '.agent/skills', '.codebuddy/skills']
    );
    assert.deepEqual(li.json.agents, [
      { id: 'claude', label: 'Claude', dirs: ['.claude/skills'] },
      { id: 'antigravity', label: 'Antigravity', dirs: ['.agent/skills', '.agents/skills'] },
      { id: 'codebuddy', label: 'CodeBuddy', dirs: ['.codebuddy/skills'] },
      { id: 'codex', label: 'Codex', dirs: ['.agents/skills'] },
    ]);
    assert.deepEqual(li.json.globalCategories, []);
    assert.equal(li.json.record.version, 2);
    assert.deepEqual(li.json.record.enabled, { alpha: ALL_AGENTS });

    const alphaItem = li.json.skills.find((s) => s.name === 'alpha');
    assert.equal(alphaItem.enabled, true);
    assert.deepEqual(alphaItem.agents, ALL_AGENTS);
    assert.equal(alphaItem.global, false);
    assert.equal(alphaItem.links['.claude/skills'].status, 'linked');
    assert.equal(alphaItem.links['.agents/skills'].status, 'linked');
    assert.equal(alphaItem.links['.agent/skills'].status, 'missing');
    assert.equal(alphaItem.links['.codebuddy/skills'].status, 'linked');
    assert.deepEqual(Object.keys(alphaItem.globalLinks), [
      '~/.claude/skills',
      '~/.codebuddy/skills',
      '~/.agents/skills',
    ]);
    assert.equal(fs.readFileSync(recordPath, 'utf8'), v1Raw);

    // doctor reports completely healthy on legacy v1 links (zero churn)
    const doc = runCliJson(['doctor', '--workspace', workspace], { library, home });
    assert.equal(doc.status, 0);
    assert.equal(doc.json.healthy, true);
    assert.deepEqual(doc.json.issues, []);

    // Next mutating command writes v2 while preserving alpha's existing links untouched
    const alphaMirrorIdBefore = fileId(path.join(workspace, '.agents/skills/alpha/SKILL.md'));
    const enBeta = runCliJson(['enable', 'beta', '--agents', 'claude', '--workspace', workspace], { library, home });
    assert.equal(enBeta.status, 0);
    const recordOnDisk = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    assert.deepEqual(recordOnDisk, {
      version: 2,
      enabled: {
        alpha: ALL_AGENTS,
        beta: ['claude'],
      },
    });
    assertManagedEntry(path.join(workspace, '.claude/skills/alpha'), fs.realpathSync(alphaDir));
    assert.equal(fileId(path.join(workspace, '.agents/skills/alpha/SKILL.md')), alphaMirrorIdBefore);
  });

  it('supports --agents subsets, antigravity-only (.agent/skills), codex normalization, and switching without duplicates', () => {
    const libDir = createLibrarySkill(library, 'flex', '---\nname: Flex\n---\n# Flex\n', { 'extra.txt': 'data\n' });
    const realLibDir = fs.realpathSync(libDir);
    runGit(workspace, ['init']);

    // 1. Antigravity-only -> creates mirror ONLY in .agent/skills
    const e1 = runCliJson(['enable', 'flex', '--agents', 'antigravity', '--workspace', workspace], { library, home });
    assert.equal(e1.status, 0);
    assert.equal(e1.json.ok, true);
    assert.deepEqual(e1.json.results[0].agents, ['antigravity']);
    assert.equal(e1.json.results[0].links['.agent/skills'].status, 'linked');
    assert.equal(e1.json.results[0].links['.agent/skills'].mode, 'mirror');
    assert.equal(e1.json.results[0].links['.agent/skills'].action, 'created');
    assert.equal(e1.json.results[0].links['.agents/skills'].action, 'absent');
    assert.equal(e1.json.results[0].links['.claude/skills'].action, 'absent');
    assert.equal(e1.json.results[0].links['.codebuddy/skills'].action, 'absent');

    assert.equal(fs.lstatSync(path.join(workspace, '.agent/skills/flex')).isDirectory(), true);
    assert.equal(fs.existsSync(path.join(workspace, '.agents/skills/flex')), false);
    assert.equal(fs.existsSync(path.join(workspace, '.claude/skills/flex')), false);
    assert.equal(fs.existsSync(path.join(workspace, '.codebuddy/skills/flex')), false);
    assert.deepEqual(e1.json.record.enabled, { flex: ['antigravity'] });

    // git info/exclude covers /.agent/skills/flex and git status is clean
    const exclude1 = fs.readFileSync(path.join(workspace, '.git/info/exclude'), 'utf8');
    assert.ok(exclude1.includes('/.agent/skills/flex\n'));
    assert.equal(exclude1.includes('/.agents/skills/flex'), false);
    assert.equal(runGit(workspace, ['status', '--porcelain']), '');

    // 2. Switch to --agents codex -> normalizes to ['antigravity', 'codex'], moves mirror .agent -> .agents (no duplicate)
    const e2 = runCliJson(['enable', 'flex', '--agents', 'codex', '--workspace', workspace], { library, home });
    assert.equal(e2.status, 0);
    assert.deepEqual(e2.json.results[0].agents, ['antigravity', 'codex']);
    assert.equal(e2.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(e2.json.results[0].links['.agents/skills'].action, 'created');
    assert.equal(e2.json.results[0].links['.agent/skills'].status, 'missing');
    assert.equal(e2.json.results[0].links['.agent/skills'].action, 'removed');
    assert.equal(fs.existsSync(path.join(workspace, '.agents/skills/flex/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(workspace, '.agent/skills/flex')), false);
    assert.deepEqual(e2.json.record.enabled, { flex: ['antigravity', 'codex'] });

    const exclude2 = fs.readFileSync(path.join(workspace, '.git/info/exclude'), 'utf8');
    assert.ok(exclude2.includes('/.agents/skills/flex\n'));
    assert.equal(exclude2.includes('/.agent/skills/flex'), false);
    assert.equal(runGit(workspace, ['status', '--porcelain']), '');

    // 3. Switch to claude + antigravity -> creates .claude symlink + .agent mirror, removes .agents mirror
    const e3 = runCliJson(['enable', 'flex', '--agents=codebuddy,claude,antigravity', '--workspace', workspace], { library, home });
    assert.equal(e3.status, 0);
    assert.deepEqual(e3.json.results[0].agents, ['claude', 'antigravity', 'codebuddy']);
    assertManagedEntry(path.join(workspace, '.claude/skills/flex'), realLibDir);
    assertManagedEntry(path.join(workspace, '.codebuddy/skills/flex'), realLibDir);
    assert.equal(fs.existsSync(path.join(workspace, '.agent/skills/flex/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(workspace, '.agents/skills/flex')), false);

    // 4. Switch to claude-only -> removes .agent mirror and .codebuddy symlink, leaves .claude unchanged
    const e4 = runCliJson(['enable', 'flex', '--agents', 'claude', '--workspace', workspace], { library, home });
    assert.equal(e4.status, 0);
    assert.deepEqual(e4.json.results[0].agents, ['claude']);
    assert.equal(e4.json.results[0].links['.claude/skills'].action, 'unchanged');
    assert.equal(e4.json.results[0].links['.agent/skills'].action, 'removed');
    assert.equal(e4.json.results[0].links['.codebuddy/skills'].action, 'removed');
    assert.equal(fs.existsSync(path.join(workspace, '.agent/skills/flex')), false);
    assert.equal(fs.existsSync(path.join(workspace, '.codebuddy/skills/flex')), false);
    assertManagedEntry(path.join(workspace, '.claude/skills/flex'));

    // 5. doctor checks per-agent record accurately (healthy with claude-only)
    const doc = runCliJson(['doctor', '--workspace', workspace], { library, home });
    assert.equal(doc.status, 0);
    assert.equal(doc.json.healthy, true);

    // Plant a stray managed entry (a mirror on Windows) in .codebuddy/skills -> doctor flags unrecorded_link & --fix removes it
    fs.mkdirSync(path.join(workspace, '.codebuddy/skills'), { recursive: true });
    if (IS_WINDOWS) {
      fs.cpSync(path.join(workspace, '.claude/skills/flex'), path.join(workspace, '.codebuddy/skills/flex'), { recursive: true });
    } else {
      linkDir(realLibDir, path.join(workspace, '.codebuddy/skills/flex'));
    }
    const docStray = runCliJson(['doctor', '--workspace', workspace], { library, home });
    assert.equal(docStray.status, 2);
    assert.equal(docStray.json.issues.length, 1);
    assert.equal(docStray.json.issues[0].type, 'unrecorded_link');
    assert.equal(docStray.json.issues[0].target, '.codebuddy/skills');

    const docFix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library, home });
    assert.equal(docFix.status, 0);
    assert.equal(docFix.json.healthy, true);
    assert.throws(() => fs.lstatSync(path.join(workspace, '.codebuddy/skills/flex')));

    // 6. disable cleans up .agent/skills too
    runCliJson(['enable', 'flex', '--agents', 'antigravity', '--workspace', workspace], { library, home });
    assert.equal(fs.existsSync(path.join(workspace, '.agent/skills/flex/SKILL.md')), true);
    const dis = runCliJson(['disable', 'flex', '--workspace', workspace], { library, home });
    assert.equal(dis.status, 0);
    assert.equal(dis.json.results[0].links['.agent/skills'].action, 'removed');
    assert.equal(fs.existsSync(path.join(workspace, '.agent/skills/flex')), false);
    assert.deepEqual(dis.json.record.enabled, {});
  });

  it('refuses to delete a user-modified mirror when switching .agent/skills -> .agents/skills and ignores foreign entries in unselected dirs', () => {
    createLibrarySkill(library, 'careful', '---\nname: Careful\n---\n# Careful\n');

    // User has their own unmanaged folder at .claude/skills/careful
    const userClaudeDir = path.join(workspace, '.claude/skills/careful');
    fs.mkdirSync(userClaudeDir, { recursive: true });
    fs.writeFileSync(path.join(userClaudeDir, 'MINE.md'), 'keep\n', 'utf8');

    // Enabling ONLY antigravity does NOT fail on unmanaged .claude/skills/careful and leaves it untouched
    const e1 = runCliJson(['enable', 'careful', '--agents', 'antigravity', '--workspace', workspace], { library, home });
    assert.equal(e1.status, 0);
    assert.equal(e1.json.ok, true);
    assert.equal(fs.readFileSync(path.join(userClaudeDir, 'MINE.md'), 'utf8'), 'keep\n');

    // User modifies .agent/skills/careful mirror, then switches to codex -> .agent mirror NOT deleted, reports LINK_CONFLICT
    const userEdit = path.join(workspace, '.agent/skills/careful/notes.txt');
    fs.writeFileSync(userEdit, 'user edit\n', 'utf8');
    const e2 = runCliJson(['enable', 'careful', '--agents', 'codex', '--workspace', workspace], { library, home });
    assert.equal(e2.status, 2);
    assert.equal(e2.json.ok, false);
    assert.equal(e2.json.results[0].links['.agent/skills'].action, 'skipped_conflict');
    assert.equal(e2.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(fs.readFileSync(userEdit, 'utf8'), 'user edit\n');
  });

  it('validates --agents flag values and rejects invalid v2 records', () => {
    createLibrarySkill(library, 's1', '---\nname: s1\n---\n');

    const badAgent = runCliJson(['enable', 's1', '--agents', 'claude,unknown', '--workspace', workspace], { library, home });
    assert.equal(badAgent.status, 1);
    assert.equal(badAgent.json.errors[0].code, 'USAGE_ERROR');

    const emptyAgents = runCliJson(['enable', 's1', '--agents=', '--workspace', workspace], { library, home });
    assert.equal(emptyAgents.status, 1);
    assert.equal(emptyAgents.json.errors[0].code, 'USAGE_ERROR');

    const wrongCmd = runCliJson(['disable', 's1', '--agents', 'claude', '--workspace', workspace], { library, home });
    assert.equal(wrongCmd.status, 1);
    assert.equal(wrongCmd.json.errors[0].code, 'USAGE_ERROR');

    // Invalid v2 record (unknown agent id) returns exit 4 without overwriting
    const recPath = path.join(workspace, '.orca-skills.json');
    const badRec = JSON.stringify({ version: 2, enabled: { s1: ['bogus'] } });
    fs.writeFileSync(recPath, badRec, 'utf8');
    const li = runCliJson(['list', '--workspace', workspace], { library, home });
    assert.equal(li.status, 4);
    assert.equal(li.json.errors[0].code, 'INVALID_RECORD');
    assert.equal(fs.readFileSync(recPath, 'utf8'), badRec);
  });

  // Regression (v1.0.0 review A#3): `.agents/skills -> .claude/skills` used to make
  // `enable --agents claude` delete the link it had just created while reporting success.
  it('manages a skill only once when .agents/skills is a symlink to .claude/skills', () => {
    createLibrarySkill(library, 'shared-skill', '---\nname: shared-skill\n---\n# s\n');
    fs.mkdirSync(path.join(workspace, '.claude/skills'), { recursive: true });
    fs.mkdirSync(path.join(workspace, '.agents'), { recursive: true });
    linkDir('../.claude/skills', path.join(workspace, '.agents/skills'));
    const entry = path.join(workspace, '.claude/skills/shared-skill');

    const en = runCliJson(['enable', 'shared-skill', '--agents', 'claude', '--workspace', workspace], { library, home });
    assert.equal(en.status, 0);
    assert.equal(en.json.results[0].links['.agents/skills'].action, 'shared');
    // `.agents/skills` is a mirror folder, so the folder both names holds a mirror, not a symlink
    // (Antigravity does not see a symlinked skill; see shared-skill-dir.test.mjs).
    assert.equal(fs.lstatSync(entry).isDirectory() && !fs.lstatSync(entry).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(entry, '.orca-skill-managed.json')), true);

    const doc = runCliJson(['doctor', '--workspace', workspace], { library, home });
    assert.equal(doc.status, 0);

    const dis = runCliJson(['disable', 'shared-skill', '--workspace', workspace], { library, home });
    assert.equal(dis.status, 0);
    assert.equal(fs.existsSync(entry), false);
  });
});
