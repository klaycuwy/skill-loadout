// Works out which workspace, environment and server path a panel request acts on.

import type { OrcaWorkerApi } from 'orca/worker'
import { SkillSyncError } from './errors'
import type { OrcaCli } from './orcaCli'
import type { SkillError, TargetInfo } from './protocol'
import { hasControlCharacters } from './shell'

export type ResolvedTarget = { target: TargetInfo | null; error?: SkillError }

export type ResolveTargetOptions = {
  host: OrcaWorkerApi['host']
  cli: OrcaCli
  /** The `environment` plugin setting. */
  environment?: string
  signal?: AbortSignal
  /** Stop before the environment lookup: enough to learn which workspace is focused, runs no CLI. */
  idOnly?: boolean
  /** Remembers `orca environment list` between requests; each lookup otherwise starts a process. */
  environmentCache?: { current: EnvironmentCache }
  /** Server paths already looked up by workspace id; a workspace's folder never moves. */
  pathCache?: Map<string, string>
}

export type EnvironmentCache = { at: number; environments: SavedEnvironment[] } | null
/** How long a saved-environment list is reused. */
export const ENVIRONMENT_CACHE_MS = 10 * 60 * 1000

const ENVIRONMENT_LIST_TIMEOUT_MS = 15_000
const WORKTREE_SHOW_TIMEOUT_MS = 20_000
const PATH_CACHE_MAX = 200

/** Workspace ids look like "<repoId>::<path>"; returns the path part, or null. */
export function pathFromWorkspaceId(id: string): string | null {
  const at = id.lastIndexOf('::')
  if (at === -1) return null
  const path = id.slice(at + 2)
  return path.startsWith('/') || isWindowsPath(path) ? path : null
}

/**
 * The `--worktree` selector for a workspace id. Newer Orca names workspaces `identity:<key>`, and
 * folders are `folder:<id>`: both are selectors already, and `id:` in front of them is refused.
 */
export function worktreeSelector(id: string): string {
  return /^(?:identity|folder):/.test(id) ? id : `id:${id}`
}

export function isWindowsPath(path: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)
}

type SavedEnvironment = { id?: string; name?: string }

export async function resolveTarget(options: ResolveTargetOptions): Promise<ResolvedTarget> {
  const { host, cli, signal } = options
  const context = await host.call('workspace.readContext', undefined, { signal })
  const id = context?.workspaceId
  if (!context || !id) {
    return fail(null, 'no_focused_workspace', 'No workspace is focused in Orca. Focus one and try again.')
  }

  const listed = await host.call('workspace.list', undefined, { signal })
  const row = listed.workspaces.find((w) => w.id === id)
  // A client paired to a server does not list the server's workspaces, so a missing row is remote.
  // Local and SSH rows belong to this machine's own Orca.
  const local = row !== undefined && !row.hostId?.startsWith('runtime:')
  const path = (local ? row.path : pathFromWorkspaceId(id) || row?.path) || ''

  let target: TargetInfo = {
    workspaceId: id,
    name: context.displayName || row?.name || '',
    path,
    location: local ? 'local' : 'remote',
    environment: null,
    environmentName: null
  }

  // A remote id that does not carry its path (newer `identity:` ids) is looked up on the server
  // below, once its environment is known. skills.target only needs the id.
  if (!path && (local || options.idOnly)) {
    return options.idOnly ? { target } : unknownPath(target)
  }
  if (path) {
    const invalid = checkPath(target)
    if (invalid) return invalid
  }
  if (local || options.idOnly) return { target }

  const setting = options.environment?.trim()
  if (setting) {
    target = { ...target, environment: setting, environmentName: setting }
  } else {
    // Orca names the server of a `runtime:` workspace; use it when it is one of the saved ones,
    // so that several saved servers need no setting.
    const own = row?.hostId?.startsWith('runtime:') ? row.hostId.slice('runtime:'.length) : ''
    let environments = await listEnvironments(cli, signal, options.environmentCache)
    let match = own ? environments.find((e) => e.id === own) : undefined
    // A list kept from earlier may predate this server: read it again, once.
    if (own && !match && options.environmentCache?.current) {
      options.environmentCache.current = null
      environments = await listEnvironments(cli, signal, options.environmentCache)
      match = environments.find((e) => e.id === own)
    }
    if (match) {
      // Only an answer that names this server is kept.
      if (options.environmentCache) options.environmentCache.current = { at: Date.now(), environments }
      environments = [match]
    }
    if (environments.length === 0) {
      return fail(target, 'environment_not_found', 'This machine has no saved Orca server environment.')
    }
    if (environments.length > 1) {
      const names = environments.map((e) => e.name ?? e.id ?? '?').join(', ')
      return fail(
        target,
        'environment_ambiguous',
        `Several Orca servers are saved (${names}). Set "Server environment" in the Skill Loadout plugin settings to one of them.`
      )
    }
    const only = environments[0]
    const selector = only.id || only.name
    if (!selector) {
      throw new SkillSyncError('orca_cli_failed', 'The saved environment has neither an id nor a name.')
    }
    target = { ...target, environment: selector, environmentName: only.name || selector }
  }

  if (target.path) return { target }
  const looked = await lookUpPath(cli, id, target.environment, signal, options.pathCache)
  if (!looked) return unknownPath(target)
  target = { ...target, path: looked }
  return checkPath(target) ?? { target }
}

function unknownPath(target: TargetInfo): ResolvedTarget {
  return fail(target, 'workspace_path_unknown', `No folder path is known for workspace "${target.workspaceId}".`)
}

function checkPath(target: TargetInfo): ResolvedTarget | null {
  const { path } = target
  if (target.location !== 'local' && isWindowsPath(path)) {
    return fail(
      target,
      'unsupported_workspace',
      'Skill Loadout manages local workspaces and remote Linux server workspaces. Remote Windows servers are not supported.'
    )
  }
  if (hasControlCharacters(path)) {
    return fail(target, 'invalid_path', `Workspace path contains control characters: ${JSON.stringify(path)}`)
  }
  return null
}

/** Asks the server where a workspace lives. Null when it does not know the workspace. */
async function lookUpPath(
  cli: OrcaCli,
  id: string,
  environment: string | null,
  signal: AbortSignal | undefined,
  cache: Map<string, string> | undefined
): Promise<string | null> {
  const key = `${environment ?? ''}\n${id}`
  const cached = cache?.get(key)
  if (cached) return cached
  let result: { worktree?: { path?: unknown } } | null
  try {
    result = (await cli.call(
      [
        'worktree',
        'show',
        ...(environment ? ['--environment', environment] : []),
        '--worktree',
        worktreeSelector(id)
      ],
      { timeoutMs: WORKTREE_SHOW_TIMEOUT_MS, signal }
    )) as { worktree?: { path?: unknown } } | null
  } catch (err) {
    // A refusal means the server does not know this id; anything else (offline, timeout) is shown.
    if (err instanceof SkillSyncError && err.rejected) return null
    throw err
  }
  const path = result?.worktree?.path
  if (typeof path !== 'string' || path === '') return null
  if (cache) {
    cache.set(key, path)
    if (cache.size > PATH_CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }
  return path
}

async function listEnvironments(
  cli: OrcaCli,
  signal: AbortSignal | undefined,
  cache: { current: EnvironmentCache } | undefined
): Promise<SavedEnvironment[]> {
  const cached = cache?.current
  if (cached && Date.now() - cached.at < ENVIRONMENT_CACHE_MS) return cached.environments
  const result = (await cli.call(['environment', 'list'], {
    timeoutMs: ENVIRONMENT_LIST_TIMEOUT_MS,
    signal
  })) as { environments?: SavedEnvironment[] } | null
  const environments = result?.environments
  if (!Array.isArray(environments)) {
    throw new SkillSyncError('orca_cli_failed', '`orca environment list` returned no list.')
  }
  // Only a single, usable answer is kept: an empty or ambiguous list should be re-read next time.
  if (cache && environments.length === 1) cache.current = { at: Date.now(), environments }
  return environments
}

function fail(target: TargetInfo | null, code: string, message: string): ResolvedTarget {
  return { target, error: { code, message } }
}
