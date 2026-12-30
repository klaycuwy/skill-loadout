import {
  AGENT_IDS,
  type AgentDef,
  type AgentId,
  type CheckUpdateResult,
  type DoctorResult,
  type InstallCandidate,
  type InstallScanResult,
  type LinkInfo,
  type LocalSkill,
  type LocalSource,
  type ListResult,
  type PluginInfo,
  type RemoveResult,
  type SkillError,
  type SkillItem,
  type SkillSearchEntry,
  type TargetInfo,
  type ToggleResult,
  type TrashItem,
  type UpdateCommit
} from '../protocol'
import {
  agentsSeeing,
  collectTagCounts,
  DEFAULT_AGENTS,
  formatToggleConflict,
  parseSingleCategoryName,
  parseTagInput,
  summarizeGlobalLinks,
  summarizeSkillStatus
} from './messages'

export const UPDATE_CHECK_STORAGE_KEY = 'skill-sync.updateCheck'
export const COLLAPSED_SECTIONS_STORAGE_KEY = 'skill-sync.collapsedSections'
export const CATEGORY_ORDER_STORAGE_KEY = 'skill-sync.categoryOrder'
export const SKILL_SUMMARIES_STORAGE_KEY = 'skill-sync.skillSummaries'

export type SectionId = 'global' | 'enabled' | 'disabled'
export const SECTION_IDS: readonly SectionId[] = ['global', 'enabled', 'disabled']
/** Global skills have nothing to switch per workspace, so their section starts folded. */
export const DEFAULT_COLLAPSED_SECTIONS: Record<SectionId, boolean> = {
  global: true,
  enabled: false,
  disabled: false
}
/** Inside a specific category filter, every section starts expanded. */
export const ALL_EXPANDED_SECTIONS: Record<SectionId, boolean> = {
  global: false,
  enabled: false,
  disabled: false
}
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export type PendingAction =
  | { kind: 'refresh' }
  | { kind: 'doctor'; fix: boolean }
  | { kind: 'skillAgent'; skill: string; agent: AgentId | 'all' }
  | { kind: 'local'; skill?: string }
  | { kind: 'globalCategory'; category: string }
  | { kind: 'resolveModified'; skill: string; restore?: 'agents' | 'global' }
  | { kind: 'skillGlobal'; skill: string }
  | { kind: 'disableMissing'; skill: string }
  | { kind: 'saveTags'; skill: string }
  | { kind: 'renameCategory'; category: string }
  | { kind: 'deletePreview'; skill: string }
  | { kind: 'deleteConfirm'; skill: string }
  | { kind: 'installScan' }
  | { kind: 'install' }
  | { kind: 'installSearch'; key: string }
  | { kind: 'trashList' }
  | { kind: 'trashRestore'; id: string }
  | { kind: 'trashDelete'; id: string }
  | { kind: 'trashEmpty' }

/**
 * The change that is waiting for the user to say what happens to copies they edited. The panel
 * never picks for them: it repeats the same change with their choice, or drops it.
 */
export type PendingModified =
  | { scope: 'agents'; name: string; agents: AgentId[] }
  | { scope: 'missing'; name: string }
  | { scope: 'global'; name: string }
  /** Turning the skill off globally waits for a decision about an edited global copy. */
  | { scope: 'globalOff'; name: string }

export type TrashConfirmAction =
  | { kind: 'restoreReplace'; id: string; name: string }
  | { kind: 'delete'; id: string; name: string }
  | { kind: 'empty' }

/** The 「回收站」 drawer opened from the header icon. */
export type TrashUiState = {
  items: TrashItem[] | null
  error: SkillError | null
  confirm: TrashConfirmAction | null
}

/** Overwrite confirmation after clicking "+" on a skills.sh entry already in the library. */
export type InstallSearchConfirm = {
  /** Stable key identifying the clicked search row. */
  key: string
  /** Download token returned by `skills.installScan`. */
  token: string
  /** Matched candidate name in the scanned repository. */
  name: string
  /** Original `owner/repo` source from the search result. */
  source: string
}

/** The install box: searches skills.sh as you type, or scans a pasted GitHub link. */
export type InstallUiState = {
  url: string
  scan: InstallScanResult | null
  /** Names ticked for install (GitHub link flow). */
  selected: string[]
  error: SkillError | null
  /** Latest skills.sh query whose results or error are shown. */
  searchQuery: string | null
  /** Null before any search finishes; array once a search succeeds. */
  searchResults: SkillSearchEntry[] | null
  /** True while a skills.sh search request is in flight (does not lock the panel). */
  searchLoading: boolean
  /** True when the last skills.sh search failed (unreachable / invalid JSON). */
  searchError: boolean
  /** Overwrite confirmation for a single skills.sh result that already exists in the library. */
  quickConfirm: InstallSearchConfirm | null
}

export function createEmptyInstallState(): InstallUiState {
  return {
    url: '',
    scan: null,
    selected: [],
    error: null,
    searchQuery: null,
    searchResults: null,
    searchLoading: false,
    searchError: false,
    quickConfirm: null
  }
}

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
  /** A cached list is shown and being reloaded behind it; the panel stays usable meanwhile. */
  revalidating: boolean
  target: TargetInfo | null
  list: ListResult | null
  error: (SkillError & { skill?: string }) | null
  doctor: DoctorResult | null
  skillNotices: Record<string, string>
  selectedTag: string | null
  pendingGlobalConfirm: { category: string; targetGlobal: boolean } | null
  coupledHint: { shown: boolean; skill: string | null }
  editingTags: { name: string; input: string; summary: string; error: string | null } | null
  pendingDelete: { name: string; preview: RemoveResult } | null
  pendingModified: PendingModified | null
  /** Text of the box above the categories; matches name, display name and description. */
  filterText: string
  /** The ⋯ menu in the header (recycle bin, health check, show all agents). */
  moreMenuOpen: boolean
  localSkills: LocalSkill[]
  localOpen: boolean
  localDismissed: boolean
  /** Tool version of the list just fetched for this target; null until one arrives (never from the cache). */
  cliCheck: { version: string | null } | null
  /** Machines whose "tool is older than the plugin" notice was closed. */
  cliNoticeDismissed: string[]
  localPicked: string[]
  localMain: Record<string, number>
  install: InstallUiState | null
  /** Shown after an install, until dismissed, its skill is deleted or another project is shown. */
  installNotice: string | null
  /** Opened from the header trash icon. */
  trash: TrashUiState | null
  /** Shown after restoring or permanently deleting from trash, until dismissed. */
  trashNotice: string | null
  updateCheck: CachedUpdateCheck | null
  /**
   * How this copy was installed (`plugin.info`). `selfUpdate: false` means Orca's plugin catalog
   * installed it: the footer then shows the version only and no git update controls.
   */
  pluginInfo: PluginInfo | null
  updateChecking: boolean
  updateBusy: boolean
  updateState: PluginUpdateUiState
  showAllAgents: boolean
  collapsedSections: Record<SectionId, boolean>
  /** Transient fold state while viewing a specific category; resets to all-expanded on switch. */
  categoryCollapsedSections: Record<SectionId, boolean>
  /** Saved display order of categories; categories not listed here follow in default order. */
  categoryOrder: string[]
  /** Right-click context menu for a category card. */
  categoryMenu: { tag: string; x: number; y: number } | null
  /** Inline category picker expanded under a skill card's category badge; `tag` is empty for 未分类. */
  skillCategoryMenu: { skill: string; tag: string } | null
  /** Inline rename state for a category card. */
  renamingCategory: { tag: string; input: string; error: string | null } | null
  /** User-written one-line summaries per skill, overriding the auto-distilled SKILL.md line. */
  skillSummaries: Record<string, string>
  /** Skills whose description is temporarily expanded in the list. */
  expandedSkills: string[]
  /**
   * Skills switched since the last refresh or workspace switch, with the on/off state they were
   * listed under before. They keep that section until then, so a row does not jump under the
   * pointer while it is being toggled.
   */
}

export function createInitialState(): PanelState {
  return {
    pendingAction: null,
    revalidating: false,
    target: null,
    list: null,
    error: null,
    doctor: null,
    skillNotices: {},
    selectedTag: null,
    pendingGlobalConfirm: null,
    coupledHint: { shown: false, skill: null },
    editingTags: null,
    pendingDelete: null,
    pendingModified: null,
    filterText: '',
    moreMenuOpen: false,
    localSkills: [],
    localOpen: false,
    localDismissed: false,
    cliCheck: null,
    cliNoticeDismissed: [],
    localPicked: [],
    localMain: {},
    install: null,
    installNotice: null,
    trash: null,
    trashNotice: null,
    updateCheck: null,
    pluginInfo: null,
    updateChecking: false,
    updateBusy: false,
    updateState: { kind: 'idle' },
    showAllAgents: false,
    collapsedSections: { ...DEFAULT_COLLAPSED_SECTIONS },
    categoryCollapsedSections: { ...ALL_EXPANDED_SECTIONS },
    categoryOrder: [],
    categoryMenu: null,
    skillCategoryMenu: null,
    renamingCategory: null,
    skillSummaries: {},
    expandedSkills: [],
  }
}

export function isPanelBusy(state: PanelState): boolean {
  return state.pendingAction !== null
}

/** One tool per machine: closing the version notice for a server closes it for all it holds. */
export function cliNoticeKey(target: TargetInfo): string {
  return target.location === 'local' ? 'local' : `remote:${target.environment ?? ''}`
}

export function getTrashBadgeCount(state: PanelState): number {
  if (state.trash?.items) return state.trash.items.length
  return Math.max(0, state.list?.trashCount ?? 0)
}

export function getResolvedAgents(list: ListResult | null): AgentDef[] {
  return DEFAULT_AGENTS.map((def) => list?.agents?.find((a) => a.id === def.id) ?? def)
}

export function getTagCounts(list: ListResult | null): { tag: string; count: number }[] {
  return list ? collectTagCounts(list.skills) : []
}

/** Categories ordered by the user's saved drag order, with any new ones appended in default order. */
export function getOrderedTagCounts(
  list: ListResult | null,
  order: readonly string[]
): { tag: string; count: number }[] {
  const counts = getTagCounts(list)
  if (order.length === 0 || counts.length <= 1) return counts
  const rank = new Map<string, number>()
  order.forEach((tag, index) => {
    if (!rank.has(tag)) rank.set(tag, index)
  })
  return [...counts].sort((a, b) => {
    const ra = rank.get(a.tag)
    const rb = rank.get(b.tag)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return 0
  })
}

export function parseCategoryOrder(stored: unknown): string[] {
  if (!Array.isArray(stored)) return []
  const result: string[] = []
  for (const item of stored) {
    if (typeof item === 'string' && item.trim() && !result.includes(item)) {
      result.push(item)
    }
  }
  return result
}

export function parseSkillSummaries(stored: unknown): Record<string, string> {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (typeof key === 'string' && typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) result[key] = trimmed
    }
  }
  return result
}

export function reorderCategories(
  visibleTags: readonly string[],
  savedOrder: readonly string[],
  fromTag: string,
  toTag: string
): string[] {
  const base = [...visibleTags]
  const fromIdx = base.indexOf(fromTag)
  const toIdx = base.indexOf(toTag)
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return [...savedOrder]
  const [moved] = base.splice(fromIdx, 1)
  base.splice(toIdx, 0, moved)
  for (const tag of savedOrder) {
    if (!base.includes(tag)) base.push(tag)
  }
  return base
}

export function renameCategoryInOrder(
  order: readonly string[],
  oldTag: string,
  newTag: string
): string[] {
  const result: string[] = []
  for (const tag of order) {
    const mapped = tag === oldTag ? newTag : tag
    if (!result.includes(mapped)) result.push(mapped)
  }
  return result
}

export function openCategoryRenameState(state: PanelState, tag: string): PanelState {
  if (isPanelBusy(state)) return state
  return {
    ...state,
    categoryMenu: null,
    pendingGlobalConfirm: null,
    renamingCategory: { tag, input: tag, error: null }
  }
}

export function updateCategoryRenameInputState(state: PanelState, value: string): PanelState {
  if (!state.renamingCategory) return state
  return {
    ...state,
    renamingCategory: { ...state.renamingCategory, input: value, error: null }
  }
}

export function validateCategoryRenameState(
  state: PanelState
): { state: PanelState; oldTag: string; newTag: string | null } {
  const current = state.renamingCategory
  if (!current) return { state, oldTag: '', newTag: null }
  const parsed = parseSingleCategoryName(current.input)
  if (parsed.error || parsed.name === null) {
    return {
      state: { ...state, renamingCategory: { ...current, error: parsed.error } },
      oldTag: current.tag,
      newTag: null
    }
  }
  return { state, oldTag: current.tag, newTag: parsed.name }
}

export function getCategorySkillCount(list: ListResult | null, category: string): number {
  if (!list) return 0
  return list.skills.filter((s) => s.tags?.includes(category)).length
}

/** Whether every word of the filter box appears in one of `texts` (case-insensitive). */
export function matchesFilter(filterText: string, texts: readonly (string | undefined)[]): boolean {
  const words = filterText.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = texts.filter(Boolean).join('\n').toLowerCase()
  return words.every((word) => haystack.includes(word))
}

export function isFiltering(state: PanelState): boolean {
  return state.filterText.trim() !== ''
}

/** A source worth asking about: it can be imported, is not ignored and is not the Bot's own. */
export function isPromptedSource(source: LocalSource): boolean {
  return !source.blocked && !source.ignored && !source.botOwn
}

/** Skills the import banner asks about and "ignore all" covers. */
export function isPromptedLocalSkill(skill: LocalSkill): boolean {
  return !skill.ignored && !skill.blocked && skill.sources.some(isPromptedSource)
}

/** Whether any of these folders holds a copy the user edited. */
export function hasModifiedCopy(links: Record<string, LinkInfo> | undefined): boolean {
  return Object.values(links ?? {}).some((link) => link.userModified === true)
}

export function summarizeCategoryGlobalWorkspace(skill: SkillItem, targets: ListResult['targets']) {
  const status = summarizeSkillStatus(skill.agents ?? [], skill.links, targets)
  return status && hasModifiedCopy(skill.links) ? { ...status, resolvable: true } : status
}

function canHideCategoryGlobal(state: PanelState, skill: SkillItem, targets: ListResult['targets']): boolean {
  const name = skill.name
  const pending = state.pendingAction
  return !Object.hasOwn(state.skillNotices, name) &&
    state.error?.skill !== name &&
    state.pendingDelete?.name !== name &&
    state.pendingModified?.name !== name &&
    state.editingTags?.name !== name &&
    state.skillCategoryMenu?.skill !== name &&
    !(pending && 'skill' in pending && pending.skill === name) &&
    !summarizeGlobalLinks(skill.globalLinks) &&
    !summarizeCategoryGlobalWorkspace(skill, targets)
}

/** The skills of the selected category, split into the three list sections, each in library order. */
export function getSkillSections(state: PanelState): Record<SectionId, SkillItem[]> {
  const sections: Record<SectionId, SkillItem[]> = { global: [], enabled: [], disabled: [] }
  if (!state.list) return sections
  const overview = usesSavedSections(state)
  for (const skill of state.list.skills) {
    if (state.selectedTag !== null && !skill.tags?.includes(state.selectedTag)) continue
    // The one-line summary the user wrote is what the card shows, so it is searched as well.
    if (!matchesFilter(state.filterText, [skill.name, skill.displayName, skill.description, state.skillSummaries[skill.name]])) continue
    if (skill.global === true || skill.globalTargets?.length) {
      if (!(overview && skill.global === true && canHideCategoryGlobal(state, skill, state.list.targets))) {
        sections.global.push(skill)
      }
      continue
    }
    sections[isSkillOn(skill) ? 'enabled' : 'disabled'].push(skill)
  }
  return sections
}

/** Visible skills in display order: global, enabled, then not enabled. */
export function getVisibleSkills(state: PanelState): SkillItem[] {
  const sections = getSkillSections(state)
  return [...sections.global, ...sections.enabled, ...sections.disabled]
}

/** Keeps only known section ids with boolean values; anything else falls back to the default. */
export function parseCollapsedSections(stored: unknown): Record<SectionId, boolean> {
  const result = { ...DEFAULT_COLLAPSED_SECTIONS }
  if (stored && typeof stored === 'object') {
    for (const id of SECTION_IDS) {
      const value = (stored as Record<string, unknown>)[id]
      if (typeof value === 'boolean') result[id] = value
    }
  }
  return result
}

/** Folding is remembered only in the plain full list; in a category or a filter it starts unfolded. */
export function usesSavedSections(state: PanelState): boolean {
  return state.selectedTag === null && !isFiltering(state)
}

export function isSectionCollapsed(state: PanelState, id: SectionId): boolean {
  return usesSavedSections(state)
    ? state.collapsedSections[id]
    : state.categoryCollapsedSections[id]
}

export function getSkillActiveAgents(skill: SkillItem): AgentId[] {
  if (skill.global === true) return []
  return skill.agents ?? (skill.enabled ? [...AGENT_IDS] : [])
}

/** On in this workspace: some agent is enabled, or its category is installed globally. */
export function isSkillOn(skill: SkillItem): boolean {
  return skill.global === true || getSkillActiveAgents(skill).length > 0
}

export function isCategoryGlobal(list: ListResult | null, category: string): boolean {
  return (list?.globalCategories ?? []).includes(category)
}

/** Whether one of the skill's categories is global, also when the skill itself is turned off. */
export function isInGlobalCategory(list: ListResult | null, skill: SkillItem): boolean {
  return (skill.tags ?? []).some((tag) => isCategoryGlobal(list, tag))
}

/** How many skills of the category are turned off globally on their own. */
export function getGlobalOffCount(list: ListResult | null, category: string): number {
  return (list?.skills ?? []).filter((s) => s.globalOff === true && s.tags?.includes(category)).length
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
 * Rule: clicking the chip that is already selected clears the filter, which lands in exactly the
 * state the 全部 chip (`null`) produces; clicking 全部 while it is already active changes nothing.
 */
export function selectCategory(state: PanelState, tag: string | null): PanelState {
  const next = tag !== null && state.selectedTag === tag ? null : tag
  if (
    state.selectedTag === next &&
    state.pendingGlobalConfirm === null &&
    state.categoryMenu === null
  ) {
    return state
  }
  return {
    ...state,
    selectedTag: next,
    pendingGlobalConfirm: null,
    categoryMenu: null,
    ...(state.selectedTag !== next ? { categoryCollapsedSections: { ...ALL_EXPANDED_SECTIONS } } : {})
  }
}

export function toggleGlobalConfirm(state: PanelState, category: string): PanelState {
  if (isPanelBusy(state)) return state
  if (state.pendingGlobalConfirm?.category === category) {
    return { ...state, pendingGlobalConfirm: null, categoryMenu: null }
  }
  const targetGlobal = !isCategoryGlobal(state.list, category)
  return {
    ...state,
    categoryMenu: null,
    pendingGlobalConfirm: { category, targetGlobal }
  }
}

export function openTagEditorState(
  state: PanelState,
  name: string,
  tags: readonly string[],
  summary: string = ''
): PanelState {
  if (isPanelBusy(state)) return state
  return {
    ...state,
    pendingDelete: null,
    pendingModified: null,
    editingTags: { name, input: tags.join(', '), summary, error: null }
  }
}

export function updateTagInputState(state: PanelState, value: string): PanelState {
  if (!state.editingTags) return state
  return {
    ...state,
    editingTags: { ...state.editingTags, input: value, error: null }
  }
}

export function updateSummaryInputState(state: PanelState, value: string): PanelState {
  if (!state.editingTags) return state
  return {
    ...state,
    editingTags: { ...state.editingTags, summary: value, error: null }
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

/** Conflicts and edited copies are explained on the skill's own card, not in the error box on top. */
function shownOnCard(error: SkillError | undefined): boolean {
  return error?.code === 'LINK_CONFLICT' || error?.code === 'MIRROR_MODIFIED'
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
    return error && !shownOnCard(error) ? { ...state, error } : state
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

  const nextError = error && !shownOnCard(error) ? error : state.error

  return {
    ...state,
    list: nextList,
    skillNotices: nextNotices,
    coupledHint: nextCoupledHint,
    // Nothing was removed yet: ask on the card, then send the same change again with the answer.
    pendingModified:
      error?.code === 'MIRROR_MODIFIED' ? { scope: 'agents', name, agents: nextAgents } : null,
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
    return error && !shownOnCard(error) ? { ...state, error } : state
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
    pendingModified: error?.code === 'MIRROR_MODIFIED' ? { scope: 'missing', name } : null,
    error: error && !shownOnCard(error) ? error : state.error
  }
}

export function canInstallCandidate(candidate: InstallCandidate): boolean {
  return candidate.problem === null
}

/** Ticked by default: everything installable that is not in the library yet. */
export function defaultInstallSelection(scan: InstallScanResult): string[] {
  return scan.candidates.filter((c) => canInstallCandidate(c) && !c.exists).map((c) => c.name)
}

export function toggleInstallSelection(state: PanelState, name: string): PanelState {
  const install = state.install
  const candidate = install?.scan?.candidates.find((c) => c.name === name)
  if (!install || !candidate || !canInstallCandidate(candidate)) return state
  const selected = install.selected.includes(name)
    ? install.selected.filter((n) => n !== name)
    : [...install.selected, name]
  return { ...state, install: { ...install, selected } }
}

/** Ticked skills that are already in the library and would be replaced. */
export function getInstallOverwrites(install: InstallUiState | null): string[] {
  if (!install?.scan) return []
  return install.scan.candidates
    .filter((c) => c.exists && install.selected.includes(c.name))
    .map((c) => c.name)
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9_-]+$/
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+$/

/** Whether the install box text looks like a GitHub link (keeps the original scan flow). */
export function isGithubLinkInput(value: string): boolean {
  const trimmed = value.trim()
  return /^(?:https?:\/\/|(?:www\.)?github\.com\/)/i.test(trimmed)
}

/** Non-link text with at least 2 non-space characters triggers live skills.sh search. */
export function hasSearchableQuery(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || isGithubLinkInput(trimmed)) return false
  return trimmed.replace(/\s+/g, '').length >= 2
}

/**
 * Whether a skills.sh `source` string is a plain GitHub `owner/repo` slug.
 * Rejects hostnames with dots (e.g. `gitlab.com/foo`), full URLs, extra path segments, and `..`.
 */
export function isGithubRepoSource(source: string): boolean {
  const parts = source.split('/')
  if (parts.length !== 2) return false
  const [owner, repo] = parts
  if (!owner || !repo) return false
  if (repo === '.' || repo === '..') return false
  return GITHUB_OWNER_RE.test(owner) && GITHUB_REPO_RE.test(repo)
}

/** Stable identifier for a skills.sh result row (used for per-row busy spinner & confirm). */
export function searchEntryKey(entry: Pick<SkillSearchEntry, 'source' | 'skillId' | 'name'>): string {
  return `${entry.source}::${entry.skillId}::${entry.name}`
}

export type SearchLibraryStatus = 'none' | 'in_library' | 'same_name'

/**
 * Compares a skills.sh result against the loaded library list:
 * - same name + same recorded GitHub source repo -> `'in_library'` (green badge, no `+`)
 * - same name + different or unknown source -> `'same_name'` (yellow badge, keep `+`)
 * - otherwise -> `'none'`
 */
export function getSearchLibraryStatus(
  skills: readonly SkillItem[] | undefined,
  entry: Pick<SkillSearchEntry, 'source' | 'skillId' | 'name'>
): SearchLibraryStatus {
  if (!skills) return 'none'
  const existing =
    skills.find((s) => s.name === entry.skillId) ?? skills.find((s) => s.name === entry.name)
  if (!existing) return 'none'
  const recordedRepo = existing.source?.repo?.trim()
  if (recordedRepo && recordedRepo.toLowerCase() === entry.source.trim().toLowerCase()) {
    return 'in_library'
  }
  return 'same_name'
}

// Old CLIs and hosts without usable signals must keep all controls available.
export function detectedChoices(state: PanelState): AgentId[] {
  const detected = AGENT_IDS.filter((id) => state.list?.installedAgents?.includes(id))
  return !detected.length ? [...AGENT_IDS] : detected
}

export function selectableAgents(state: PanelState): AgentId[] {
  return state.showAllAgents ? [...AGENT_IDS] : detectedChoices(state)
}

// The CLI reports Antigravity for every Codex link. When Antigravity is
// hidden, that shared link must neither expose a button nor survive Codex off.
export function activeCardAgents(skill: SkillItem, choices: readonly AgentId[]): AgentId[] {
  const recorded = getSkillActiveAgents(skill)
  // A shared folder gives no button to an agent the card does not offer.
  const active = agentsSeeing(recorded, skill.links).filter((id) => recorded.includes(id) || choices.includes(id))
  return active.includes('codex') && !choices.includes('antigravity')
    ? active.filter((id) => id !== 'antigravity')
    : active
}
