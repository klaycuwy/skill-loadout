import { assert, test } from 'orca/testing'
import { createOrcaCli, createProcessRunner, resolveOrcaExecutable } from './orcaCli'

const INSTALLED = 'C:\\Users\\lenovo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'

function windows(files: string[], env: Record<string, string> = {}, settingPath?: string): string {
  const present = new Set(files.map((f) => f.toLowerCase()))
  return resolveOrcaExecutable({
    platform: 'win32',
    settingPath,
    env,
    isExecutable: (path) => present.has(path.toLowerCase())
  })
}

test('Windows: finds orca.exe on PATH, whatever the case of the variable', () => {
  assert.equal(
    windows(['C:\\bin dir\\orca.exe'], { Path: 'C:\\none;"C:\\bin dir"' }),
    'C:\\bin dir\\orca.exe'
  )
})

test('Windows: a .cmd shim is never spawned; its sibling .exe or a real .exe is used', () => {
  const env = { PATH: 'C:\\shim' }
  assert.equal(windows(['C:\\shim\\orca.cmd', 'C:\\shim\\orca.exe'], env), 'C:\\shim\\orca.exe')
  assert.equal(windows(['C:\\x\\orca.exe'], {}, 'C:\\x\\orca.cmd'), 'C:\\x\\orca.exe')
  assert.throws(() => windows(['C:\\shim\\orca.cmd'], env), /orca\.exe/)
  assert.throws(() => windows(['C:\\shim\\orca.ps1'], env), /orca\.exe/)
  assert.throws(() => windows(['C:\\x\\orca.bat'], {}, 'C:\\x\\orca.bat'), /setting/)
})

test('Windows: falls back to the install folder under LOCALAPPDATA', () => {
  const env = { PATH: 'C:\\shim', LOCALAPPDATA: 'C:\\Users\\lenovo\\AppData\\Local' }
  assert.equal(windows([INSTALLED, 'C:\\shim\\orca.cmd'], env), INSTALLED)
})

test('the setting wins, may be quoted, and does not silently fall back', () => {
  const env = { PATH: 'C:\\bin' }
  const files = ['C:\\bin\\orca.exe', 'D:\\my orca\\orca.exe']
  assert.equal(windows(files, env, '"D:\\my orca\\orca.exe"'), 'D:\\my orca\\orca.exe')
  assert.throws(() => windows(files, env, 'D:\\gone\\orca.exe'), /setting/)
  assert.throws(() => windows(files, env, 'orca.exe'), /setting/)
})

test('ORCA_CLI_COMMAND comes before PATH; Linux prefers orca-ide over the screen reader', () => {
  const linux = (files: string[], env: Record<string, string>) =>
    resolveOrcaExecutable({ platform: 'linux', env, isExecutable: (p) => files.includes(p) })
  const files = ['/usr/bin/orca', '/opt/bin/orca-ide', '/shim/orca']
  const PATH = '/usr/bin:/opt/bin'
  assert.equal(linux(files, { PATH, ORCA_CLI_COMMAND: '/shim/orca' }), '/shim/orca')
  assert.equal(linux(files, { PATH, ORCA_CLI_COMMAND: '/gone/orca' }), '/opt/bin/orca-ide')
  assert.equal(linux(files, { PATH }), '/opt/bin/orca-ide')
  assert.throws(() => linux([], { PATH: 'relative:/usr/bin' }), /not found/)
})

test('arguments reach the child process verbatim, with no shell in between', async () => {
  const args = [
    'two words',
    `a "quoted" 'value'`,
    'x; y',
    '%PATH% %s_%s:%d\\n',
    '^caret & amp | pipe > out',
    '"$HOME/x" $?',
    'trailing\\',
    ''
  ]
  const runner = createProcessRunner(process.execPath)
  const outcome = await runner(
    ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args],
    { timeoutMs: 10_000 }
  )
  assert.deepEqual(JSON.parse(outcome.stdout), args)
  assert.equal(outcome.exitCode, 0)
})

test('the process runner enforces its timeout and abort signal', async () => {
  const runner = createProcessRunner(process.execPath)
  const hang = ['-e', 'setInterval(() => {}, 1000)']
  await assert.rejects(runner(hang, { timeoutMs: 100 }), { code: 'orca_cli_timeout' })
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(runner(hang, { timeoutMs: 10_000, signal: controller.signal }), {
    code: 'cancelled'
  })
  await assert.rejects(createProcessRunner('/no/such/orca')([], { timeoutMs: 1000 }), {
    code: 'orca_cli_not_found'
  })
})

test('the JSON envelope is unwrapped, and refusals carry the CLI error code', async () => {
  const reply = (stdout: string) => createOrcaCli(async () => ({ stdout, stderr: '', exitCode: 0 }))
  const options = { timeoutMs: 100 }
  assert.deepEqual(await reply('warning\n{"ok":true,"result":{"a":1}}').call(['x'], options), { a: 1 })
  await assert.rejects(
    reply('{"ok":false,"error":{"code":"selector_not_found","message":"m"}}').call(['x'], options),
    { code: 'selector_not_found', rejected: true }
  )
  await assert.rejects(reply('not json').call(['x'], options), { code: 'orca_cli_failed' })
})
