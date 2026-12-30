// Panel <-> worker protocol for Skill Sync. Result shapes follow docs/cli-protocol.md
// and the T7 per-agent / global-category contract.

export const AGENT_IDS = ['claude', 'antigravity', 'codebuddy', 'codex'] as const
export type AgentId = (typeof AGENT_IDS)[number]

export type AgentDef = {
  id: AgentId
  label: string
  dirs: string[]
}

export type TargetInfo = {
  workspaceId: string
  name: string
  /** Folder on the host that owns the workspace. */
  path: string
  location: 'local' | 'remote'
  /** `--environment` value for the local `orca` CLI; null for local workspaces. */
  environment: string | null
  environmentName: string | null
}

export type SkillError = {
  code: string
  message: string
  /** Last lines read from the remote terminal. */
  output?: string
}

export type CliError = { code: string; message: string; name?: string; path?: string }

/**
 * What to do with a copy the user edited: move it to the recycle bin (restorable), or leave it in
 * place as the project's own folder that this tool no longer manages.
 */
export type ModifiedChoice = 'trash' | 'keep'

/** `restore`: move the edited copy to the recycle bin and put the library version back in its place. */
export type RestoreChoice = ModifiedChoice | 'restore'

/** What happened to an edited copy. */
export type SettledCopy = { action: 'trashed' | 'kept'; path: string; trashId?: string }

export type LinkInfo = {
  status: 'linked' | 'missing' | 'conflict' | 'broken'
  mode?: 'symlink' | 'mirror'
  hardlinked?: boolean
  path: string
  // 'shared': the target folder is the same physical folder as another target (e.g. .agents/skills
  // is a symlink to .claude/skills); the CLI manages the entry only through that other folder.
  action?: 'created' | 'unchanged' | 'removed' | 'absent' | 'conflict' | 'skipped_conflict' | 'error' | 'shared' | 'trashed' | 'kept'
  /** The managed copy here was edited by the user; it is never overwritten or removed without a choice. */
  userModified?: boolean
  /**
   * Set when this folder is the same physical folder as another target (Orca's bot folders:
   * `.claude/skills` and `.agents/skills` both link to one folder); the other target's dir.
   * The entry is shown here only because the other folder holds it: the state reported is that
   * folder's, so a UI must not count it a second time or call it a leftover.
   */
  aliasOf?: string
  /** An unmarked folder that only holds library files: maybe left by an interrupted removal, never deleted. */
  possibleLeftover?: boolean
  target?: string
  detail?: string
}

export type SkillRecord = {
  path: string
  exists: boolean
  version: number
  /** v2 maps skill name -> canonical agent ids; v1 (legacy) was string[]. */
  enabled: Record<string, AgentId[]> | string[]
}

export type OrcaSkillResult = {
  ok: boolean
  command: string | null
  workspace: string
  library: string
  errors: CliError[]
}

export type SkillItem = {
  name: string
  displayName?: string
  description?: string
  path: string
  enabled: boolean
  agents?: AgentId[]
  global?: boolean
  /** Turned off globally on its own, whatever its categories say (`global` is then false). */
  globalOff?: boolean
  globalTargets?: { id: string; agents: string[]; explicit: boolean }[]
  globalLinks?: Record<string, LinkInfo>
  links: Record<string, LinkInfo>
  tags?: string[]
  fileCount?: number
  /** Recorded install source (e.g. GitHub owner/repo) when available from library metadata. */
  source?: { type?: string; repo?: string }
}

export type LocalSource = {
  scope: 'workspace' | 'global'
  path: string
  folder: string
  agents: string[]
  description: string
  hash?: string
  ignored?: boolean
  /** A global folder reaches this copy and the skill is turned off globally: not to be imported. */
  blocked?: 'global-off'
  /** Stored in the focused Bot's own `skills/` folder: offered for import, never prompted about. */
  botOwn?: boolean
}

export type LocalSkill = {
  name: string
  revision: string
  sources: LocalSource[]
  differs: boolean
  libraryHash?: string
  category?: boolean
  blocked?: 'invalid' | 'category' | 'marker' | 'orca' | 'global-off'
  ignored: boolean
}

export type LocalChoice = { name: string; revision?: string; main?: number; undo?: boolean; target?: string }
export type LocalAction = 'ignore-local' | 'import-local' | 'clear-global'
export type LocalResult = OrcaSkillResult & { results: { name: string; ok: boolean }[] }
export type Discovery = OrcaSkillResult & { skills: LocalSkill[] }

export type ListResult = OrcaSkillResult & {
  /** Version of the `orca-skill` that answered; tools older than 1.3.4 do not send it. */
  cliVersion?: string
  /** The CLI knows `global skill <name> off|on`; absent from older ones. */
  canGlobalOff?: boolean
  /** The CLI knows `--modified restore`; absent from older ones. */
  canRestore?: boolean
  canDiscover?: boolean
  /** Skills with at least one stale mirror across registered workspaces or global targets. */
  staleMirrors?: string[]
  targets: { id: string; dir: string; agents: string[]; mode?: 'symlink' | 'mirror' }[]
  agents?: AgentDef[]
  installedAgents?: AgentId[]
  globalCategories?: string[]
  record: SkillRecord
  skills: SkillItem[]
  missingFromLibrary: {
    name: string
    enabled: boolean
    agents?: AgentId[]
    links: Record<string, LinkInfo>
  }[]
  trashCount?: number
}

export type ToggleResult = OrcaSkillResult & {
  results: {
    name: string
    ok: boolean
    enabled: boolean
    wasEnabled?: boolean
    agents?: AgentId[]
    links: Record<string, LinkInfo>
  }[]
  record: SkillRecord
  /** Only answered by `--modified restore`. */
  settled?: SettledCopy[]
}

export type GlobalConflict = { name: string; dir: string }

export type GlobalWorkspaceCleaned = { workspace: string; skills: string[] }

export type GlobalResult = OrcaSkillResult & {
  command: 'global'
  action: 'set' | 'sync' | 'status' | string
  globalCategories: string[]
  linked: (string | { name: string; dir?: string })[]
  removed: (string | { name: string; dir?: string })[]
  conflicts: GlobalConflict[]
  workspacesCleaned: GlobalWorkspaceCleaned[]
}

export type DoctorResult = OrcaSkillResult & {
  fix: boolean
  healthy: boolean
  record: SkillRecord
  issues: {
    type: string
    name: string
    target?: string
    path?: string
    message: string
    fixable: boolean
    /** `doctor --fix` leaves it alone until it is given a ModifiedChoice. */
    userModified?: boolean
    possibleLeftover?: boolean
  }[]
  fixed: { action: string; name: string; target?: string; path?: string }[]
}

export type TagsResult = OrcaSkillResult & {
  name: string
  tags: string[]
}

export type ResyncResult = OrcaSkillResult & {
  stale?: boolean
  synced: string[]
}

export type RemoveWorkspaceAction = 'disabled' | 'would_disable' | 'not_present' | 'missing' | 'error'

export type RemoveWorkspaceEntry = {
  path: string
  present: boolean
  action: RemoveWorkspaceAction
  errors?: CliError[]
}

/** One edited copy that stands in the way of a delete, in any registered workspace or a global folder. */
export type ModifiedCopy = {
  scope: 'workspace' | 'global'
  workspace: string | null
  target: string
  path: string
}

export type GlobalResolveResult = OrcaSkillResult & {
  command: 'global'
  action: 'resolve'
  settled: SettledCopy[]
}

export type GlobalSkillResult = OrcaSkillResult & {
  command: 'global'
  action: 'skill'
  /** What the library says when the command ended. */
  off: boolean
  settled: SettledCopy[]
}

export type RemoveResult = OrcaSkillResult & {
  name: string
  dryRun: boolean
  workspaces: RemoveWorkspaceEntry[]
  trashedTo: string | null
  modified?: ModifiedCopy[]
}

export type TrashItem = {
  id: string
  name: string
  displayName?: string
  description?: string
  trashedAt: string
  reason?: string
  tags?: string[]
  fileCount?: number
  existsInLibrary: boolean
  /** Folder it was moved from, for copies taken out of a project or a global folder. */
  from?: string
  /** false when it has no SKILL.md, so it can only be deleted from the panel. */
  restorable?: boolean
}

export type TrashListResult = OrcaSkillResult & {
  command: 'trash'
  action: 'list'
  items: TrashItem[]
}

export type TrashRestoreResult = OrcaSkillResult & {
  command: 'trash'
  action: 'restore'
  id: string
  name: string | null
  replaced: boolean
  trashedPath: string | null
  tags: string[]
}

export type TrashDeleteResult = OrcaSkillResult & {
  command: 'trash'
  action: 'delete'
  id: string
  name: string | null
}

export type TrashEmptyResult = OrcaSkillResult & {
  command: 'trash'
  action: 'empty'
  deletedCount: number
  deletedIds: string[]
}

export type InstallSource = {
  owner: string
  repo: string
  ref: string | null
  path: string
  url: string
  commit: string | null
}

export type InstallCandidate = {
  name: string
  displayName: string
  description: string
  /** Folder inside the repository; '' for the repository root. */
  path: string
  fileCount: number
  totalBytes: number
  /** A skill of this name is already in the library. */
  exists: boolean
  /** Why it cannot be installed, if it cannot. */
  problem: CliError | null
}

export type InstallScanResult = OrcaSkillResult & {
  phase: 'scan'
  /** Names the download for `install --from`; null when nothing was found. */
  token: string | null
  source: InstallSource
  candidates: InstallCandidate[]
  truncated: boolean
}

export type InstallResult = OrcaSkillResult & {
  phase: 'install'
  source?: InstallSource
  installed: { name: string; path: string; replaced: boolean; trashedPath: string | null; fileCount: number }[]
  failed: { name: string; error: CliError }[]
}

/** One catalog entry returned by skills.sh search. */
export type SkillSearchEntry = {
  name: string
  source: string
  skillId: string
  installs: number
}

/** Answer payload for `skills.search` (does not go through the server CLI). */
export type SkillSearchResult = {
  query: string
  results: SkillSearchEntry[]
}

export type CheckUpdateResult = {
  root: string
  branch: string
  head: string
  upstream: string
  behind: number
  ahead: number
  dirty: boolean
}

/** Answer of `plugin.info`; see `InstallInfo` in selfUpdate.ts. */
export type PluginInfo = {
  selfUpdate: boolean
  version: string | null
}

export type UpdateCommit = {
  hash: string
  subject: string
}

export type UpdateResult =
  | { updated: false; head: string }
  | { updated: true; from: string; to: string; commits: UpdateCommit[] }

export type PluginActionResponse<T> = {
  ok: boolean
  result?: T
  error?: SkillError
}

/** `result` is present whenever orca-skill replied, also when `ok` is false (e.g. conflicts). */
export type SkillsResponse<T = OrcaSkillResult> = {
  ok: boolean
  target: TargetInfo | null
  result?: T
  error?: SkillError
}

declare module 'orca' {
  interface PluginRequests {
    'skills.target': { input: undefined; output: SkillsResponse }
    'skills.discover': { input: { workspaceId?: string }; output: SkillsResponse<Discovery> }
    'skills.local': {
      input: { action: LocalAction; choices: LocalChoice[]; workspaceId?: string }
      output: SkillsResponse<LocalResult>
    }
    'skills.list': { input: undefined; output: SkillsResponse<ListResult> }
    /** `workspaceId`: the workspace the panel's list shows; a different focused one is refused. */
    'skills.enable': { input: { names: string[]; modified?: RestoreChoice; workspaceId?: string }; output: SkillsResponse<ToggleResult> }
    'skills.disable': { input: { names: string[]; modified?: ModifiedChoice; workspaceId?: string }; output: SkillsResponse<ToggleResult> }
    'skills.setAgents': {
      input: { name: string; agents: AgentId[]; modified?: ModifiedChoice; workspaceId?: string }
      output: SkillsResponse<ToggleResult>
    }
    'skills.setGlobalCategory': {
      // workspaceId on library-level requests: refused with WORKSPACE_CHANGED if focus moved (v1.0.0 review B#1)
      input: { category: string; global: boolean; workspaceId?: string }
      output: SkillsResponse<GlobalResult>
    }
    /** Decides about edited copies in the global folders (~/.agents/skills …). */
    'skills.resolveGlobal': {
      input: { name: string; modified: RestoreChoice; workspaceId?: string }
      output: SkillsResponse<GlobalResolveResult>
    }
    /** Turns one skill of a global category off everywhere (`on: false`), or back on. */
    'skills.globalSkill': {
      input: { name: string; on: boolean; modified?: ModifiedChoice; workspaceId?: string }
      output: SkillsResponse<GlobalSkillResult>
    }
    'skills.doctor': { input: { fix?: boolean; modified?: ModifiedChoice; workspaceId?: string } | undefined; output: SkillsResponse<DoctorResult> }
    'skills.resync': {
      input: { stale?: boolean; names?: string[]; workspaceId?: string } | undefined
      output: SkillsResponse<ResyncResult>
    }
    'skills.setTags': { input: { name: string; tags: string[]; workspaceId?: string }; output: SkillsResponse<TagsResult> }
    'skills.remove': { input: { name: string; dryRun?: boolean; modified?: ModifiedChoice; workspaceId?: string }; output: SkillsResponse<RemoveResult> }
    'skills.trashList': { input: { workspaceId?: string } | undefined; output: SkillsResponse<TrashListResult> }
    'skills.trashRestore': {
      input: { id: string; replace?: boolean; workspaceId?: string }
      output: SkillsResponse<TrashRestoreResult>
    }
    'skills.trashDelete': {
      input: { id: string; workspaceId?: string }
      output: SkillsResponse<TrashDeleteResult>
    }
    'skills.trashEmpty': { input: { workspaceId?: string } | undefined; output: SkillsResponse<TrashEmptyResult> }
    'skills.installScan': { input: { url: string; workspaceId?: string }; output: SkillsResponse<InstallScanResult> }
    'skills.install': {
      input: { token: string; names: string[]; replace?: boolean; workspaceId?: string }
      output: SkillsResponse<InstallResult>
    }
    'skills.search': { input: { query: string }; output: SkillsResponse<SkillSearchResult> }
    'plugin.info': { input: undefined; output: PluginInfo }
    'plugin.checkUpdate': { input: undefined; output: PluginActionResponse<CheckUpdateResult> }
    'plugin.update': { input: undefined; output: PluginActionResponse<UpdateResult> }
  }
}
