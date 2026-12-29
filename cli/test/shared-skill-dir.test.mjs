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
  linkDir,
  fileId,
  IS_WINDOWS,
  NO_SYMLINKS,
} from './helpers.mjs';

// Orca's bot folders: `.claude/skills` and `.agents/skills` are both symlinks to one real folder.
// Antigravity does not recognise a skill whose own folder is a symlink, but it does recognise a
// real skill folder behind a symlinked parent. So whenever one of the folders that share a
// physical directory is a mirror target (`.agents/skills`), every skill in it has to be a mirror.

const MD = (name, body = 'v1') => `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`;

/** Entry is a real folder with our marker (a mirror), never a symlink. */
function assertMirror(entry, message = entry) {
  const st = fs.lstatSync(entry);
  assert.equal(st.isSymbolicLink(), false, `${message} must not be a symlink`);
  assert.equal(st.isDirectory(), true, `${message} must be a real folder`);
  assert.equal(fs.existsSync(path.join(entry, '.orca-skill-managed.json')), true, `${message} has the marker`);
}

describe('folders that are one physical folder (bot layout)', () => {
  let root;
  let library;
  let home;
  let ws;
  let shared;
  let libAlpha;

  /** `.claude/skills` and `.agents/skills` both link to `<ws>/skills`, as Orca makes them for a bot. */
  function botLayout(workspace = ws) {
    const real = path.join(workspace, 'skills');
    fs.mkdirSync(real, { recursive: true });
    fs.mkdirSync(path.join(workspace, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(workspace, '.agents'), { recursive: true });
    linkDir('../skills', path.join(workspace, '.claude/skills'));
    linkDir('../skills', path.join(workspace, '.agents/skills'));
    return real;
  }

  const run = (args, extra = {}) => runCliJson([...args, '--workspace', ws], { library, home, ...extra });
  const doctor = (extra) => run(['doctor'], extra).json;
  const links = (name = 'alpha') => run(['list']).json.skills.find((s) => s.name === name).links;

  beforeEach(() => {
    root = makeTempRoot('orca-shared-dir-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'bot');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    libAlpha = createLibrarySkill(library, 'alpha', MD('alpha'), { 'notes/readme.txt': 'hello\n' });
    shared = botLayout();
  });

  afterEach(() => cleanupDir(root));

  /** The folder as 1.3.0 left it: a symlink to the library, with the skill recorded. */
  function plantOldSymlink(name = 'alpha', agents = ['claude', 'antigravity', 'codebuddy', 'codex']) {
    fs.symlinkSync(path.join(library, 'skills', name), path.join(shared, name), 'dir');
    fs.writeFileSync(path.join(ws, '.orca-skills.json'), JSON.stringify({ version: 2, enabled: { [name]: agents } }));
  }

  it('enable for all agents puts a real copy in the shared folder, so Antigravity can see it', () => {
    const en = run(['enable', 'alpha']);
    assert.equal(en.json.ok, true, JSON.stringify(en.json.errors));
    assert.equal(en.status, 0);
    const l = en.json.results[0].links;
    assert.equal(l['.claude/skills'].action, 'created');
    assert.equal(l['.claude/skills'].mode, 'mirror');
    assert.equal(l['.agents/skills'].action, 'shared');
    assert.equal(l['.agents/skills'].status, 'linked');
    assert.equal(l['.agent/skills'].action, 'absent');

    assertMirror(path.join(shared, 'alpha'));
    // Seen through either link, as a real folder behind a symlinked parent.
    for (const dir of ['.claude/skills', '.agents/skills']) {
      assertMirror(path.join(ws, dir, 'alpha'), dir);
      assert.equal(fs.readFileSync(path.join(ws, dir, 'alpha/notes/readme.txt'), 'utf8'), 'hello\n');
    }
    // A mirror is independent: its files are not the library's files.
    assert.notEqual(fileId(path.join(shared, 'alpha/SKILL.md')), fileId(path.join(libAlpha, 'SKILL.md')));

    // The folder that is not shared keeps its usual symlink.
    if (!IS_WINDOWS) assert.equal(fs.lstatSync(path.join(ws, '.codebuddy/skills/alpha')).isSymbolicLink(), true);

    const ls = links();
    assert.equal(ls['.claude/skills'].status, 'linked');
    assert.equal(ls['.agents/skills'].status, 'linked');
    const doc = doctor();
    assert.equal(doc.healthy, true, JSON.stringify(doc.issues));
  });

  it('enable for Claude only also puts a real copy there', () => {
    const en = run(['enable', 'alpha', '--agents', 'claude']);
    assert.equal(en.status, 0, JSON.stringify(en.json.errors));
    assert.equal(en.json.results[0].links['.claude/skills'].mode, 'mirror');
    assert.equal(en.json.results[0].links['.agents/skills'].action, 'shared');
    assertMirror(path.join(shared, 'alpha'));
    assert.equal(fs.existsSync(path.join(ws, '.codebuddy/skills/alpha')), false);
    assert.equal(doctor().healthy, true);
  });

  it('enable for Codex only (which brings Antigravity) uses the shared folder and doctor accepts it', () => {
    const en = run(['enable', 'alpha', '--agents', 'codex']);
    assert.equal(en.status, 0, JSON.stringify(en.json.errors));
    assertMirror(path.join(shared, 'alpha'));
    assert.deepEqual(en.json.results[0].agents, ['antigravity', 'codex']);
    // The shared entry belongs to the recorded `.agents/skills`, however it is reached: it is not "unrecorded".
    const doc = doctor();
    assert.equal(doc.healthy, true, JSON.stringify(doc.issues));
    const fix = run(['doctor', '--fix']);
    assert.equal(fix.status, 0);
    assertMirror(path.join(shared, 'alpha'));
  });

  it('enable for Antigravity only keeps using its own .agent/skills copy and leaves the shared folder alone', () => {
    const en = run(['enable', 'alpha', '--agents', 'antigravity']);
    assert.equal(en.status, 0, JSON.stringify(en.json.errors));
    assert.equal(en.json.results[0].links['.agent/skills'].action, 'created');
    assertMirror(path.join(ws, '.agent/skills/alpha'));
    assert.equal(fs.existsSync(path.join(shared, 'alpha')), false);
    assert.equal(doctor().healthy, true);
    assert.equal(run(['doctor', '--fix']).status, 0);
    assertMirror(path.join(ws, '.agent/skills/alpha'));
  });

  it('switching agents moves the entry between the shared folder and .agent/skills without deleting the wrong one', () => {
    run(['enable', 'alpha', '--agents', 'claude']);
    assertMirror(path.join(shared, 'alpha'));
    const toAgy = run(['enable', 'alpha', '--agents', 'antigravity']);
    assert.equal(toAgy.status, 0, JSON.stringify(toAgy.json.errors));
    assert.equal(toAgy.json.results[0].links['.claude/skills'].action, 'removed');
    assert.equal(fs.existsSync(path.join(shared, 'alpha')), false);
    assertMirror(path.join(ws, '.agent/skills/alpha'));
    const back = run(['enable', 'alpha', '--agents', 'claude,antigravity']);
    assert.equal(back.status, 0, JSON.stringify(back.json.errors));
    assertMirror(path.join(shared, 'alpha'));
    // Antigravity reads the shared folder through .agents/skills: its own copy would be a second one.
    assert.equal(fs.existsSync(path.join(ws, '.agent/skills/alpha')), false);
    assert.equal(doctor().healthy, true);
  });

  it('disable removes only our copy; a second disable and a repeated enable are harmless', () => {
    // Things in the folder that are not ours.
    fs.mkdirSync(path.join(shared, 'bundled'));
    fs.writeFileSync(path.join(shared, 'bundled/SKILL.md'), MD('bundled'));
    createLibrarySkill(library, 'manual', MD('manual'));
    // Where symlinks cannot be made (Windows rules), only the real folder is checked.
    if (!NO_SYMLINKS) fs.symlinkSync(path.join(library, 'skills/manual'), path.join(shared, 'manual'), 'dir');

    const first = run(['enable', 'alpha']);
    const id = fileId(path.join(shared, 'alpha/SKILL.md'));
    const again = run(['enable', 'alpha']);
    assert.equal(again.status, 0);
    assert.equal(again.json.results[0].links['.claude/skills'].action, 'unchanged');
    assert.equal(fileId(path.join(shared, 'alpha/SKILL.md')), id, 'the copy was not rebuilt');
    assert.equal(first.json.ok && again.json.ok, true);

    const dis = run(['disable', 'alpha']);
    assert.equal(dis.status, 0, JSON.stringify(dis.json.errors));
    assert.equal(dis.json.results[0].links['.claude/skills'].action, 'removed');
    assert.equal(dis.json.results[0].links['.agents/skills'].action, 'shared');
    assert.equal(fs.existsSync(path.join(shared, 'alpha')), false);
    assert.equal(fs.readFileSync(path.join(shared, 'bundled/SKILL.md'), 'utf8'), MD('bundled'));
    if (!NO_SYMLINKS) assert.equal(fs.lstatSync(path.join(shared, 'manual')).isSymbolicLink(), true);
    assert.equal(fs.existsSync(libAlpha), true, 'the library is untouched');

    const dis2 = run(['disable', 'alpha']);
    assert.equal(dis2.status, 0);
    assert.equal(fs.existsSync(path.join(shared, 'bundled/SKILL.md')), true);
  });

  it('a user-edited copy keeps the usual conflict protection', () => {
    run(['enable', 'alpha']);
    fs.writeFileSync(path.join(shared, 'alpha/SKILL.md'), MD('alpha', 'my own edit'));
    const lsAfter = links();
    assert.equal(lsAfter['.claude/skills'].userModified, true);
    const dis = run(['disable', 'alpha']);
    assert.notEqual(dis.status, 0);
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha', 'my own edit'));
    const doc = run(['doctor', '--fix']);
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha', 'my own edit'));
    assert.equal(doc.json.healthy, false);
  });

  it('a skill update in the library reaches the shared copy through resync --stale', () => {
    run(['enable', 'alpha']);
    fs.writeFileSync(path.join(libAlpha, 'SKILL.md'), MD('alpha', 'version two, a bit longer'));
    const ls = run(['list']).json;
    assert.deepEqual(ls.staleMirrors, ['alpha'], 'list reports the shared copy as stale');
    assert.equal(ls.skills.find((s) => s.name === 'alpha').links['.claude/skills'].status, 'broken');
    const rs = run(['resync', '--stale']);
    assert.equal(rs.status, 0, JSON.stringify(rs.json.errors));
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha', 'version two, a bit longer'));
    assertMirror(path.join(shared, 'alpha'));
    assert.deepEqual(run(['list']).json.staleMirrors, []);
    assert.equal(doctor().healthy, true);
  });

  it('a stale shared copy is also found and refreshed when only Codex is recorded', () => {
    run(['enable', 'alpha', '--agents', 'codex']);
    fs.writeFileSync(path.join(libAlpha, 'SKILL.md'), MD('alpha', 'version two, a bit longer'));
    assert.deepEqual(run(['list']).json.staleMirrors, ['alpha']);
    assert.equal(run(['resync', '--stale']).status, 0);
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha', 'version two, a bit longer'));
  });

  it('git info/exclude lists the shared copy', () => {
    runGit(ws, ['init']);
    run(['enable', 'alpha', '--agents', 'claude']);
    const exclude = fs.readFileSync(path.join(ws, '.git/info/exclude'), 'utf8');
    assert.ok(exclude.includes('/.claude/skills/alpha'), exclude);
  });

  describe('entries made by 1.3.0 (a symlink to the library, recorded)', { skip: NO_SYMLINKS }, () => {
    it('list and doctor say that the old link needs repair instead of "all fine"', () => {
      plantOldSymlink();
      const l = links();
      assert.equal(l['.claude/skills'].status, 'broken');
      assert.match(l['.claude/skills'].detail, /needs mirror/);
      const doc = doctor();
      assert.equal(doc.healthy, false);
      const issue = doc.issues.find((i) => i.type === 'broken_link');
      assert.ok(issue, JSON.stringify(doc.issues));
      assert.equal(issue.fixable, true);
      assert.equal(issue.mode, 'mirror');
      // Looking is not changing.
      assert.equal(fs.lstatSync(path.join(shared, 'alpha')).isSymbolicLink(), true);
    });

    it('enable again replaces it with a copy', () => {
      plantOldSymlink();
      const en = run(['enable', 'alpha']);
      assert.equal(en.status, 0, JSON.stringify(en.json.errors));
      assertMirror(path.join(shared, 'alpha'));
      assert.equal(doctor().healthy, true);
    });

    it('resync replaces it with a copy', () => {
      plantOldSymlink();
      const rs = run(['resync', 'alpha']);
      assert.equal(rs.status, 0, JSON.stringify(rs.json.errors));
      assertMirror(path.join(shared, 'alpha'));
      assert.equal(doctor().healthy, true);
    });

    it('doctor --fix replaces it with a copy', () => {
      plantOldSymlink();
      const fix = run(['doctor', '--fix']);
      assert.equal(fix.status, 0, JSON.stringify(fix.json.errors));
      assert.equal(fix.json.healthy, true);
      assertMirror(path.join(shared, 'alpha'));
      assert.ok(fix.json.fixed.some((f) => f.name === 'alpha' && f.mode === 'mirror'));
    });

    it('doctor --fix finds it too when only Codex is recorded', () => {
      plantOldSymlink('alpha', ['antigravity', 'codex']);
      assert.equal(doctor().healthy, false);
      assert.equal(run(['doctor', '--fix']).json.healthy, true);
      assertMirror(path.join(shared, 'alpha'));
    });

    it('disable still removes the old link cleanly', () => {
      plantOldSymlink();
      const dis = run(['disable', 'alpha']);
      assert.equal(dis.status, 0, JSON.stringify(dis.json.errors));
      assert.equal(fs.existsSync(path.join(shared, 'alpha')), false);
      assert.equal(fs.existsSync(libAlpha), true);
    });

    it('an enable of another skill leaves the old link of a skill that is not mentioned alone', () => {
      createLibrarySkill(library, 'beta', MD('beta'));
      plantOldSymlink();
      assert.equal(run(['enable', 'beta']).status, 0);
      assert.equal(fs.lstatSync(path.join(shared, 'alpha')).isSymbolicLink(), true);
      assertMirror(path.join(shared, 'beta'));
    });
  });

  describe('entries that are not ours', { skip: NO_SYMLINKS }, () => {
    it('a link made by hand (even into the library) and a bundled skill folder are left alone by every command', () => {
      createLibrarySkill(library, 'manual', MD('manual'));
      createLibrarySkill(library, 'beta', MD('beta'));
      fs.symlinkSync(path.join(library, 'skills/manual'), path.join(shared, 'manual'), 'dir');
      fs.mkdirSync(path.join(shared, 'bundled'));
      fs.writeFileSync(path.join(shared, 'bundled/SKILL.md'), MD('bundled'));

      const assertUntouched = (step) => {
        assert.equal(fs.lstatSync(path.join(shared, 'manual')).isSymbolicLink(), true, `${step}: manual link`);
        assert.equal(fs.readlinkSync(path.join(shared, 'manual')), path.join(library, 'skills/manual'), `${step}: manual link target`);
        assert.equal(fs.readFileSync(path.join(shared, 'bundled/SKILL.md'), 'utf8'), MD('bundled'), `${step}: bundled`);
        assert.equal(fs.existsSync(path.join(shared, 'bundled/.orca-skill-managed.json')), false, `${step}: bundled marker`);
      };

      assert.equal(run(['enable', 'alpha']).status, 0);
      assertUntouched('enable');
      assert.equal(run(['enable', 'beta', '--agents', 'claude']).status, 0);
      assertUntouched('enable beta');
      run(['doctor']);
      assertUntouched('doctor');
      run(['doctor', '--fix']);
      assertUntouched('doctor --fix');
      run(['resync']);
      assertUntouched('resync');
      run(['resync', '--stale']);
      assertUntouched('resync --stale');
      run(['disable', 'beta']);
      assertUntouched('disable beta');
      run(['disable', 'alpha']);
      assertUntouched('disable alpha');
      run(['enable', 'alpha', '--agents', 'antigravity']);
      assertUntouched('switch agents');
    });

    it('doctor does not call a hand-made link into the library a problem to fix', () => {
      createLibrarySkill(library, 'manual', MD('manual'));
      fs.symlinkSync(path.join(library, 'skills/manual'), path.join(shared, 'manual'), 'dir');
      const doc = doctor();
      assert.equal(doc.issues.filter((i) => i.name === 'manual').length, 0, JSON.stringify(doc.issues));
      assert.equal(doc.healthy, true);
    });

    it('an explicit enable of a hand-made link takes it over as before: it becomes our copy', () => {
      createLibrarySkill(library, 'manual', MD('manual'));
      fs.symlinkSync(path.join(library, 'skills/manual'), path.join(shared, 'manual'), 'dir');
      const en = run(['enable', 'manual']);
      assert.equal(en.status, 0, JSON.stringify(en.json.errors));
      assertMirror(path.join(shared, 'manual'));
      assert.equal(doctor().healthy, true);
    });

    it('a foreign symlink (not into the library) is a conflict, never replaced', () => {
      const elsewhere = path.join(root, 'elsewhere');
      fs.mkdirSync(elsewhere);
      fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), MD('alpha', 'foreign'));
      fs.symlinkSync(elsewhere, path.join(shared, 'alpha'), 'dir');
      const en = run(['enable', 'alpha']);
      assert.equal(en.status, 2);
      assert.equal(fs.readlinkSync(path.join(shared, 'alpha')), elsewhere);
    });
  });

  it('with ORCA_SKILL_LINK_MODE=mirror (the Windows rules) the shared folder holds one copy and everything works', () => {
    const env = { env: { ORCA_SKILL_LINK_MODE: 'mirror' } };
    const en = run(['enable', 'alpha'], env);
    assert.equal(en.status, 0, JSON.stringify(en.json.errors));
    assertMirror(path.join(shared, 'alpha'));
    assert.equal(en.json.results[0].links['.agents/skills'].action, 'shared');
    assert.equal(doctor(env).healthy, true);
    fs.writeFileSync(path.join(libAlpha, 'SKILL.md'), MD('alpha', 'version two, a bit longer'));
    assert.equal(run(['resync', '--stale'], env).status, 0);
    assert.equal(fs.readFileSync(path.join(shared, 'alpha/SKILL.md'), 'utf8'), MD('alpha', 'version two, a bit longer'));
    assert.equal(run(['disable', 'alpha'], env).status, 0);
    assert.equal(fs.existsSync(path.join(shared, 'alpha')), false);
  });

  it('a project whose folders are separate behaves as before: Claude symlink, Codex copy', () => {
    const plain = path.join(root, 'plain');
    fs.mkdirSync(plain);
    const en = runCliJson(['enable', 'alpha', '--workspace', plain], { library, home });
    assert.equal(en.status, 0);
    assert.equal(en.json.results[0].links['.claude/skills'].mode, IS_WINDOWS ? 'mirror' : 'symlink');
    assert.equal(en.json.results[0].links['.agents/skills'].mode, 'mirror');
    assert.equal(en.json.results[0].links['.agents/skills'].action, 'created');
    if (!IS_WINDOWS) assert.equal(fs.lstatSync(path.join(plain, '.claude/skills/alpha')).isSymbolicLink(), true);
    assertMirror(path.join(plain, '.agents/skills/alpha'));
  });

  it('a claude-only symlink folder with no mirror folder next to it keeps its symlink', () => {
    const solo = path.join(root, 'solo');
    fs.mkdirSync(path.join(solo, 'real'), { recursive: true });
    fs.mkdirSync(path.join(solo, '.claude'), { recursive: true });
    linkDir('../real', path.join(solo, '.claude/skills'));
    const en = runCliJson(['enable', 'alpha', '--agents', 'claude', '--workspace', solo], { library, home });
    assert.equal(en.status, 0);
    if (!IS_WINDOWS) assert.equal(fs.lstatSync(path.join(solo, 'real/alpha')).isSymbolicLink(), true);
  });
});

describe('global folders that are one physical folder', () => {
  let root;
  let library;
  let home;
  let ws;
  let shared;

  const run = (args) => runCliJson([...args, '--workspace', ws], { library, home });
  const doctor = () => run(['doctor']).json;

  beforeEach(() => {
    root = makeTempRoot('orca-shared-global-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'ws');
    for (const d of [library, home, ws]) fs.mkdirSync(d, { recursive: true });
    createLibrarySkill(library, 'alpha', MD('alpha'));
    shared = path.join(home, 'skills');
    fs.mkdirSync(shared);
    for (const dir of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(home, dir));
      linkDir('../skills', path.join(home, dir, 'skills'));
    }
    assert.equal(run(['tags', 'alpha', 'fav']).status, 0);
  });

  afterEach(() => cleanupDir(root));

  it('turning a category on and off keeps one real copy in the shared folder', () => {
    const on = run(['global', 'set', 'fav', 'on']);
    assert.equal(on.status, 0, JSON.stringify(on.json.errors));
    assertMirror(path.join(shared, 'alpha'));
    assert.equal(doctor().healthy, true, JSON.stringify(doctor().issues));
    assert.equal(run(['list']).json.skills[0].globalLinks['~/.claude/skills'].status, 'linked');

    const off = run(['global', 'set', 'fav', 'off']);
    assert.equal(off.status, 0, JSON.stringify(off.json.errors));
    assert.equal(fs.existsSync(path.join(shared, 'alpha')), false);
  });

  it('a skill that is global for ~/.agents/skills only is not deleted again through the other link', () => {
    // As a local import records it: explicit targets, no category.
    const metaPath = path.join(library, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.skills.alpha.globalTargets = ['agents'];
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const fix = run(['doctor', '--fix']);
    assert.equal(fix.status, 0, JSON.stringify(fix.json.issues));
    assert.equal(fix.json.healthy, true);
    assertMirror(path.join(shared, 'alpha'));
    assert.equal(run(['doctor']).json.healthy, true);
    assert.equal(run(['resync', 'alpha']).status, 0);
    assertMirror(path.join(shared, 'alpha'));
  });

  it('a global symlink from 1.3.0 is reported and replaced by a copy', { skip: NO_SYMLINKS }, () => {
    // 1.3.0 wrote the category and, for the Claude folder, a symlink to the library.
    const meta = JSON.parse(fs.readFileSync(path.join(library, 'meta.json'), 'utf8'));
    meta.globalCategories = ['fav'];
    fs.writeFileSync(path.join(library, 'meta.json'), JSON.stringify(meta));
    fs.symlinkSync(path.join(library, 'skills/alpha'), path.join(shared, 'alpha'), 'dir');

    const doc = doctor();
    assert.equal(doc.healthy, false);
    assert.ok(doc.issues.some((i) => i.scope === 'global' && i.type === 'broken_link' && i.fixable), JSON.stringify(doc.issues));

    const fix = run(['doctor', '--fix']);
    assert.equal(fix.json.healthy, true, JSON.stringify(fix.json.issues));
    assertMirror(path.join(shared, 'alpha'));
  });

  it('resync also migrates the old global symlink', { skip: NO_SYMLINKS }, () => {
    const meta = JSON.parse(fs.readFileSync(path.join(library, 'meta.json'), 'utf8'));
    meta.globalCategories = ['fav'];
    fs.writeFileSync(path.join(library, 'meta.json'), JSON.stringify(meta));
    fs.symlinkSync(path.join(library, 'skills/alpha'), path.join(shared, 'alpha'), 'dir');
    assert.equal(run(['resync', 'alpha']).status, 0);
    assertMirror(path.join(shared, 'alpha'));
  });

  it('a hand-made link and a bundled folder in the shared global folder stay', { skip: NO_SYMLINKS }, () => {
    createLibrarySkill(library, 'manual', MD('manual'));
    fs.symlinkSync(path.join(library, 'skills/manual'), path.join(shared, 'manual'), 'dir');
    fs.mkdirSync(path.join(shared, 'orca-cli'));
    fs.writeFileSync(path.join(shared, 'orca-cli/SKILL.md'), '# built in\n');
    assert.equal(run(['global', 'set', 'fav', 'on']).status, 0);
    assert.equal(run(['doctor', '--fix']).status, 0);
    assert.equal(run(['global', 'set', 'fav', 'off']).status, 0);
    assert.equal(fs.lstatSync(path.join(shared, 'manual')).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(shared, 'orca-cli/SKILL.md')), true);
  });
});
