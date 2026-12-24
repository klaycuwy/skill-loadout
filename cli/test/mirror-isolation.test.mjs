// 第 1 条：镜像必须是独立副本。硬链接镜像原地写会串改库和别的 workspace。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { makeTempRoot, cleanupDir, createLibrarySkill, createSkillDir, fileId, importOption, nodeOptions, runCliJson } from './helpers.mjs';

function setup(t, names = ['ws1', 'ws2']) {
  const root = makeTempRoot('orca-iso-');
  t.after(() => cleanupDir(root));
  const library = path.join(root, 'lib');
  const home = path.join(root, 'home');
  fs.mkdirSync(library);
  fs.mkdirSync(home);
  const ws = names.map((n) => {
    const p = path.join(root, n);
    fs.mkdirSync(p);
    return p;
  });
  const cli = (args, cwdWs = ws[0], env = {}) =>
    runCliJson([...args.slice(0, 1), '--workspace', cwdWs, ...args.slice(1)], { library, home, env });
  return { root, library, home, ws, cli };
}
const V1 = '---\nname: a\n---\nv1\n';
const mirrorOf = (ws, name = 'a') => path.join(ws, '.agents/skills', name);
const mdOf = (ws, name = 'a') => path.join(mirrorOf(ws, name), 'SKILL.md');

/** Rebuild a mirror the way v1.2.1 did: hard links to the library plus a hardlink marker. */
function makeLegacyHardlinkMirror(library, ws, name = 'a') {
  const lib = path.join(library, 'skills', name);
  const mirror = mirrorOf(ws, name);
  const markerPath = path.join(mirror, '.orca-skill-managed.json');
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  for (const rel of Object.keys(marker.files)) {
    const src = path.join(lib, rel);
    const dst = path.join(mirror, rel);
    fs.unlinkSync(dst);
    fs.linkSync(src, dst);
    const st = fs.statSync(src);
    marker.files[rel] = {
      size: st.size,
      mtimeMs: st.mtimeMs,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex'),
      hardlink: true,
    };
  }
  fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n');
}
function replaceByRename(file, content) {
  fs.writeFileSync(`${file}.new`, content);
  fs.renameSync(`${file}.new`, file);
}

test('appending to one mirror in place changes neither the library nor another workspace', (t) => {
  const { library, ws: [ws1, ws2], cli } = setup(t);
  const lib = createLibrarySkill(library, 'a', V1);
  for (const ws of [ws1, ws2]) assert.equal(cli(['enable', 'a'], ws).status, 0);

  fs.appendFileSync(mdOf(ws1), 'local line\n');
  assert.equal(fs.readFileSync(path.join(lib, 'SKILL.md'), 'utf8'), V1);
  assert.equal(fs.readFileSync(mdOf(ws2), 'utf8'), V1);

  // The in-place edit is recognised as the user's, and no automatic path overwrites it.
  const link = cli(['list'], ws1).json.skills[0].links['.agents/skills'];
  assert.equal(link.status, 'conflict');
  assert.equal(link.userModified, true);
  replaceByRename(path.join(lib, 'SKILL.md'), '---\nname: a\n---\nv2\n');
  cli(['resync', '--stale'], ws1);
  cli(['doctor', '--fix'], ws1);
  cli(['enable', 'a'], ws1);
  assert.equal(fs.readFileSync(mdOf(ws1), 'utf8'), V1 + 'local line\n');
  // The untouched workspace still follows the library.
  assert.match(fs.readFileSync(mdOf(ws2), 'utf8'), /v2/);
});

test('an in-place library edit is reported as stale and resync --stale copies it to every mirror', (t) => {
  const { library, ws: [ws1, ws2], cli } = setup(t);
  const lib = createLibrarySkill(library, 'a', V1);
  for (const ws of [ws1, ws2]) assert.equal(cli(['enable', 'a'], ws).status, 0);
  // Same length as v1, so only mtime/hash can tell.
  fs.writeFileSync(path.join(lib, 'SKILL.md'), '---\nname: a\n---\nv9\n');
  assert.deepEqual(cli(['list'], ws1).json.staleMirrors, ['a']);
  assert.equal(cli(['resync', '--stale'], ws1).status, 0);
  for (const ws of [ws1, ws2]) assert.match(fs.readFileSync(mdOf(ws), 'utf8'), /v9/);
  assert.deepEqual(cli(['list'], ws1).json.staleMirrors, []);
});

test('hard-linked mirrors from older versions are turned into copies', (t) => {
  const { library, ws: [ws1, ws2], cli } = setup(t);
  const libMd = path.join(createLibrarySkill(library, 'a', V1, { 'run.sh': 'echo\n' }), 'SKILL.md');
  for (const ws of [ws1, ws2]) {
    assert.equal(cli(['enable', 'a'], ws).status, 0);
    makeLegacyHardlinkMirror(library, ws);
    assert.equal(fileId(mdOf(ws)), fileId(libMd));
  }
  // An old in-place edit already reached the library through the shared inode: it must survive.
  fs.appendFileSync(mdOf(ws1), 'old edit\n');
  // The panel resyncs whatever `list` reports as stale, so listing it is what starts the migration.
  assert.deepEqual(cli(['list'], ws1).json.staleMirrors, ['a']);
  assert.equal(cli(['resync', '--stale'], ws1).status, 0);
  for (const ws of [ws1, ws2]) {
    assert.notEqual(fileId(mdOf(ws)), fileId(libMd));
    assert.equal(fs.readFileSync(mdOf(ws), 'utf8'), V1 + 'old edit\n');
  }
  assert.equal(fs.readFileSync(libMd, 'utf8'), V1 + 'old edit\n');
  assert.deepEqual(cli(['list'], ws1).json.staleMirrors, []);
});

// NTFS file ids do not fit in a Number: two different files can report the same `ino`, and the
// edited mirror then passed for the library's own file. "exact" ids are what BigInt stats return on
// a real disk; "same" makes even those equal, so only the comparison of the contents is left.
const IDS = path.join(import.meta.dirname, 'support/emulate-ntfs-ids.mjs');
const emulatedIds = {
  'ids of this disk': {},
  'large NTFS ids': { NODE_OPTIONS: nodeOptions(importOption(IDS)) },
  'one id for all files': { NODE_OPTIONS: nodeOptions(importOption(IDS)), EMULATED_IDS: 'same' },
};

test('the emulated ids are really the ones a Number cannot tell apart', (t) => {
  const { root } = setup(t);
  const files = ['x', 'y'].map((n) => path.join(root, n));
  for (const f of files) fs.writeFileSync(f, f);
  const ids = (env) => {
    const code = `import fs from 'node:fs';
      const [a, b] = ${JSON.stringify(files)}.map((f) => [fs.lstatSync(f).ino, fs.lstatSync(f, { bigint: true }).ino]);
      console.log(JSON.stringify([a[0] > 2 ** 53, a[0] === b[0], a[1] === b[1]]));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, encoding: 'utf8' });
    return JSON.parse(res.stdout);
  };
  assert.deepEqual(ids(emulatedIds['large NTFS ids']), [true, true, false]);
  assert.deepEqual(ids(emulatedIds['one id for all files']), [true, true, true]);
});

for (const [kind, env] of Object.entries(emulatedIds)) {
  test(`migration never drops bytes that only live in old mirrors (${kind})`, (t) => {
    const { library, ws: [ws1, ws2], cli } = setup(t);
    const libMd = path.join(createLibrarySkill(library, 'a', V1), 'SKILL.md');
    for (const ws of [ws1, ws2]) {
      assert.equal(cli(['enable', 'a'], ws).status, 0);
      makeLegacyHardlinkMirror(library, ws);
    }
    // The library file is replaced, then the user appends to ws1: ws1 and ws2 share the edit
    // (nlink 2) and the library does not have it.
    replaceByRename(libMd, '---\nname: a\n---\nv2\n');
    fs.appendFileSync(mdOf(ws1), 'precious\n');
    cli(['resync', '--stale'], ws1, env);
    cli(['doctor', '--fix'], ws1, env);
    cli(['enable', 'a'], ws1, env);
    for (const ws of [ws1, ws2]) assert.equal(fs.readFileSync(mdOf(ws), 'utf8'), V1 + 'precious\n');
    const link = cli(['list'], ws1, env).json.skills[0].links['.agents/skills'];
    assert.equal(link.userModified, true, 'and it is reported, so the user can decide');
  });

  test(`an edit is not mistaken for a trashed or same-sized library file (${kind})`, (t) => {
    const { root, library, ws: [ws1, ws2], cli } = setup(t);
    const libMd = path.join(createLibrarySkill(library, 'a', V1), 'SKILL.md');
    for (const ws of [ws1, ws2]) {
      assert.equal(cli(['enable', 'a'], ws).status, 0);
      makeLegacyHardlinkMirror(library, ws);
    }
    // The library file is replaced first, so the copy that goes to .trash is not the mirrors' file.
    replaceByRename(libMd, V1.replace('v1', 'v2'));
    const v3 = createSkillDir(path.join(root, 'src'), 'a', V1.replace('v1', 'v3'));
    const mine = V1.replace('v1', 'my'); // same length everywhere
    fs.writeFileSync(mdOf(ws1), mine);
    assert.equal(cli(['import', v3, '--replace'], ws1, env).json.replaced, true);
    cli(['resync', '--stale'], ws1, env);
    for (const ws of [ws1, ws2]) assert.equal(fs.readFileSync(mdOf(ws), 'utf8'), mine);
  });

  test(`untouched old mirrors are still migrated without asking (${kind})`, (t) => {
    const { library, ws: [ws1, ws2], cli } = setup(t);
    const libMd = path.join(createLibrarySkill(library, 'a', V1), 'SKILL.md');
    for (const ws of [ws1, ws2]) {
      assert.equal(cli(['enable', 'a'], ws).status, 0);
      makeLegacyHardlinkMirror(library, ws);
    }
    assert.deepEqual(cli(['list'], ws1, env).json.staleMirrors, ['a']);
    assert.equal(cli(['resync', '--stale'], ws1, env).status, 0);
    for (const ws of [ws1, ws2]) assert.notEqual(fileId(mdOf(ws)), fileId(libMd));
    assert.deepEqual(cli(['list'], ws1, env).json.staleMirrors, []);
  });
}

test('an old hard-linked mirror whose bytes are kept in .trash is still ours', (t) => {
  const { root, library, ws: [ws1], cli } = setup(t);
  const libMd = path.join(createLibrarySkill(library, 'a', V1), 'SKILL.md');
  assert.equal(cli(['enable', 'a'], ws1).status, 0);
  makeLegacyHardlinkMirror(library, ws1);
  fs.appendFileSync(libMd, 'edited in place\n');
  const v2 = createSkillDir(path.join(root, 'src'), 'a', '---\nname: a\n---\nv2\n');
  assert.equal(cli(['import', v2, '--replace'], ws1).status, 0);
  assert.match(fs.readFileSync(mdOf(ws1), 'utf8'), /v2/);
});
