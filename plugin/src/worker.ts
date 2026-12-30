// Trusted worker for Skill Sync. Runs on the Orca desktop client and drives the server's
// `orca-skill` CLI through the client's local `orca` command.

import type { OrcaWorkerApi } from 'orca/worker'
import { errorMessageOf, SkillSyncError } from './errors'
import {
  createOrcaCli,
  createProcessRunner,
  resolveOrcaExecutable,
  type CliRunner
} from './orcaCli'
import type {
  CheckUpdateResult,
  Discovery,
  GlobalResolveResult,
  GlobalSkillResult,
  LocalResult,
  PluginActionResponse,
  ResyncResult,
  SkillError,
  SkillSearchEntry,
  SkillSearchResult,
  SkillsResponse,
  TargetInfo,
  UpdateResult
} from './protocol'
import {
  runLocalSkillCommand,
  type LocalProcessRunner,
  type ResolveLocalCliOptions,
  type ResolveNodeOptions
} from './localCli'
import { createSerialQueue } from './remote'
import { checkUpdate, getInstallInfo, runUpdate, type SelfUpdateOptions } from './selfUpdate'
import {
  runSkillCommand,
  validateAgentIds,
  validateCategory,
  validateInstallToken,
  validateInstallUrl,
  validateModifiedChoice,
  validateSkillName,
  validateSkillNames,
  validateTags,
  validateTrashId,
  type SkillCommand
} from './skills'
import { isWindowsPath, resolveTarget, type EnvironmentCache } from './target'

export type WorkerDeps = {
  /** Returns the runner for the `orcaCliPath` setting; tests pass a fake. */
  createRunner?: (orcaCliPath: string) => CliRunner
  createGitRunner?: (executable: string) => CliRunner
  /** Runs `cli/orca-skill.mjs` directly for local Windows workspaces; tests pass a fake. */
  localRunner?: LocalProcessRunner
  localCliOptions?: Partial<ResolveLocalCliOptions>
  localNodeOptions?: Partial<ResolveNodeOptions>
  selfUpdateOptions?: Partial<SelfUpdateOptions>
  timeoutMs?: number
  pollIntervalMs?: number
  /** Overrides global fetch for skills.sh search; tests pass a fake. */
  fetch?: typeof fetch
  /** Overrides skills.sh base URL (otherwise ORCA_SKILL_SKILLSSH_BASE or https://skills.sh). */
  skillsShBaseUrl?: string
  /** Timeout for skills.sh search in ms (defaults to 10 s). */
  searchTimeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 45_000
/** Downloading a repository may take the server's whole git timeout (120 s). */
const INSTALL_TIMEOUT_MS = 150_000
const DEFAULT_SKILLSSH_BASE = 'https://skills.sh'
const DEFAULT_SEARCH_TIMEOUT_MS = 10_000
const SEARCH_LIMIT = 20

function toSkillError(err: unknown): SkillError {
  if (err instanceof SkillSyncError) {
    return { code: err.code, message: err.message, ...(err.output ? { output: err.output } : {}) }
  }
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : 'internal_error'
  return { code, message: errorMessageOf(err) }
}

/**
 * The array fields the panel reads from each command's result. A failed CLI run does not always
 * produce them: a top-level failure (WORKSPACE_NOT_FOUND, UNKNOWN_COMMAND from an older server CLI,
 * INTERNAL_ERROR) returns only `{ ok, command, workspace, library, errors }`, and an
 * all-or-nothing failure (INVALID_RECORD, INVALID_META) returns them empty.
 */
function resultArrayFields(command: SkillCommand): readonly string[] {
  switch (command.subcommand) {
    case 'ignore-local':
    case 'import-local':
    case 'clear-global':
      return ['results']
    case 'discover':
    case 'list':
      return ['skills']
    case 'enable':
    case 'disable':
      return ['results']
    case 'doctor':
      return ['issues', 'fixed']
    case 'resync':
      return ['synced']
    case 'tags':
      return ['tags']
    case 'remove':
      return ['workspaces']
    case 'global':
      if (command.action === 'resolve') return ['settled']
      if (command.action === 'skill') return ['settled', 'linked', 'removed', 'conflicts', 'workspacesCleaned']
      return ['linked', 'removed', 'conflicts', 'workspacesCleaned']
    case 'install':
      return 'url' in command ? ['candidates'] : ['installed', 'failed']
    case 'trash':
      if (command.action === 'list') return ['items']
      if (command.action === 'empty') return ['deletedIds']
      return []
  }
}

/**
 * Whether a *failed* result still describes what happened per item, so the panel may apply it.
 *
 * v1.0.0 review B#2: the panel used to take any `result` it got. A top-level failure without
 * `skills` crashed the list render; one without `results` threw inside setSkillAgents before
 * `pendingAction` was cleared, leaving every button disabled; `results: []` from INVALID_RECORD
 * kept an optimistic toggle on screen (and in the cache); `issues: []` made doctor report
 * "0 problems" and hide the real error. When this returns false the worker sends only the error.
 */
export function isUsableFailedResult(command: SkillCommand, result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const fields = resultArrayFields(command)
  const record = result as Record<string, unknown>
  // A remove that already moved the skill to .trash/ is a fact the panel must see (it refreshes the
  // list on it), even when no workspace was registered and `workspaces` is empty. Older CLIs report
  // such a remove as failed when an unrelated skill has a global LINK_CONFLICT.
  if (command.subcommand === 'remove' && typeof record.trashedTo === 'string' && record.trashedTo !== '') return true
  // A remove blocked only by edited copies in the global folders lists no workspace; the panel needs
  // `modified` to offer the choice, so that alone makes the result usable.
  if (command.subcommand === 'remove' && Array.isArray(record.modified) && record.modified.length > 0) {
    return Array.isArray(record.workspaces)
  }
  if (!fields.every((field) => Array.isArray(record[field]))) return false
  // Every field empty means the command stopped before touching any item.
  return fields.length === 0 || fields.some((field) => (record[field] as unknown[]).length > 0)
}

function stringSetting(settings: Record<string, unknown>, key: string): string {
  const value = settings[key]
  return typeof value === 'string' ? value : ''
}

function resolveSkillsShBase(override?: string): string {
  const raw = (override ?? process.env.ORCA_SKILL_SKILLSSH_BASE ?? DEFAULT_SKILLSSH_BASE).trim()
  return (raw || DEFAULT_SKILLSSH_BASE).replace(/\/+$/, '')
}

/**
 * Searches skills.sh directly from the worker using global fetch (never the server CLI or a
 * terminal, so local Windows and remote SSH workspaces behave identically). Defensively validates
 * the response shape, drops duplicates, and sorts by install count descending.
 */
async function searchSkillsSh(
  rawQuery: unknown,
  requestSignal: AbortSignal,
  options: { fetchFn?: typeof fetch; baseUrl?: string; timeoutMs?: number }
): Promise<SkillsResponse<SkillSearchResult>> {
  if (typeof rawQuery !== 'string') {
    return {
      ok: false,
      target: null,
      error: { code: 'invalid_input', message: 'query must be a string.' }
    }
  }
  const query = rawQuery.trim()
  if (!query) {
    return { ok: true, target: null, result: { query: '', results: [] } }
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      target: null,
      error: { code: 'search_unreachable', message: 'fetch is not available in this runtime.' }
    }
  }

  const base = resolveSkillsShBase(options.baseUrl)
  const url = `${base}/api/search?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}`
  const timeoutMs = options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS

  // Combine the caller's AbortSignal with a local timeout and always clear the timer on finish.
  const controller = new AbortController()
  let timedOut = false
  const onCallerAbort = () => controller.abort(requestSignal.reason)
  if (requestSignal.aborted) {
    controller.abort(requestSignal.reason)
  } else {
    requestSignal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`skills.sh search timed out after ${timeoutMs} ms`))
  }, timeoutMs)

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    })
    if (!res.ok) {
      return {
        ok: false,
        target: null,
        error: { code: 'search_unreachable', message: `skills.sh returned HTTP ${res.status}.` }
      }
    }

    let data: unknown
    try {
      data = await res.json()
    } catch {
      return {
        ok: false,
        target: null,
        error: { code: 'search_bad_response', message: 'skills.sh returned invalid JSON.' }
      }
    }

    if (!data || typeof data !== 'object' || !Array.isArray((data as { skills?: unknown }).skills)) {
      return {
        ok: false,
        target: null,
        error: { code: 'search_bad_response', message: 'skills.sh response is missing a skills array.' }
      }
    }

    const results: SkillSearchEntry[] = []
    for (const item of (data as { skills: unknown[] }).skills) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (rec.isDuplicate === true) continue
      const name = typeof rec.name === 'string' ? rec.name.trim() : ''
      const source = typeof rec.source === 'string' ? rec.source.trim() : ''
      const skillId = typeof rec.skillId === 'string' ? rec.skillId.trim() : ''
      if (!name || !source || !skillId) continue
      const installs =
        typeof rec.installs === 'number' && Number.isFinite(rec.installs) && rec.installs >= 0
          ? rec.installs
          : 0
      results.push({ name, source, skillId, installs })
    }
    // The skills.sh API does not sort by install count; sort descending here.
    results.sort((a, b) => b.installs - a.installs)
    return { ok: true, target: null, result: { query, results } }
  } catch (err) {
    return {
      ok: false,
      target: null,
      error: {
        code: timedOut ? 'search_timeout' : 'search_unreachable',
        message: errorMessageOf(err)
      }
    }
  } finally {
    clearTimeout(timer)
    requestSignal.removeEventListener('abort', onCallerAbort)
  }
}

export function createActivate(deps: WorkerDeps = {}): (orca: OrcaWorkerApi) => void {
  const createRunner =
    deps.createRunner ??
    ((orcaCliPath: string) => createProcessRunner(resolveOrcaExecutable({ settingPath: orcaCliPath })))

  return (orca) => {
    const queue = createSerialQueue()
    const environmentCache: { current: EnvironmentCache } = { current: null }
    const pathCache = new Map<string, string>()

    /** `command` is null for skills.target, which only resolves. */
    async function handle(
      command: () => SkillCommand | null,
      signal: AbortSignal,
      expectWorkspaceId?: unknown
    ): Promise<SkillsResponse> {
      let target: TargetInfo | null = null
      const startedAt = Date.now()
      try {
        // Validates the panel's input before anything is run.
        const skillCommand = command()
        const { settings } = await orca.host.call('settings.get', {}, { signal })
        // Resolved on first use: a local workspace target needs no CLI.
        let runner: CliRunner | undefined
        const cli = createOrcaCli(async (args, options) => {
          runner ??= createRunner(stringSetting(settings, 'orcaCliPath'))
          const startedAt = Date.now()
          try {
            return await runner(args, options)
          } finally {
            // `orca plugin logs klaycuwy.skill-loadout` shows where a slow request spent its time.
            orca.log(`orca ${args.slice(0, 2).join(' ')}: ${Date.now() - startedAt} ms`)
          }
        })

        const resolved = await resolveTarget({
          host: orca.host,
          cli,
          environment: stringSetting(settings, 'environment'),
          signal,
          // skills.target only needs the focused id: answer without starting any process.
          idOnly: skillCommand === null,
          environmentCache,
          pathCache
        })
        target = resolved.target
        if (resolved.error || !target) return { ok: false, target, error: resolved.error }
        // The panel names the workspace its list shows; if focus moved since, change nothing.
        if (
          typeof expectWorkspaceId === 'string' &&
          expectWorkspaceId &&
          target.workspaceId !== expectWorkspaceId
        ) {
          return {
            ok: false,
            target,
            error: {
              code: 'WORKSPACE_CHANGED',
              message: 'The focused workspace changed since the list was loaded. Nothing was changed.'
            }
          }
        }
        if (!skillCommand) return { ok: true, target }

        const timeoutMs =
          deps.timeoutMs ??
          (skillCommand.subcommand === 'install' || skillCommand.subcommand === 'import-local' ? INSTALL_TIMEOUT_MS : DEFAULT_TIMEOUT_MS)
        const result =
          target.location === 'local' && isWindowsPath(target.path)
            ? await runLocalSkillCommand(target, skillCommand, {
                queue,
                signal,
                timeoutMs,
                log: (message) => orca.log(message),
                runner: deps.localRunner,
                resolveCliOptions: {
                  pluginRepoPath: stringSetting(settings, 'pluginRepoPath'),
                  ...deps.localCliOptions
                },
                resolveNodeOptions: deps.localNodeOptions
              })
            : await runSkillCommand(target, skillCommand, {
                cli,
                queue,
                signal,
                timeoutMs,
                pollIntervalMs: deps.pollIntervalMs,
                serverCliPath: stringSetting(settings, 'serverCliPath'),
                log: (message) => orca.log(message)
              })
        orca.log(`orca-skill ${skillCommand.subcommand}: ${Date.now() - startedAt} ms in all`)
        if (result.ok) return { ok: true, target, result }
        const errors = result.errors ?? []
        return {
          ok: false,
          target,
          // Only per-item failures carry a result the panel can apply; see isUsableFailedResult.
          ...(isUsableFailedResult(skillCommand, result) ? { result } : {}),
          error: {
            code: errors[0]?.code ?? 'orca_skill_failed',
            message: errors.map((e) => e.message).join('\n') || 'orca-skill reported a failure.'
          }
        }
      } catch (err) {
        return { ok: false, target, error: toSkillError(err) }
      }
    }

    orca.panels.handle('skills.target', (_input, { signal }) => handle(() => null, signal))
    orca.panels.handle('skills.discover', (input, { signal }) =>
      handle(() => ({ subcommand: 'discover' }), signal, input?.workspaceId) as Promise<SkillsResponse<Discovery>>
    )
    orca.panels.handle('skills.local', (input, { signal }) =>
      handle(() => {
        const { action, choices } = input as { action: unknown; choices: unknown }
        if ((action !== 'ignore-local' && action !== 'import-local' && action !== 'clear-global') ||
            !Array.isArray(choices) || !choices.length) {
          throw new SkillSyncError('invalid_input', 'Invalid local skill selection.')
        }
        return { subcommand: action, choices: choices.map((choice) =>
          JSON.stringify({ ...choice, name: validateSkillName(choice.name) })
        ) }
      }, signal, input?.workspaceId) as Promise<SkillsResponse<LocalResult>>
    )
    orca.panels.handle('skills.list', (_input, { signal }) =>
      handle(() => ({ subcommand: 'list' }), signal)
    )
    for (const subcommand of ['enable', 'disable'] as const) {
      orca.panels.handle(`skills.${subcommand}`, (input, { signal }) =>
        handle(
          () => ({
            subcommand,
            names: validateSkillNames((input as { names?: unknown } | null)?.names),
            // Only `enable` can put the library version back.
            modified: subcommand === 'enable' && (input as { modified?: unknown } | null)?.modified === 'restore'
              ? 'restore' as const
              : validateModifiedChoice((input as { modified?: unknown } | null)?.modified)
          }),
          signal,
          (input as { workspaceId?: unknown } | null)?.workspaceId
        )
      )
    }
    orca.panels.handle('skills.setAgents', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { name?: unknown; agents?: unknown; modified?: unknown }
        const modified = validateModifiedChoice(raw.modified)
        const name = validateSkillName(raw.name)
        const agents = validateAgentIds(raw.agents)
        if (agents.length === 0) {
          return { subcommand: 'disable', names: [name], modified }
        }
        return { subcommand: 'enable', names: [name], agents, modified }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId)
    )
    // Library-level changes pass the panel's workspace id too, so a run is refused when focus
    // moved to another workspace (maybe on another host, with another library) since the panel
    // loaded its list (v1.0.0 review B#1).
    orca.panels.handle('skills.setGlobalCategory', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { category?: unknown; global?: unknown }
        const category = validateCategory(raw.category)
        if (typeof raw.global !== 'boolean') {
          throw new SkillSyncError('invalid_input', 'global must be a boolean.')
        }
        return { subcommand: 'global', action: 'set', category, global: raw.global }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId)
    )
    orca.panels.handle('skills.resolveGlobal', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { name?: unknown; modified?: unknown }
        const modified = raw.modified === 'restore' ? 'restore' : validateModifiedChoice(raw.modified)
        if (!modified) throw new SkillSyncError('invalid_input', 'modified must be "trash" or "keep".')
        return { subcommand: 'global', action: 'resolve', name: validateSkillName(raw.name), modified }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId) as Promise<SkillsResponse<GlobalResolveResult>>
    )
    orca.panels.handle('skills.globalSkill', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { name?: unknown; on?: unknown; modified?: unknown }
        if (typeof raw.on !== 'boolean') throw new SkillSyncError('invalid_input', 'on must be a boolean.')
        const modified = validateModifiedChoice(raw.modified)
        return { subcommand: 'global', action: 'skill', name: validateSkillName(raw.name), off: !raw.on, modified }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId) as Promise<SkillsResponse<GlobalSkillResult>>
    )
    orca.panels.handle('skills.doctor', (input, { signal }) =>
      handle(
        () => ({
          subcommand: 'doctor',
          fix: (input as { fix?: unknown } | null)?.fix === true,
          modified: validateModifiedChoice((input as { modified?: unknown } | null)?.modified)
        }),
        signal,
        (input as { workspaceId?: unknown } | null)?.workspaceId
      )
    )
    orca.panels.handle('skills.resync', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { stale?: unknown; names?: unknown }
        const names = raw.names !== undefined ? validateSkillNames(raw.names) : undefined
        return {
          subcommand: 'resync',
          stale: raw.stale === true,
          ...(names ? { names } : {})
        }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId) as Promise<SkillsResponse<ResyncResult>>
    )
    orca.panels.handle('skills.setTags', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { name?: unknown; tags?: unknown }
        return {
          subcommand: 'tags',
          name: validateSkillName(raw.name),
          tags: validateTags(raw.tags)
        }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId)
    )
    orca.panels.handle('skills.remove', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { name?: unknown; dryRun?: unknown; modified?: unknown }
        return {
          subcommand: 'remove',
          name: validateSkillName(raw.name),
          dryRun: raw.dryRun === true,
          modified: validateModifiedChoice(raw.modified)
        }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId)
    )
    orca.panels.handle('skills.trashList', (input, { signal }) =>
      handle(
        () => ({ subcommand: 'trash', action: 'list' }),
        signal,
        (input as { workspaceId?: unknown } | null)?.workspaceId
      )
    )
    orca.panels.handle('skills.trashRestore', (input, { signal }) =>
      handle(
        () => {
          const raw = (input ?? {}) as { id?: unknown; replace?: unknown }
          return {
            subcommand: 'trash',
            action: 'restore',
            id: validateTrashId(raw.id),
            replace: raw.replace === true
          }
        },
        signal,
        (input as { workspaceId?: unknown } | null)?.workspaceId
      )
    )
    orca.panels.handle('skills.trashDelete', (input, { signal }) =>
      handle(
        () => {
          const raw = (input ?? {}) as { id?: unknown }
          return {
            subcommand: 'trash',
            action: 'delete',
            id: validateTrashId(raw.id)
          }
        },
        signal,
        (input as { workspaceId?: unknown } | null)?.workspaceId
      )
    )
    orca.panels.handle('skills.trashEmpty', (input, { signal }) =>
      handle(
        () => ({ subcommand: 'trash', action: 'empty' }),
        signal,
        (input as { workspaceId?: unknown } | null)?.workspaceId
      )
    )

    orca.panels.handle('skills.installScan', (input, { signal }) =>
      handle(
        () => ({
          subcommand: 'install',
          url: validateInstallUrl((input as { url?: unknown } | null)?.url)
        }),
        signal,
        (input as { workspaceId?: unknown } | null)?.workspaceId
      )
    )
    orca.panels.handle('skills.install', (input, { signal }) =>
      handle(() => {
        const raw = (input ?? {}) as { token?: unknown; names?: unknown; replace?: unknown }
        return {
          subcommand: 'install',
          from: validateInstallToken(raw.token),
          names: validateSkillNames(raw.names),
          replace: raw.replace === true
        }
      }, signal, (input as { workspaceId?: unknown } | null)?.workspaceId)
    )
    // Direct worker-side catalog search (no terminal, no server CLI, works on local & remote alike).
    orca.panels.handle('skills.search', (input, { signal }) =>
      searchSkillsSh((input as { query?: unknown } | null)?.query, signal, {
        fetchFn: deps.fetch,
        baseUrl: deps.skillsShBaseUrl,
        timeoutMs: deps.searchTimeoutMs
      })
    )

    async function handlePluginAction<T>(
      action: (options: SelfUpdateOptions) => Promise<T>,
      signal: AbortSignal
    ): Promise<PluginActionResponse<T>> {
      try {
        const { settings } = await orca.host.call('settings.get', {}, { signal })
        const result = await action({
          pluginRepoPath: stringSetting(settings, 'pluginRepoPath'),
          createRunner: deps.createGitRunner,
          signal,
          ...deps.selfUpdateOptions
        })
        return { ok: true, result }
      } catch (err) {
        return { ok: false, error: toSkillError(err) }
      }
    }

    // How this copy was installed: the panel hides its git self-update for a catalog install,
    // which Orca updates itself. Never throws; a probe failure means "assume a dev clone".
    orca.panels.handle('plugin.info', () => {
      try {
        return getInstallInfo(deps.selfUpdateOptions)
      } catch {
        return { selfUpdate: true, version: null }
      }
    })
    orca.panels.handle('plugin.checkUpdate', (_input, { signal }) =>
      handlePluginAction<CheckUpdateResult>(checkUpdate, signal)
    )
    orca.panels.handle('plugin.update', (_input, { signal }) =>
      handlePluginAction<UpdateResult>(runUpdate, signal)
    )
  }
}

export default createActivate()
