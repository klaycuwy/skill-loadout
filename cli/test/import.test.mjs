import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  createSkillDir,
  runCliJson,
  IS_WINDOWS,
  NO_SYMLINKS,
  linkDir,
} from './helpers.mjs';

describe('orca-skill import command', () => {
  let root;
  let library;
  let srcRoot;

  beforeEach(() => {
    root = makeTempRoot('orca-import-');
    library = path.join(root, 'library');
    srcRoot = path.join(root, 'sources');
    fs.mkdirSync(srcRoot, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('imports a valid skill folder, supports --name, refuses duplicate without --replace, and moves old copy to .trash with --replace', () => {
    const src1 = createSkillDir(
      srcRoot,
      'my-skill',
      '---\nname: my-skill\ndescription: v1\n---\n# v1\n',
      { 'scripts/run.sh': '#!/bin/sh\necho hi\n' }
    );
    fs.chmodSync(path.join(src1, 'scripts/run.sh'), 0o755);

    const imp1 = runCliJson(['import', src1], { library });
    assert.equal(imp1.status, 0);
    assert.equal(imp1.json.ok, true);
    assert.equal(imp1.json.name, 'my-skill');
    assert.equal(imp1.json.replaced, false);
    assert.equal(imp1.json.trashedPath, null);
    assert.equal(imp1.json.fileCount, 2);

    const destSkillMd = path.join(library, 'skills', 'my-skill', 'SKILL.md');
    assert.match(fs.readFileSync(destSkillMd, 'utf8'), /description: v1/);
    const scriptMode = fs.statSync(path.join(library, 'skills', 'my-skill', 'scripts/run.sh')).mode & 0o111;
    if (!IS_WINDOWS) assert.ok(scriptMode !== 0, 'executable permission should be preserved');

    // Refuses existing name without --replace
    const src2 = createSkillDir(
      srcRoot,
      'my-skill-v2',
      '---\nname: my-skill\ndescription: v2\n---\n# v2\n'
    );
    const refuse = runCliJson(['import', src2, '--name', 'my-skill'], { library });
    assert.equal(refuse.status, 4);
    assert.equal(refuse.json.ok, false);
    assert.equal(refuse.json.errors[0].code, 'SKILL_ALREADY_EXISTS');
    assert.match(fs.readFileSync(destSkillMd, 'utf8'), /description: v1/);

    // --replace moves old copy to <lib>/.trash/<name>-<timestamp> and installs new copy
    const rep = runCliJson(['import', src2, '--name', 'my-skill', '--replace'], { library });
    assert.equal(rep.status, 0);
    assert.equal(rep.json.ok, true);
    assert.equal(rep.json.replaced, true);
    assert.ok(rep.json.trashedPath);
    assert.ok(rep.json.trashedPath.startsWith(path.join(fs.realpathSync(library), '.trash', 'my-skill-')));
    assert.match(fs.readFileSync(path.join(rep.json.trashedPath, 'SKILL.md'), 'utf8'), /description: v1/);
    assert.match(fs.readFileSync(destSkillMd, 'utf8'), /description: v2/);
  });

  it('leaves out .git (folder or file, at any depth) and does not count it', () => {
    const src = createSkillDir(srcRoot, 'cloned', '---\nname: cloned\n---\n', {
      '.git/objects/pack/big': 'x'.repeat(5000),
      '.gitignore': 'node_modules\n',
      'vendor/sub/.git': 'gitdir: ../../.git/modules/sub\n',
      'vendor/sub/a.txt': 'a\n',
    });
    fs.mkdirSync(path.join(src, '.git/refs/tags'), { recursive: true });
    const imp = runCliJson(['import', src], { library });
    assert.equal(imp.status, 0, JSON.stringify(imp.json.errors));
    assert.equal(imp.json.fileCount, 3);
    assert.ok(imp.json.totalBytes < 100);
    const lib = path.join(library, 'skills/cloned');
    assert.equal(fs.existsSync(path.join(lib, '.git')), false);
    assert.equal(fs.existsSync(path.join(lib, 'vendor/sub/.git')), false);
    assert.ok(fs.existsSync(path.join(lib, '.gitignore')));

    // A library filled by an older version still has it: mirrors and counts ignore it, and a mirror
    // that already contains a copy of it is ours to rebuild, not "edited by the user".
    const ws = path.join(root, 'ws');
    fs.mkdirSync(ws);
    fs.cpSync(path.join(src, '.git'), path.join(lib, '.git'), { recursive: true });
    assert.equal(runCliJson(['enable', 'cloned', '--workspace', ws], { library }).status, 0);
    const mirror = path.join(ws, '.agents/skills/cloned');
    assert.equal(fs.existsSync(path.join(mirror, '.git')), false);
    assert.equal(runCliJson(['list', '--workspace', ws], { library }).json.skills[0].fileCount, 3);

    fs.cpSync(path.join(src, '.git'), path.join(mirror, '.git'), { recursive: true });
    const markerPath = path.join(mirror, '.orca-skill-managed.json');
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    const big = path.join(mirror, '.git/objects/pack/big');
    marker.files['.git/objects/pack/big'] = {
      size: 5000,
      mtimeMs: fs.statSync(big).mtimeMs,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(big)).digest('hex'),
      hardlink: false,
    };
    fs.writeFileSync(markerPath, JSON.stringify(marker));
    assert.deepEqual(runCliJson(['list', '--workspace', ws], { library }).json.staleMirrors, ['cloned']);
    assert.equal(runCliJson(['resync', '--stale', '--workspace', ws], { library }).status, 0);
    assert.equal(fs.existsSync(path.join(mirror, '.git')), false);

    // A repository the user started inside the mirror is their work.
    fs.mkdirSync(path.join(mirror, '.git'));
    fs.writeFileSync(path.join(mirror, '.git/HEAD'), 'ref: x\n');
    const link = runCliJson(['list', '--workspace', ws], { library }).json.skills[0].links['.agents/skills'];
    assert.equal(link.userModified, true);
  });

  it('rejects missing source, missing SKILL.md, and invalid skill names', () => {
    const nf = runCliJson(['import', path.join(srcRoot, 'missing')], { library });
    assert.equal(nf.status, 3);
    assert.equal(nf.json.errors[0].code, 'SOURCE_NOT_FOUND');

    const noMd = createSkillDir(srcRoot, 'empty-skill', null, { 'README.md': 'no skill md\n' });
    const resNoMd = runCliJson(['import', noMd], { library });
    assert.equal(resNoMd.status, 4);
    assert.equal(resNoMd.json.errors[0].code, 'MISSING_SKILL_MD');

    const validSrc = createSkillDir(srcRoot, 'good', '# Skill\n');
    const badName = runCliJson(['import', validSrc, '--name', '../evil'], { library });
    assert.equal(badName.status, 1);
    assert.equal(badName.json.errors[0].code, 'INVALID_NAME');
  });

  it('refuses folder links that escape the source folder, live and dangling', () => {
    const outside = path.join(root, 'secrets');
    fs.mkdirSync(outside);
    for (const [name, target] of [['live-dir', outside], ['dangling-dir', path.join(root, 'does-not-exist')]]) {
      const src = createSkillDir(srcRoot, name, '# Skill\n');
      linkDir(target, path.join(src, 'leak'));
      const res = runCliJson(['import', src], { library });
      assert.equal(res.status, 4, name);
      assert.equal(res.json.errors[0].code, 'SYMLINK_ESCAPE', name);
      assert.equal(fs.existsSync(path.join(library, 'skills', name)), false);
    }
  });

  it('refuses symlinks that escape the source folder (live and dangling), while preserving internal symlinks', { skip: NO_SYMLINKS }, () => {
    const outsideFile = path.join(root, 'secret.txt');
    fs.writeFileSync(outsideFile, 'top secret\n', 'utf8');

    // Live symlink escaping source
    const liveEscape = createSkillDir(srcRoot, 'live-escape', '# Skill\n');
    fs.symlinkSync(outsideFile, path.join(liveEscape, 'leak.txt'));
    const r1 = runCliJson(['import', liveEscape], { library });
    assert.equal(r1.status, 4);
    assert.equal(r1.json.errors[0].code, 'SYMLINK_ESCAPE');
    assert.equal(fs.existsSync(path.join(library, 'skills', 'live-escape')), false);

    // Dangling symlink escaping source
    const danglingEscape = createSkillDir(srcRoot, 'dangling-escape', '# Skill\n');
    fs.symlinkSync(path.join(root, 'does-not-exist-outside'), path.join(danglingEscape, 'bad-link'));
    const r2 = runCliJson(['import', danglingEscape], { library });
    assert.equal(r2.status, 4);
    assert.equal(r2.json.errors[0].code, 'SYMLINK_ESCAPE');

    // Internal symlink stays inside source -> allowed and preserved as relative symlink
    const internalSrc = createSkillDir(srcRoot, 'internal-link', '# Skill\n', { 'docs/guide.md': 'hello\n' });
    fs.symlinkSync('docs/guide.md', path.join(internalSrc, 'GUIDE.md'));
    const r3 = runCliJson(['import', internalSrc], { library });
    assert.equal(r3.status, 0);
    const copiedLink = path.join(library, 'skills', 'internal-link', 'GUIDE.md');
    assert.equal(fs.lstatSync(copiedLink).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(copiedLink, 'utf8'), 'hello\n');
  });

  // Regression (v1.0.0 review A#10): replace changes the library folder inode; mirrors in
  // workspaces where the skill is enabled must be rebuilt instead of staying on the old copy.
  it('import --replace resyncs mirrors of workspaces where the skill is enabled', () => {
    const ws = path.join(root, 'ws');
    const home = path.join(root, 'home');
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(home, { recursive: true });

    createLibrarySkill(library, 'sync-skill', '---\nname: sync-skill\n---\n# v1\n');
    const en = runCliJson(['enable', 'sync-skill', '--workspace', ws], { library, home });
    assert.equal(en.status, 0);
    const mirrorMd = path.join(ws, '.agents', 'skills', 'sync-skill', 'SKILL.md');
    assert.match(fs.readFileSync(mirrorMd, 'utf8'), /# v1/);

    const v2 = createSkillDir(srcRoot, 'sync-skill', '---\nname: sync-skill\n---\n# v2\n');
    const rep = runCliJson(['import', v2, '--replace'], { library, home, cwd: ws });
    assert.equal(rep.status, 0);
    assert.equal(rep.json.ok, true);
    assert.equal(rep.json.replaced, true);
    assert.match(fs.readFileSync(mirrorMd, 'utf8'), /# v2/);
    assert.match(fs.readFileSync(path.join(ws, '.claude', 'skills', 'sync-skill', 'SKILL.md'), 'utf8'), /# v2/);
  });

  it('refuses imports exceeding 2000 files or 50 MiB', () => {
    // > 2000 files
    const manyFiles = createSkillDir(srcRoot, 'too-many', '# Skill\n');
    const sub = path.join(manyFiles, 'bulk');
    fs.mkdirSync(sub, { recursive: true });
    for (let i = 0; i < 2001; i++) {
      fs.writeFileSync(path.join(sub, `f${i}.txt`), 'x');
    }
    const rMany = runCliJson(['import', manyFiles], { library });
    assert.equal(rMany.status, 4);
    assert.equal(rMany.json.errors[0].code, 'IMPORT_TOO_MANY_FILES');
    assert.equal(fs.existsSync(path.join(library, 'skills', 'too-many')), false);

    // > 50 MiB (using sparse file via truncateSync so the test is instant)
    const hugeDir = createSkillDir(srcRoot, 'too-large', '# Skill\n');
    const bigFile = path.join(hugeDir, 'blob.bin');
    fs.writeFileSync(bigFile, '');
    fs.truncateSync(bigFile, 50 * 1024 * 1024 + 1024);
    const rLarge = runCliJson(['import', hugeDir], { library });
    assert.equal(rLarge.status, 4);
    assert.equal(rLarge.json.errors[0].code, 'IMPORT_TOO_LARGE');
    assert.equal(fs.existsSync(path.join(library, 'skills', 'too-large')), false);
  });
});
