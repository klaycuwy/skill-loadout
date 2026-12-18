import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempRoot, cleanupDir, runCliJson } from './helpers.mjs';

test('list probes host config directories and executable PATH entries independently', (t) => {
  const home = makeTempRoot();
  t.after(() => cleanupDir(home));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const detect = () => runCliJson(['list', '--workspace', home], {
    home, library: path.join(home, 'library'), env: { HOME: home, PATH: bin }
  }).json.installedAgents;
  fs.mkdirSync(path.join(home, '.gemini'));
  fs.writeFileSync(path.join(home, '.claude'), '');
  assert.deepEqual(detect(), []);
  fs.mkdirSync(path.join(home, '.codex'));
  assert.deepEqual(detect(), ['codex']);
  for (const name of ['agy', 'claude', 'codebuddy']) {
    fs.writeFileSync(path.join(bin, name + (process.platform === 'win32' ? '.cmd' : '')), '', { mode: 0o755 });
  }
  assert.deepEqual(detect(), ['claude', 'antigravity', 'codebuddy', 'codex']);
  fs.rmSync(bin, { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini/config/skills'), { recursive: true });
  assert.deepEqual(detect(), ['antigravity', 'codex']);
});
