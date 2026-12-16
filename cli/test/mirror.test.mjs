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
} from './helpers.mjs';

describe('orca-skill mirror link mode (.agents/skills)', () => {
  let root;
  let library;
  let workspace;

  beforeEach(() => {
    root = makeTempRoot('orca-mirror-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('creates hard-linked mirror with ownership marker, reports linked, and stays linked on in-place library edit', () => {
    const libDir = createLibrarySkill(
      library,
      'm-skill',
      '---\nname: Mirror Skill\ndescription: Hardlink test\n---\n# Body v1\n',
      { 'data.txt': 'hello v1\n' }
    );
    const realLibDir = fs.realpathSync(libDir);

    const en = runCliJson(['enable', 'm-skill', '--workspace', workspace], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.ok, true);
    assert.equal(en.json.results[0].links['.agents/skills'].mode, 'mirror');
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(en.json.results[0].links['.agents/skills'].hardlinked, true);

    const mirrorDir = path.join(workspace, '.agents/skills/m-skill');
    assert.equal(fs.lstatSync(mirrorDir).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(mirrorDir).isDirectory(), true);

    // Same inode as library files
    const libMdStat = fs.lstatSync(path.join(realLibDir, 'SKILL.md'));
    const mirMdStat = fs.lstatSync(path.join(mirrorDir, 'SKILL.md'));
    assert.equal(mirMdStat.dev, libMdStat.dev);
    assert.equal(mirMdStat.ino, libMdStat.ino);

    // Ownership marker schema
    const markerPath = path.join(mirrorDir, '.orca-skill-managed.json');
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    assert.equal(marker.managedBy, 'orca-skill');
    assert.equal(marker.version, 1);
    assert.equal(marker.skill, 'm-skill');
    assert.equal(marker.library, realLibDir);
    assert.equal(marker.files['SKILL.md'].hardlink, true);
    assert.equal(marker.files['data.txt'].hardlink, true);
    assert.match(marker.files['SKILL.md'].sha256, /^[0-9a-f]{64}$/);

    // list -> linked
    const li1 = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li1.status, 0);
    assert.equal(li1.json.skills[0].links['.agents/skills'].status, 'linked');
    assert.equal(li1.json.skills[0].links['.agents/skills'].mode, 'mirror');
    assert.equal(li1.json.skills[0].links['.agents/skills'].hardlinked, true);

    // Edit library file IN PLACE (same inode) -> still linked
    fs.writeFileSync(path.join(realLibDir, 'data.txt'), 'hello v2 in place\n', 'utf8');
    assert.equal(
      fs.lstatSync(path.join(mirrorDir, 'data.txt')).ino,
      fs.lstatSync(path.join(realLibDir, 'data.txt')).ino
    );
    const li2 = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li2.json.skills[0].links['.agents/skills'].status, 'linked');
    assert.equal(fs.readFileSync(path.join(mirrorDir, 'data.txt'), 'utf8'), 'hello v2 in place\n');

    // Disable removes mirror cleanly and leaves edited library file intact
    const dis = runCliJson(['disable', 'm-skill', '--workspace', workspace], { library });
    assert.equal(dis.status, 0);
    assert.equal(fs.existsSync(mirrorDir), false);
    assert.equal(fs.readFileSync(path.join(realLibDir, 'data.txt'), 'utf8'), 'hello v2 in place\n');
  });

  it('detects split hardlink after write-temp-and-rename in library and re-syncs via enable', () => {
    const libDir = createLibrarySkill(library, 'split-skill', '---\nname: split\n---\n# v1\n');
    const realLibDir = fs.realpathSync(libDir);
    runCliJson(['enable', 'split-skill', '--workspace', workspace], { library });

    const mirrorDir = path.join(workspace, '.agents/skills/split-skill');
    const oldIno = fs.lstatSync(path.join(mirrorDir, 'SKILL.md')).ino;

    // Replace library file via temp file + rename (breaks hard link)
    const tmpLibFile = path.join(realLibDir, '.SKILL.md.tmp');
    fs.writeFileSync(tmpLibFile, '---\nname: split\n---\n# v2 replaced\n', 'utf8');
    fs.renameSync(tmpLibFile, path.join(realLibDir, 'SKILL.md'));
    const newLibIno = fs.lstatSync(path.join(realLibDir, 'SKILL.md')).ino;
    assert.notEqual(newLibIno, oldIno);

    // list reports broken (mirror out of date)
    const li1 = runCliJson(['list', '--workspace', workspace], { library });
    const agentsLink = li1.json.skills[0].links['.agents/skills'];
    assert.equal(agentsLink.status, 'broken');
    assert.equal(agentsLink.mode, 'mirror');
    assert.match(agentsLink.detail, /out of date/);

    // enable re-syncs even when already enabled
    const en2 = runCliJson(['enable', 'split-skill', '--workspace', workspace], { library });
    assert.equal(en2.status, 0);
    assert.equal(en2.json.ok, true);
    assert.equal(en2.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(fs.lstatSync(path.join(mirrorDir, 'SKILL.md')).ino, newLibIno);
    assert.match(fs.readFileSync(path.join(mirrorDir, 'SKILL.md'), 'utf8'), /v2 replaced/);

    // No stray hidden temp sibling dirs left in .agents/skills
    const entries = fs.readdirSync(path.join(workspace, '.agents/skills'));
    assert.deepEqual(entries, ['split-skill']);
  });

  it('detects added or removed library files as broken and re-syncs via doctor --fix', () => {
    const libDir = createLibrarySkill(library, 'grow-skill', '---\nname: grow\n---\n# Body\n');
    runCliJson(['enable', 'grow-skill', '--workspace', workspace], { library });

    // Add a new file to the library skill
    fs.writeFileSync(path.join(libDir, 'extra.md'), 'brand new\n', 'utf8');

    const doc1 = runCliJson(['doctor', '--workspace', workspace], { library });
    assert.equal(doc1.status, 2);
    assert.equal(doc1.json.healthy, false);
    const issue1 = doc1.json.issues.find((i) => i.target === '.agents/skills');
    assert.equal(issue1.type, 'broken_link');
    assert.equal(issue1.mode, 'mirror');
    assert.equal(issue1.fixable, true);
    assert.match(issue1.detail, /missing files/);

    // doctor --fix re-syncs mirror -> healthy
    const fix1 = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(fix1.status, 0);
    assert.equal(fix1.json.healthy, true);
    assert.equal(
      fs.readFileSync(path.join(workspace, '.agents/skills/grow-skill/extra.md'), 'utf8'),
      'brand new\n'
    );

    // Remove the file from library -> out of date -> doctor --fix removes stale copy in mirror
    fs.unlinkSync(path.join(libDir, 'extra.md'));
    const doc2 = runCliJson(['doctor', '--workspace', workspace], { library });
    assert.equal(doc2.status, 2);
    assert.match(doc2.json.issues[0].detail, /out of date/);

    const fix2 = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(fix2.status, 0);
    assert.equal(fs.existsSync(path.join(workspace, '.agents/skills/grow-skill/extra.md')), false);
  });

  it('treats unmanaged real dir with same name as conflict and never touches it in enable/disable/doctor --fix', () => {
    createLibrarySkill(library, 'user-dir', '---\nname: user-dir\n---\n');
    const localDir = path.join(workspace, '.agents/skills/user-dir');
    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(path.join(localDir, 'MINE.txt'), 'user content\n', 'utf8');

    const en = runCliJson(['enable', 'user-dir', '--workspace', workspace], { library });
    assert.equal(en.status, 2);
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'conflict');
    assert.equal(en.json.results[0].links['.agents/skills'].mode, 'mirror');
    assert.equal(fs.readFileSync(path.join(localDir, 'MINE.txt'), 'utf8'), 'user content\n');

    const docFix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(docFix.status, 2);
    assert.equal(fs.readFileSync(path.join(localDir, 'MINE.txt'), 'utf8'), 'user content\n');

    const dis = runCliJson(['disable', 'user-dir', '--workspace', workspace], { library });
    assert.equal(dis.status, 2);
    assert.equal(dis.json.results[0].links['.agents/skills'].action, 'skipped_conflict');
    assert.equal(fs.readFileSync(path.join(localDir, 'MINE.txt'), 'utf8'), 'user content\n');
  });

  it('refuses to delete or overwrite a mirror modified by the user (extra file or edited copy)', () => {
    createLibrarySkill(library, 'mod-skill', '---\nname: mod-skill\n---\n# Original\n');
    runCliJson(['enable', 'mod-skill', '--workspace', workspace], { library });

    const mirrorDir = path.join(workspace, '.agents/skills/mod-skill');
    const userNote = path.join(mirrorDir, 'user-added.txt');
    fs.writeFileSync(userNote, 'do not lose this\n', 'utf8');

    // list reports conflict with detail "mirror modified by user"
    const li = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li.json.skills[0].links['.agents/skills'].status, 'conflict');
    assert.equal(li.json.skills[0].links['.agents/skills'].detail, 'mirror modified by user');

    // enable must NOT overwrite/delete user's file
    const en2 = runCliJson(['enable', 'mod-skill', '--workspace', workspace], { library });
    assert.equal(en2.status, 2);
    assert.equal(fs.readFileSync(userNote, 'utf8'), 'do not lose this\n');

    // doctor --fix must NOT delete user's file
    const docFix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(docFix.status, 2);
    assert.equal(fs.readFileSync(userNote, 'utf8'), 'do not lose this\n');

    // disable must refuse (conflict) and delete NOTHING inside the mirror
    const dis = runCliJson(['disable', 'mod-skill', '--workspace', workspace], { library });
    assert.equal(dis.status, 2);
    assert.equal(dis.json.results[0].links['.agents/skills'].status, 'conflict');
    assert.equal(dis.json.results[0].links['.agents/skills'].action, 'skipped_conflict');
    assert.equal(dis.json.results[0].links['.agents/skills'].detail, 'mirror modified by user');
    assert.equal(fs.readFileSync(userNote, 'utf8'), 'do not lose this\n');
    assert.equal(fs.existsSync(path.join(mirrorDir, 'SKILL.md')), true);
  });

  it('migrates legacy symlink at .agents/skills/<name> to mirror on enable and doctor --fix, and removes it on disable', () => {
    const libDir = createLibrarySkill(library, 'legacy-one', '---\nname: legacy-one\n---\n');
    const realLibDir = fs.realpathSync(libDir);

    // Manually plant an old-style symlink in .agents/skills
    const agentsDir = path.join(workspace, '.agents/skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    const legacyLink = path.join(agentsDir, 'legacy-one');
    fs.symlinkSync(realLibDir, legacyLink);

    // list reports broken with legacy detail
    const li1 = runCliJson(['list', '--workspace', workspace], { library });
    const link1 = li1.json.skills[0].links['.agents/skills'];
    assert.equal(link1.status, 'broken');
    assert.equal(link1.mode, 'mirror');
    assert.equal(link1.detail, 'legacy symlink, needs mirror');

    // enable converts legacy symlink to mirror
    const en = runCliJson(['enable', 'legacy-one', '--workspace', workspace], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(en.json.results[0].links['.agents/skills'].hardlinked, true);
    assert.equal(fs.lstatSync(legacyLink).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(legacyLink).isDirectory(), true);

    // Now test doctor --fix migration + disable removal of legacy symlink
    fs.rmSync(legacyLink, { recursive: true, force: true });
    fs.symlinkSync(realLibDir, legacyLink);
    const docFix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(docFix.status, 0);
    assert.equal(docFix.json.healthy, true);
    assert.equal(fs.lstatSync(legacyLink).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(legacyLink).isDirectory(), true);

    // Replace again with legacy symlink and run disable -> unlinks cleanly
    fs.rmSync(legacyLink, { recursive: true, force: true });
    fs.symlinkSync(realLibDir, legacyLink);
    const dis = runCliJson(['disable', 'legacy-one', '--workspace', workspace], { library });
    assert.equal(dis.status, 0);
    assert.throws(() => fs.lstatSync(legacyLink));
    assert.equal(fs.existsSync(path.join(realLibDir, 'SKILL.md')), true);
  });

  it('falls back to copying on EXDEV with hardlinked: false and detects out-of-date and user edits', () => {
    const libDir = createLibrarySkill(
      library,
      'exdev-skill',
      '---\nname: exdev-skill\n---\n# Copy v1\n',
      { 'scripts/tool.sh': '#!/bin/sh\necho ok\n' }
    );
    fs.chmodSync(path.join(libDir, 'scripts/tool.sh'), 0o755);

    const exdevEnv = { ORCA_SKILL_TEST_FORCE_EXDEV: '1' };
    const en = runCliJson(['enable', 'exdev-skill', '--workspace', workspace], { library, env: exdevEnv });
    assert.equal(en.status, 0);
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(en.json.results[0].links['.agents/skills'].mode, 'mirror');
    assert.equal(en.json.results[0].links['.agents/skills'].hardlinked, false);

    const mirrorDir = path.join(workspace, '.agents/skills/exdev-skill');
    assert.notEqual(
      fs.lstatSync(path.join(mirrorDir, 'SKILL.md')).ino,
      fs.lstatSync(path.join(libDir, 'SKILL.md')).ino
    );
    assert.ok((fs.statSync(path.join(mirrorDir, 'scripts/tool.sh')).mode & 0o111) !== 0);

    const li = runCliJson(['list', '--workspace', workspace], { library, env: exdevEnv });
    assert.equal(li.json.skills[0].links['.agents/skills'].status, 'linked');
    assert.equal(li.json.skills[0].links['.agents/skills'].hardlinked, false);

    // Editing library file makes copied mirror out of date -> enable re-syncs
    fs.writeFileSync(path.join(libDir, 'SKILL.md'), '---\nname: exdev-skill\n---\n# Copy v2\n', 'utf8');
    const li2 = runCliJson(['list', '--workspace', workspace], { library, env: exdevEnv });
    assert.equal(li2.json.skills[0].links['.agents/skills'].status, 'broken');
    assert.match(li2.json.skills[0].links['.agents/skills'].detail, /out of date/);

    const en2 = runCliJson(['enable', 'exdev-skill', '--workspace', workspace], { library, env: exdevEnv });
    assert.equal(en2.status, 0);
    assert.match(fs.readFileSync(path.join(mirrorDir, 'SKILL.md'), 'utf8'), /Copy v2/);

    // Editing the copied file inside the mirror triggers mirror modified by user conflict
    fs.writeFileSync(path.join(mirrorDir, 'SKILL.md'), '# user edited mirror\n', 'utf8');
    const dis = runCliJson(['disable', 'exdev-skill', '--workspace', workspace], { library, env: exdevEnv });
    assert.equal(dis.status, 2);
    assert.equal(dis.json.results[0].links['.agents/skills'].detail, 'mirror modified by user');
    assert.equal(fs.readFileSync(path.join(mirrorDir, 'SKILL.md'), 'utf8'), '# user edited mirror\n');
  });

  it('handles spaces in workspace path, nested subdirectories, relative internal symlinks, and git exclude', () => {
    const libDir = createLibrarySkill(
      library,
      'nested-skill',
      '---\nname: Nested Skill\ndescription: Has subdirs and symlink\n---\n# Nested\n',
      {
        'docs/guide.md': 'guide body\n',
        'sub/deep/helper.txt': 'deep helper\n',
      }
    );
    fs.symlinkSync('docs/guide.md', path.join(libDir, 'GUIDE.md'));
    fs.symlinkSync('../../docs/guide.md', path.join(libDir, 'sub/deep/link-to-guide.md'));

    const spacedRepo = path.join(root, 'repo with spaces', 'my project');
    fs.mkdirSync(spacedRepo, { recursive: true });
    runGit(spacedRepo, ['init']);

    const en = runCliJson(['enable', 'nested-skill', '--workspace', spacedRepo], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(en.json.results[0].links['.agents/skills'].hardlinked, true);

    const mirrorDir = path.join(spacedRepo, '.agents/skills/nested-skill');
    // Nested regular file is hard-linked
    assert.equal(
      fs.lstatSync(path.join(mirrorDir, 'sub/deep/helper.txt')).ino,
      fs.lstatSync(path.join(libDir, 'sub/deep/helper.txt')).ino
    );
    // Relative internal symlinks are reproduced identically
    assert.equal(fs.lstatSync(path.join(mirrorDir, 'GUIDE.md')).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(path.join(mirrorDir, 'GUIDE.md')), 'docs/guide.md');
    assert.equal(fs.readFileSync(path.join(mirrorDir, 'GUIDE.md'), 'utf8'), 'guide body\n');
    assert.equal(fs.readlinkSync(path.join(mirrorDir, 'sub/deep/link-to-guide.md')), '../../docs/guide.md');

    // git status is clean (exclude lists /.agents/skills/nested-skill)
    assert.equal(runGit(spacedRepo, ['status', '--porcelain']), '');

    // disable removes mirror cleanly without touching library
    const dis = runCliJson(['disable', 'nested-skill', '--workspace', spacedRepo], { library });
    assert.equal(dis.status, 0);
    assert.equal(fs.existsSync(mirrorDir), false);
    assert.equal(fs.readFileSync(path.join(libDir, 'docs/guide.md'), 'utf8'), 'guide body\n');
    assert.equal(fs.readFileSync(path.join(libDir, 'sub/deep/helper.txt'), 'utf8'), 'deep helper\n');
  });

  it('doctor --fix removes unrecorded unmodified mirror dirs but leaves unrecorded user-modified mirrors untouched', () => {
    createLibrarySkill(library, 'unrec-clean', '---\nname: unrec-clean\n---\n');
    createLibrarySkill(library, 'unrec-dirty', '---\nname: unrec-dirty\n---\n');

    runCliJson(['enable', 'unrec-clean', 'unrec-dirty', '--workspace', workspace], { library });
    // Modify unrec-dirty mirror
    const dirtyFile = path.join(workspace, '.agents/skills/unrec-dirty/custom.txt');
    fs.writeFileSync(dirtyFile, 'user work\n', 'utf8');

    // Clear record manually to make both unrecorded
    fs.writeFileSync(path.join(workspace, '.orca-skills.json'), JSON.stringify({ version: 1, enabled: [] }) + '\n');

    const fix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(fix.status, 2); // unrec-dirty mirror conflict remains
    assert.equal(fs.existsSync(path.join(workspace, '.agents/skills/unrec-clean')), false);
    assert.equal(fs.readFileSync(dirtyFile, 'utf8'), 'user work\n');
  });

  // Regression (v1.0.0 review A#1): an in-place edit of a library file also changes the
  // hard-linked mirror, so the marker hash goes stale. Once the library copy is replaced the mirror
  // must still be recognised as ours (the old bytes survive in .trash/), not as a user edit.
  it('still owns a hard-linked mirror after an in-place library edit followed by import --replace', () => {
    const libDir = createLibrarySkill(library, 'edit-skill', '---\nname: edit-skill\n---\n# v1\n');
    const en = runCliJson(['enable', 'edit-skill', '--workspace', workspace], { library });
    assert.equal(en.status, 0);
    if (en.json.results[0].links['.agents/skills'].hardlinked !== true) return; // copy fallback: not applicable

    fs.appendFileSync(path.join(libDir, 'SKILL.md'), 'edited in place\n');
    const src = path.join(root, 'src');
    fs.mkdirSync(src, { recursive: true });
    const v2 = createLibrarySkill(src, 'edit-skill', '---\nname: edit-skill\n---\n# v2\n');
    const imp = runCliJson(['import', v2, '--replace'], { library });
    assert.equal(imp.status, 0);

    const rs = runCliJson(['resync', 'edit-skill', '--workspace', workspace], { library });
    assert.equal(rs.status, 0);
    const mirrorMd = path.join(workspace, '.agents/skills/edit-skill/SKILL.md');
    assert.match(fs.readFileSync(mirrorMd, 'utf8'), /# v2/);

    const dis = runCliJson(['disable', 'edit-skill', '--workspace', workspace], { library });
    assert.equal(dis.status, 0);
    assert.equal(fs.existsSync(path.join(workspace, '.agents/skills/edit-skill')), false);
  });

  // Regression (v1.0.0 review A#4): running a skill's Python script from the mirror (or through
  // the .claude symlink into the library) creates __pycache__; that must not block disable.
  it('ignores __pycache__ / *.pyc created by running the skill', () => {
    const libDir = createLibrarySkill(library, 'py-skill', '---\nname: py-skill\n---\n# py\n', {
      'helper.py': 'x = 1\n',
    });
    assert.equal(runCliJson(['enable', 'py-skill', '--workspace', workspace], { library }).status, 0);
    const mirrorDir = path.join(workspace, '.agents/skills/py-skill');
    fs.mkdirSync(path.join(mirrorDir, '__pycache__'));
    fs.writeFileSync(path.join(mirrorDir, '__pycache__', 'helper.cpython-312.pyc'), 'bytecode');
    fs.mkdirSync(path.join(libDir, '__pycache__'));
    fs.writeFileSync(path.join(libDir, '__pycache__', 'helper.cpython-312.pyc'), 'bytecode');

    const li = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li.json.skills[0].links['.agents/skills'].status, 'linked');
    const dis = runCliJson(['disable', 'py-skill', '--workspace', workspace], { library });
    assert.equal(dis.status, 0);
    assert.equal(fs.existsSync(mirrorDir), false);
  });
});
