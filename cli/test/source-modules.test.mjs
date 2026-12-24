// g：打包会把所有模块拼进同一作用域，漏写的 import 在打包后看不出来。这里直接跑源码。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeTempRoot, cleanupDir, createLibrarySkill, createSkillDir } from './helpers.mjs';
import { SOURCE_FILES } from '../../scripts/bundle-cli.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

test('every name a source module uses from another module is imported', () => {
  const text = new Map(SOURCE_FILES.map((f) => [f, fs.readFileSync(path.join(SRC, f), 'utf8')]));
  const owner = new Map();
  for (const [file, src] of text) {
    for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([\w$]+)/gm)) owner.set(m[1], file);
  }
  const missing = [];
  for (const [file, src] of text) {
    const imported = new Set();
    const body = src
      .replace(/^import\s+([\s\S]+?)\s+from\s+['"][^'"]+['"];?$/gm, (_, clause) => {
        for (const id of clause.match(/[\w$]+/g)) imported.add(id);
        return '';
      })
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    for (const [name, from] of owner) {
      if (from === file || imported.has(name)) continue;
      // Not a property access (but `...NAME` is a use), an object key, or a word inside a string.
      const used = new RegExp(`(?<![\\w$'"\`-])(?<!(?<!\\.\\.)\\.)${name.replace(/\$/g, '\\$')}(?![\\w$'":-])`).test(body);
      const local = new RegExp(`(?:const|let|function)\\s+${name}\\b`).test(body);
      if (used && !local) missing.push(`${file}: ${name} (from ${from})`);
    }
  }
  assert.deepEqual(missing, []);
});

test('cli/src/main.mjs runs the main commands without the bundle', (t) => {
  const root = makeTempRoot('orca-src-');
  t.after(() => cleanupDir(root));
  const library = path.join(root, 'lib');
  const home = path.join(root, 'home');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(home, { recursive: true });
  createSkillDir(path.join(ws, '.claude/skills'), 'local-one', '---\nname: local-one\n---\n');
  createLibrarySkill(library, 'a', '---\nname: a\n---\n');
  const run = (...args) => {
    const res = spawnSync(process.execPath, [path.join(SRC, 'main.mjs'), ...args, '--json'], {
      cwd: ws,
      encoding: 'utf8',
      env: { ...process.env, ORCA_SKILL_LIBRARY: library, ORCA_SKILL_HOME: home },
    });
    assert.ok(res.stdout, res.stderr);
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true, `${args.join(' ')}: ${JSON.stringify(json.errors)}`);
    return json;
  };
  run('enable', 'a');
  run('list');
  run('doctor');
  run('tags', 'a', 'x');
  run('global', 'set', 'x', 'on');
  run('global', 'set', 'x', 'off');
  run('resync');
  run('enable', 'a');
  run('disable', 'a');
  run('import', createSkillDir(path.join(root, 'src'), 'a', '---\nname: a\n---\nv2\n'), '--replace');
  // `trash restore --replace` and `import-local` were the two other commands with a missing import.
  const { items } = run('trash', 'list');
  run('trash', 'restore', '--replace', items[0].id);
  const row = run('discover').skills.find((s) => s.name === 'local-one');
  const res = spawnSync(
    process.execPath,
    [path.join(SRC, 'main.mjs'), 'import-local', '--json', '--', JSON.stringify({ name: row.name, revision: row.revision, main: 0 })],
    { cwd: ws, encoding: 'utf8', env: { ...process.env, ORCA_SKILL_LIBRARY: library, ORCA_SKILL_HOME: home } }
  );
  assert.equal(JSON.parse(res.stdout).ok, true, res.stdout);
  run('remove', 'a');
});
