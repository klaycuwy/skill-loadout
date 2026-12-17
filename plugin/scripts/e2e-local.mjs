// Live check on the server: drives the plugin's remote runner through the real `orca` CLI, without
// --environment, against temporary library and workspace folders. Opens short-lived terminals in
// the given Orca workspace and closes them.
//
//   node plugin/scripts/e2e-local.mjs ['/path/of/an/orca/workspace']

import { registerHooks } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The plugin sources use extensionless imports, which plain Node does not resolve.
registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !path.extname(specifier)) {
      return next(`${specifier}.ts`, context)
    }
    return next(specifier, context)
  }
})

const { createOrcaCli, createProcessRunner, resolveOrcaExecutable } = await import('../src/orcaCli.ts')
const { runSkillCommand } = await import('../src/skills.ts')

// Default: this repository's own checkout, wherever it is cloned.
const orcaWorkspace = process.argv[2] ?? path.resolve(import.meta.dirname, '../..')
const serverCliPath = path.resolve(import.meta.dirname, '../../cli/orca-skill.mjs')

const executable = resolveOrcaExecutable()
const runner = createProcessRunner(executable)
const opened = []
const closed = []
const cli = createOrcaCli(async (args, options) => {
  const outcome = await runner(args, options)
  const verb = `${args[0]} ${args[1]}`
  if (verb === 'terminal create') {
    console.log('  argv:', JSON.stringify(args))
    const handle = JSON.parse(outcome.stdout).result?.terminal?.handle
    if (handle) opened.push(handle)
  }
  if (verb === 'terminal close' && JSON.parse(outcome.stdout).ok) {
    closed.push(args[args.indexOf('--terminal') + 1])
  }
  return outcome
})

const shown = await cli.call(['worktree', 'show', '--worktree', `path:${orcaWorkspace}`], {
  timeoutMs: 15_000
})
const workspaceId = shown.worktree.id

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osk-e2e-'))
const libraryPath = path.join(root, 'library')
const workspace = path.join(root, "bob's work space")
fs.mkdirSync(workspace)
const addSkill = (name, description) => {
  fs.mkdirSync(path.join(libraryPath, 'skills', name), { recursive: true })
  fs.writeFileSync(
    path.join(libraryPath, 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n`
  )
}
addSkill('e2e-temp-skill', 'Temporary skill for the plugin end-to-end check.')

const target = { workspaceId, path: workspace, environment: null }
const run = async (title, command, extra = {}) => {
  console.log(`\n=== ${title}`)
  const started = Date.now()
  try {
    const result = await runSkillCommand(target, command, {
      cli,
      serverCliPath,
      libraryPath,
      timeoutMs: 45_000,
      log: console.log,
      ...extra
    })
    console.log(`  ${Date.now() - started} ms, decoded:`)
    console.log(JSON.stringify(result, null, 1))
    return result
  } catch (err) {
    console.log(`  ${Date.now() - started} ms, error: ${err.code}: ${err.message}`)
    if (err.output) console.log(`  last lines:\n${err.output.replace(/^/gm, '    | ').slice(-600)}`)
    return err
  }
}
const links = () =>
  ['.claude', '.agents', '.codebuddy']
    .map((dir) => {
      const link = path.join(workspace, dir, 'skills', 'e2e-temp-skill')
      return `${dir}=${fs.existsSync(link) ? fs.readlinkSync(link) : 'absent'}`
    })
    .join('\n  ')

try {
  console.log(`orca executable: ${executable}\nworkspace id: ${workspaceId}\ntemp root: ${root}`)
  await run('list', { subcommand: 'list' })
  await run('enable', { subcommand: 'enable', names: ['e2e-temp-skill'] })
  console.log(`links on disk:\n  ${links()}`)
  await run('disable', { subcommand: 'disable', names: ['e2e-temp-skill'] })
  console.log(`links on disk:\n  ${links()}`)
  await run('server CLI missing', { subcommand: 'list' }, {
    serverCliPath: path.join(root, 'no-such-orca-skill')
  })
  for (let i = 0; i < 150; i++) addSkill(`bulk-${String(i).padStart(3, '0')}`, 'Bulk skill.')
  console.log('\n(added 150 skills to measure the reply-size limit)')
  const big = await run('list with 151 skills', { subcommand: 'list' })
  if (big.skills) console.log(`  JSON bytes: ${JSON.stringify(big).length}`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

const listed = await cli.call(['terminal', 'list', '--worktree', `path:${orcaWorkspace}`], {
  timeoutMs: 15_000
})
const left = (listed.terminals ?? []).filter((t) => opened.includes(t.handle))
console.log(`\nterminals opened: ${opened.length}, closed: ${closed.length}, still listed: ${left.length}`)
console.log(opened.map((h) => `  ${h} ${closed.includes(h) ? 'closed' : 'NOT CLOSED'}`).join('\n'))
