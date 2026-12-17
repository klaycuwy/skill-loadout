import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cancelledError, errorMessageOf, SkillSyncError } from './errors'
import type { CliRunOptions, CliRunOutcome, CliRunner } from './orcaCli'
import type { CheckUpdateResult, UpdateCommit, UpdateResult } from './protocol'

const GIT_FAST_TIMEOUT_MS = 15_000
const GIT_NETWORK_TIMEOUT_MS = 60_000
const MAX_OUTPUT_CHARS = 4 * 1024 * 1024
const ORIGIN_RE = /(?:^|[/:])(?:skill-loadout|orca-skill-sync)(?:\.git)?$/i
const DEFAULT_REPO_DIRS = ['skill-loadout', 'orca-skill-sync'] as const

export type FindRepoOptions = {
  pluginRepoPath?: string
  moduleDir?: string | null
  /** Ignored: kept only for caller compatibility; cwd is never walked (v1.0.0 review D4). */
  cwd?: string
  env?: Record<string, string | undefined>
  platform?: string
  exists?: (path: string) => boolean
  readFile?: (path: string) => string
}

export type ResolveGitOptions = {
  env?: Record<string, string | undefined>
  platform?: string
  isExecutable?: (path: string) => boolean
}

export type SelfUpdateOptions = FindRepoOptions &
  ResolveGitOptions & {
    createRunner?: (executable: string) => CliRunner
    signal?: AbortSignal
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

export function resolveGitExecutable(options: ResolveGitOptions = {}): string {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const windows = platform === 'win32'
  const paths = windows ? win32 : posix
  const isExecutable = options.isExecutable ?? defaultIsExecutable(platform)

  const pathDirs = (envValue(env, 'PATH', platform) ?? '')
    .split(windows ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => paths.isAbsolute(dir))

  const name = windows ? 'git.exe' : 'git'
  for (const dir of pathDirs) {
    const candidate = paths.join(dir, name)
    if (isExecutable(candidate)) return candidate
  }

  if (windows) {
    const programFiles = envValue(env, 'ProgramFiles', platform)
    if (programFiles) {
      const candidate = win32.join(programFiles, 'Git', 'cmd', 'git.exe')
      if (isExecutable(candidate)) return candidate
    }
  }

  throw new SkillSyncError('git_not_found', 'Git executable was not found on PATH.')
}

export function createGitRunner(
  executable: string,
  env: Record<string, string | undefined> = process.env
): CliRunner {
  const childEnv = { ...env, GIT_TERMINAL_PROMPT: '0' }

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

      const onAbort = (): void => {
        child.kill()
        settle(() => reject(cancelledError()))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        child.kill()
        settle(() =>
          reject(new SkillSyncError('timeout', `git timed out after ${Math.round(timeoutMs / 1000)}s.`))
        )
      }, timeoutMs)

      child.stdout?.on('data', (chunk: Buffer | string) => {
        if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk.toString()
      })
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk.toString()
      })
      child.on('error', (err) => {
        settle(() =>
          reject(new SkillSyncError('git_failed', `Failed to run git: ${errorMessageOf(err)}`))
        )
      })
      child.on('close', (exitCode) => {
        settle(() => resolve({ stdout, stderr, exitCode }))
      })
    })
}

function defaultModuleDir(): string | null {
  try {
    return dirname(fileURLToPath(import.meta.url))
  } catch {
    return null
  }
}

export function findPluginRepoRoot(options: FindRepoOptions = {}): string {
  const platform = options.platform ?? process.platform
  const paths = platform === 'win32' ? win32 : posix
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const readFile = options.readFile ?? ((p: string) => readFileSync(p, 'utf8'))

  const isPluginRepo = (dir: string): boolean => {
    if (!exists(paths.join(dir, '.git'))) return false
    const manifestPath = paths.join(dir, 'plugin', 'orca-plugin.json')
    if (!exists(manifestPath)) return false
    try {
      const parsed = JSON.parse(readFile(manifestPath)) as { id?: unknown }
      return parsed?.id === 'skill-sync'
    } catch {
      return false
    }
  }

  const walkUp = (start: string | null | undefined): string | null => {
    if (!start) return null
    let current = paths.resolve(start)
    for (;;) {
      if (isPluginRepo(current)) return current
      const parent = paths.dirname(current)
      if (parent === current) return null
      current = parent
    }
  }

  const setting = (options.pluginRepoPath ?? '').trim().replace(/^"(.*)"$/, '$1')
  if (setting) {
    if (isPluginRepo(setting)) return setting
    throw new SkillSyncError(
      'plugin_repo_not_found',
      `The "Plugin repo path" setting does not point to a skill-loadout clone: ${setting}.`
    )
  }

  const moduleDir = options.moduleDir === undefined ? defaultModuleDir() : options.moduleDir
  const fromModule = walkUp(moduleDir)
  if (fromModule) return fromModule

  // Do not walk up from process.cwd() (v1.0.0 review D4): an untrusted workspace with a
  // spoofed .git + plugin/orca-plugin.json must not be treated as the plugin repo or
  // supply cli/orca-skill.mjs to localCli.ts.

  const userProfile = envValue(env, 'USERPROFILE', platform)?.trim()
  if (userProfile) {
    for (const dirName of DEFAULT_REPO_DIRS) {
      const candidate = win32.join(userProfile, dirName)
      if (isPluginRepo(candidate)) return candidate
    }
  }

  const home = envValue(env, 'HOME', platform)?.trim()
  if (home) {
    for (const dirName of DEFAULT_REPO_DIRS) {
      const candidate = posix.join(home, dirName)
      if (isPluginRepo(candidate)) return candidate
    }
  }

  throw new SkillSyncError(
    'plugin_repo_not_found',
    'Could not find the Skill Loadout git repository. Set "Plugin repo path" in the Skill Loadout plugin settings.'
  )
}

function stderrTail(outcome: CliRunOutcome): string {
  const raw = (outcome.stderr || outcome.stdout).trim()
  if (!raw) return ''
  const lines = raw.split(/\r?\n/)
  return lines.slice(-10).join('\n')
}

async function runGitOrThrow(
  runner: CliRunner,
  root: string,
  args: readonly string[],
  options: CliRunOptions,
  errorCode = 'git_failed'
): Promise<string> {
  const outcome = await runner(['-C', root, ...args], options)
  if (outcome.exitCode !== 0) {
    const tail = stderrTail(outcome)
    throw new SkillSyncError(
      errorCode,
      `git ${args[0]} failed (exit ${outcome.exitCode ?? 'null'}).`,
      tail ? { output: tail } : {}
    )
  }
  return outcome.stdout
}

async function inspectRepo(options: SelfUpdateOptions): Promise<{
  root: string
  runner: CliRunner
  status: CheckUpdateResult
  changedFiles: string[]
}> {
  const root = findPluginRepoRoot(options)
  const executable = resolveGitExecutable(options)
  const runner = options.createRunner
    ? options.createRunner(executable)
    : createGitRunner(executable, options.env)
  const signal = options.signal

  const remoteOut = await runner(['-C', root, 'remote', 'get-url', 'origin'], {
    timeoutMs: GIT_FAST_TIMEOUT_MS,
    signal
  })
  const originUrl = remoteOut.stdout.trim().replace(/\/+$/, '')
  if (remoteOut.exitCode !== 0 || !ORIGIN_RE.test(originUrl)) {
    throw new SkillSyncError(
      'plugin_repo_mismatch',
      `The origin remote (${originUrl || 'none'}) is not skill-loadout.`,
      stderrTail(remoteOut) ? { output: stderrTail(remoteOut) } : {}
    )
  }

  const branch = (
    await runGitOrThrow(runner, root, ['rev-parse', '--abbrev-ref', 'HEAD'], {
      timeoutMs: GIT_FAST_TIMEOUT_MS,
      signal
    })
  ).trim()
  if (!branch || branch === 'HEAD') {
    throw new SkillSyncError(
      'plugin_repo_upstream_mismatch',
      'The plugin repository is in detached HEAD state and cannot be updated automatically.'
    )
  }

  // Verify the current branch's upstream remote is actually `origin` (validated above)
  // so `runUpdate` never pulls from an unverified remote (v1.0.0 review D4).
  const upstreamRemoteOut = await runner(
    ['-C', root, 'config', '--get', '--', `branch.${branch}.remote`],
    { timeoutMs: GIT_FAST_TIMEOUT_MS, signal }
  )
  const upstreamRemote = upstreamRemoteOut.stdout.trim()
  if (upstreamRemoteOut.exitCode !== 0 || upstreamRemote !== 'origin') {
    throw new SkillSyncError(
      'plugin_repo_upstream_mismatch',
      `Branch ${branch} tracks remote "${upstreamRemote || 'none'}" instead of "origin". Automatic updates only pull from origin.`
    )
  }

  await runGitOrThrow(runner, root, ['fetch', '--quiet', 'origin'], {
    timeoutMs: GIT_NETWORK_TIMEOUT_MS,
    signal
  })

  const head = (
    await runGitOrThrow(runner, root, ['rev-parse', '--short', 'HEAD'], {
      timeoutMs: GIT_FAST_TIMEOUT_MS,
      signal
    })
  ).trim()

  const upstream = (
    await runGitOrThrow(runner, root, ['rev-parse', '--abbrev-ref', '@{u}'], {
      timeoutMs: GIT_FAST_TIMEOUT_MS,
      signal
    })
  ).trim()

  const countsRaw = (
    await runGitOrThrow(runner, root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], {
      timeoutMs: GIT_FAST_TIMEOUT_MS,
      signal
    })
  ).trim()
  const [aheadRaw, behindRaw] = countsRaw.split(/\s+/)
  const ahead = Number.parseInt(aheadRaw ?? '0', 10) || 0
  const behind = Number.parseInt(behindRaw ?? '0', 10) || 0

  const porcelain = await runGitOrThrow(runner, root, ['status', '--porcelain'], {
    timeoutMs: GIT_FAST_TIMEOUT_MS,
    signal
  })
  const changedFiles = porcelain
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => (line.length > 3 ? line.slice(3).trim() : line.trim()))

  return {
    root,
    runner,
    status: {
      root,
      branch,
      head,
      upstream,
      behind,
      ahead,
      dirty: changedFiles.length > 0
    },
    changedFiles
  }
}

export async function checkUpdate(options: SelfUpdateOptions = {}): Promise<CheckUpdateResult> {
  const { status } = await inspectRepo(options)
  return status
}

export async function runUpdate(options: SelfUpdateOptions = {}): Promise<UpdateResult> {
  const { root, runner, status, changedFiles } = await inspectRepo(options)
  const signal = options.signal

  if (status.dirty) {
    const preview = changedFiles.slice(0, 10)
    throw new SkillSyncError(
      'plugin_repo_dirty',
      'Local changes exist in the plugin repository.',
      { output: preview.join('\n') }
    )
  }

  if (status.ahead > 0) {
    throw new SkillSyncError(
      'plugin_repo_diverged',
      `Local branch ${status.branch} is ${status.ahead} commit(s) ahead of ${status.upstream}.`
    )
  }

  if (status.behind === 0) {
    return { updated: false, head: status.head }
  }

  const from = status.head
  // Pull explicitly from the validated `origin` remote rather than relying on implicit upstream
  // resolution (v1.0.0 review D4). The remote branch is the one the local branch tracks
  // (`@{u}` = origin/<name>), which need not have the same name as the local branch.
  const remoteBranch = status.upstream.startsWith('origin/')
    ? status.upstream.slice('origin/'.length)
    : status.branch
  await runGitOrThrow(runner, root, ['pull', '--ff-only', '--', 'origin', remoteBranch], {
    timeoutMs: GIT_NETWORK_TIMEOUT_MS,
    signal
  })

  const to = (
    await runGitOrThrow(runner, root, ['rev-parse', '--short', 'HEAD'], {
      timeoutMs: GIT_FAST_TIMEOUT_MS,
      signal
    })
  ).trim()

  const logRaw = await runGitOrThrow(
    runner,
    root,
    ['log', '--format=%h%x09%s', '-n', '20', `${from}..${to}`],
    { timeoutMs: GIT_FAST_TIMEOUT_MS, signal }
  )
  const commits: UpdateCommit[] = logRaw
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(0, 20)
    .map((line) => {
      const tab = line.indexOf('\t')
      return tab === -1
        ? { hash: line, subject: '' }
        : { hash: line.slice(0, tab), subject: line.slice(tab + 1) }
    })

  return { updated: true, from, to, commits }
}
