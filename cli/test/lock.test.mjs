// 第 3 条：多进程并发的读改写不能丢更新。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { makeTempRoot, cleanupDir, createLibrarySkill, fakeProgram, fakeProgramsEnv, homeEnv, runCliJson, runGit, CLI_PATH } from './helpers.mjs';
import { buildRemoteMergeScript } from '../../scripts/sync-to-server.mjs';

const N = 8;
const names = Array.from({ length: N }, (_, i) => `s${i}`);
function setup(t) {
  const root = makeTempRoot('orca-lock-');
  t.after(() => cleanupDir(root));
  const library = path.join(root, 'lib');
  const home = path.join(root, 'home');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(ws);
  for (const n of names) createLibrarySkill(library, n, `---\nname: ${n}\n---\n`);
  const env = { ...process.env, ORCA_SKILL_HOME: home, ORCA_SKILL_LIBRARY: library };
  const run = (args, extra = {}) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI_PATH, ...args, '--json'], { env: { ...env, ...extra } });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', (status) => resolve({ status, json: JSON.parse(out) }));
    });
  return { root, library, home, ws, env, run, lock: path.join(library, '.orca-skill.lock') };
}
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
const lockBody = (over = {}) =>
  JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'other', at: Date.now(), ...over });

test('8 parallel enables of different skills are all recorded, and so is git exclude', async (t) => {
  const { ws, run } = setup(t);
  runGit(ws, ['init', '-q']);
  const res = await Promise.all(names.map((n) => run(['enable', n, '--workspace', ws])));
  for (const r of res) assert.equal(r.status, 0, JSON.stringify(r.json.errors));
  assert.deepEqual(Object.keys(readJson(path.join(ws, '.orca-skills.json')).enabled).sort(), names);
  const exclude = fs.readFileSync(path.join(ws, '.git/info/exclude'), 'utf8');
  for (const n of names) assert.ok(exclude.includes(`/.agents/skills/${n}`), n);
});

test('8 parallel tags all reach meta.json', async (t) => {
  const { library, run, lock } = setup(t);
  await Promise.all(names.map((n) => run(['tags', n, `t-${n}`])));
  const meta = readJson(path.join(library, 'meta.json'));
  assert.deepEqual(names.map((n) => meta.skills[n]?.tags?.[0]), names.map((n) => `t-${n}`));
  assert.equal(fs.existsSync(lock), false, 'the lock is released');
});

test('8 workspaces registering at once all reach workspaces.json', async (t) => {
  const { root, library, run } = setup(t);
  const dirs = names.map((n) => path.join(root, `ws-${n}`));
  for (const d of dirs) fs.mkdirSync(d);
  await Promise.all(dirs.map((d) => run(['enable', 's0', '--workspace', d])));
  assert.equal(readJson(path.join(library, 'workspaces.json')).workspaces.length, N);
});

test('a lock left by a crashed process is taken over by many waiters without losing updates', async (t) => {
  const { library, run, lock } = setup(t);
  fs.writeFileSync(lock, lockBody({ pid: deadPid() }));
  const res = await Promise.all(names.map((n) => run(['tags', n, 'x'])));
  for (const r of res) assert.equal(r.status, 0, JSON.stringify(r.json.errors));
  const meta = readJson(path.join(library, 'meta.json'));
  for (const n of names) assert.deepEqual(meta.skills[n].tags, ['x']);
});

test('a half-written or very old lock does not block forever', (t) => {
  const { library, home, lock } = setup(t);
  const opts = { library, home, env: { ORCA_SKILL_LOCK_TIMEOUT_MS: '1500' } };
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.equal(runCliJson(['tags', 's0', 'x'], opts).status, 0);
  fs.writeFileSync(lock, lockBody({ host: 'elsewhere', at: Date.now() - 3600_000 }));
  assert.equal(runCliJson(['tags', 's0', 'y'], opts).status, 0);
});

test('a live lock makes changes fail with LOCK_TIMEOUT and change nothing, while list still answers', (t) => {
  const { library, home, ws, lock } = setup(t);
  const opts = { library, home, env: { ORCA_SKILL_LOCK_TIMEOUT_MS: '300' } };
  fs.writeFileSync(path.join(ws, '.orca-skills.json'), '{"version":2,"enabled":{}}\n');
  const body = lockBody();
  fs.writeFileSync(lock, body);
  const res = runCliJson(['enable', 's0', '--workspace', ws], opts);
  assert.equal(res.status, 4);
  assert.equal(res.json.errors[0].code, 'LOCK_TIMEOUT');
  assert.deepEqual(readJson(path.join(ws, '.orca-skills.json')).enabled, {});
  assert.equal(fs.readFileSync(lock, 'utf8'), body, "another process's lock is never removed");
  const startedAt = Date.now();
  // Default (long) timeout: list must not wait for it.
  assert.equal(runCliJson(['list', '--workspace', ws], { library, home }).status, 0);
  assert.ok(Date.now() - startedAt < 3000);
});

test('downloading a repository does not hold the lock', async (t) => {
  const { root, run, lock } = setup(t);
  // A fake git that reports whether the lock exists while it "downloads".
  const bin = path.join(root, 'bin');
  const seen = path.join(root, 'seen');
  fakeProgram(bin, 'git', `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(seen)}, fs.existsSync(${JSON.stringify(lock)}) ? 'held\\n' : 'free\\n');
    process.exit(1);`);
  await run(['install', 'https://github.com/o/r'], fakeProgramsEnv(bin));
  assert.match(fs.readFileSync(seen, 'utf8'), /^(free\n)+$/);

  // The stand-in does notice a lock, so "free" above means something.
  fs.rmSync(seen);
  fs.writeFileSync(lock, lockBody());
  await run(['install', 'https://github.com/o/r'], fakeProgramsEnv(bin));
  assert.match(fs.readFileSync(seen, 'utf8'), /^(held\n)+$/);
});

// The two sync scripts read meta.json first and write it last, so they need the same lock.
for (const script of ['sync-from-server', 'sync-to-server']) {
  test(`${script} waits for the lock and keeps what was changed meanwhile`, async (t) => {
    const { root, library, home, env, lock } = setup(t);
    const src = path.join(root, 'extracted');
    createLibrarySkill(src, 'pushed', '---\nname: pushed\n---\n', { '.git/HEAD': 'x' });
    fs.writeFileSync(path.join(src, 'meta.json'), JSON.stringify({ version: 1, skills: { pushed: { tags: ['new'] } } }));
    let args;
    if (script === 'sync-from-server') {
      const mod = new URL('../../scripts/sync-from-server.mjs', import.meta.url).href;
      const call = { extractedDir: src, localLibrary: library, prune: true };
      args = ['--input-type=module', '-e', `import { applySyncedLibrary } from ${JSON.stringify(mod)}; applySyncedLibrary(${JSON.stringify(call)});`];
    } else {
      const archive = path.join(root, 'a.tar.gz');
      assert.equal(spawnSync('tar', ['-C', src, '-czf', archive, 'skills', 'meta.json']).status, 0);
      args = ['-e', buildRemoteMergeScript(), archive, library, JSON.stringify({ prune: true })];
      // --prune runs the installed CLI, which has to work under the script's lock.
      fs.mkdirSync(path.join(library, 'bin'));
      fs.copyFileSync(CLI_PATH, path.join(library, 'bin/orca-skill'));
    }
    fs.writeFileSync(lock, lockBody());
    const child = spawn(process.execPath, args, { env: { ...env, ...homeEnv(home) } });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    const done = new Promise((resolve) => child.on('close', resolve));
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(fs.existsSync(path.join(library, 'skills/pushed')), false, 'nothing happens while locked');
    fs.writeFileSync(path.join(library, 'meta.json'), JSON.stringify({ version: 1, globalCategories: ['kept'], skills: {} }));
    fs.unlinkSync(lock);
    assert.equal(await done, 0, stderr);
    const meta = readJson(path.join(library, 'meta.json'));
    assert.deepEqual(meta.globalCategories, ['kept']);
    assert.deepEqual(meta.skills.pushed.tags, ['new']);
    assert.deepEqual(fs.readdirSync(path.join(library, 'skills')), ['pushed'], 'the others were pruned under the same lock');
    assert.equal(fs.existsSync(path.join(library, 'skills/pushed/.git')), false);
    assert.equal(fs.existsSync(lock), false);
  });
}
