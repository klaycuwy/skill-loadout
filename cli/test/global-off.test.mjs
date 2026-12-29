import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  createSkillDir,
  importOption,
  nodeOptions,
  runCliJson,
  linkDir,
} from './helpers.mjs';

// 1.3.4: one skill of a global category can be turned off globally (`global skill <name> off|on`)
// while the category, and every other skill in it, stays global.

const MD = (name) => `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`;
const FAIL_WRITES = fileURLToPath(new URL('./support/fail-writes.mjs', import.meta.url));
const GLOBAL_DIRS = ['.claude/skills', '.codebuddy/skills', '.agents/skills'];
const CAT = '通用';

describe('global skill off / on', () => {
  let root;
  let library;
  let home;
  let ws;

  // --workspace first: everything after "--" is a selection, not an option.
  const run = (args, env) => runCliJson(['--workspace', ws, ...args], { library, home, env }).json;
  const ok = (args, env) => {
    const res = run(args, env);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    return res;
  };
  const failing = (vars) => ({ ...vars, NODE_OPTIONS: nodeOptions(importOption(FAIL_WRITES)) });
  const meta = () => JSON.parse(fs.readFileSync(path.join(library, 'meta.json'), 'utf8'));
  const entry = (name) => meta().skills[name] ?? {};
  const exists = (p) => Boolean(fs.lstatSync(p, { throwIfNoEntry: false }));
  /** Which of the three global folders hold `name`. */
  const globalDirs = (name) => GLOBAL_DIRS.filter((dir) => exists(path.join(home, dir, name)));
  const skill = (name) => run(['list']).skills.find((s) => s.name === name);
  const record = () => {
    const file = path.join(ws, '.orca-skills.json');
    return fs.existsSync(file) ? { ...JSON.parse(fs.readFileSync(file, 'utf8')).enabled } : {};
  };
  const editCopy = (name) => {
    // The mirror folder holds hard links: replace the file, so that the library stays as it was.
    const file = path.join(home, '.agents/skills', name, 'SKILL.md');
    fs.unlinkSync(file);
    fs.writeFileSync(file, 'edited by hand\n');
  };

  beforeEach(() => {
    root = makeTempRoot('orca-off-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'project');
    for (const dir of [library, home, ws]) fs.mkdirSync(dir, { recursive: true });
    for (const name of ['alpha', 'beta', 'gamma']) {
      createLibrarySkill(library, name, MD(name));
      runCliJson(['tags', name, CAT], { library, home });
    }
  });

  afterEach(() => cleanupDir(root));

  const globalOn = () => ok(['global', 'set', CAT, 'on']);

  it('off removes only this skill from all three global folders; on puts it back', () => {
    globalOn();
    const off = ok(['global', 'skill', 'beta', 'off']);
    assert.equal(off.action, 'skill');
    assert.equal(off.off, true);
    assert.deepEqual(off.removed.map((r) => r.name), ['beta', 'beta', 'beta']);
    assert.deepEqual(globalDirs('beta'), []);
    for (const name of ['alpha', 'gamma']) assert.deepEqual(globalDirs(name), GLOBAL_DIRS);
    assert.equal(entry('beta').globalOff, true);
    assert.deepEqual(meta().globalCategories, [CAT]);

    const listed = run(['list']);
    assert.equal(listed.canGlobalOff, true);
    const beta = listed.skills.find((s) => s.name === 'beta');
    assert.equal(beta.global, false);
    assert.equal(beta.globalOff, true);
    assert.deepEqual(beta.globalTargets, []);
    const alpha = listed.skills.find((s) => s.name === 'alpha');
    assert.equal(alpha.global, true);
    assert.equal(alpha.globalOff, undefined);
    assert.deepEqual(ok(['global']).skills.map((s) => s.name), ['alpha', 'gamma']);
    assert.equal(ok(['global', 'skill', 'beta', 'off']).removed.length, 0, 'a second off is a no-op');

    const on = ok(['global', 'skill', 'beta', 'on']);
    assert.equal(on.off, false);
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS);
    assert.equal('globalOff' in entry('beta'), false);
    assert.equal(skill('beta').global, true);
  });

  it('a turned-off skill can be enabled here, and on cleans up that duplicate', () => {
    globalOn();
    assert.equal(run(['enable', '--', 'beta']).errors[0].code, 'SKILL_IS_GLOBAL');
    ok(['global', 'skill', 'beta', 'off']);
    ok(['enable', '--agents', 'claude', '--', 'beta']);
    assert.deepEqual(record().beta, ['claude']);
    assert.deepEqual(globalDirs('beta'), [], 'enabling here stays here');
    assert.equal(run(['enable', '--', 'alpha']).errors[0].code, 'SKILL_IS_GLOBAL');

    const on = ok(['global', 'skill', 'beta', 'on']);
    assert.deepEqual(on.workspacesCleaned.map((w) => w.skills), [['beta']]);
    assert.equal(record().beta, undefined);
    assert.equal(exists(path.join(ws, '.claude/skills/beta')), false);
  });

  it('stays off through other commands of the same library', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    for (const args of [['global', 'sync'], ['global', 'set', CAT, 'on'], ['resync', '--', 'beta'], ['resync', '--stale'], ['doctor', '--fix']]) {
      ok(args);
      assert.deepEqual(globalDirs('beta'), [], args.join(' '));
    }
    const doctor = ok(['doctor']);
    assert.equal(doctor.healthy, true, JSON.stringify(doctor.issues));

    // Entries left behind (an older version turning the category on again, say) are removed, with
    // the reason given.
    ok(['global', 'skill', 'beta', 'on']);
    const data = meta();
    data.skills.beta.globalOff = true;
    fs.writeFileSync(path.join(library, 'meta.json'), JSON.stringify(data));
    const stale = run(['doctor']).issues.filter((i) => i.name === 'beta');
    assert.ok(stale.length > 0);
    for (const issue of stale) assert.match(issue.message, /turned off globally/);
    ok(['doctor', '--fix']);
    assert.deepEqual(globalDirs('beta'), []);
  });

  it('category off and on again keeps the skill off', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    ok(['global', 'set', CAT, 'off']);
    assert.equal(skill('beta').globalOff, true);
    ok(['global', 'set', CAT, 'on']);
    assert.deepEqual(globalDirs('beta'), []);
    assert.deepEqual(globalDirs('alpha'), GLOBAL_DIRS);
  });

  it('holds when the category is renamed, with several global categories, and after moving away and back', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    // Rename, the way the panel does it: retag, then move the global flag.
    ok(['tags', 'beta', '常用']);
    ok(['global', 'set', '常用', 'on']);
    assert.deepEqual(globalDirs('beta'), []);
    // Two global categories at once.
    ok(['tags', 'beta', '常用', CAT]);
    assert.deepEqual(globalDirs('beta'), []);
    // A category that is not global, and no category at all.
    ok(['tags', 'beta', '本项目']);
    ok(['tags', 'beta']);
    assert.equal(entry('beta').globalOff, true);
    ok(['tags', 'beta', CAT]);
    ok(['global', 'sync']);
    assert.deepEqual(globalDirs('beta'), []);
    assert.equal(skill('beta').globalOff, true);
  });

  it('turns off the imported global links together with the category copies, and restores both', () => {
    const data = meta();
    data.skills.beta.globalTargets = ['codex', 'claude'];
    fs.writeFileSync(path.join(library, 'meta.json'), JSON.stringify(data));
    globalOn();
    assert.equal(exists(path.join(home, '.codex/skills/beta')), true);
    ok(['global', 'skill', 'beta', 'off']);
    assert.deepEqual(globalDirs('beta'), []);
    assert.equal(exists(path.join(home, '.codex/skills/beta')), false);
    assert.deepEqual(skill('beta').globalTargets, []);
    ok(['global', 'skill', 'beta', 'on']);
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS);
    assert.equal(exists(path.join(home, '.codex/skills/beta')), true);
  });

  it('leaves an edited global copy alone until the user picks trash or keep', () => {
    globalOn();
    editCopy('beta');
    const blocked = run(['global', 'skill', 'beta', 'off']);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.off, false);
    assert.equal(blocked.errors[0].code, 'MIRROR_MODIFIED');
    assert.equal(blocked.errors.length, 1);
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS, 'nothing changes before the decision');
    assert.equal(entry('beta').globalOff, undefined);

    const trashed = ok(['global', 'skill', 'beta', 'off', '--modified', 'trash']);
    assert.equal(trashed.off, true);
    assert.deepEqual(trashed.settled.map((s) => s.action), ['trashed']);
    assert.deepEqual(globalDirs('beta'), []);
    assert.equal(fs.readFileSync(path.join(library, '.trash', trashed.settled[0].trashId, 'SKILL.md'), 'utf8'), 'edited by hand\n');
  });

  it('keep leaves the edited folder to the user and still turns the skill off', () => {
    globalOn();
    editCopy('beta');
    const kept = ok(['global', 'skill', 'beta', 'off', '--modified', 'keep']);
    assert.equal(kept.off, true);
    assert.deepEqual(globalDirs('beta'), ['.agents/skills']);
    assert.equal(fs.readFileSync(path.join(home, '.agents/skills/beta/SKILL.md'), 'utf8'), 'edited by hand\n');
    assert.equal(ok(['doctor']).healthy, true);
  });

  it('never touches a same-name folder the plugin does not manage', () => {
    createSkillDir(path.join(home, '.claude/skills'), 'beta', 'mine\n');
    assert.equal(run(['global', 'set', CAT, 'on']).errors[0].code, 'LINK_CONFLICT');
    ok(['global', 'skill', 'beta', 'off']);
    assert.deepEqual(globalDirs('beta'), ['.claude/skills']);
    ok(['global', 'skill', 'beta', 'off']);
    assert.equal(run(['global', 'skill', 'beta', 'on']).errors[0].code, 'LINK_CONFLICT');
    assert.equal(fs.readFileSync(path.join(home, '.claude/skills/beta/SKILL.md'), 'utf8'), 'mine\n');
  });

  it('a removal that fails leaves the skill global, as the disk shows', () => {
    globalOn();
    const res = run(['global', 'skill', 'beta', 'off'], failing({ FAIL_REMOVE: '.codebuddy/skills/beta' }));
    assert.equal(res.ok, false);
    assert.equal(res.off, false);
    assert.ok(['IO_ERROR', 'FILE_IN_USE'].includes(res.errors[0].code), res.errors[0].code);
    assert.equal(entry('beta').globalOff, undefined);
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS, 'what had been removed is put back');
    assert.equal(skill('beta').global, true);
  });

  it('a meta.json that cannot be written changes nothing', () => {
    globalOn();
    const res = run(['global', 'skill', 'beta', 'off'], failing({ FAIL_DEST: '/meta.json' }));
    assert.equal(res.ok, false);
    assert.equal(res.off, false);
    assert.equal(res.errors[0].code, 'IO_ERROR');
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS);
  });

  it('a restore that cannot write a link says which one is missing', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    const res = run(['global', 'skill', 'beta', 'on'], failing({ FAIL_DEST: '.codebuddy/skills/beta' }));
    assert.equal(res.ok, false);
    assert.equal(res.off, false);
    assert.match(res.errors[0].path.replaceAll('\\', '/'), /\.codebuddy\/skills\/beta$/);
    assert.equal(skill('beta').globalLinks['~/.codebuddy/skills'].status, 'missing');
  });

  it('keeps the setting over a reinstall, delete and restore, and replacing from the trash', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    const removed = ok(['remove', '--', 'beta']);
    assert.ok(removed.trashedTo);
    const [item] = ok(['trash', 'list']).items;
    ok(['trash', 'restore', item.id]);
    assert.equal(entry('beta').globalOff, true);
    assert.deepEqual(globalDirs('beta'), []);

    // Replacing with an older version from the trash keeps what is chosen now, either way.
    ok(['remove', '--', 'beta']);
    createLibrarySkill(library, 'beta', MD('beta') + 'newer\n');
    ok(['tags', 'beta', CAT]);
    ok(['global', 'sync']);
    const [old] = ok(['trash', 'list']).items;
    ok(['trash', 'restore', old.id, '--replace']);
    assert.equal(entry('beta').globalOff, undefined, 'the current skill is not turned off');
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS);

    ok(['global', 'skill', 'beta', 'off']);
    const [newer] = ok(['trash', 'list']).items;
    ok(['trash', 'restore', newer.id, '--replace']);
    assert.equal(entry('beta').globalOff, true, 'the current skill stays off');
    assert.deepEqual(globalDirs('beta'), []);
  });

  const importLocal = (name, more = {}) => {
    const row = ok(['discover']).skills.find((s) => s.name === name);
    return { row, res: run(['import-local', '--', JSON.stringify({ name, revision: row.revision, ...more })]) };
  };
  const read = (file) => fs.readFileSync(file, 'utf8');

  it('refuses to import a copy from a global folder while the skill is off, and leaves it there', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    for (const dir of ['.agents/skills', '.codex/skills']) createSkillDir(path.join(home, dir), 'beta', MD('beta') + 'mine\n');
    const before = read(path.join(library, 'skills/beta/SKILL.md'));
    for (const main of [undefined, 0]) {
      const { row, res } = importLocal('beta', main === undefined ? {} : { main });
      assert.equal(row.blocked, 'global-off');
      assert.deepEqual(row.sources.map((s) => s.blocked), ['global-off', 'global-off']);
      assert.equal(res.ok, false);
      assert.match(res.errors[0].message, /turned off globally/);
    }
    for (const dir of ['.agents/skills', '.codex/skills']) assert.equal(read(path.join(home, dir, 'beta/SKILL.md')), MD('beta') + 'mine\n');
    assert.equal(read(path.join(library, 'skills/beta/SKILL.md')), before);
    assert.equal(entry('beta').globalTargets, undefined);
    assert.deepEqual(ok(['trash', 'list']).items, []);
    // Back on, the copy can be dealt with as before.
    assert.equal(run(['global', 'skill', 'beta', 'on']).errors[0].code, 'LINK_CONFLICT');
    assert.equal(ok(['discover']).skills.find((s) => s.name === 'beta').blocked, 'category');
  });

  it('imports the project copy of a turned-off skill without moving the global one', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    createSkillDir(path.join(home, '.codex/skills'), 'beta', MD('beta') + 'global\n');
    createSkillDir(path.join(ws, '.claude/skills'), 'beta', MD('beta') + 'project\n');
    const globalIndex = ok(['discover']).skills.find((s) => s.name === 'beta').sources.findIndex((s) => s.scope === 'global');
    assert.equal(importLocal('beta', { main: globalIndex }).res.ok, false);
    const { row, res } = importLocal('beta');
    assert.equal(row.blocked, undefined);
    assert.equal(row.differs, false, 'the global copy is not one of the choices');
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.equal(read(path.join(home, '.codex/skills/beta/SKILL.md')), MD('beta') + 'global\n');
    assert.equal(read(path.join(library, 'skills/beta/SKILL.md')), MD('beta') + 'project\n');
    assert.deepEqual(record().beta, ['claude']);
    assert.equal(read(path.join(ws, '.claude/skills/beta/SKILL.md')), MD('beta') + 'project\n');
    assert.equal(entry('beta').globalOff, true);
    assert.equal(entry('beta').globalTargets?.length ?? 0, 0);
  });

  it('a project link to a global copy counts as the global copy', () => {
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    createSkillDir(path.join(home, '.claude/skills'), 'beta', MD('beta') + 'global\n');
    fs.mkdirSync(path.join(ws, '.claude/skills'), { recursive: true });
    linkDir(path.join(home, '.claude/skills/beta'), path.join(ws, '.claude/skills/beta'));
    const { row, res } = importLocal('beta');
    assert.equal(row.blocked, 'global-off');
    assert.equal(res.ok, false);
    assert.equal(read(path.join(home, '.claude/skills/beta/SKILL.md')), MD('beta') + 'global\n');
    assert.equal(fs.lstatSync(path.join(ws, '.claude/skills/beta')).isSymbolicLink(), true);
  });

  it('a Bot folder shared by Claude and Codex gets one copy and is cleaned on restore', () => {
    fs.mkdirSync(path.join(ws, 'skills'));
    for (const dir of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(ws, dir));
      linkDir('../skills', path.join(ws, dir, 'skills'));
    }
    globalOn();
    ok(['global', 'skill', 'beta', 'off']);
    ok(['enable', '--', 'beta']);
    assert.equal(exists(path.join(ws, 'skills/beta/SKILL.md')), true);
    assert.equal(ok(['doctor']).healthy, true);
    ok(['global', 'skill', 'beta', 'on']);
    assert.equal(exists(path.join(ws, 'skills/beta')), false);
    assert.equal(record().beta, undefined);
    assert.equal(exists(path.join(ws, '.claude/skills')), true);
  });

  it('works when two global folders are one folder, edited copy included', () => {
    fs.mkdirSync(path.join(home, '.agents/skills'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    linkDir('../.agents/skills', path.join(home, '.claude/skills'));
    globalOn();
    editCopy('beta');
    const blocked = run(['global', 'skill', 'beta', 'off']);
    assert.equal(blocked.errors.length, 1, 'one folder, one question');
    ok(['global', 'skill', 'beta', 'off', '--modified', 'trash']);
    assert.deepEqual(globalDirs('beta'), []);
    assert.deepEqual(globalDirs('alpha'), GLOBAL_DIRS);
    ok(['global', 'skill', 'beta', 'on']);
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS);
  });

  it('a meta.json without the setting behaves as before', () => {
    fs.writeFileSync(path.join(library, 'meta.json'), JSON.stringify({
      version: 1, globalCategories: [CAT], skills: { alpha: { tags: [CAT] }, beta: { tags: [CAT] } },
    }));
    ok(['global', 'sync']);
    assert.deepEqual(globalDirs('beta'), GLOBAL_DIRS);
    assert.equal(skill('beta').global, true);
    assert.equal(skill('beta').globalOff, undefined);
  });

  it('reports wrong arguments', () => {
    assert.equal(run(['global', 'skill', 'nope', 'off']).errors[0].code, 'SKILL_NOT_FOUND');
    for (const args of [['beta'], ['beta', 'maybe'], ['beta', 'on', '--modified', 'trash']]) {
      assert.equal(run(['global', 'skill', ...args]).errors[0].code, 'USAGE_ERROR', args.join(' '));
    }
  });
});
