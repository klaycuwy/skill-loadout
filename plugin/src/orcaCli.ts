// Runs the LOCAL `orca` CLI as a child process, with an argument array and never a shell.
//
// Windows: only a real `.exe` is started (the installer puts `orca.exe` in
// `%LOCALAPPDATA%\Programs\orca\resources\bin`). `.cmd`/`.bat`/`.ps1` shims are not run through
// `cmd.exe` or PowerShell: cmd expands `%VAR%` even inside quotes, and the arguments here carry
// workspace paths and a `printf '%s_%s:%d\n'` format. A shim with an `orca.exe` beside it uses that.

import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { cancelledError, errorMessageOf, SkillSyncError } from './errors'

export type CliRunOptions = { timeoutMs: number; signal?: AbortSignal }
export type CliRunOutcome = { stdout: string; stderr: string; exitCode: number | null }
export type CliRunner = (args: readonly string[], options: CliRunOptions) => Promise<CliRunOutcome>

export type OrcaCli = {
  /** Runs `orca <args> --json` and resolves with the envelope's `result`. */
  call(args: readonly string[], options: CliRunOptions): Promise<unknown>
}

export type ResolveExecutableOptions = {
  /** The `orcaCliPath` plugin setting. */
  settingPath?: string
  env?: Record<string, string | undefined>
  platform?: string
  isExecutable?: (path: string) => boolean
}

const SCRIPT_SHIM_RE = /\.(cmd|bat|ps1)$/i
const MAX_OUTPUT_CHARS = 16 * 1024 * 1024

function defaultIsExecutable(platform: string): (path: string) => boolean {
  return (path) => {
    try {
      if (!statSync(path).isFile()) return false
      if (platform !== 'win32') accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  }
}

function envValue(
  env: Record<string, string | undefined>,
  name: string,
  platform: string
): string | undefined {
  if (platform !== 'win32') return env[name]
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : env[key]
}

export function resolveOrcaExecutable(options: ResolveExecutableOptions = {}): string {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const isExecutable = options.isExecutable ?? defaultIsExecutable(platform)
  const windows = platform === 'win32'
  const paths = windows ? win32 : posix

  /** The file to spawn for `candidate`: itself, or on Windows the `.exe` beside a shim. */
  const usable = (candidate: string): string | null => {
    if (!windows) return isExecutable(candidate) ? candidate : null
    if (/\.exe$/i.test(candidate)) return isExecutable(candidate) ? candidate : null
    const exe = SCRIPT_SHIM_RE.test(candidate)
      ? candidate.replace(SCRIPT_SHIM_RE, '.exe')
      : `${candidate}.exe`
    return isExecutable(exe) ? exe : null
  }

  const pathDirs = (envValue(env, 'PATH', platform) ?? '')
    .split(windows ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => paths.isAbsolute(dir))

  const onPath = (names: readonly string[]): string | null => {
    for (const name of names) {
      for (const dir of pathDirs) {
        const found = usable(paths.join(dir, name))
        if (found) return found
      }
    }
    return null
  }

  // Windows "Copy as path" wraps the value in double quotes.
  const setting = (options.settingPath ?? '').trim().replace(/^"(.*)"$/, '$1')
  if (setting) {
    const found = paths.isAbsolute(setting) ? usable(setting) : null
    if (found) return found
    throw new SkillSyncError(
      'orca_cli_not_found',
      `The "Orca CLI path" setting does not name a runnable file: ${setting}. ` +
        (windows ? 'Set it to the full path of orca.exe.' : 'Set it to the full path of orca.')
    )
  }

  const fromEnv = envValue(env, 'ORCA_CLI_COMMAND', platform)?.trim()
  if (fromEnv) {
    const found = /[\\/]/.test(fromEnv) ? usable(fromEnv) : onPath([fromEnv])
    if (found) return found
  }

  // On Linux `orca` can be the GNOME screen reader, so Orca's own `orca-ide` name goes first.
  const names = windows
    ? ['orca.exe', 'orca.cmd', 'orca.bat', 'orca.ps1']
    : platform === 'linux'
      ? ['orca-ide', 'orca']
      : ['orca']
  const found = onPath(names)
  if (found) return found

  const localAppData = windows ? envValue(env, 'LOCALAPPDATA', platform) : undefined
  if (localAppData) {
    const installed = usable(
      win32.join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
    )
    if (installed) return installed
  }

  throw new SkillSyncError(
    'orca_cli_not_found',
    'The local `orca` command was not found. Set "Orca CLI path" in the Skill Loadout plugin settings' +
      (windows ? ' to the full path of orca.exe.' : '.')
  )
}

export function createProcessRunner(
  executable: string,
  env: Record<string, string | undefined> = process.env
): CliRunner {
  // These would silently retarget a command that has no --environment.
  const childEnv = { ...env }
  delete childEnv.ORCA_ENVIRONMENT
  delete childEnv.ORCA_PAIRING_CODE

  return (args, { timeoutMs, signal }) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(cancelledError())
        return
      }
      const child = spawn(executable, [...args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: childEnv
      })
      let stdout = ''
      let stderr = ''
      let settled = false

      const settle = (finish: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        finish()
      }
      // Reject without waiting for `close`: a launcher's child can keep the pipes open.
      const stop = (error: SkillSyncError): void => {
        settle(() => {
          child.kill()
          child.stdout?.destroy()
          child.stderr?.destroy()
          reject(error)
        })
      }
      const onAbort = (): void => stop(cancelledError())
      const timer = setTimeout(() => {
        stop(new SkillSyncError('orca_cli_timeout', `\`orca\` did not answer within ${timeoutMs} ms.`))
      }, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk
        if (stdout.length > MAX_OUTPUT_CHARS) {
          stop(new SkillSyncError('orca_cli_failed', '`orca` printed too much output.'))
        }
      })
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000)
      })
      child.on('error', (err: Error & { code?: string }) => {
        const code = err.code === 'ENOENT' ? 'orca_cli_not_found' : 'orca_cli_failed'
        stop(new SkillSyncError(code, `Could not run ${executable}: ${errorMessageOf(err)}`))
      })
      child.on('close', (exitCode: number | null) => {
        settle(() => resolve({ stdout, stderr, exitCode }))
      })
    })
}

type Envelope = { ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }

function parseEnvelope(stdout: string): Envelope | null {
  const start = stdout.indexOf('{')
  if (start === -1) return null
  try {
    const value: unknown = JSON.parse(stdout.slice(start))
    return value && typeof value === 'object' && 'ok' in value ? (value as Envelope) : null
  } catch {
    return null
  }
}

export function createOrcaCli(runner: CliRunner): OrcaCli {
  return {
    async call(args, options) {
      const outcome = await runner([...args, '--json'], options)
      const envelope = parseEnvelope(outcome.stdout)
      if (!envelope) {
        const detail = (outcome.stderr || outcome.stdout).trim().slice(-500)
        throw new SkillSyncError(
          'orca_cli_failed',
          `\`orca ${args.slice(0, 2).join(' ')}\` exited with ${outcome.exitCode} and no JSON` +
            (detail ? `: ${detail}` : '.')
        )
      }
      if (envelope.ok !== true) {
        const code = typeof envelope.error?.code === 'string' ? envelope.error.code : 'orca_cli_failed'
        const message =
          typeof envelope.error?.message === 'string' ? envelope.error.message : 'request refused'
        throw new SkillSyncError(code, `\`orca ${args.slice(0, 2).join(' ')}\` failed: ${message}`, {
          rejected: true
        })
      }
      return envelope.result
    }
  }
}
