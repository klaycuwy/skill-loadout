#!/usr/bin/env node
/**
 * Copies cli/orca-skill.mjs into plugin/cli/orca-skill.mjs.
 *
 * Why: an Orca catalog install only ships the `plugin/` folder, so the plugin carries its own
 * copy of the CLI (used directly for local Windows workspaces). `cli/orca-skill.mjs` stays the
 * one source to edit; run this after changing it. The plugin test `bundledCli.test.ts` fails
 * while the two copies differ, so a stale copy cannot be released unnoticed.
 *
 * Usage: node scripts/bundle-cli.mjs [--check]
 *   --check  only compare; exit 1 when the copy is out of date.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(repoRoot, 'cli', 'orca-skill.mjs')
const target = path.join(repoRoot, 'plugin', 'cli', 'orca-skill.mjs')

// Compare with line endings normalised: a Windows checkout may turn the source into CRLF.
const normalise = (text) => text.replace(/\r\n/g, '\n')
const wanted = normalise(fs.readFileSync(source, 'utf8'))
const current = fs.existsSync(target) ? normalise(fs.readFileSync(target, 'utf8')) : null

if (process.argv.includes('--check')) {
  if (current === wanted) {
    console.log('plugin/cli/orca-skill.mjs is up to date.')
    process.exit(0)
  }
  console.error('plugin/cli/orca-skill.mjs is out of date: run `node scripts/bundle-cli.mjs`.')
  process.exit(1)
}

if (current === wanted) {
  console.log('plugin/cli/orca-skill.mjs is already up to date.')
} else {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, wanted)
  console.log('Copied cli/orca-skill.mjs to plugin/cli/orca-skill.mjs.')
}
