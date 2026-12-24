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
} from './helpers.mjs';

const TARGET_DIRS = ['.claude/skills', '.agents/skills', '.codebuddy/skills'];
const ALL_AGENTS = ['claude', 'antigravity', 'codebuddy', 'codex'];

describe('orca-skill core commands (list / enable / disable)', () => {
  let root;
  let library;
  let workspace;

  beforeEach(() => {
    root = makeTempRoot('orca-core-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('enable / list / disable round trip creates absolute symlinks and updates record cleanly', () => {
    const alphaDir = createLibrarySkill(
      library,
      'alpha',
      '---\nname: Alpha Skill\ndescription: Does alpha things\n---\n# Alpha\n',
      { 'helper.txt': 'keep me safe\n' }
    );
    createLibrarySkill(
      library,
      'beta',
      '---\nname: beta\ndescription: Beta helper\n---\n# Beta\n'
    );

    // 1. Initial list
    const list1 = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(list1.status, 0);
    assert.equal(list1.json.ok, true);
    assert.equal(list1.json.command, 'list');
    assert.equal(list1.json.workspace, fs.realpathSync(workspace));
    assert.equal(list1.json.library, fs.realpathSync(library));
    assert.deepEqual(list1.json.errors, []);
    assert.equal(list1.json.skills.length, 2);
    assert.equal(list1.json.skills[0].name, 'alpha');
    assert.equal(list1.json.skills[0].displayName, 'Alpha Skill');
    assert.equal(list1.json.skills[0].description, 'Does alpha things');
    assert.equal(list1.json.skills[0].enabled, false);
    for (const dir of TARGET_DIRS) {
      assert.equal(list1.json.skills[0].links[dir].status, 'missing');
    }

    // 2. Enable beta and alpha (out of order to check sorted record)
    const en = runCliJson(['enable', 'beta', 'alpha', '--workspace', workspace], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.ok, true);
    assert.deepEqual(en.json.record.enabled, { alpha: ALL_AGENTS, beta: ALL_AGENTS });

    const recordOnDisk = JSON.parse(fs.readFileSync(path.join(workspace, '.orca-skills.json'), 'utf8'));
    assert.deepEqual(recordOnDisk, { version: 2, enabled: { alpha: ALL_AGENTS, beta: ALL_AGENTS } });

    // Symlink targets (.claude/skills, .codebuddy/skills) use ABSOLUTE symlinks;
    // mirror target (.agents/skills) uses a real directory with independent copies + marker.
    const realAlphaDir = fs.realpathSync(alphaDir);
    for (const dir of ['.claude/skills', '.codebuddy/skills']) {
      const linkPath = path.join(workspace, dir, 'alpha');
      const lst = fs.lstatSync(linkPath);
      assert.equal(lst.isSymbolicLink(), true);
      const rawTarget = fs.readlinkSync(linkPath);
      assert.equal(path.isAbsolute(rawTarget), true);
      assert.equal(rawTarget, realAlphaDir);
    }
    const mirrorPath = path.join(workspace, '.agents/skills', 'alpha');
    assert.equal(fs.lstatSync(mirrorPath).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(mirrorPath).isDirectory(), true);
    assert.notEqual(
      fs.lstatSync(path.join(mirrorPath, 'SKILL.md')).ino,
      fs.lstatSync(path.join(realAlphaDir, 'SKILL.md')).ino
    );

    // 3. List shows enabled + linked with mode and hardlinked metadata
    const list2 = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(list2.status, 0);
    const alphaEntry = list2.json.skills.find((s) => s.name === 'alpha');
    assert.equal(alphaEntry.enabled, true);
    for (const dir of TARGET_DIRS) {
      assert.equal(alphaEntry.links[dir].status, 'linked');
    }
    assert.equal(alphaEntry.links['.claude/skills'].mode, 'symlink');
    assert.equal(alphaEntry.links['.codebuddy/skills'].mode, 'symlink');
    assert.equal(alphaEntry.links['.agents/skills'].mode, 'mirror');
    assert.equal(alphaEntry.links['.agents/skills'].hardlinked, false);

    // 4. Disable alpha — removes symlinks & mirror, leaves beta intact, NEVER deletes library content
    const dis = runCliJson(['disable', 'alpha', '--workspace', workspace], { library });
    assert.equal(dis.status, 0);
    assert.equal(dis.json.ok, true);
    assert.deepEqual(dis.json.record.enabled, { beta: ALL_AGENTS });

    for (const dir of TARGET_DIRS) {
      assert.equal(fs.existsSync(path.join(workspace, dir, 'alpha')), false);
    }
    assert.equal(fs.lstatSync(path.join(workspace, '.claude/skills', 'beta')).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(path.join(workspace, '.codebuddy/skills', 'beta')).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(path.join(workspace, '.agents/skills', 'beta')).isDirectory(), true);

    // Library content MUST remain completely intact
    assert.equal(fs.existsSync(path.join(alphaDir, 'SKILL.md')), true);
    assert.equal(fs.readFileSync(path.join(alphaDir, 'helper.txt'), 'utf8'), 'keep me safe\n');
  });

  it('enable and disable are idempotent', () => {
    createLibrarySkill(library, 'solo', '---\nname: solo\ndescription: Solo\n---\n');

    const e1 = runCliJson(['enable', 'solo', '--workspace', workspace], { library });
    assert.equal(e1.status, 0);
    for (const dir of TARGET_DIRS) {
      assert.equal(e1.json.results[0].links[dir].action, 'created');
    }

    const e2 = runCliJson(['enable', 'solo', '--workspace', workspace], { library });
    assert.equal(e2.status, 0);
    assert.equal(e2.json.ok, true);
    for (const dir of TARGET_DIRS) {
      assert.equal(e2.json.results[0].links[dir].action, 'unchanged');
      assert.equal(e2.json.results[0].links[dir].status, 'linked');
    }

    const d1 = runCliJson(['disable', 'solo', '--workspace', workspace], { library });
    assert.equal(d1.status, 0);
    for (const dir of TARGET_DIRS) {
      assert.equal(d1.json.results[0].links[dir].action, 'removed');
    }

    const d2 = runCliJson(['disable', 'solo', '--workspace', workspace], { library });
    assert.equal(d2.status, 0);
    assert.equal(d2.json.ok, true);
    for (const dir of TARGET_DIRS) {
      assert.equal(d2.json.results[0].links[dir].action, 'absent');
    }
  });

  it('handles workspace paths containing spaces and resolves symlinks via realpath', () => {
    createLibrarySkill(library, 'space-skill', '---\nname: space-skill\ndescription: Space test\n---\n');
    const spacedWs = path.join(root, 'my workspace with spaces', 'sub project');
    fs.mkdirSync(spacedWs, { recursive: true });

    // Also test passing a symlink to the spaced workspace
    const wsLink = path.join(root, 'ws link');
    fs.symlinkSync(spacedWs, wsLink);

    const en = runCliJson(['enable', 'space-skill', '--workspace', wsLink], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.ok, true);
    assert.equal(en.json.workspace, fs.realpathSync(spacedWs));

    const li = runCliJson(['list', '--workspace', spacedWs], { library });
    assert.equal(li.status, 0);
    assert.equal(li.json.skills[0].enabled, true);
    for (const dir of TARGET_DIRS) {
      assert.equal(li.json.skills[0].links[dir].status, 'linked');
    }

    const dis = runCliJson(['disable', 'space-skill', '--workspace', spacedWs], { library });
    assert.equal(dis.status, 0);
    assert.equal(dis.json.ok, true);
  });

  it('keeps two workspaces completely isolated', () => {
    createLibrarySkill(library, 'shared', '---\nname: shared\ndescription: Shared skill\n---\n');
    const ws1 = path.join(root, 'ws1');
    const ws2 = path.join(root, 'ws2');
    fs.mkdirSync(ws1, { recursive: true });
    fs.mkdirSync(ws2, { recursive: true });

    const en1 = runCliJson(['enable', 'shared', '--workspace', ws1], { library });
    assert.equal(en1.status, 0);

    const list1 = runCliJson(['list', '--workspace', ws1], { library });
    const list2 = runCliJson(['list', '--workspace', ws2], { library });
    assert.equal(list1.json.skills[0].enabled, true);
    assert.equal(list2.json.skills[0].enabled, false);
    for (const dir of TARGET_DIRS) {
      assert.equal(list1.json.skills[0].links[dir].status, 'linked');
      assert.equal(list2.json.skills[0].links[dir].status, 'missing');
    }
    assert.equal(fs.existsSync(path.join(ws2, '.orca-skills.json')), false);
  });

  it('real directory with same name reports conflict and is untouched by enable/disable', () => {
    createLibrarySkill(library, 'clash', '---\nname: clash\ndescription: Library version\n---\n');

    const localDir = path.join(workspace, '.claude/skills/clash');
    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(path.join(localDir, 'LOCAL.txt'), 'precious user file\n', 'utf8');

    const en = runCliJson(['enable', 'clash', '--workspace', workspace], { library });
    assert.equal(en.status, 2); // partial (some conflicts)
    assert.equal(en.json.ok, false);
    assert.equal(en.json.results[0].links['.claude/skills'].status, 'conflict');
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(en.json.results[0].links['.codebuddy/skills'].status, 'linked');
    assert.ok(en.json.errors.some((e) => e.code === 'LINK_CONFLICT' && e.name === 'clash'));
    assert.deepEqual(en.json.record.enabled, { clash: ALL_AGENTS });

    // Local real directory must still be untouched
    assert.equal(fs.lstatSync(localDir).isDirectory(), true);
    assert.equal(fs.lstatSync(localDir).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(path.join(localDir, 'LOCAL.txt'), 'utf8'), 'precious user file\n');

    // Disable removes our symlinks in other targets, leaves real dir untouched and reports it
    const dis = runCliJson(['disable', 'clash', '--workspace', workspace], { library });
    assert.equal(dis.status, 2);
    assert.equal(dis.json.ok, false);
    assert.equal(dis.json.results[0].links['.claude/skills'].action, 'skipped_conflict');
    assert.equal(dis.json.results[0].links['.agents/skills'].action, 'removed');
    assert.equal(dis.json.results[0].links['.codebuddy/skills'].action, 'removed');
    assert.deepEqual(dis.json.record.enabled, {});

    assert.equal(fs.readFileSync(path.join(localDir, 'LOCAL.txt'), 'utf8'), 'precious user file\n');
  });

  it('foreign symlink is reported as conflict and NEVER removed by enable or disable', () => {
    createLibrarySkill(library, 'foreign-test', '---\nname: foreign-test\n---\n');
    const foreignTarget = path.join(root, 'external-skill');
    fs.mkdirSync(foreignTarget, { recursive: true });
    fs.writeFileSync(path.join(foreignTarget, 'SKILL.md'), '# Foreign\n', 'utf8');

    const agentsDir = path.join(workspace, '.agents/skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    const foreignLink = path.join(agentsDir, 'foreign-test');
    fs.symlinkSync(foreignTarget, foreignLink);

    const en = runCliJson(['enable', 'foreign-test', '--workspace', workspace], { library });
    assert.equal(en.status, 2);
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'conflict');
    assert.equal(fs.readlinkSync(foreignLink), foreignTarget);

    const dis = runCliJson(['disable', 'foreign-test', '--workspace', workspace], { library });
    assert.equal(dis.status, 2);
    assert.equal(dis.json.results[0].links['.agents/skills'].action, 'skipped_conflict');
    assert.equal(fs.lstatSync(foreignLink).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(foreignLink), foreignTarget);
  });

  // Regression (v1.0.0 review D6): a library folder named after an Object.prototype member used to
  // make `list` fail in every workspace. Such names are now refused and skipped by `list`.
  it('refuses reserved skill names and keeps list working when one is already in the library', () => {
    for (const reserved of ['toString', 'constructor', 'valueOf', 'CON', 'nul', 'COM1', 'NUL.txt', 'trailing.']) {
      const en = runCliJson(['enable', reserved, '--workspace', workspace], { library });
      assert.equal(en.status, 1, `expected exit 1 for "${reserved}"`);
      assert.equal(en.json.errors[0].code, 'INVALID_NAME');
    }
    createLibrarySkill(library, 'toString', '---\nname: toString\n---\n# x\n');
    createLibrarySkill(library, 'ok-skill', '---\nname: ok-skill\n---\n# ok\n');
    const li = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li.status, 0);
    assert.equal(li.json.ok, true);
    assert.deepEqual(li.json.skills.map((s) => s.name), ['ok-skill']);
  });

  it('rejects invalid skill names and returns proper exit codes', () => {
    const badNames = ['../escape', 'a/b', 'a\\b', '.hidden', '..foo', 'foo..bar', 'has space'];
    for (const bad of badNames) {
      const en = runCliJson(['enable', bad, '--workspace', workspace], { library });
      assert.equal(en.status, 1, `expected exit 1 for "${bad}"`);
      assert.equal(en.json.ok, false);
      assert.equal(en.json.errors[0].code, 'INVALID_NAME');

      const dis = runCliJson(['disable', bad, '--workspace', workspace], { library });
      assert.equal(dis.status, 1, `expected exit 1 on disable for "${bad}"`);
      assert.equal(dis.json.errors[0].code, 'INVALID_NAME');
    }

    // Leading dash passed after `--` is rejected as INVALID_NAME; without `--` it is UNKNOWN_FLAG
    const dashAfterSep = runCliJson(['enable', '--workspace', workspace, '--', '-leading-dash'], { library });
    assert.equal(dashAfterSep.status, 1);
    assert.equal(dashAfterSep.json.errors[0].code, 'INVALID_NAME');

    const unknownFlag = runCliJson(['enable', '--bogus-flag', '--workspace', workspace], { library });
    assert.equal(unknownFlag.status, 1);
    assert.equal(unknownFlag.json.errors[0].code, 'UNKNOWN_FLAG');

    // Missing skill in library -> exit 3
    const nf = runCliJson(['enable', 'does-not-exist', '--workspace', workspace], { library });
    assert.equal(nf.status, 3);
    assert.equal(nf.json.errors[0].code, 'SKILL_NOT_FOUND');

    // Missing workspace -> exit 3
    const missingWs = runCliJson(['list', '--workspace', path.join(root, 'no-such-dir')], { library });
    assert.equal(missingWs.status, 3);
    assert.equal(missingWs.json.errors[0].code, 'WORKSPACE_NOT_FOUND');

    // Usage error (no command / missing args) -> exit 1
    const noArgs = runCliJson(['enable', '--workspace', workspace], { library });
    assert.equal(noArgs.status, 1);
    assert.equal(noArgs.json.errors[0].code, 'USAGE_ERROR');
  });

  it('lists record entries whose skill is no longer in the library and marks dangling links broken', () => {
    const ghostDir = createLibrarySkill(library, 'ghost', '---\nname: ghost\n---\n');
    const en = runCliJson(['enable', 'ghost', '--workspace', workspace], { library });
    assert.equal(en.status, 0);

    // Delete skill from library
    fs.rmSync(ghostDir, { recursive: true, force: true });

    const li = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li.status, 0);
    assert.equal(li.json.skills.length, 0);
    assert.equal(li.json.missingFromLibrary.length, 1);
    assert.equal(li.json.missingFromLibrary[0].name, 'ghost');
    for (const dir of TARGET_DIRS) {
      assert.equal(li.json.missingFromLibrary[0].links[dir].status, 'broken');
    }

    // Disabling a removed library skill still cleans up its broken symlinks and record
    const dis = runCliJson(['disable', 'ghost', '--workspace', workspace], { library });
    assert.equal(dis.status, 0);
    assert.deepEqual(dis.json.record.enabled, {});
    for (const dir of TARGET_DIRS) {
      assert.throws(() => fs.lstatSync(path.join(workspace, dir, 'ghost')));
    }
  });

  it('reports malformed .orca-skills.json as exit 4 without overwriting it', () => {
    const recPath = path.join(workspace, '.orca-skills.json');
    fs.writeFileSync(recPath, '{ not valid json', 'utf8');

    const li = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li.status, 4);
    assert.equal(li.json.ok, false);
    assert.equal(li.json.errors[0].code, 'INVALID_RECORD');
    assert.equal(fs.readFileSync(recPath, 'utf8'), '{ not valid json');
  });

  it('produces readable default text output without --json', () => {
    createLibrarySkill(library, 'demo', '---\nname: Demo\ndescription: Short demo\n---\n');
    const en = runCliProc(['enable', 'demo', '--workspace', workspace], { library });
    assert.equal(en.status, 0);
    assert.match(en.stdout, /enable demo: ok/);

    const li = runCliProc(['list', '--workspace', workspace], { library });
    assert.equal(li.status, 0);
    assert.match(li.stdout, /\[on\]\s+demo/);
    assert.match(li.stdout, /Short demo/);
  });
});
