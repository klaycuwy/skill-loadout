// Runs `cli/orca-skill.mjs` directly on the local machine (used for local Windows workspaces).
// Spawns Node with `shell: false` and `windowsHide: true`, bypassing Orca terminal tabs and POSIX quoting.

import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { cancelledError, errorMessageOf, SkillSyncError } from './errors'
import type { CliRunOptions, CliRunOutcome } from './orcaCli'
import type { OrcaSkillResult, TargetInfo } from './protocol'
import { createSerialQueue, type SerialQueue } from './remote'
import { findPluginRepoRoot, type FindRepoOptions } from './selfUpdate'
import { buildSkillArgv, type SkillCommand } from './skills'

const MAX_OUTPUT_CHARS = 16 * 1024 * 1024

export type ResolvedNode = {
  executable: string
  envOverrides?: Record<string, string>
}

export type ResolveNodeOptions = {
  env?: Record<string, string | undefined>
  platform?: string
  execPath?: string
  isExecutable?: (path: string) => boolean
}

export type ResolveLocalCliOptions = FindRepoOptions & {
  /** Optional explicit override for the local CLI script path. */
  localCliPath?: string
  isFile?: (path: string) => boolean
}

export type LocalProcessRunner = (
  scriptPath: string,
  args: readonly string[],
  options: CliRunOptions
) => Promise<CliRunOutcome>

export type LocalSkillRunOptions = {
  timeoutMs: number
  signal?: AbortSignal
  queue?: SerialQueue
  libraryPath?: string
  log?: (message: string) => void
  /** Options forwarded to `resolveLocalCliScript` and `resolveNodeExecutable`. */
  resolveCliOptions?: ResolveLocalCliOptions
  resolveNodeOptions?: ResolveNodeOptions
  /** Custom runner injected by tests. */
  runner?: LocalProcessRunner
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

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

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

function getHomeDir(env: Record<string, string | undefined>, platform: string): string | undefined {
  if (platform === 'win32') {
    return envValue(env, 'USERPROFILE', platform)?.trim() || envValue(env, 'HOME', platform)?.trim()
  }
  return envValue(env, 'HOME', platform)?.trim() || envValue(env, 'USERPROFILE', platform)?.trim()
}

function expandLeadingHome(
  rawPath: string,
  env: Record<string, string | undefined>,
  platform: string
): string {
  const home = getHomeDir(env, platform)
  if (!home) return rawPath
  const paths = platform === 'win32' ? win32 : posix
  if (rawPath === '~') return home
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return paths.join(home, rawPath.slice(2))
  }
  return rawPath
}

function isNodeBinaryName(filePath: string, platform: string): boolean {
  const base = (platform === 'win32' ? win32.basename(filePath) : posix.basename(filePath)).toLowerCase()
  return base === 'node' || base === 'node.exe'
}

export function resolveNodeExecutable(options: ResolveNodeOptions = {}): ResolvedNode {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const windows = platform === 'win32'
  const paths = windows ? win32 : posix
  const isExecutable = options.isExecutable ?? defaultIsExecutable(platform)

  const pathDirs = (envValue(env, 'PATH', platform) ?? '')
    .split(windows ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => paths.isAbsolute(dir))

  const binaryName = windows ? 'node.exe' : 'node'
  for (const dir of pathDirs) {
    const candidate = paths.join(dir, binaryName)
    if (isExecutable(candidate)) return { executable: candidate }
  }

  if (windows) {
    const candidates: string[] = []
    const programFiles = envValue(env, 'ProgramFiles', platform)?.trim()
    if (programFiles) candidates.push(win32.join(programFiles, 'nodejs', 'node.exe'))
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)', platform)?.trim()
    if (programFilesX86) candidates.push(win32.join(programFilesX86, 'nodejs', 'node.exe'))
    const localAppData = envValue(env, 'LOCALAPPDATA', platform)?.trim()
    if (localAppData) candidates.push(win32.join(localAppData, 'Programs', 'nodejs', 'node.exe'))
    const nvmSymlink = envValue(env, 'NVM_SYMLINK', platform)?.trim()
    if (nvmSymlink) candidates.push(win32.join(nvmSymlink, 'node.exe'))
    const userProfile = envValue(env, 'USERPROFILE', platform)?.trim()
    if (userProfile) candidates.push(win32.join(userProfile, 'scoop', 'shims', 'node.exe'))

    for (const candidate of candidates) {
      if (isExecutable(candidate)) return { executable: candidate }
    }
  }

  const execPath = options.execPath ?? process.execPath
  if (execPath && isExecutable(execPath)) {
    if (isNodeBinaryName(execPath, platform)) {
      return { executable: execPath }
    }
    return { executable: execPath, envOverrides: { ELECTRON_RUN_AS_NODE: '1' } }
  }

  throw new SkillSyncError(
    'node_not_found',
    'Node.js 20+ was not found on this machine. Install Node.js and restart Orca.'
  )
}

export function resolveLocalCliScript(options: ResolveLocalCliOptions = {}): string {
  const platform = options.platform ?? process.platform
  const windows = platform === 'win32'
  const paths = windows ? win32 : posix
  const env = options.env ?? process.env
  const isFile = options.isFile ?? (options.exists ?? defaultIsFile)

  const setting = (options.localCliPath ?? '').trim().replace(/^"(.*)"$/, '$1')
  if (setting) {
    const expanded = expandLeadingHome(setting, env, platform)
    if (isFile(expanded)) return expanded
    throw new SkillSyncError(
      'local_cli_not_installed',
      `Local orca-skill script not found at configured path: ${expanded}.`
    )
  }

  // 1. Installed local copy under <library>/bin/orca-skill.mjs (or orca-skill)
  const envLib = envValue(env, 'ORCA_SKILL_LIBRARY', platform)?.trim()
  const home = getHomeDir(env, platform)
  const libraryDir = envLib
    ? expandLeadingHome(envLib, env, platform)
    : home
      ? paths.join(home, '.orca-skill-library')
      : null

  if (libraryDir) {
    const installedNames = windows ? ['orca-skill.mjs', 'orca-skill'] : ['orca-skill.mjs', 'orca-skill']
    for (const name of installedNames) {
      const candidate = paths.join(libraryDir, 'bin', name)
      if (isFile(candidate)) return candidate
    }
  }

  // 2. Bundled CLI inside the local Loadout plugin repository checkout
  try {
    const repoRoot = findPluginRepoRoot({
      pluginRepoPath: options.pluginRepoPath,
      moduleDir: options.moduleDir,
      cwd: options.cwd,
      env,
      platform,
      exists: options.exists ?? existsSync,
      readFile: options.readFile
    })
    const bundled = paths.join(repoRoot, 'cli', 'orca-skill.mjs')
    if (isFile(bundled)) return bundled
  } catch {
    // Fall through to clear error below.
  }

  throw new SkillSyncError(
    'local_cli_not_installed',
    'Could not find local cli/orca-skill.mjs. Run scripts/install-local.ps1 or set "Plugin repo path" in Loadout settings.'
  )
}

export function createLocalProcessRunner(
  node: ResolvedNode,
  env: Record<string, string | undefined> = process.env
): LocalProcessRunner {
  const childEnv = { ...env, ...(node.envOverrides ?? {}) }

  return (scriptPath, args, { timeoutMs, signal }) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(cancelledError())
        return
      }
      const child = spawn(node.executable, [scriptPath, ...args], {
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
        stop(
          new SkillSyncError(
            'timeout',
            `Local orca-skill did not finish within ${timeoutMs} ms.`,
            { output: formatOutputTail(stderr, stdout) }
          )
        )
      }, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk
        if (stdout.length > MAX_OUTPUT_CHARS) {
          stop(new SkillSyncError('local_command_failed', 'Local orca-skill printed too much output.'))
        }
      })
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-8000)
      })
      child.on('error', (err: Error & { code?: string }) => {
        const code = err.code === 'ENOENT' ? 'node_not_found' : 'local_command_failed'
        stop(new SkillSyncError(code, `Could not run ${node.executable}: ${errorMessageOf(err)}`))
      })
      child.on('close', (exitCode: number | null) => {
        settle(() => resolve({ stdout, stderr, exitCode }))
      })
    })
}

function formatOutputTail(stderr: string, stdout: string): string | undefined {
  const combined = (stderr || stdout).trim()
  if (!combined) return undefined
  return combined
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-15)
    .map((line) => (line.length > 300 ? `${line.slice(0, 300)}...` : line))
    .join('\n')
}

function parseLocalResult(stdout: string): OrcaSkillResult | null {
  const start = stdout.indexOf('{')
  if (start === -1) return null
  try {
    const parsed: unknown = JSON.parse(stdout.slice(start))
    if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
      return parsed as OrcaSkillResult
    }
    return null
  } catch {
    return null
  }
}

const defaultLocalQueue = createSerialQueue()

export async function runLocalSkillCommand(
  target: Pick<TargetInfo, 'path'>,
  command: SkillCommand,
  options: LocalSkillRunOptions
): Promise<OrcaSkillResult> {
  const queue = options.queue ?? defaultLocalQueue
  const argv = buildSkillArgv(command, {
    workspacePath: target.path,
    libraryPath: options.libraryPath
  })

  return queue(async () => {
    const scriptPath = options.runner ? 'orca-skill.mjs' : resolveLocalCliScript(options.resolveCliOptions)
    const runner =
      options.runner ??
      createLocalProcessRunner(
        resolveNodeExecutable(options.resolveNodeOptions),
        options.resolveNodeOptions?.env
      )
    const startedAt = Date.now()
    const outcome = await runner(scriptPath, argv, {
      timeoutMs: options.timeoutMs,
      signal: options.signal
    })
    options.log?.(`local orca-skill ${command.subcommand}: ${Date.now() - startedAt} ms`)

    const payload = parseLocalResult(outcome.stdout)
    if (payload) return payload

    const tail = formatOutputTail(outcome.stderr, outcome.stdout)
    throw new SkillSyncError(
      'local_command_failed',
      `Local orca-skill exited with status ${outcome.exitCode ?? 'null'} without a valid JSON reply.`,
      tail ? { output: tail } : {}
    )
  }, options.signal)
}
