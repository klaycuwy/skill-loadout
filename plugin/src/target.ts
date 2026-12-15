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
}

export type EnvironmentCache = { at: number; environments: SavedEnvironment[] } | null
/** How long a saved-environment list is reused. */
export const ENVIRONMENT_CACHE_MS = 10 * 60 * 1000

const ENVIRONMENT_LIST_TIMEOUT_MS = 15_000

/** Workspace ids look like "<repoId>::<path>"; returns the path part, or null. */
export function pathFromWorkspaceId(id: string): string | null {
  const at = id.lastIndexOf('::')
  if (at === -1) return null
  const path = id.slice(at + 2)
  return path.startsWith('/') || isWindowsPath(path) ? path : null
}

function isWindowsPath(path: string): boolean {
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

  const target: TargetInfo = {
    workspaceId: id,
    name: context.displayName || row?.name || '',
    path,
    location: local ? 'local' : 'remote',
    environment: null,
    environmentName: null
  }

  if (!path) {
    return fail(target, 'workspace_path_unknown', `No folder path is known for workspace "${id}".`)
  }
  if (isWindowsPath(path)) {
    return fail(
      target,
      'unsupported_workspace',
      'Skill Sync manages workspaces on a Linux or macOS server. Focus a server workspace.'
    )
  }
  if (hasControlCharacters(path)) {
    return fail(target, 'invalid_path', `Workspace path contains control characters: ${JSON.stringify(path)}`)
  }
  if (local || options.idOnly) return { target }

  const setting = options.environment?.trim()
  if (setting) {
    return { target: { ...target, environment: setting, environmentName: setting } }
  }

  const environments = await listEnvironments(cli, signal, options.environmentCache)
  if (environments.length === 0) {
    return fail(target, 'environment_not_found', 'This machine has no saved Orca server environment.')
  }
  if (environments.length > 1) {
    const names = environments.map((e) => e.name ?? e.id ?? '?').join(', ')
    return fail(
      target,
      'environment_ambiguous',
      `Several Orca servers are saved (${names}). Set "Server environment" in the Skill Sync plugin settings to one of them.`
    )
  }
  const only = environments[0]
  const selector = only.id || only.name
  if (!selector) {
    throw new SkillSyncError('orca_cli_failed', 'The saved environment has neither an id nor a name.')
  }
  return { target: { ...target, environment: selector, environmentName: only.name || selector } }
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
