import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliJson,
  linkDir,
  NO_SYMLINKS,
} from './helpers.mjs';

// Second round for folders that are one physical folder (see shared-skill-dir.test.mjs): what the
// alias folder reports, entries nobody recorded, edited copies of global skills, automatic
// migration of 1.3.0 symlinks.

const MD = (name, body = 'v1') => `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`;

function assertMirror(entry) {
  const st = fs.lstatSync(entry);
  assert.equal(st.isSymbolicLink(), false, `${entry} must not be a symlink`);
  assert.equal(st.isDirectory(), true, `${entry} must be a real folder`);
  assert.equal(fs.existsSync(path.join(entry, '.orca-skill-managed.json')), true, `${entry} has the marker`);
}

describe('shared folder: what the alias folder reports', () => {
  let root;
  let library;
  let home;
  let ws;
  let shared;
  let libAlpha;

  const run = (args, extra = {}) => runCliJson([...args, '--workspace', ws], { library, home, ...extra });
  const links = (name = 'alpha') => run(['list']).json.skills.find((s) => s.name === name).links;

  /** `.claude/skills` and `.agents/skills` both link to `<ws>/skills` (Orca's bot layout). */
  function botLayout() {
    shared = path.join(ws, 'skills');
    fs.mkdirSync(shared, { recursive: true });
    for (const d of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(ws, d), { recursive: true });
      linkDir('../skills', path.join(ws, d, 'skills'));
    }
  }

  beforeEach(() => {
    root = makeTempRoot('orca-shared-alias-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'bot');
    for (const d of [library, home, ws]) fs.mkdirSync(d, { recursive: true });
    libAlpha = createLibrarySkill(library, 'alpha', MD('alpha'));
    botLayout();
  });

  afterEach(() => cleanupDir(root));

  it('an old 1.3.0 link shows as broken in both folders, and enable returns the state after the repair', { skip: NO_SYMLINKS }, () => {
    fs.symlinkSync(path.join(library, 'skills/alpha'), path.join(shared, 'alpha'), 'dir');
    fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { alpha: ['claude', 'antigravity', 'codebuddy', 'codex'] } }));
    const l = links();
    assert.equal(l['.claude/skills'].status, 'broken');
    assert.equal(l['.agents/skills'].status, 'broken', JSON.stringify(l['.agents/skills']));
    assert.match(l['.agents/skills'].detail, /needs mirror/);

    const en = run(['enable', 'alpha']);
    assert.equal(en.status, 0, JSON.stringify(en.json.errors));
    const after = en.json.results[0].links;
    assert.equal(after['.claude/skills'].status, 'linked');
    assert.equal(after['.agents/skills'].action, 'shared');
    assert.equal(after['.agents/skills'].status, 'linked', JSON.stringify(after['.agents/skills']));
    assertMirror(path.join(shared, 'alpha'));
  });

  it('a copy the user edited shows as edited in both folders', () => {
    run(['enable', 'alpha']);
    fs.writeFileSync(path.join(shared, 'alpha/SKILL.md'), MD('alpha', 'my edit'));
    const l = links();
    assert.equal(l['.claude/skills'].userModified, true);
    assert.equal(l['.agents/skills'].userModified, true, JSON.stringify(l['.agents/skills']));
    assert.equal(l['.agents/skills'].status, 'conflict');
  });

  it('an out-of-date copy shows as broken in both folders until it is refreshed', () => {
    run(['enable', 'alpha']);
    fs.writeFileSync(path.join(libAlpha, 'SKILL.md'), MD('alpha', 'version two, a bit longer'));
    const l = links();
    assert.equal(l['.claude/skills'].status, 'broken');
    assert.equal(l['.agents/skills'].status, 'broken');
    assert.equal(l['.agents/skills'].detail, l['.claude/skills'].detail);
    assert.equal(run(['resync', '--stale']).status, 0);
    assert.equal(links()['.agents/skills'].status, 'linked');
  });

  it('after the shared copy is removed by switching agents, the alias reports "missing"', () => {
    run(['enable', 'alpha', '--agents', 'claude']);
    const sw = run(['enable', 'alpha', '--agents', 'antigravity']);
    assert.equal(sw.status, 0, JSON.stringify(sw.json.errors));
    assert.equal(sw.json.results[0].links['.claude/skills'].action, 'removed');
    assert.equal(sw.json.results[0].links['.agents/skills'].status, 'missing', JSON.stringify(sw.json.results[0].links['.agents/skills']));
    const dis = run(['enable', 'alpha', '--agents', 'claude']);
    assert.equal(dis.json.results[0].links['.agents/skills'].status, 'linked');
    const off = run(['disable', 'alpha']);
    assert.equal(off.json.results[0].links['.agents/skills'].status, 'missing', JSON.stringify(off.json.results[0].links['.agents/skills']));
  });

  it('reverse links (.claude/skills -> .agents/skills): the first enable reports the alias as linked', () => {
    cleanupDir(path.join(ws, '.claude'));
    cleanupDir(path.join(ws, '.agents'));
    cleanupDir(shared);
    const real = path.join(ws, '.agents/skills');
    fs.mkdirSync(real, { recursive: true });
    fs.mkdirSync(path.join(ws, '.claude'), { recursive: true });
    linkDir('../.agents/skills', path.join(ws, '.claude/skills'));
    const en = run(['enable', 'alpha']);
    assert.equal(en.status, 0, JSON.stringify(en.json.errors));
    const l = en.json.results[0].links;
    assert.equal(l['.agents/skills'].action, 'created');
    assert.equal(l['.claude/skills'].action, 'shared');
    assert.equal(l['.claude/skills'].status, 'linked', JSON.stringify(l['.claude/skills']));
    assertMirror(path.join(real, 'alpha'));
    const off = run(['disable', 'alpha']);
    assert.equal(off.json.results[0].links['.claude/skills'].status, 'missing');
  });
});

describe('shared folder: entries nobody recorded are not cleaned up', { skip: NO_SYMLINKS }, () => {
  let root;
  let library;
  let home;
  let ws;

  const run = (args) => runCliJson([...args, '--workspace', ws], { library, home });

  beforeEach(() => {
    root = makeTempRoot('orca-shared-manual-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'bot');
    for (const d of [library, home, ws]) fs.mkdirSync(d, { recursive: true });
    createLibrarySkill(library, 'alpha', MD('alpha'));
    createLibrarySkill(library, 'manual', MD('manual'));
  });

  afterEach(() => cleanupDir(root));

  const manualLink = (dir) => path.join(dir, 'manual');
  const assertKept = (dir, step) => {
    assert.equal(fs.lstatSync(manualLink(dir)).isSymbolicLink(), true, `${step}: hand-made link kept`);
    assert.equal(fs.readlinkSync(manualLink(dir)), path.join(library, 'skills/manual'), `${step}: target kept`);
  };

  describe('bot layout (both folders link to <ws>/skills)', () => {
    let shared;
    beforeEach(() => {
      shared = path.join(ws, 'skills');
      fs.mkdirSync(shared);
      for (const d of ['.claude', '.agents']) {
        fs.mkdirSync(path.join(ws, d));
        linkDir('../skills', path.join(ws, d, 'skills'));
      }
      fs.symlinkSync(path.join(library, 'skills/manual'), manualLink(shared), 'dir');
    });

    it('enable of the same name for Antigravity only does not delete the hand-made link', () => {
      const en = run(['enable', 'manual', '--agents', 'antigravity']);
      assert.equal(en.status, 0, JSON.stringify(en.json.errors));
      assertKept(shared, 'enable');
      assert.equal(run(['doctor', '--fix']).status, 0);
      assertKept(shared, 'doctor --fix');
      assert.equal(run(['doctor']).json.healthy, true);
    });

    it('doctor --fix keeps it when only Antigravity is recorded for that name', () => {
      fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { manual: ['antigravity'] } }));
      const fix = run(['doctor', '--fix']);
      assertKept(shared, 'doctor --fix');
      assert.equal(fix.json.fixed.some((f) => f.action === 'removed_link'), false, JSON.stringify(fix.json.fixed));
    });

    it('a recorded old link is still cleaned up when the agents are switched', () => {
      fs.symlinkSync(path.join(library, 'skills/alpha'), path.join(shared, 'alpha'), 'dir');
      fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { alpha: ['claude'] } }));
      const en = run(['enable', 'alpha', '--agents', 'antigravity']);
      assert.equal(en.status, 0, JSON.stringify(en.json.errors));
      assert.equal(fs.existsSync(path.join(shared, 'alpha')), false, 'the recorded old link was removed');
      assertMirror(path.join(ws, '.agent/skills/alpha'));
      assertKept(shared, 'switch');
    });

    it('an explicit enable of it for a shared-folder agent takes it over; an explicit disable removes it', () => {
      assert.equal(run(['enable', 'manual', '--agents', 'claude']).status, 0);
      assertMirror(manualLink(shared));
      assert.equal(run(['disable', 'manual']).status, 0);
      assert.equal(fs.existsSync(manualLink(shared)), false);
      fs.symlinkSync(path.join(library, 'skills/manual'), manualLink(shared), 'dir');
      assert.equal(run(['disable', 'manual']).status, 0);
      assert.equal(fs.existsSync(manualLink(shared)), false, 'explicit disable keeps its behaviour');
    });
  });

  describe('.agents/skills is the real folder and .claude/skills links to it', () => {
    let real;
    beforeEach(() => {
      real = path.join(ws, '.agents/skills');
      fs.mkdirSync(real, { recursive: true });
      fs.mkdirSync(path.join(ws, '.claude'));
      linkDir('../.agents/skills', path.join(ws, '.claude/skills'));
      fs.symlinkSync(path.join(library, 'skills/manual'), manualLink(real), 'dir');
    });

    it('doctor --fix and enable of other skills leave the hand-made link', () => {
      assert.equal(run(['doctor']).json.issues.length, 0);
      assert.equal(run(['doctor', '--fix']).status, 0);
      assertKept(real, 'doctor --fix');
      assert.equal(run(['enable', 'alpha']).status, 0);
      assertKept(real, 'enable alpha');
      assert.equal(run(['doctor', '--fix']).status, 0);
      assertKept(real, 'doctor --fix 2');
      assertMirror(path.join(real, 'alpha'));
    });
  });

  it('a project with separate folders still treats a link in .agents/skills as ours (unchanged)', () => {
    const real = path.join(ws, '.agents/skills');
    fs.mkdirSync(real, { recursive: true });
    fs.symlinkSync(path.join(library, 'skills/manual'), manualLink(real), 'dir');
    const doc = run(['doctor']).json;
    assert.ok(doc.issues.some((i) => i.name === 'manual'), JSON.stringify(doc.issues));
  });

  describe('global folders', () => {
    let realGlobal;
    beforeEach(() => {
      realGlobal = path.join(home, '.agents/skills');
      fs.mkdirSync(realGlobal, { recursive: true });
      fs.mkdirSync(path.join(home, '.claude'));
      linkDir('../.agents/skills', path.join(home, '.claude/skills'));
      fs.symlinkSync(path.join(library, 'skills/manual'), manualLink(realGlobal), 'dir');
      assert.equal(run(['tags', 'alpha', 'fav']).status, 0);
    });

    it('doctor --fix and a category turned on and off leave the hand-made link', () => {
      assert.equal(run(['doctor', '--fix']).status, 0);
      assertKept(realGlobal, 'doctor --fix');
      assert.equal(run(['global', 'set', 'fav', 'on']).status, 0);
      assertMirror(path.join(realGlobal, 'alpha'));
      assertKept(realGlobal, 'on');
      assert.equal(run(['doctor', '--fix']).status, 0);
      assertKept(realGlobal, 'doctor --fix 2');
      assert.equal(run(['global', 'set', 'fav', 'off']).status, 0);
      assertKept(realGlobal, 'off');
      assert.equal(fs.existsSync(path.join(realGlobal, 'alpha')), false);
    });
  });
});

describe('global shared folder: edited copies', () => {
  let root;
  let library;
  let home;
  let ws;
  let shared;

  const run = (args) => runCliJson([...args, '--workspace', ws], { library, home });

  beforeEach(() => {
    root = makeTempRoot('orca-shared-edited-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'ws');
    for (const d of [library, home, ws]) fs.mkdirSync(d, { recursive: true });
    createLibrarySkill(library, 'alpha', MD('alpha'));
    shared = path.join(home, 'skills');
    fs.mkdirSync(shared);
    for (const d of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(home, d));
      linkDir('../skills', path.join(home, d, 'skills'));
    }
    assert.equal(run(['tags', 'alpha', 'fav']).status, 0);
    assert.equal(run(['global', 'set', 'fav', 'on']).status, 0);
    fs.writeFileSync(path.join(shared, 'alpha/SKILL.md'), MD('alpha', 'my own edit'));
  });

  afterEach(() => cleanupDir(root));

  it('global resolve --modified keep keeps the folder and succeeds', () => {
    const res = run(['global', 'resolve', 'alpha', '--modified', 'keep']);
    assert.equal(res.status, 0, JSON.stringify(res.json.errors));
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha', 'my own edit'));
    assert.equal(fs.existsSync(path.join(shared, 'alpha/.orca-skill-managed.json')), false);
  });

  it('global resolve --modified trash trashes the copy once and puts the library version back', () => {
    const res = run(['global', 'resolve', 'alpha', '--modified', 'trash']);
    assert.equal(res.status, 0, JSON.stringify(res.json.errors));
    assert.equal(res.json.settled.length, 1);
    assertMirror(path.join(shared, 'alpha'));
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha'));
  });

  it('remove lists the edited global copy once, however many folders show it', () => {
    const dry = run(['remove', 'alpha', '--dry-run']);
    assert.equal(dry.json.modified.length, 1, JSON.stringify(dry.json.modified));
    const real = run(['remove', 'alpha']);
    assert.notEqual(real.status, 0);
    assert.equal(real.json.errors.filter((e) => e.code === 'LINK_CONFLICT').length <= 1, true, JSON.stringify(real.json.errors));
  });
});

describe('automatic migration of 1.3.0 symlinks (resync --stale)', { skip: NO_SYMLINKS }, () => {
  let root;
  let library;
  let home;
  let ws;
  let shared;

  const run = (args) => runCliJson([...args, '--workspace', ws], { library, home });

  beforeEach(() => {
    root = makeTempRoot('orca-shared-migrate-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'bot');
    for (const d of [library, home, ws]) fs.mkdirSync(d, { recursive: true });
    createLibrarySkill(library, 'alpha', MD('alpha'));
    createLibrarySkill(library, 'manual', MD('manual'));
    shared = path.join(ws, 'skills');
    fs.mkdirSync(shared);
    for (const d of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(ws, d));
      linkDir('../skills', path.join(ws, d, 'skills'));
    }
    fs.symlinkSync(path.join(library, 'skills/alpha'), path.join(shared, 'alpha'), 'dir');
    fs.symlinkSync(path.join(library, 'skills/manual'), path.join(shared, 'manual'), 'dir');
    fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { alpha: ['claude', 'antigravity', 'codex'] } }));
  });

  afterEach(() => cleanupDir(root));

  it('list reports the recorded old link as stale, resync --stale replaces it, a hand-made link is not touched', () => {
    const ls = run(['list']).json;
    assert.deepEqual(ls.staleMirrors, ['alpha']);
    const rs = run(['resync', '--stale']);
    assert.equal(rs.status, 0, JSON.stringify(rs.json.errors));
    assertMirror(path.join(shared, 'alpha'));
    assert.equal(fs.lstatSync(path.join(shared, 'manual')).isSymbolicLink(), true);
    assert.deepEqual(run(['list']).json.staleMirrors, []);
    assert.equal(run(['doctor']).json.healthy, true);
  });

  it('works when only Codex is recorded', () => {
    fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { alpha: ['antigravity', 'codex'] } }));
    assert.deepEqual(run(['list']).json.staleMirrors, ['alpha']);
    assert.equal(run(['resync', '--stale']).status, 0);
    assertMirror(path.join(shared, 'alpha'));
  });

  it('does not migrate anything when nothing is recorded for the folder', () => {
    fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { alpha: ['antigravity'] } }));
    assert.deepEqual(run(['list']).json.staleMirrors, []);
    assert.equal(run(['resync', '--stale']).status, 0);
    assert.equal(fs.lstatSync(path.join(shared, 'alpha')).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(path.join(shared, 'manual')).isSymbolicLink(), true);
  });

  it('migrates a global symlink that a category records, and only that', () => {
    fs.rmSync(path.join(ws, '.orca-skills.json'));
    cleanupDir(path.join(ws, '.claude'));
    cleanupDir(path.join(ws, '.agents'));
    const gShared = path.join(home, 'skills');
    fs.mkdirSync(gShared);
    for (const d of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(home, d));
      linkDir('../skills', path.join(home, d, 'skills'));
    }
    fs.symlinkSync(path.join(library, 'skills/alpha'), path.join(gShared, 'alpha'), 'dir');
    fs.symlinkSync(path.join(library, 'skills/manual'), path.join(gShared, 'manual'), 'dir');
    const metaPath = path.join(library, 'meta.json');
    fs.writeFileSync(metaPath, JSON.stringify({ version: 1, globalCategories: ['fav'], skills: { alpha: { tags: ['fav'] } } }));
    assert.deepEqual(run(['list']).json.staleMirrors, ['alpha']);
    assert.equal(run(['resync', '--stale']).status, 0);
    assertMirror(path.join(gShared, 'alpha'));
    assert.equal(fs.lstatSync(path.join(gShared, 'manual')).isSymbolicLink(), true);
  });
});
