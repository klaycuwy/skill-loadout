// The CLI tests import the generated cli/orca-skill.mjs, not cli/src. Without this check an edit
// under cli/src that was never bundled would pass every test while testing the old code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('cli/orca-skill.mjs and the plugin copy are up to date with cli/src', () => {
  const res = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'bundle-cli.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}\nRun \`node scripts/bundle-cli.mjs\` after editing cli/src.`);
});
