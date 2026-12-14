// Panel <-> worker protocol for Skill Sync. Result shapes follow docs/cli-protocol.md.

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

export type LinkInfo = {
  status: 'linked' | 'missing' | 'conflict' | 'broken'
  path: string
  action?: 'created' | 'unchanged' | 'removed' | 'absent' | 'conflict' | 'skipped_conflict' | 'error'
  target?: string
  detail?: string
}

export type SkillRecord = { path: string; exists: boolean; version: number; enabled: string[] }

export type OrcaSkillResult = {
  ok: boolean
  command: string | null
  workspace: string
  library: string
  errors: CliError[]
}

export type ListResult = OrcaSkillResult & {
  targets: { id: string; dir: string; agents: string[] }[]
  record: SkillRecord
  skills: {
    name: string
    displayName?: string
    description?: string
    path: string
    enabled: boolean
    links: Record<string, LinkInfo>
    tags?: string[]
    fileCount?: number
  }[]
  missingFromLibrary: { name: string; enabled: boolean; links: Record<string, LinkInfo> }[]
}

export type ToggleResult = OrcaSkillResult & {
  results: {
    name: string
    ok: boolean
    enabled: boolean
    wasEnabled?: boolean
    links: Record<string, LinkInfo>
  }[]
  record: SkillRecord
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
  }[]
  fixed: { action: string; name: string; target?: string; path?: string }[]
}

export type TagsResult = OrcaSkillResult & {
  name: string
  tags: string[]
}

export type RemoveWorkspaceAction = 'disabled' | 'would_disable' | 'not_present' | 'missing' | 'error'

export type RemoveWorkspaceEntry = {
  path: string
  present: boolean
  action: RemoveWorkspaceAction
  errors?: CliError[]
}

export type RemoveResult = OrcaSkillResult & {
  name: string
  dryRun: boolean
  workspaces: RemoveWorkspaceEntry[]
  trashedTo: string | null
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
export type SkillsResponse<T extends OrcaSkillResult = OrcaSkillResult> = {
  ok: boolean
  target: TargetInfo | null
  result?: T
  error?: SkillError
}

declare module 'orca' {
  interface PluginRequests {
    'skills.target': { input: undefined; output: SkillsResponse }
    'skills.list': { input: undefined; output: SkillsResponse<ListResult> }
    'skills.enable': { input: { names: string[] }; output: SkillsResponse<ToggleResult> }
    'skills.disable': { input: { names: string[] }; output: SkillsResponse<ToggleResult> }
    'skills.doctor': { input: { fix?: boolean } | undefined; output: SkillsResponse<DoctorResult> }
    'skills.setTags': { input: { name: string; tags: string[] }; output: SkillsResponse<TagsResult> }
    'skills.remove': { input: { name: string; dryRun?: boolean }; output: SkillsResponse<RemoveResult> }
    'plugin.checkUpdate': { input: undefined; output: PluginActionResponse<CheckUpdateResult> }
    'plugin.update': { input: undefined; output: PluginActionResponse<UpdateResult> }
  }
}
