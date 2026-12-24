// 文件被其他程序占用（Windows）：要么整体不动，要么算完成；残留由之后的命令清掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempRoot, cleanupDir, createLibrarySkill, importOption, nodeOptions, runCliJson, runGit } from './helpers.mjs';
import { holdOpen } from './support/hold-open.mjs';

const LOCKS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'support/locked-files.mjs');
const MARKER = '.orca-skill-managed.json';
const DIRS = ['.claude/skills', '.agents/skills', '.codebuddy/skills'];
const ALL = ['claude', 'antigravity', 'codebuddy', 'codex'];

function setup(t) {
  // The spelling the CLI uses: a Windows temp folder can be given as a short name (RUNNER~1).
  const root = fs.realpathSync.native(makeTempRoot('orca-locked-'));
  t.after(() => cleanupDir(root));
  const library = path.join(root, 'lib');
  const home = path.join(root, 'home');
  const ws = path.join(root, 'ws');
  for (const dir of [home, ws]) fs.mkdirSync(dir);
  createLibrarySkill(library, 'a', '---\nname: a\n---\nv1\n', { 'ref/held.txt': 'one\n', 'z.txt': 'two\n' });
  // `locks` null: no program holds anything, but the CLI still runs as on Windows.
  const run = (locks, ...args) =>
    runCliJson([args[0], '--workspace', ws, ...args.slice(1)], {
      library,
      home,
      env: { LOCK_TEST: JSON.stringify(locks ?? {}), NODE_OPTIONS: nodeOptions(importOption(LOCKS)) },
    });
  return { root, library, home, ws, run, copy: (dir = '.agents/skills') => path.join(ws, dir, 'a') };
}

/** Every file below `dir` with its content. */
function tree(dir) {
  const out = {};
  for (const rel of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const abs = path.join(dir, rel);
    if (fs.statSync(abs).isFile()) out[rel.split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
  }
  return out;
}
const record = (ws) => JSON.parse(fs.readFileSync(path.join(ws, '.orca-skills.json'), 'utf8')).enabled.a;
const hidden = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('.') && n !== '.meta');
const present = (ws) => DIRS.filter((dir) => fs.existsSync(path.join(ws, dir, 'a')));

/** The error names the open file, wherever in the message it is. */
function assertNames(res, file) {
  assert.ok(res.json.errors.some((e) => e.message.includes(file)), `${file} not named in ${JSON.stringify(res.json.errors)}`);
}

for (const rel of ['SKILL.md', 'ref/held.txt', MARKER]) {
  test(`disable with ${rel} open: that copy stays complete and managed, the record says so, a retry finishes`, (t) => {
    const { ws, run, copy } = setup(t);
    assert.equal(run(null, 'enable', 'a').status, 0);
    const before = tree(copy());
    const file = path.join(copy(), ...rel.split('/'));

    const res = run({ held: [file] }, 'disable', 'a');
    assert.equal(res.status, 4);
    assert.equal(res.json.errors.length, 1);
    assert.equal(res.json.errors[0].code, 'FILE_IN_USE');
    assertNames(res, file);
    assert.deepEqual(tree(copy()), before);
    assert.deepEqual(present(ws), ['.agents/skills'], 'the folders nobody uses are cleared');
    assert.deepEqual(record(ws), ['antigravity', 'codex']);
    assert.deepEqual(res.json.results[0].agents, ['antigravity', 'codex']);
    assert.equal(run(null, 'list').json.skills[0].links['.agents/skills'].status, 'linked');
    assert.equal(run(null, 'doctor').json.healthy, true, 'record and disk agree');

    const again = run(null, 'disable', 'a');
    assert.equal(again.status, 0, JSON.stringify(again.json.errors));
    assert.deepEqual(present(ws), []);
    assert.equal(record(ws), undefined);
  });
}

test('enable for fewer agents with a file open keeps the agents whose folder is still there', (t) => {
  const { ws, run, copy } = setup(t);
  run(null, 'enable', 'a');
  const res = run({ held: [path.join(copy(), 'SKILL.md')] }, 'enable', 'a', '--agents', 'claude');
  assert.equal(res.json.errors[0].code, 'FILE_IN_USE');
  assert.deepEqual(record(ws), ['claude', 'antigravity', 'codex']);
  assert.equal(run(null, 'doctor').json.healthy, true);
  assert.equal(run(null, 'enable', 'a', '--agents', 'claude').status, 0);
  assert.deepEqual(record(ws), ['claude']);
  assert.deepEqual(present(ws), ['.claude/skills']);
});

test('a file that only stops the deletion after the rename does not fail disable; the rest is cleaned later', (t) => {
  const { ws, run, copy } = setup(t);
  runGit(ws, ['init', '-q']);
  run(null, 'enable', 'a');
  const res = run({ undeletable: ['held.txt'] }, 'disable', 'a');
  assert.equal(res.status, 0, JSON.stringify(res.json.errors));
  assert.equal(record(ws), undefined);
  assert.deepEqual(present(ws), []);
  const dir = path.dirname(copy());
  const [left, ...more] = hidden(dir);
  assert.match(left, /^\.a\.orca-skill-old-[0-9a-f]{12}$/);
  assert.deepEqual(more, []);
  assert.deepEqual(Object.keys(tree(path.join(dir, left))), [MARKER, 'ref/held.txt'], 'the marker is kept to the end');

  // Neither a skill, a conflict nor a file to commit.
  assert.equal(run(null, 'doctor').json.healthy, true);
  assert.deepEqual(run(null, 'discover').json.skills, []);
  assert.equal(run(null, 'list').json.skills[0].enabled, false);
  assert.equal(runGit(ws, ['status', '--porcelain', '-uall']), '');

  // Still open: any command works. Closed: any command that changes something cleans up.
  assert.equal(run({ undeletable: ['held.txt'] }, 'enable', 'a').status, 0);
  assert.equal(hidden(dir).length, 1);
  assert.equal(run(null, 'doctor', '--fix').json.healthy, true);
  assert.deepEqual(hidden(dir), []);
  assert.deepEqual(present(ws), DIRS);
});

test('the clean-up only takes folders with our name and our marker', (t) => {
  const { root, ws, library, home, run, copy } = setup(t);
  run(null, 'enable', 'a');
  const dir = path.dirname(copy());
  const tag = 'orca-skill-old-0123456789ab';
  const make = (name, from = copy()) => fs.cpSync(from, path.join(dir, name), { recursive: true });
  make(`.a.${tag}`); // ours
  make(`.b.${tag}`); // marker of another skill
  make('.a.backup'); // ours by marker, not by name
  make(`.a.${tag}ff`);
  fs.mkdirSync(path.join(dir, `.c.${tag}`));
  fs.writeFileSync(path.join(dir, `.c.${tag}`, 'mine.txt'), 'mine'); // no marker
  // A copy made from another library.
  const other = path.join(root, 'other-lib');
  createLibrarySkill(other, 'd', '---\nname: d\n---\n');
  const ws2 = path.join(root, 'ws2');
  fs.mkdirSync(ws2);
  runCliJson(['enable', 'd', '--workspace', ws2], { library: other, home });
  make(`.d.${tag}`, path.join(ws2, '.agents/skills/d'));

  assert.equal(run(null, 'tags', 'a', 'x').status, 0);
  assert.deepEqual(hidden(dir).sort(), ['.a.backup', `.a.${tag}ff`, `.b.${tag}`, `.c.${tag}`, `.d.${tag}`].sort());
  assert.ok(fs.existsSync(path.join(library, 'skills/a/SKILL.md')) && fs.existsSync(path.join(ws, '.agents/skills/a')));
});

test('leaving the global category with a file open: the copy stays managed and a retry finishes', (t) => {
  const { home, run } = setup(t);
  run(null, 'tags', 'a', 'g');
  assert.equal(run(null, 'global', 'set', 'g', 'on').status, 0);
  const copy = path.join(home, '.agents/skills/a');
  const before = tree(copy);
  const file = path.join(copy, 'SKILL.md');
  const res = run({ held: [file] }, 'global', 'set', 'g', 'off');
  assert.equal(res.json.errors[0].code, 'FILE_IN_USE');
  assertNames(res, file);
  assert.deepEqual(tree(copy), before);
  const again = run(null, 'global', 'set', 'g', 'off');
  assert.equal(again.status, 0, JSON.stringify(again.json.errors));
  assert.equal(fs.existsSync(copy), false);
});

test('making a skill global with a project copy open: that copy stays recorded until a retry', (t) => {
  const { ws, run, copy } = setup(t);
  run(null, 'enable', 'a');
  run(null, 'tags', 'a', 'g');
  const file = path.join(copy(), 'SKILL.md');
  const before = tree(copy());
  const res = run({ held: [file] }, 'global', 'set', 'g', 'on');
  assertNames(res, file);
  assert.deepEqual(tree(copy()), before);
  assert.deepEqual(record(ws), ['antigravity', 'codex']);
  assert.equal(run(null, 'global', 'sync').status, 0);
  assert.equal(record(ws), undefined);
  assert.deepEqual(present(ws), []);
});

test('remove with a file open keeps the skill, names the file, and a retry finishes', (t) => {
  const { library, ws, run, copy } = setup(t);
  run(null, 'enable', 'a');
  const libSkill = path.join(library, 'skills/a');
  const before = tree(copy());
  const held = path.join(copy(), 'ref/held.txt');
  const res = run({ held: [held] }, 'remove', 'a');
  assert.equal(res.json.errors[0].code, 'REMOVE_BLOCKED');
  assertNames(res, held);
  assert.equal(res.json.trashedTo, null);
  assert.deepEqual(tree(copy()), before);
  assert.deepEqual(record(ws), ['antigravity', 'codex']);

  // The same with the library's own file open.
  const libFile = path.join(libSkill, 'SKILL.md');
  const lib = tree(libSkill);
  const second = run({ held: [libFile] }, 'remove', 'a');
  assert.equal(second.json.errors[0].code, 'FILE_IN_USE');
  assertNames(second, libFile);
  assert.deepEqual(tree(libSkill), lib);
  assert.deepEqual(hidden(path.join(library, '.trash')), []);

  assert.equal(run(null, 'remove', 'a').status, 0);
  assert.equal(fs.existsSync(libSkill), false);
});

test('resync with a file open keeps the old copy whole; a leftover of the swap is cleaned later', (t) => {
  const { library, run, copy } = setup(t);
  run(null, 'enable', 'a');
  fs.writeFileSync(path.join(library, 'skills/a/SKILL.md'), '---\nname: a\n---\nversion two\n');
  const before = tree(copy());
  const file = path.join(copy(), 'z.txt');
  const res = run({ held: [file] }, 'resync', 'a');
  assert.equal(res.json.errors[0].code, 'FILE_IN_USE');
  assertNames(res, file);
  assert.deepEqual(tree(copy()), before);
  assert.deepEqual(hidden(path.dirname(copy())), [], 'no half-built copy either');

  assert.equal(run({ undeletable: ['z.txt'] }, 'resync', 'a').status, 0);
  assert.match(fs.readFileSync(path.join(copy(), 'SKILL.md'), 'utf8'), /version two/);
  assert.equal(hidden(path.dirname(copy())).length, 1);
  run(null, 'resync', 'a');
  assert.deepEqual(hidden(path.dirname(copy())), []);
});

for (const otherDrive of [false, true]) {
  test(`an edited copy with a file open stays complete, with nothing in the trash${otherDrive ? ' (trash on another drive)' : ''}`, (t) => {
    const { library, ws, run, copy } = setup(t);
    run(null, 'enable', 'a', '--agents', 'codex');
    fs.writeFileSync(path.join(copy(), 'SKILL.md'), 'my edit\n');
    const before = tree(copy());
    const file = path.join(copy(), 'ref/held.txt');
    const res = run({ held: [file], otherDrive }, 'disable', 'a', '--modified', 'trash');
    assert.equal(res.json.errors[0].code, 'FILE_IN_USE');
    assertNames(res, file);
    assert.deepEqual(tree(copy()), before);
    assert.deepEqual(record(ws), ['antigravity', 'codex']);
    assert.deepEqual(run(null, 'trash', 'list').json.items, []);
    assert.deepEqual(fs.readdirSync(path.join(library, '.trash')).filter((n) => n !== '.meta'), []);
    assert.deepEqual(fs.readdirSync(path.join(library, '.trash/.meta')), []);

    const again = run({ undeletable: ['z.txt'], otherDrive }, 'disable', 'a', '--modified', 'trash');
    assert.equal(again.status, 0, JSON.stringify(again.json.errors));
    const { items } = run(null, 'trash', 'list').json;
    assert.equal(items.length, 1);
    assert.equal(fs.readFileSync(path.join(library, '.trash', items[0].id, 'SKILL.md'), 'utf8'), 'my edit\n');
    assert.equal(fs.existsSync(copy()), false);
    run(null, 'resync');
    assert.deepEqual(hidden(path.dirname(copy())), []);
  });
}

test('emptying the trash with a file open: that entry stays restorable, a half-deleted one never shows up', (t) => {
  const { library, run } = setup(t);
  run(null, 'remove', 'a');
  const trash = path.join(library, '.trash');
  const [{ id }] = run(null, 'trash', 'list').json.items;
  const before = tree(path.join(trash, id));
  const file = path.join(trash, id, 'ref/held.txt');
  for (const args of [['empty'], ['delete', id]]) {
    const res = run({ held: [file] }, 'trash', ...args);
    assert.equal(res.json.errors[0].code, 'FILE_IN_USE');
    assertNames(res, file);
    assert.deepEqual(tree(path.join(trash, id)), before);
    assert.equal(run(null, 'trash', 'list').json.items.length, 1);
  }
  const res = run({ undeletable: ['held.txt'] }, 'trash', 'empty');
  assert.deepEqual([res.status, res.json.deletedIds], [0, [id]]);
  assert.deepEqual(run(null, 'trash', 'list').json.items, []);
  assert.equal(hidden(trash).length, 1);
  run(null, 'trash', 'empty');
  assert.deepEqual(hidden(trash), []);
});

test('a folder that an older version half removed is explained, never deleted', (t) => {
  const { ws, run, copy } = setup(t);
  run(null, 'enable', 'a');
  // What v1.2.1 left: the marker and some files gone, the rest untouched.
  fs.rmSync(path.join(copy(), MARKER));
  fs.rmSync(path.join(copy(), 'z.txt'));
  const before = tree(copy());
  const res = run(null, 'disable', 'a');
  assert.equal(res.json.errors[0].code, 'LINK_CONFLICT');
  assert.match(res.json.errors[0].message, /identical to the library version.*delete this folder yourself/);
  assert.equal(res.json.results[0].links['.agents/skills'].possibleLeftover, true);
  assert.deepEqual(tree(copy()), before);
  const doctor = run(null, 'enable', 'a') && run(null, 'doctor', '--fix');
  assert.equal(doctor.json.issues.find((i) => i.target === '.agents/skills').possibleLeftover, true);
  assert.deepEqual(tree(copy()), before);

  // One byte that the library does not have: an ordinary folder of the user.
  fs.writeFileSync(path.join(copy(), 'notes.txt'), 'mine');
  const link = run(null, 'list').json.skills[0].links['.agents/skills'];
  assert.deepEqual([link.detail, link.possibleLeftover], ['existing directory', undefined]);

  // Following the advice solves it.
  fs.rmSync(copy(), { recursive: true });
  assert.equal(run(null, 'enable', 'a').status, 0);
  assert.deepEqual(record(ws), ALL);
});

// os.type(), because emulate-windows.mjs changes process.platform but cannot lock files.
test('a file really held open on Windows', { skip: os.type() !== 'Windows_NT' && 'needs Windows file locking' }, async (t) => {
  const { library, home, ws, copy } = setup(t);
  const run = (...args) => runCliJson([args[0], '--workspace', ws, ...args.slice(1)], { library, home });
  assert.equal(run('enable', 'a').status, 0);
  const before = tree(copy());
  const file = path.join(copy(), 'SKILL.md');
  const release = await holdOpen(file);
  let res;
  try {
    res = run('disable', 'a');
  } finally {
    await release();
  }
  assert.equal(res.json.errors[0]?.code, 'FILE_IN_USE', JSON.stringify(res.json));
  assertNames(res, file);
  assert.deepEqual(tree(copy()), before);
  assert.deepEqual(record(ws), ['antigravity', 'codex']);
  const again = run('disable', 'a');
  assert.equal(again.status, 0, JSON.stringify(again.json.errors));
  assert.deepEqual(present(ws), []);
});
