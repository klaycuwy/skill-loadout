import {
  AGENT_IDS,
  type AgentDef,
  type AgentId,
  type CheckUpdateResult,
  type DoctorResult,
  type ListResult,
  type RemoveResult,
  type SkillError,
  type SkillItem,
  type TargetInfo,
  type ToggleResult,
  type UpdateCommit
} from '../protocol'
import {
  collectTagCounts,
  DEFAULT_AGENTS,
  formatToggleConflict,
  parseTagInput
} from './messages'

export const UPDATE_CHECK_STORAGE_KEY = 'skill-sync.updateCheck'
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export type PendingAction =
  | { kind: 'refresh' }
  | { kind: 'doctor'; fix: boolean }
  | { kind: 'skillAgent'; skill: string; agent: AgentId | 'all' }
  | { kind: 'globalCategory'; category: string }
  | { kind: 'disableMissing'; skill: string }
  | { kind: 'saveTags'; skill: string }
  | { kind: 'deletePreview'; skill: string }
  | { kind: 'deleteConfirm'; skill: string }

export type CachedUpdateCheck = {
  checkedAt: number
  result: CheckUpdateResult
}

export type PluginUpdateUiState =
  | { kind: 'idle' }
  | { kind: 'updated'; from: string; to: string; commits: UpdateCommit[] }
  | { kind: 'reloading' }
  | { kind: 'error'; error: SkillError }

export type PanelState = {
  pendingAction: PendingAction | null
  target: TargetInfo | null
  list: ListResult | null
  /**
   * Order of the list in every view: enabled skills first. Set on a full reload only, so a card does not
   * jump away from the pointer when one of its agents is toggled.
   */
  skillOrder: string[] | null
  error: SkillError | null
  doctor: DoctorResult | null
  skillNotices: Record<string, string>
  selectedTag: string | null
  pendingGlobalConfirm: { category: string; targetGlobal: boolean } | null
  coupledHint: { shown: boolean; skill: string | null }
  editingTags: { name: string; input: string; error: string | null } | null
  pendingDelete: { name: string; preview: RemoveResult } | null
  updateCheck: CachedUpdateCheck | null
  updateChecking: boolean
  updateBusy: boolean
  updateState: PluginUpdateUiState
}

export function createInitialState(): PanelState {
  return {
    pendingAction: null,
    target: null,
    list: null,
    skillOrder: null,
    error: null,
    doctor: null,
    skillNotices: {},
    selectedTag: null,
    pendingGlobalConfirm: null,
    coupledHint: { shown: false, skill: null },
    editingTags: null,
    pendingDelete: null,
    updateCheck: null,
    updateChecking: false,
    updateBusy: false,
    updateState: { kind: 'idle' }
  }
}

export function isPanelBusy(state: PanelState): boolean {
  return state.pendingAction !== null
}

export function getResolvedAgents(list: ListResult | null): AgentDef[] {
  return DEFAULT_AGENTS.map((def) => list?.agents?.find((a) => a.id === def.id) ?? def)
}

export function getTagCounts(list: ListResult | null): { tag: string; count: number }[] {
  return list ? collectTagCounts(list.skills) : []
}

export function getCategorySkillCount(list: ListResult | null, category: string): number {
  if (!list) return 0
  return list.skills.filter((s) => s.tags?.includes(category)).length
}

export function getVisibleSkills(state: PanelState): SkillItem[] {
  if (!state.list) return []
  const skills =
    state.selectedTag === null
      ? state.list.skills
      : state.list.skills.filter((s) => s.tags?.includes(state.selectedTag as string))
  return orderSkills(skills, state.skillOrder)
}

export function getSkillActiveAgents(skill: SkillItem): AgentId[] {
  if (skill.global === true) return []
  return skill.agents ?? (skill.enabled ? [...AGENT_IDS] : [])
}

/** On in this workspace: some agent is enabled, or its category is installed globally. */
export function isSkillOn(skill: SkillItem): boolean {
  return skill.global === true || getSkillActiveAgents(skill).length > 0
}

/** Skill names with the enabled ones first; each group keeps its incoming order. */
export function enabledFirstOrder(skills: readonly SkillItem[]): string[] {
  return [...skills.filter(isSkillOn), ...skills.filter((s) => !isSkillOn(s))].map((s) => s.name)
}

/** Sorts by `order`; skills it does not know yet go after, enabled ones first. */
export function orderSkills(skills: readonly SkillItem[], order: readonly string[] | null): SkillItem[] {
  const rank = new Map((order ?? []).map((name, i) => [name, i]))
  const known = skills.filter((s) => rank.has(s.name))
  known.sort((a, b) => (rank.get(a.name) as number) - (rank.get(b.name) as number))
  const fresh = skills.filter((s) => !rank.has(s.name))
  return [...known, ...fresh.filter(isSkillOn), ...fresh.filter((s) => !isSkillOn(s))]
}

export function isCategoryGlobal(list: ListResult | null, category: string): boolean {
  return (list?.globalCategories ?? []).includes(category)
}

export function shouldAutoCheckUpdate(
  cached: CachedUpdateCheck | null,
  now: number = Date.now()
): boolean {
  return !cached || now - cached.checkedAt >= UPDATE_CHECK_INTERVAL_MS
}

export function isValidCachedUpdateCheck(value: unknown): value is CachedUpdateCheck {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  if (typeof rec.checkedAt !== 'number') return false
  if (!rec.result || typeof rec.result !== 'object') return false
  const res = rec.result as Record<string, unknown>
  return typeof res.head === 'string' && typeof res.behind === 'number'
}

/**
 * Selects a category chip.
 * Rule (owner bug #1): clicking an already-selected category chip stays selected;
 * only selecting `null` (the 全部 chip) clears the filter.
 */
export function selectCategory(state: PanelState, tag: string | null): PanelState {
  if (state.selectedTag === tag && state.pendingGlobalConfirm === null) {
    return state
  }
  return {
    ...state,
    selectedTag: tag,
    pendingGlobalConfirm: null
  }
}

export function toggleGlobalConfirm(state: PanelState, category: string): PanelState {
  if (isPanelBusy(state)) return state
  if (state.pendingGlobalConfirm?.category === category) {
    return { ...state, pendingGlobalConfirm: null }
  }
  const targetGlobal = !isCategoryGlobal(state.list, category)
  return {
    ...state,
    pendingGlobalConfirm: { category, targetGlobal }
  }
}

export function openTagEditorState(
  state: PanelState,
  name: string,
  tags: readonly string[]
): PanelState {
  if (isPanelBusy(state)) return state
  return {
    ...state,
    pendingDelete: null,
    editingTags: { name, input: tags.join(', '), error: null }
  }
}

export function updateTagInputState(state: PanelState, value: string): PanelState {
  if (!state.editingTags) return state
  return {
    ...state,
    editingTags: { ...state.editingTags, input: value, error: null }
  }
}

export function validateTagEditorState(
  state: PanelState,
  name: string
): { state: PanelState; tags: string[] | null } {
  const current = state.editingTags
  if (!current || current.name !== name) return { state, tags: null }
  const parsed = parseTagInput(current.input)
  if (parsed.error) {
    return {
      state: { ...state, editingTags: { ...current, error: parsed.error } },
      tags: null
    }
  }
  return { state, tags: parsed.tags }
}

export function applySetAgentsSuccess(
  state: PanelState,
  name: string,
  nextAgents: AgentId[],
  coupled: boolean,
  result: ToggleResult,
  error?: SkillError
): PanelState {
  const currentList = state.list
  if (!currentList) {
    return error && error.code !== 'LINK_CONFLICT' ? { ...state, error } : state
  }

  let nextList = currentList
  let nextNotices = state.skillNotices

  const updated = result.results.find((r) => r.name === name)
  if (updated) {
    const updatedAgents = updated.agents ?? (updated.enabled ? nextAgents : [])
    nextList = {
      ...currentList,
      record: result.record,
      skills: currentList.skills.map((s) =>
        s.name === name
          ? { ...s, enabled: updated.enabled, agents: updatedAgents, links: updated.links }
          : s
      )
    }
    const conflictNote = formatToggleConflict(updated, currentList.targets, result.errors)
    nextNotices = { ...state.skillNotices }
    if (conflictNote) nextNotices[name] = conflictNote
    else delete nextNotices[name]
  }

  const nextCoupledHint =
    coupled && !state.coupledHint.shown
      ? { shown: true, skill: name }
      : state.coupledHint.skill
        ? { ...state.coupledHint, skill: null }
        : state.coupledHint

  const nextError = error && error.code !== 'LINK_CONFLICT' ? error : state.error

  return {
    ...state,
    list: nextList,
    skillNotices: nextNotices,
    coupledHint: nextCoupledHint,
    error: nextError
  }
}

export function applyDisableMissingSuccess(
  state: PanelState,
  name: string,
  result: ToggleResult,
  error?: SkillError
): PanelState {
  const currentList = state.list
  if (!currentList) {
    return error && error.code !== 'LINK_CONFLICT' ? { ...state, error } : state
  }
  const updated = result.results.find((r) => r.name === name)
  const nextList: ListResult = {
    ...currentList,
    record: result.record,
    missingFromLibrary: currentList.missingFromLibrary
      .filter((entry) => !(entry.name === name && updated && !updated.enabled))
      .map((entry) =>
        entry.name === name && updated ? { ...entry, links: updated.links } : entry
      )
  }
  return {
    ...state,
    list: nextList,
    error: error && error.code !== 'LINK_CONFLICT' ? error : state.error
  }
}
