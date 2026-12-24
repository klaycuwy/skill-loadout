// Runs CLI test files under emulate-windows.mjs, one after the other. Without arguments: all of them.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { importOption, nodeOptions } from '../helpers.mjs';

// A bare `node --test` also picks up files in this folder: do not run everything a second time.
if (process.env.NODE_TEST_CONTEXT) process.exit(0);

const testDir = path.join(import.meta.dirname, '..');
const files = process.argv.slice(2);
if (files.length === 0) {
  files.push(...fs.readdirSync(testDir).filter((n) => n.endsWith('.test.mjs')).map((n) => path.join(testDir, n)));
}
const env = { ...process.env, NODE_OPTIONS: nodeOptions(importOption(path.join(import.meta.dirname, 'emulate-windows.mjs'))) };
const failed = files.filter((file) => spawnSync(process.execPath, ['--test', file], { env, stdio: 'inherit' }).status !== 0);
console.log(failed.length === 0 ? `all ${files.length} files passed` : `failed: ${failed.map((f) => path.basename(f)).join(', ')}`);
process.exitCode = failed.length === 0 ? 0 : 1;
