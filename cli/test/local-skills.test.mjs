import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertManagedEntry, linkDir, nodeOptions, requireOption } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../orca-skill.mjs', import.meta.url));

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'local-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const workspace = path.join(home, 'project');
  const library = path.join(home, 'library');
  fs.mkdirSync(workspace);
  const env = { ...process.env, HOME: home, ORCA_SKILL_HOME: home, ORCA_SKILL_LIBRARY: library };
  const run = (...args) => {
    const res = spawnSync(process.execPath, [cli, '--workspace', workspace, '--json', ...args], { env, encoding: 'utf8' });
    assert.ok(res.stdout, res.stderr);
    return JSON.parse(res.stdout);
  };
  function seed(dir, body = 'original') {
    const root = path.join(home, dir);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'SKILL.md'), '---\ndescription: Example\n---\n' + body);
    return root;
  }
  const discover = () => run('discover').skills;
  const change = (command, row, more = {}) =>
    run(command, '--', JSON.stringify({ name: row.name, revision: row.revision, ...more }));
  return { run, seed, discover, change, home, workspace, library, env };
}

test('discover skips links, managed mirrors and hidden folders, merges scopes and compares scripts', (t) => {
  const { seed, run, discover } = fixture(t);
  seed('library/skills/managed');
  assert.ok(run('enable', '--agents', 'claude,codex', '--', 'managed').ok);
  seed('.codex/skills/.system');
  seed('.agents/skills/pdf');
  seed('.codex/skills/pdf');
  const project = seed('project/.claude/skills/pdf');
  assert.equal(discover()[0].differs, false);
  fs.writeFileSync(path.join(project, 'script'), 'new');
  const rows = discover();
  assert.deepEqual(rows.map((r) => r.name), ['pdf']);
  assert.equal(rows[0].sources.length, 3);
  assert.equal(rows[0].description, 'Example');
  assert.equal(rows[0].differs, true);
});

test('ignore and undo persist by source and content, including non-Markdown changes', (t) => {
  const { seed, discover, change } = fixture(t);
  const dir = seed('.claude/skills/demo');
  assert.ok(change('ignore-local', discover()[0]).ok);
  assert.ok(discover()[0].ignored);
  assert.ok(change('ignore-local', discover()[0], { undo: true }).ok);
  assert.equal(discover()[0].ignored, false);
  change('ignore-local', discover()[0]);
  fs.writeFileSync(path.join(dir, 'helper'), 'edit');
  assert.equal(discover()[0].ignored, false);
});

test('import preserves original global and project access, doctor repairs private targets, clear leaves project', (t) => {
  const { run, seed, discover, change, home } = fixture(t);
  const codex = seed('.codex/skills/demo');
  seed('project/.agents/skills/demo');
  seed('project/.claude/skills/demo');
  seed('.gemini/config/skills/demo');
  seed('.gemini/antigravity/skills/demo');
  const result = change('import-local', discover()[0]);
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.equal(result.results[0].trashed.length, 5);
  for (const dir of result.results[0].trashed) assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')));
  const item = run('list').skills[0];
  assert.deepEqual(item.agents, ['claude', 'antigravity', 'codex']);
  assert.deepEqual(item.globalTargets.map((g) => g.id), ['codex', 'gemini', 'antigravity']);
  assert.ok(!fs.existsSync(path.join(home, '.claude/skills/demo')));
  assert.deepEqual(discover(), []);
  fs.rmSync(codex, { recursive: true });
  assert.equal(run('doctor').healthy, false);
  assert.ok(run('doctor', '--fix').ok);
  assert.ok(fs.existsSync(path.join(codex, 'SKILL.md')));
  assert.ok(change('clear-global', item, { target: 'all' }).ok);
  assert.ok(!fs.existsSync(codex));
  assert.deepEqual(run('list').skills[0].agents, item.agents);
});

test('import without a main source uses the first non-ignored version', (t) => {
  const { seed, discover, change, library } = fixture(t);
  const ignored = seed('.claude/skills/demo', 'ignored version');
  assert.ok(change('ignore-local', discover()[0]).ok);
  const active = seed('project/.agent/skills/demo', 'active version');
  fs.utimesSync(path.join(active, 'SKILL.md'), 1, 1);

  const [row] = discover();
  assert.deepEqual(row.sources.map((s) => [s.path, s.ignored]), [[ignored, true], [active, false]]);
  const result = change('import-local', row);
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.match(fs.readFileSync(path.join(library, 'skills/demo/SKILL.md'), 'utf8'), /active version$/);
  assert.match(fs.readFileSync(path.join(ignored, 'SKILL.md'), 'utf8'), /ignored version$/);
});

test('library replacement keeps every version, rejects stale decisions and uses selected source', (t) => {
  const { seed, discover, change, library } = fixture(t);
  seed('library/skills/demo', 'old');
  seed('.claude/skills/demo', 'one');
  const stale = discover()[0];
  seed('project/.agent/skills/demo', 'two');
  assert.equal(change('import-local', stale).ok, false);
  const row = discover()[0];
  assert.equal(row.libraryStatus, 'different');
  const result = change('import-local', row, { main: row.sources.findIndex((s) => s.scope === 'workspace') });
  assert.ok(result.ok, JSON.stringify(result.errors));
  const body = (dir) => fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').split('\n').at(-1);
  assert.deepEqual(result.results[0].trashed.map(body).sort(), ['old', 'one', 'two']);
  assert.equal(body(path.join(library, 'skills/demo')), 'two');
});

test('category coverage survives clearing imported global targets, identical copies are redundant, different ones blocked', (t) => {
  const { seed, discover, change, run } = fixture(t);
  seed('.codex/skills/demo');
  assert.ok(change('import-local', discover()[0]).ok);
  assert.ok(run('tags', '--', 'demo', 'general').ok);
  assert.ok(run('global', 'set', '--', 'general', 'on').ok);
  assert.equal(run('list').skills[0].globalTargets.length, 4);
  assert.ok(change('clear-global', { name: 'demo' }, { target: 'all' }).ok);
  assert.equal(run('list').skills[0].globalTargets.length, 3);
  const redundant = seed('project/.claude/skills/demo');
  assert.ok(change('import-local', discover()[0]).ok);
  assert.ok(!fs.existsSync(redundant));
  seed('project/.claude/skills/demo', 'different');
  const row = discover()[0];
  assert.equal(row.blocked, 'category');
  assert.equal(change('import-local', row).ok, false);
  assert.ok(fs.existsSync(redundant));
});

test('late record write failure restores both originals and old library', (t) => {
  const { seed, discover, change, home, env } = fixture(t);
  const paths = ['library/skills/demo', '.claude/skills/demo', 'project/.agents/skills/demo'];
  const originals = paths.map((p) => seed(p, p));
  const row = discover()[0];
  const hook = path.join(home, 'fail.cjs');
  fs.writeFileSync(hook, `const fs = require('node:fs'), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst.endsWith('.orca-skills.json')) throw Error('injected record failure');
      return rename(src, dst);
    };`);
  env.NODE_OPTIONS = nodeOptions(requireOption(hook));
  const result = change('import-local', row);
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /injected/);
  originals.forEach((dir, i) => {
    assert.ok(fs.lstatSync(dir).isDirectory());
    assert.ok(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').endsWith(paths[i]));
  });
});

test('a Claude-only global import stays private with cross-device trash and forced mirrors', (t) => {
  const { seed, discover, change, env, home, run } = fixture(t);
  const source = seed('.claude/skills/solo');
  const hook = path.join(home, 'exdev.cjs');
  fs.writeFileSync(hook, `const fs = require('node:fs'), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (src === ${JSON.stringify(source)} && dst.includes('.trash')) throw Object.assign(Error('cross-device'), { code: 'EXDEV' });
      return rename(src, dst);
    };`);
  env.NODE_OPTIONS = nodeOptions(requireOption(hook));
  env.ORCA_SKILL_LINK_MODE = 'mirror';
  const result = change('import-local', discover()[0]);
  assert.ok(result.ok, JSON.stringify(result.errors));
  const backup = result.results[0].trashed[0];
  assert.ok(fs.existsSync(path.join(backup, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(source, '.orca-skill-managed.json')));
  assert.deepEqual(discover(), []);
  assert.deepEqual(run('list').skills[0].globalTargets.map((g) => g.id), ['claude']);
  for (const agent of ['.agents', '.codex', '.codebuddy']) {
    assert.equal(fs.existsSync(path.join(home, agent, 'skills/solo')), false);
  }
});

function alias(home, relative, target) {
  const entry = path.join(home, relative);
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  linkDir(target, entry);
  return entry;
}

function sharedLayout({ home, seed }, name) {
  const dir = seed('.agents/skills/' + name);
  return [
    dir,
    alias(home, '.claude/skills/' + name, '../../.agents/skills/' + name),
    alias(home, '.codebuddy/skills/' + name, '../../.agents/skills/' + name),
    alias(home, '.gemini/config/skills/' + name, '../../../.agents/skills/' + name),
  ];
}

test('one global source with three aliases becomes four managed targets, all removed by clear-global', (t) => {
  const f = fixture(t);
  const entries = sharedLayout(f, 'shared');
  alias(f.home, '.codex/skills/dangling', 'missing');
  const rows = f.discover();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sources.length, 1);
  const [source] = rows[0].sources;
  assert.equal(source.folder, '~/.agents/skills');
  assert.deepEqual(source.agents.sort(), ['Antigravity', 'Claude', 'CodeBuddy', 'Codex']);
  const result = f.change('import-local', rows[0]);
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.equal(result.results[0].trashed.length, 1);
  const [skill] = f.run('list').skills;
  assert.deepEqual(skill.globalTargets.map((g) => g.id).sort(), ['agents', 'claude', 'codebuddy', 'gemini']);
  for (const entry of entries) {
    assert.ok(fs.existsSync(path.join(entry, 'SKILL.md')));
    assert.ok(fs.realpathSync(entry) === fs.realpathSync(skill.path) ||
      fs.existsSync(path.join(entry, '.orca-skill-managed.json')));
  }
  assert.deepEqual(f.discover(), []);
  assert.ok(f.change('clear-global', skill, { target: 'all' }).ok);
  for (const entry of entries) assert.equal(fs.lstatSync(entry, { throwIfNoEntry: false }), undefined);
  assert.equal(f.run('doctor').healthy, true);
});

test('external symlink-only sources keep the external original and isolate workspace from global access', (t) => {
  const f = fixture(t);
  const dir = f.seed('outside/pack');
  alias(f.home, '.claude/skills/pack', dir);
  alias(f.home, 'project/.codebuddy/skills/pack', dir);
  const [row] = f.discover();
  assert.equal(row.sources.length, 1);
  assert.ok(f.change('import-local', row).ok);
  const [skill] = f.run('list').skills;
  assert.deepEqual(skill.agents, ['codebuddy']);
  assert.deepEqual(skill.globalTargets.map((g) => g.id), ['claude']);
  assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')));
  assertManagedEntry(path.join(f.workspace, '.codebuddy/skills/pack'), fs.realpathSync(skill.path));
});

test('a late failure restores each original relative symlink and the real skill folder', (t) => {
  const f = fixture(t);
  const [dir, ...links] = sharedLayout(f, 'shared');
  links.push(alias(f.home, 'project/.claude/skills/shared', '../../../.agents/skills/shared'));
  const before = links.map((p) => fs.readlinkSync(p));
  const [row] = f.discover();
  const hook = path.join(f.home, 'fail.cjs');
  fs.writeFileSync(hook, `const fs = require('node:fs'), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst.endsWith('.orca-skills.json')) throw Error('injected failure');
      return rename(src, dst);
    };`);
  f.env.NODE_OPTIONS = nodeOptions(requireOption(hook));
  const result = f.change('import-local', row);
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /injected failure/);
  assert.deepEqual(links.map((p) => fs.readlinkSync(p)), before);
  for (const p of links) assert.equal(fs.realpathSync(p), dir);
  assert.deepEqual(fs.readdirSync(dir), ['SKILL.md']);
});

test('Orca-managed skill names are blocked, including aliases, and cannot be imported directly', (t) => {
  const f = fixture(t);
  sharedLayout(f, 'orchestration');
  f.seed('project/.claude/skills/orca-cli');
  f.seed('.codex/skills/orca-computer-use');
  const rows = f.discover();
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.blocked, 'orca');
  assert.equal(f.change('import-local', rows.find((r) => r.name === 'orchestration')).ok, false);
  assert.equal(fs.existsSync(f.library), false);
});

test('prefers the Orca installation manifest and falls back when no installation is readable', (t) => {
  const f = fixture(t);
  const folder = path.join(f.home, 'Orca/resources/skills');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'current-manifest.json'), JSON.stringify({ skills: [{ name: 'new-builtin' }] }));
  f.env.ORCA_CLI_COMMAND = path.join(f.home, 'Orca/bin/orca');
  f.seed('.claude/skills/new-builtin');
  f.seed('.claude/skills/orca-emulator-android');
  assert.deepEqual(f.discover().map((r) => r.blocked), ['orca', undefined]);
  const hook = path.join(f.home, 'standalone.cjs');
  fs.writeFileSync(hook, `const fs = require('node:fs'), read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (String(file).endsWith('current-manifest.json')) throw Error('not installed');
      return read(file, ...args);
    };`);
  f.env.NODE_OPTIONS = nodeOptions(requireOption(hook));
  assert.deepEqual(f.discover().map((r) => r.blocked), [undefined, 'orca']);
});
