// The plugin ships its own copy of the CLI (plugin/cli/orca-skill.mjs) because an Orca catalog
// install contains only the plugin folder. This test keeps that copy identical to the source in
// the repository root, so a release never carries a stale CLI. Fix with `node scripts/bundle-cli.mjs`.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const shipped = join(pluginDir, 'cli', 'orca-skill.mjs')
const source = join(pluginDir, '..', 'cli', 'orca-skill.mjs')
const normalise = (text: string): string => text.replace(/\r\n/g, '\n')

test('plugin/cli/orca-skill.mjs matches cli/orca-skill.mjs', () => {
  // Outside a full clone (only the plugin folder) there is no source to compare against.
  if (!existsSync(source)) return
  assert.ok(existsSync(shipped), 'plugin/cli/orca-skill.mjs is missing: run node scripts/bundle-cli.mjs')
  assert.ok(
    normalise(readFileSync(shipped, 'utf8')) === normalise(readFileSync(source, 'utf8')),
    'plugin/cli/orca-skill.mjs is out of date: run node scripts/bundle-cli.mjs'
  )
})
