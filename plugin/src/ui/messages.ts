import {
  AGENT_IDS,
  type AgentDef,
  type AgentId,
  type DoctorResult,
  type LinkInfo,
  type ListResult,
  type ModifiedCopy,
  type RemoveResult,
  type SkillError,
  type TargetInfo,
  type ToggleResult
} from '../protocol'
import { joinClauses, joinNames, L, q } from './i18n'

/**
 * Where the shown project lives. Texts that say "server" take it, because for a project on this
 * computer there is none. Unknown counts as remote.
 */
export type Location = TargetInfo['location'] | undefined

/** A folder of the library as the CLI reported it: the library can be moved, so `~/…` may be wrong. */
export function libraryDir(library: string | undefined, name: string): string {
  // Answers come from whatever CLI is installed there: a missing field must not break the panel.
  const sep = library?.includes('\\') ? '\\' : '/'
  return `${library || '~/.orca-skill-library'}${sep}${name}${sep}`
}

export type TargetDef = ListResult['targets'][number]

export const DEFAULT_AGENTS: readonly AgentDef[] = [
  { id: 'claude', label: 'Claude', dirs: ['.claude/skills'] },
  { id: 'antigravity', label: 'Antigravity', dirs: ['.agent/skills', '.agents/skills'] },
  { id: 'codebuddy', label: 'CodeBuddy', dirs: ['.codebuddy/skills'] },
  { id: 'codex', label: 'Codex', dirs: ['.agents/skills'] }
]

// Fixed UI strings are functions, not constants, so they follow the language at render time
// (see ./i18n: the language comes from Orca's locale; tests can switch it with setLang).
export const COUPLED_CODEX_ANTIGRAVITY_HINT = (): string =>
  L('Codex 和 Antigravity 共用一个目录，所以会一起开关。', 'Codex and Antigravity share one folder, so they turn on and off together.')

export const FOOTER_HINT = (): string =>
  L(
    '新对话一定生效，已打开的通常要重开。',
    'New conversations always pick up changes; open ones usually need to be reopened.'
  )
export const CODEBUDDY_CURRENT_SESSION_HINT = (): string =>
  L(
    'CodeBuddy 例外：新开启的 skill 需在当前对话里点名使用，或开新对话。',
    'Except CodeBuddy: name a newly enabled skill in the conversation, or start a new one.'
  )

export const INSTALL_URL_PLACEHOLDER = (): string =>
  L('搜索 skills.sh，或粘贴 GitHub 链接', 'Search skills.sh, or paste a GitHub link')
export const INSTALL_TOOLTIP = (): string => L('搜索 skills.sh 或从 GitHub 安装', 'Search skills.sh or install from GitHub')
export const SEARCH_EMPTY_TEXT = (): string => L('skills.sh 上没有找到', 'Nothing on skills.sh')
export const SEARCH_ERROR_TEXT = (): string =>
  L('skills.sh 暂时连不上，可以直接粘贴 GitHub 链接', 'skills.sh is not answering; paste a GitHub link instead')
export const SEARCH_GITHUB_ONLY_TIP = (): string => L('只支持 GitHub 来源', 'GitHub sources only')
export const MORE_TOOLTIP = (): string => L('更多', 'More')
export const FILTER_PLACEHOLDER = (): string => L('在库里查找', 'Filter the library')

export function formatFilterEmpty(text: string, category: string | null): string {
  return category === null
    ? L(`没有匹配${q(text)}的 skill`, `No skill matches ${q(text)}`)
    : L(`分类${q(category)}里没有匹配${q(text)}的 skill`, `No skill in ${q(category)} matches ${q(text)}`)
}

export const TRASH_TOOLTIP = (): string => L('回收站', 'Recycle bin')

export function formatTrashButtonTooltip(count: number): string {
  return count > 0
    ? L(`回收站（${count} 个已删除）`, `Recycle bin (${count} deleted)`)
    : L('回收站（空）', 'Recycle bin (empty)')
}

export function formatTrashedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatTrashRestoredNotice(name: string, replaced: boolean): string {
  return replaced
    ? L(
        `已从回收站覆盖还原${q(name)}（原库中版本已移入回收站）。`,
        `Restored ${q(name)} from the recycle bin, replacing the library copy (which went to the recycle bin).`
      )
    : L(`已从回收站还原${q(name)}。`, `Restored ${q(name)} from the recycle bin.`)
}

export function formatTrashDeletedNotice(name: string): string {
  return L(`已永久删除${q(name)}。`, `Deleted ${q(name)} permanently.`)
}

export function formatTrashEmptiedNotice(count: number): string {
  return L(
    `已清空回收站，永久删除 ${count} 个 Skill。`,
    `Emptied the recycle bin: ${count} ${count === 1 ? 'skill' : 'skills'} deleted permanently.`
  )
}

/** Why a skill found in a repository cannot be installed. */
export function formatInstallProblem(code: string): string {
  switch (code) {
    case 'INVALID_NAME':
      return L('名称不合法', 'Invalid name')
    case 'DUPLICATE_NAME':
      return L('与仓库里另一个 skill 重名', 'Same name as another skill in the repo')
    case 'IMPORT_TOO_MANY_FILES':
      return L('文件超过 2000 个', 'Over 2000 files')
    case 'IMPORT_TOO_LARGE':
      return L('超过 50 MiB', 'Over 50 MiB')
    case 'SYMLINK_ESCAPE':
      return L('含指向文件夹外的链接', 'Has a link pointing outside the folder')
    case 'UNSUPPORTED_FILE_TYPE':
      return L('含不支持的特殊文件', 'Has an unsupported special file')
    default:
      return code
  }
}

export function formatInstallSourceLine(scan: {
  source: { owner: string; repo: string; ref: string | null; commit: string | null }
  candidates: unknown[]
}): string {
  const { owner, repo, ref, commit } = scan.source
  const at = ref ?? (commit ? commit.slice(0, 7) : '')
  return L(
    `${owner}/${repo}${at ? ` · ${at}` : ''} · 找到 ${scan.candidates.length} 个`,
    `${owner}/${repo}${at ? ` · ${at}` : ''} · ${scan.candidates.length} found`
  )
}

export function formatInstallOverwrite(names: readonly string[], location?: Location): string {
  return L(
    `将覆盖库里已有的 ${joinNames(names)}，旧版本移到${location === 'local' ? '' : '服务器'}回收目录。`,
    `Replaces ${joinNames(names)} already in the library; the old copies go to the recycle bin.`
  )
}

export function formatInstallButton(count: number, overwrite: boolean): string {
  return L(
    `${overwrite ? '覆盖并安装' : '安装'}${count > 0 ? ` ${count} 个` : ''}`,
    `${overwrite ? 'Replace and install' : 'Install'}${count > 0 ? ` ${count}` : ''}`
  )
}

export function formatInstallDone(names: readonly string[]): string {
  return L(
    `已安装 ${joinNames(names)}，在下方列表里按 Agent 开启。`,
    `Installed ${joinNames(names)}. Turn them on per agent in the list below.`
  )
}

/** Meta line above skills.sh search results. */
export function formatSearchMeta(count: number): string {
  return L(`skills.sh · ${count} 个结果`, `skills.sh · ${count} ${count === 1 ? 'result' : 'results'}`)
}

/** Abbreviates skills.sh install counts (999, 1.3K, 916K, 1.3M); identical in zh and en. */
export function formatInstallCount(count: number): string {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  if (n < 1_000) return String(n)
  const formatUnit = (value: number, unit: string): string => {
    if (value < 10) {
      const rounded = Math.round(value * 10) / 10
      if (rounded >= 10) return `10${unit}`
      return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}${unit}`
    }
    return `${Math.round(value)}${unit}`
  }
  if (n < 999_500) return formatUnit(n / 1_000, 'K')
  if (n < 999_500_000) return formatUnit(n / 1_000_000, 'M')
  return formatUnit(n / 1_000_000_000, 'B')
}

// Two real-world causes, verified against live skills.sh data: the scan stops at 200 skills in
// very large repositories, and the skills.sh index can still list skills a repository has since
// removed or renamed. Each case gets its own hint so the user knows what to do next.
export function formatSearchSkillNotFound(name: string, source: string, truncated = false): string {
  if (truncated) {
    return L(
      `${source} 里的 skill 超过 200 个，只读了前 200 个，没有 ${q(name)}。请在 GitHub 上找到它所在的文件夹，粘贴那个链接。`,
      `${source} has more than 200 skills and only the first 200 were read; ${q(name)} is not among them. Paste the GitHub link of its folder instead.`
    )
  }
  return L(
    `在 ${source} 里没有找到 ${q(name)}，可能已被仓库删除或改名（skills.sh 的索引会滞后）。`,
    `${q(name)} was not found in ${source}; the repository may have removed or renamed it (the skills.sh index can lag).`
  )
}

export function formatSearchCandidateProblem(
  name: string,
  problem: { code: string; message?: string }
): string {
  return L(
    `${q(name)}无法安装：${formatInstallProblem(problem.code)}。`,
    `Cannot install ${q(name)}: ${formatInstallProblem(problem.code)}.`
  )
}

export const GLOBAL_INSTALLED_TEXT = (location?: Location): string =>
  L(`已安装到${location === 'local' ? '本机' : '服务器'}所有 Bot 和项目、所有 Agent`, 'Installed in every Bot and project, for every agent')
export const PANEL_TITLE = 'Skill Loadout'
export const SECTION_GLOBAL = (): string => L('全局 · 所有 Bot 和项目', 'Global · everywhere')
export const SECTION_ENABLED = (): string => L('当前 Bot / 项目 · 已启用', 'This Bot / project · on')
export const SECTION_DISABLED = (): string => L('当前 Bot / 项目 · 未启用', 'This Bot / project · off')
export const ENABLED_SECTION_TIP = (): string =>
  L('当前 Bot / 项目里至少有一个 Agent 已打开', 'On for at least one agent in this Bot or project')
export const DISABLED_SECTION_TIP = (): string =>
  L('当前 Bot / 项目里还没有 Agent 打开；点亮 logo 即可启用', 'Off for every agent here; tap a logo to turn it on')
export const GLOBAL_DISABLE_CONFIRM = (): string =>
  L(
    '取消全局后，这些 skill 会从所有 Bot 和项目中移除，需要时再单独开启。',
    'These skills will be removed from every Bot and project. Turn them on one by one when you need them.'
  )

/** `off` of the category's `count` skills are turned off on their own and stay so. */
export function formatGlobalEnableConfirm(category: string, count: number, location?: Location, off = 0): string {
  const local = location === 'local'
  const installed = count - off
  if (off > 0 && installed === 0) {
    return L(
      `${q(category)}里的 ${count} 个 skill 都单独关闭过，设为全局后仍保持关闭。`,
      `Every skill in ${q(category)} is turned off on its own and stays off after it becomes global.`
    )
  }
  const text = L(
    `${q(category)}里的 ${installed} 个 skill 会安装到${local ? '本机' : '服务器'}上所有 Bot 和项目、所有 Agent，并从各处的单独设置中移除。`,
    `The ${installed} ${installed === 1 ? 'skill' : 'skills'} in ${q(category)} will be installed in every Bot and project on ${local ? 'this computer' : 'the server'}, for every agent, replacing their separate settings.`
  )
  if (off === 0) return text
  return text + L(
    `另有 ${off} 个单独关闭过的保持关闭。`,
    ` ${off} turned off on ${off === 1 ? 'its own stays' : 'their own stay'} off.`
  )
}

export const GLOBAL_OFF_TOOLTIP = (): string =>
  L('只关闭这一个（分类里其他的不变）', 'Turn off only this one (the rest of the category stays)')
export const GLOBAL_OFF_STATUS = (): string => L('已从全局单独关闭', 'Turned off globally')
export const GLOBAL_RESTORE_LABEL = (): string => L('恢复全局', 'Restore global')
export const GLOBAL_RESTORED_NOTICE = (): string => L('已恢复全局', 'Global again')
export const RESTORE_COPY_LABEL = (): string => L('恢复成库里的版本', 'Restore library version')
/** `complete` is false when some copy could not be restored: then only the recycle bin part is said. */
export const COPY_RESTORED_NOTICE = (complete: boolean): string => complete
  // Restoring from the recycle bin goes into the library, not back to where the copy was.
  ? L('已恢复成库里的版本。改过的那份在回收站；从回收站还原会用它替换库里的版本。', 'Library version restored. Your edited copy is in the recycle bin; restoring it from there replaces the library version with it.')
  : L('改过的那份已移到回收站；从回收站还原会用它替换库里的版本。', 'Your edited copy was moved to the recycle bin; restoring it from there replaces the library version with it.')
export const BOT_OWN_SKILL_HINT = (only: boolean): string =>
  (only ? L('这个 Bot 自己的 skill。', 'This Bot\'s own skill. ') : L('其中一份是这个 Bot 自己的 skill。', 'One copy is this Bot\'s own skill. ')) +
  L('导入后由插件管理，Bot 再改它会变成“改过的副本”。', 'Once imported, Skill Loadout manages it: if the Bot edits it again, it becomes an edited copy.')
export function formatRestoredToast(name: string): string {
  return L(`${q(name)}已恢复全局，在“全局”分组里`, `${q(name)} is global again. It is in the Global group.`)
}

/** `together` names the other agents this click switches as well (one shared folder). */
export function formatAgentTooltip(label: string, on: boolean, together: readonly string[] = []): string {
  if (together.length) {
    const others = joinNames(together)
    return on
      ? L(`${label}：已安装，点击和 ${others} 一起移除`, `${label}: on, click to remove with ${others}`)
      : L(`${label}：点击和 ${others} 一起安装`, `${label}: click to install with ${others}`)
  }
  return on ? L(`${label}：已安装，点击移除`, `${label}: on, click to remove`) : L(`${label}：点击安装`, `${label}: click to install`)
}

export function formatAllAgentsTooltip(allOn: boolean): string {
  return allOn ? L('从所有 Agent 移除', 'Remove from all agents') : L('给所有 Agent 安装', 'Install for all agents')
}

export function formatGlobalToggleTooltip(category: string, isGlobal: boolean, off = 0): string {
  if (isGlobal) {
    return off > 0
      ? L(`${q(category)}已设为全局（其中 ${off} 个已单独关闭），点击取消全局`, `${q(category)} is global (${off} turned off on ${off === 1 ? 'its' : 'their'} own), click to undo`)
      : L(`${q(category)}已设为全局，点击取消全局`, `${q(category)} is global, click to undo`)
  }
  const kept = off > 0 ? L(`；${off} 个单独关闭的会保持关闭`, `; ${off} turned off on ${off === 1 ? 'its own stays' : 'their own stay'} off`) : ''
  return L(
    `将${q(category)}设为全局（所有 Bot 和项目、所有 Agent${kept}）`,
    `Make ${q(category)} global (every Bot and project, every agent${kept})`
  )
}

/** However many commits behind, an update always goes straight to the latest one. */
export function formatUpdateTooltip(): string {
  return L('更新到最新版', 'Update to the latest version')
}

const TARGET_LABELS: Record<string, string> = {
  '.claude/skills': 'Claude',
  '.agents/skills': 'Codex/Antigravity',
  '.agent/skills': 'Antigravity',
  '.codebuddy/skills': 'CodeBuddy'
}
/** Agent names of the user-level folders; "global" is added in the current language. */
const GLOBAL_TARGET_LABELS: Record<string, string> = {
  '~/.claude/skills': 'Claude',
  '~/.agents/skills': 'Codex/Antigravity',
  '~/.codebuddy/skills': 'CodeBuddy'
}

export function targetLabel(dir: string, targets?: TargetDef[]): string {
  const mapped = TARGET_LABELS[dir]
  if (mapped) return mapped
  const globalAgents = GLOBAL_TARGET_LABELS[dir]
  if (globalAgents) return L(`${globalAgents} 全局`, `${globalAgents} global`)
  const found = targets?.find((t) => t.dir === dir)
  if (found && found.agents.length > 0) return found.agents.join('/')
  return dir
}

/**
 * The label of a folder together with every folder that is the same physical one (`aliasOf`, as in
 * Orca's bot folders), so a problem there is not reported as Claude's alone.
 */
export function sharedTargetLabel(dir: string, links: Record<string, LinkInfo>, targets?: TargetDef[]): string {
  const dirs = [dir, ...Object.keys(links).filter((other) => links[other]?.aliasOf === dir)]
  return [...new Set(dirs.flatMap((d) => targetLabel(d, targets).split('/')))].join('/')
}

export function formatTargetLine(target: TargetInfo): string {
  if (target.location === 'local') return L('本机', 'This computer')
  return L(`服务器 ${target.environmentName || '未指定'}`, `Server ${target.environmentName || '(not set)'}`)
}

export function truncateDescription(text: string, maxLen = 90): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= maxLen) return singleLine
  return `${singleLine.slice(0, maxLen - 1)}…`
}

export function expectedDirsForAgents(agents: readonly AgentId[]): Set<string> {
  const set = new Set<AgentId>(agents)
  if (set.has('codex')) set.add('antigravity')
  const dirs = new Set<string>()
  if (set.has('claude')) dirs.add('.claude/skills')
  if (set.has('codebuddy')) dirs.add('.codebuddy/skills')
  if (set.has('codex')) {
    dirs.add('.agents/skills')
  } else if (set.has('antigravity')) {
    dirs.add('.agent/skills')
  }
  return dirs
}

/** The folder `dir` really is (`aliasOf`, e.g. in an Orca Bot), and whether others are that folder too. */
function sharedFolders(links: Record<string, LinkInfo>) {
  const folder = (dir: string): string => links[dir]?.aliasOf ?? dir
  const shared = new Set(Object.values(links).flatMap((info) => info.aliasOf ?? []))
  return { folder, shared }
}

/** The agents reading any of these folders, as far as the folder is a shared one. */
function sharedReaders(dirs: Iterable<string>, links: Record<string, LinkInfo>): AgentId[] {
  const { folder, shared } = sharedFolders(links)
  const wanted = new Set([...dirs].map(folder).filter((f) => shared.has(f)))
  return DEFAULT_AGENTS.filter((agent) => agent.dirs.some((dir) => wanted.has(folder(dir)))).map((agent) => agent.id)
}

/** The agents switched together with `agent`; just itself where it shares no folder. */
export function sharedAgentGroup(agent: AgentId, links: Record<string, LinkInfo>): AgentId[] {
  const group = sharedReaders(DEFAULT_AGENTS.find((a) => a.id === agent)!.dirs, links)
  return group.length ? group : [agent]
}

/**
 * The agents that see the skill: the recorded ones, and whoever reads a shared folder one of them
 * has it in. An Antigravity-only skill sits in `.agent/skills`, which nobody else reads.
 */
export function agentsSeeing(recorded: readonly AgentId[], links: Record<string, LinkInfo>): AgentId[] {
  const seeing = new Set([...recorded, ...sharedReaders(expectedDirsForAgents(recorded), links)])
  return AGENT_IDS.filter((id) => seeing.has(id))
}

/**
 * The only edited copy is a second one in `.agent/skills`, while `agents` give Antigravity the skill
 * through a shared folder: moving it away turns nothing off.
 */
export function isEditedSecondCopy(agents: readonly AgentId[], links: Record<string, LinkInfo>): boolean {
  const { folder } = sharedFolders(links)
  const edited = Object.keys(links).filter((dir) => links[dir]!.userModified && !links[dir]!.aliasOf)
  return agents.includes('antigravity') && edited.join() === '.agent/skills' &&
    sharedAgentGroup('antigravity', links).length > 1 &&
    [...expectedDirsForAgents(agents)].some((dir) => folder(dir) === folder('.agents/skills'))
}

/**
 * Computes the next canonical agent set when toggling `toggled`.
 * Agents in `together` (one shared folder) go on or off as one. Otherwise: turning Codex ON also
 * turns Antigravity ON; turning Antigravity OFF while Codex is ON also turns Codex OFF (both read
 * `.agents/skills`).
 */
export function computeNextAgents(
  current: readonly AgentId[],
  toggled: AgentId,
  antigravitySelectable = true,
  together: readonly AgentId[] = []
): { next: AgentId[]; coupled: boolean } {
  const set = new Set<AgentId>(current)
  let coupled = false
  if (together.length > 1) {
    const off = set.has(toggled)
    for (const id of together) off ? set.delete(id) : set.add(id)
    // The CLI would turn Antigravity back on for Codex.
    if (off && together.includes('antigravity')) set.delete('codex')
  } else if (set.has(toggled)) {
    set.delete(toggled)
    if (toggled === 'antigravity' && set.has('codex')) {
      set.delete('codex')
      coupled = true
    }
  } else {
    set.add(toggled)
    if (antigravitySelectable && toggled === 'codex' && !set.has('antigravity')) {
      set.add('antigravity')
      coupled = true
    }
  }
  const next = AGENT_IDS.filter((id) => set.has(id))
  return { next, coupled }
}

export type StatusSummary = {
  tone: 'neutral' | 'success' | 'warning' | 'danger'
  text: string
  /** An edited copy is left in a folder that should be empty: the card offers the two choices. */
  resolvable?: boolean
  /** An edited copy is in use: the card offers to put the library version back in one click. */
  restorable?: boolean
}

export function summarizeSkillStatus(
  agents: readonly AgentId[],
  links: Record<string, LinkInfo>,
  targets: TargetDef[]
): StatusSummary | null {
  const orderedDirs = targets.length > 0 ? targets.map((t) => t.dir) : Object.keys(links)
  const expected = expectedDirsForAgents(agents)
  // A folder that is the same physical folder as another one (`aliasOf`, e.g. Orca's bot folders)
  // shows that folder's entry. When the alias is wanted, so is the folder behind it; and the alias
  // is not looked at on its own below, or the one entry would be counted twice (and, for the
  // agent that is off, called a leftover).
  for (const dir of [...expected]) {
    const of = links[dir]?.aliasOf
    if (of) expected.add(of)
  }
  // The CLI makes no `.agent/skills` copy when `.agents/skills` (which Antigravity reads too) is the
  // same folder as one that gets the skill anyway, so its absence is not a missing link.
  const agentsDir = links['.agents/skills']
  if (agentsDir && expected.has(agentsDir.aliasOf ?? '.agents/skills') && (links['.agent/skills']?.status ?? 'missing') === 'missing') {
    expected.delete('.agent/skills')
  }
  const entries = orderedDirs
    .filter((dir) => !links[dir]?.aliasOf)
    .map((dir) => ({
      dir,
      label: sharedTargetLabel(dir, links, targets),
      info: links[dir]
    }))

  // A copy the user edited is not a stranger's file: say so, instead of "name conflict".
  const edited = entries.filter((e) => e.info?.userModified)
  const editedInUse = edited.filter((e) => expected.has(e.dir)).map((e) => e.label)
  const editedLeft = edited.filter((e) => !expected.has(e.dir)).map((e) => e.label)
  const conflicting = entries.filter((e) => e.info?.status === 'conflict' && !e.info.userModified && !e.info.possibleLeftover)
  const conflicts = conflicting.map((e) => e.label)
  const unfinished = entries.filter((e) => e.info?.possibleLeftover).map((e) => e.info!.path)
  const broken = entries.filter((e) => e.info?.status === 'broken').map((e) => e.label)
  const missing = entries
    .filter((e) => expected.has(e.dir) && (!e.info || e.info.status === 'missing'))
    .map((e) => e.label)
  const leftover = entries
    .filter((e) => !expected.has(e.dir) && e.info?.status === 'linked')
    .map((e) => e.label)

  const parts: string[] = []
  if (editedLeft.length > 0) {
    parts.push(L(`${joinNames(editedLeft)} 里还留着你改过的副本`, `${joinNames(editedLeft)}: your edited copy is still there`))
  }
  if (editedInUse.length > 0) {
    parts.push(L(`${joinNames(editedInUse)} 的副本被你改过，不再随库更新`, `${joinNames(editedInUse)}: you edited this copy, so it no longer follows the library`))
  }
  if (conflicts.length > 0) {
    const paths = joinNames(conflicting.map((e) => e.info!.path))
    parts.push(
      L(
        `${joinNames(conflicts)} 有同名文件冲突（已保留原样）：${paths}。把它移走或改名后再打开开关`,
        `${joinNames(conflicts)}: name conflict, left as is: ${paths}. Move or rename it, then switch on again`
      )
    )
  }
  if (unfinished.length > 0) parts.push(formatPossibleLeftover(unfinished))
  if (broken.length > 0) {
    parts.push(
      agents.length > 0
        ? L(`${joinNames(broken)} 链接已失效`, `${joinNames(broken)}: link broken`)
        : L(`${joinNames(broken)} 存在失效链接`, `${joinNames(broken)}: broken link left`)
    )
  }
  if (missing.length > 0) parts.push(L(`${joinNames(missing)} 缺少链接`, `${joinNames(missing)}: link missing`))
  if (leftover.length > 0) parts.push(L(`${joinNames(leftover)} 仍有残留链接`, `${joinNames(leftover)}: leftover link`))

  if (parts.length === 0) return null
  return {
    tone:
      conflicts.length > 0 || unfinished.length > 0 || broken.length > 0 || leftover.length > 0 || edited.length > 0
        ? 'warning'
        : 'neutral',
    text: joinClauses(parts),
    ...(editedLeft.length > 0 ? { resolvable: true } : {}),
    ...(editedInUse.length > 0 ? { restorable: true } : {})
  }
}

export function summarizeGlobalLinks(
  globalLinks?: Record<string, LinkInfo>
): StatusSummary | null {
  if (!globalLinks) return null
  const parts: string[] = []
  let resolvable = false
  for (const [dir, info] of Object.entries(globalLinks)) {
    if (info.status === 'linked') continue
    if (info.userModified) {
      parts.push(L(`${dir} 的副本被你改过，不再随库更新`, `${dir}: you edited this copy, so it no longer follows the library`))
      resolvable = true
    } else if (info.status === 'conflict') {
      parts.push(
        L(
          `${dir} 里已有同名 skill，未覆盖：${info.path}。把它移走或改名后，用 ⋯ 里的体检修复`,
          `${dir} already has a skill with this name, not replaced: ${info.path}. Move or rename it, then run Health check in ⋯`
        )
      )
    } else if (info.status === 'broken') {
      parts.push(L(`${dir} 链接已失效`, `${dir}: link broken`))
    } else if (info.status === 'missing') {
      parts.push(L(`${dir} 缺少全局链接`, `${dir}: global link missing`))
    }
  }
  if (parts.length === 0) return null
  return { tone: 'warning', text: joinClauses(parts), ...(resolvable ? { resolvable } : {}) }
}

export function summarizeMissingEntry(
  links: Record<string, LinkInfo>,
  targets: TargetDef[]
): string {
  // An alias folder (`aliasOf`) shows the entry of another folder; that one is listed once, as itself.
  const dirs = (targets.length > 0 ? targets.map((t) => t.dir) : Object.keys(links)).filter((d) => !links[d]?.aliasOf)
  const label = (d: string) => sharedTargetLabel(d, links, targets)
  const broken = dirs.filter((d) => links[d]?.status === 'broken').map(label)
  const linked = dirs.filter((d) => links[d]?.status === 'linked').map(label)
  const conflicting = dirs.filter((d) => links[d]?.status === 'conflict' && !links[d]?.userModified)
  const conflicts = conflicting.map(label)
  const edited = dirs.filter((d) => links[d]?.userModified).map(label)

  const parts: string[] = []
  if (edited.length > 0) {
    parts.push(L(`${joinNames(edited)} 里还留着你改过的副本`, `${joinNames(edited)}: your edited copy is still there`))
  }
  if (broken.length > 0) parts.push(L(`${joinNames(broken)} 存在失效链接`, `${joinNames(broken)}: broken link`))
  if (linked.length > 0) parts.push(L(`${joinNames(linked)} 仍有链接`, `${joinNames(linked)}: still linked`))
  if (conflicts.length > 0) {
    const paths = joinNames(conflicting.map((d) => links[d]!.path))
    parts.push(
      L(
        `${joinNames(conflicts)} 有同名文件冲突（不会删除）：${paths}。不需要的话请手动移走`,
        `${joinNames(conflicts)}: name conflict, will not be deleted: ${paths}. Move it away yourself if you do not need it`
      )
    )
  }
  return joinClauses(parts) || L('只剩记录里的残留', 'Only left in the record')
}

/** The user has to decide about such a folder: a copy they keep on purpose can look the same. */
function formatPossibleLeftover(paths: readonly string[]): string {
  return L(
    `${joinNames(paths)} 里的文件和库里完全一样，可能是旧版没删完的残留。没有自动删除；不需要的话，请手动删掉这个文件夹再试。`,
    `${joinNames(paths)} only holds files identical to the library, maybe left by an older version that could not finish removing it. It was not deleted; if you do not need it, delete the folder yourself and try again.`
  )
}

export function formatToggleConflict(
  entry: ToggleResult['results'][number],
  targets: TargetDef[],
  errors: ToggleResult['errors']
): string | null {
  // What the user just chose for a copy they edited: confirm it instead of calling it a conflict.
  const dirsWith = (action: LinkInfo['action']): string[] =>
    Object.entries(entry.links)
      .filter(([, info]) => info.action === action)
      .map(([dir]) => dir)
  const settled = [
    ...dirsWith('trashed').map((dir) => L(`${dir} 里改过的副本已移到回收站`, `Your edited copy in ${dir} is in the recycle bin`)),
    ...dirsWith('kept').map((dir) => L(`${dir} 里的文件夹原样保留，插件不再管理`, `The folder in ${dir} stays as it is; Skill Loadout no longer manages it`))
  ]
  if (settled.length > 0) return joinClauses(settled)

  // Edited copies are left out: the card's status line and the choice below it cover them.
  const leftovers = Object.values(entry.links).filter((info) => info.possibleLeftover && !info.aliasOf)
  if (leftovers.length > 0) return formatPossibleLeftover(leftovers.map((info) => info.path))
  const conflicting = Object.entries(entry.links).filter(
    ([, info]) => !info.aliasOf && !info.userModified && (info.status === 'conflict' || info.action === 'conflict' || info.action === 'skipped_conflict')
  )

  if (conflicting.length > 0) {
    const names = joinNames(conflicting.map(([dir]) => sharedTargetLabel(dir, entry.links, targets)))
    const paths = joinNames(conflicting.map(([, info]) => info.path))
    return L(
      `${names} 已存在同名文件或文件夹，已保留原样未覆盖：${paths}。把它移走或改名后再打开开关。`,
      `${names} already has a file or folder with this name; left as is: ${paths}. Move or rename it, then switch on again.`
    )
  }

  // FILE_IN_USE is explained in the error box on top.
  const relatedErrors = errors.filter((e) => e.code !== 'MIRROR_MODIFIED' && e.code !== 'FILE_IN_USE' && (!e.name || e.name === entry.name))
  if (relatedErrors.length > 0) {
    return joinClauses(relatedErrors.map((e) => e.message))
  }
  return null
}

const ISSUE_TYPE_LABELS: Record<string, [zh: string, en: string]> = {
  missing_link: ['缺少链接', 'Missing link'],
  broken_link: ['链接失效', 'Broken link'],
  conflict: ['同名冲突（需手动处理）', 'Name conflict (fix by hand)'],
  unrecorded_link: ['未记录的残留链接', 'Leftover unrecorded link'],
  missing_from_library: ['仓库中已不存在', 'No longer in the library']
}

export function formatDoctorIssue(
  issue: DoctorResult['issues'][number],
  targets: TargetDef[],
  links: Record<string, LinkInfo> = {}
): string {
  const label: [string, string] | undefined = issue.userModified
    ? ['副本被你改过（要你来选）', 'You edited this copy (your choice is needed)']
    : ISSUE_TYPE_LABELS[issue.type]
  const kind = label ? L(label[0], label[1]) : issue.type
  const dir = issue.target ? (links[issue.target]?.aliasOf ?? issue.target) : ''
  const where = dir ? ` [${sharedTargetLabel(dir, links, targets)}]` : ''
  if (issue.possibleLeftover && issue.path) return `${issue.name}${where}${L('：', ': ')}${formatPossibleLeftover([issue.path])}`
  const text = L(`${kind}：${issue.name}${where}`, `${kind}: ${issue.name}${where}`)
  if (issue.type !== 'conflict' || issue.userModified || !issue.path) return text
  return L(`${text}：${issue.path}。把它移走或改名后再修复`, `${text}: ${issue.path}. Move or rename it, then fix again`)
}

/** The same command as docs/INSTALL.md (a test keeps the two equal). */
export const CLI_UPDATE_COMMAND = 'cd ~/skill-loadout && git pull && bash scripts/install-server.sh'

/**
 * How to bring the sync tool up to date for `target`, and on which machine. On local Windows the
 * plugin always runs the copy it ships with, so updating the plugin is all there is to do.
 */
export function cliUpdateAdvice(target?: Partial<TargetInfo> | null): { text: string; command: string | null } {
  if (target?.location === 'local' && isWindowsFolder(target.path ?? '')) {
    return {
      text: L(
        '在 Orca 里更新 Skill Loadout 插件即可：本机用的是插件自带的同步工具。',
        'Update the Skill Loadout plugin in Orca: this computer uses the sync tool that ships with it.'
      ),
      command: null
    }
  }
  const name = target?.environmentName
  return {
    text:
      target?.location === 'local'
        ? L('在存放这个 Bot / 项目的电脑上运行：', 'Run this on the computer that holds this Bot or project:')
        : name
          ? L(`在服务器 ${name} 上运行：`, `Run this on server ${name}:`)
          : L('在服务器上运行：', 'Run this on the server:'),
    command: CLI_UPDATE_COMMAND
  }
}

function isWindowsFolder(path: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)
}

/** Whether the tool's version is behind the plugin's; a tool too old to report one counts as behind. */
export function isCliOutdated(cli: string | null, plugin: string): boolean {
  if (!cli) return true
  const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map((n) => Number(n) || 0)
  const [a, b] = [parts(cli), parts(plugin)]
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  }
  return false
}

export type FormattedError = {
  title: string
  message: string
  /** A command the user can copy, shown under the message. */
  command?: string
  showDetails: boolean
  detailsText?: string
}

function extractParenNames(message: string): string | null {
  const match = /\(([^)]+)\)/.exec(message)
  return match?.[1]?.trim() || null
}

/** Git output that means GitHub could not be reached: TLS, DNS, proxy, timeout, refused or reset connections. */
const GIT_NETWORK_PATTERN =
  /SSL|TLS|schannel|handshake|Could not resolve host|Failed to connect|Connection (?:timed out|refused|reset|was reset)|timed out|proxy|Recv failure|unable to access .*: (?:Empty reply|OpenSSL)|early EOF|RPC failed|Couldn't connect/i
/** Git output that means the repository refused us: missing sign-in, wrong account or no access. */
const GIT_AUTH_PATTERN =
  /Authentication failed|could not read Username|terminal prompts disabled|Repository not found|Permission denied|\b40[13]\b/i

/** One sentence for a failed git step, chosen from what git printed. */
export function gitFailureHint(output: string): string {
  if (GIT_AUTH_PATTERN.test(output)) {
    return L(
      '无法访问插件仓库：GitHub 登录凭据缺失或没有权限，请在终端里运行一次 git fetch 完成登录后重试。',
      'Cannot reach the plugin repository: GitHub sign-in is missing or not allowed. Run git fetch once in a terminal to sign in, then try again.'
    )
  }
  if (GIT_NETWORK_PATTERN.test(output)) {
    return L('连接 GitHub 失败，请检查网络或代理后重试。', 'Could not connect to GitHub. Check your network or proxy and try again.')
  }
  return L('拉取更新时发生错误，请查看详细信息。', 'Pulling the update failed. See the details.')
}

/** The open file that the CLI names in a FILE_IN_USE message (also inside REMOVE_BLOCKED), '' if it cannot tell. */
function busyFileOf(message: string): string | null {
  if (!message.includes(' is open in another program')) return null
  const file = /: ([^\n]+?) is open in another program/.exec(message)?.[1] ?? ''
  return file.startsWith('a file in ') ? '' : file
}

export function formatSkillError(error: SkillError, location?: Location, target?: TargetInfo | null): FormattedError {
  const local = location === 'local'
  const busyFile = busyFileOf(error.message)
  switch (busyFile === null ? error.code : 'FILE_IN_USE') {
    case 'FILE_IN_USE':
      return {
        title: L('有文件正被其他程序占用', 'A file is open in another program'),
        message: busyFile
          ? L(`${busyFile} 正被其他程序打开，它所在的 skill 文件夹没有改动。关掉那个程序（编辑器、终端或智能体）后再试一次。`, `${busyFile} is open in another program, so its skill folder was not changed. Close that program (an editor, terminal or agent), then try again.`)
          : L('skill 文件夹里有文件正被其他程序打开，或有程序把它当作当前目录，所以没有改动它。关掉那个程序后再试一次。', 'A file in the skill folder is open in another program, or a program uses it as its current folder, so it was not changed. Close that program, then try again.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'UNKNOWN_COMMAND':
    // An older tool knows the command but not a flag added to it later.
    case 'UNKNOWN_FLAG': {
      const advice = cliUpdateAdvice(target ?? (location ? { location } : null))
      return {
        title: local
          ? L('本机的同步工具版本太旧', 'The sync tool is too old')
          : L('服务器上的同步工具版本太旧', 'The server’s sync tool is too old'),
        message: L(`现有的 orca-skill 不支持这个操作，请更新后再试。${advice.text}`, `This orca-skill does not support this. Update it, then try again. ${advice.text}`),
        ...(advice.command ? { command: advice.command } : {}),
        showDetails: true,
        detailsText: error.output || error.message
      }
    }
    case 'INVALID_URL':
      return {
        title: L('链接无法识别', 'Link not recognized'),
        message: L('请粘贴 GitHub 仓库链接，例如 https://github.com/owner/repo，或仓库里某个文件夹的链接（…/tree/main/路径）。', 'Paste a GitHub repository link such as https://github.com/owner/repo, or the link of a folder in it (…/tree/main/path).'),
        showDetails: false
      }
    case 'REPO_NOT_FOUND':
      return {
        title: L('找不到这个仓库', 'Repository not found'),
        message: L('仓库不存在，或者是私有仓库（目前只支持公开仓库）。', 'The repository does not exist or is private (only public repositories are supported).'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'REF_NOT_FOUND':
      return {
        title: L('找不到这个分支或版本', 'Branch or version not found'),
        message: L('链接里的分支、标签或提交在仓库中不存在（名字里带斜杠的分支也查过了）。提交号需要完整的 40 位。', 'The branch, tag or commit in the link does not exist (branch names with slashes were checked too). A commit id needs all 40 characters.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'PATH_NOT_FOUND':
      return {
        title: L('找不到这个文件夹', 'Folder not found'),
        message: L('链接里的路径在仓库中不存在。', 'The path in the link does not exist in the repository.'),
        showDetails: false
      }
    case 'DOWNLOAD_FAILED':
      return {
        title: L('下载失败', 'Download failed'),
        message: L(local ? '没能从 GitHub 下载这个仓库，请检查网络后重试。' : '服务器没能从 GitHub 下载这个仓库，请检查服务器网络后重试。', 'The repository could not be downloaded from GitHub. Check the network and try again.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'DOWNLOAD_EXPIRED':
      return {
        title: L('下载已过期', 'Download expired'),
        message: L('检测结果只保留一小时，请重新检测这个链接。', 'Scan results are kept for one hour. Scan the link again.'),
        showDetails: false
      }
    case 'GIT_NOT_FOUND':
      return {
        title: L('未安装 git', 'git is not installed'),
        message: L('从 GitHub 安装需要当前环境有 git 命令。', 'Installing from GitHub needs the git command here.'),
        showDetails: false
      }
    case 'SEARCH_SKILL_NOT_FOUND':
      return {
        title: L('仓库里没找到这个 skill', 'Skill not found in repository'),
        message: error.message,
        showDetails: false
      }
    case 'SEARCH_CANDIDATE_PROBLEM':
      return {
        title: L('无法安装这个 skill', 'Cannot install this skill'),
        message: error.message,
        showDetails: false
      }
    case 'no_focused_workspace':
      return {
        title: L('未选中 Bot 或项目', 'No Bot or project selected'),
        message: L('请先在 Orca 中打开一个 Bot 或项目，然后再点「刷新」。', 'Open a Bot or project in Orca, then click Refresh.'),
        showDetails: false
      }
    case 'workspace_path_unknown':
      return {
        title: L('找不到当前 Bot / 项目的文件夹', 'Folder not found'),
        message: L('服务器没有告诉我这个 Bot / 项目在哪个文件夹。如果是刚建好的，稍等几秒再点「刷新」。', 'The server did not say which folder this Bot or project is in. If it was just created, wait a few seconds and click Refresh.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'server_cli_not_installed':
      return {
        title: local
          ? L('本机未安装同步工具', 'Sync tool not installed on this computer')
          : L('服务器未安装同步工具', 'Sync tool not installed on the server'),
        // Catalog users never cloned the repo, so point at the public page, not "the project".
        message:
          local
            ? L('本机尚未安装 orca-skill 工具。请按 github.com/klaycuwy/skill-loadout 中 docs/INSTALL.md 第一节在本机安装后再试。', 'orca-skill is not installed on this computer. Install it as described in section 1 of docs/INSTALL.md at github.com/klaycuwy/skill-loadout, then try again.')
            : L('服务器上尚未安装 orca-skill 工具。请按 github.com/klaycuwy/skill-loadout 中 docs/INSTALL.md 第一节在服务器上安装后再试。', 'orca-skill is not installed on the server. Install it as described in section 1 of docs/INSTALL.md at github.com/klaycuwy/skill-loadout, then try again.'),
        showDetails: Boolean(error.output),
        detailsText: error.output
      }
    case 'local_cli_not_installed':
      return {
        title: L('本机未找到 orca-skill 脚本', 'orca-skill script not found on this computer'),
        message:
          // The plugin ships its own copy since v1.1.0, so a miss means a damaged install.
          L('插件自带的 orca-skill 脚本不见了。请在 Orca 里重新安装 Skill Loadout，或在插件设置中填写「Plugin repo path」指向本机仓库目录。', 'The orca-skill script bundled with the plugin is missing. Reinstall Skill Loadout in Orca, or set "Plugin repo path" in the plugin settings to your local clone.'),
        showDetails: Boolean(error.output || error.message),
        detailsText: error.output || error.message
      }
    case 'node_not_found':
      return {
        title: L('本机未找到 Node.js', 'Node.js not found on this computer'),
        message: L('在 Windows 本机使用需要 Node.js 20+ 运行 orca-skill。请安装 Node.js 并重启 Orca 后重试。', 'On this Windows computer orca-skill needs Node.js 20+. Install Node.js, restart Orca and try again.'),
        showDetails: Boolean(error.output || error.message),
        detailsText: error.output || error.message
      }
    case 'local_command_failed':
      return {
        title: L(`本机同步工具执行失败 (${error.code})`, `Local sync tool failed (${error.code})`),
        message: L(`本机 orca-skill 执行出错，请展开详细信息查看日志。${error.message}`, `orca-skill failed on this computer; open the details for the log. ${error.message}`),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'environment_ambiguous': {
      const names = extractParenNames(error.message)
      const listHint = names ? L(`（${names}）`, ` (${names})`) : ''
      return {
        title: L('检测到多个服务器环境', 'Several server environments found'),
        message: L(`本机保存了多个服务器环境${listHint}，请在插件设置中填写「Server environment」指定其中一个。`, `Several server environments are saved${listHint}. Pick one with "Server environment" in the plugin settings.`),
        showDetails: false
      }
    }
    case 'environment_not_found':
      return {
        title: L('未找到服务器环境', 'Server environment not found'),
        message: L('未找到可用的服务器环境。请在插件设置中填写「Server environment」（可在终端运行 orca environment list 查看名称）。', 'No usable server environment. Set "Server environment" in the plugin settings (run orca environment list in a terminal to see the names).'),
        showDetails: false
      }
    case 'orca_cli_not_found':
      return {
        title: L('未找到本地 Orca CLI', 'Local Orca CLI not found'),
        message: L('无法找到本地 orca 命令。请在插件设置中填写「Orca CLI path」为本地 orca 可执行文件的完整路径。', 'The local orca command was not found. Set "Orca CLI path" in the plugin settings to the full path of the orca executable.'),
        showDetails: false
      }
    case 'unsupported_workspace':
      return {
        title: L(`不支持的 Bot / 项目 (${error.code})`, `Unsupported Bot or project (${error.code})`),
        message: L(`Skill Loadout 支持本机和远程 Linux 服务器上的 Bot 与项目，暂不支持远程 Windows 服务器。${error.message}`, `Skill Loadout supports Bots and projects on this computer and on remote Linux servers, not on remote Windows servers. ${error.message}`),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'timeout':
      return {
        title: L(`操作超时 (${error.code})`, `Timed out (${error.code})`),
        message: local
          ? L(`等待结果超时，请稍后重试。${error.message}`, `This took too long. Try again later. ${error.message}`)
          : L(`请求服务器超时，请稍后重试。${error.message}`, `The server took too long to answer. Try again later. ${error.message}`),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'output_truncated':
      return {
        title: L(`输出被截断 (${error.code})`, `Output cut off (${error.code})`),
        message: L(`终端返回内容过长被截断，请点「刷新」重试。${error.message}`, `The terminal output was too long and got cut off. Click Refresh to try again. ${error.message}`),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'MIRROR_MODIFIED':
      return {
        title: L('副本被你改过，没有动它', 'You edited this copy, so it was left alone'),
        message: L('请在对应的 skill 上选择：移到回收站并停用，或原地保留（插件不再管理）。', 'Choose on the skill itself: move it to the recycle bin and turn it off, or keep it here, unmanaged.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'LOCK_TIMEOUT':
      return {
        title: L('技能库正被另一个操作占用', 'The library is busy with another change'),
        message: L('另一个窗口或命令正在修改技能库，这次什么都没改。稍等几秒再试一次。', 'Another window or command is changing the library. Nothing was changed; try again in a few seconds.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'TRASH_NO_SKILL_MD':
      return {
        title: L('不能还原到技能库', 'Cannot be restored to the library'),
        message: L('这份副本里没有 SKILL.md。文件还在回收站文件夹里，需要的话请手动取回。', 'This copy has no SKILL.md. Its files are still in the recycle bin folder; copy them out by hand if you need them.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'REMOVE_BLOCKED':
      return {
        title: L('无法删除 Skill (REMOVE_BLOCKED)', 'Cannot delete skill (REMOVE_BLOCKED)'),
        message: L(`删除被阻止，${local ? '技能库' : '服务器仓库'}中的文件未做改动。${error.message}`, `Delete was blocked; nothing in the library was changed. ${error.message}`),
        showDetails: true,
        detailsText: error.output || `${error.code}: ${error.message}`
      }
    case 'remote_runtime_unavailable':
      return {
        title: L('暂时连不上服务器', 'Cannot reach the server right now'),
        message: L('本机的 orca 命令连不上服务器，已自动重试 3 次。通常是网络走了中转、太慢，稍后点「刷新」再试。', 'The local orca command could not reach the server after 3 tries. The connection is usually just slow; click Refresh in a moment.'),
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'WORKSPACE_CHANGED_PARTIAL':
      return {
        title: L('Bot / 项目已切换', 'Switched Bot or project'),
        message: L(
          '分类改名只改了一部分：有些 skill 已经是新分类名，其余还是旧名。请核对列表，把剩下的再改一次。',
          'The category was only partly renamed: some skills have the new name, the rest the old one. Check the list and rename the remaining ones again.'
        ),
        showDetails: false
      }
    case 'WORKSPACE_CHANGED':
      return {
        title: L('Bot / 项目已切换', 'Switched Bot or project'),
        message: L('列表已刷新为当前 Bot / 项目，刚才的操作没有执行，请再点一次。', 'The list now shows the current Bot or project. Your last action did not run; click it again.'),
        showDetails: false
      }
    case 'SKILL_IS_GLOBAL':
      return {
        title: L('该 Skill 属于全局分类', 'This skill is in a global category'),
        message: L('全局分类里的 Skill 已自动安装到所有 Bot、项目和 Agent，不能单独开关。', 'Skills in a global category are installed in every Bot and project for every agent and cannot be switched one by one.'),
        showDetails: false
      }
    // The panel only shows this after reloading the list, so the stale card is already gone.
    case 'SKILL_NOT_FOUND':
      return {
        title: L('该 Skill 已不在技能库中', 'This skill is no longer in the library'),
        message: L('它可能已在别处被删除，列表已刷新。', 'It may have been deleted elsewhere. The list has been refreshed.'),
        showDetails: false
      }
    case 'TRASH_NOT_FOUND':
      return {
        title: L('回收站中已找不到该记录', 'No longer in the recycle bin'),
        message: L('该 Skill 可能已被还原或永久删除，请刷新回收站列表。', 'It may have been restored or deleted already. Refresh the recycle bin.'),
        showDetails: false
      }
    case 'SKILL_EXISTS':
      return {
        title: L('库中已存在同名 Skill', 'A skill with this name is already in the library'),
        message: L('目标名称已在 Skill 库中存在，请选择「覆盖还原」或先处理库中的同名 Skill。', 'The library already has a skill with this name. Choose "Restore and replace", or deal with the library copy first.'),
        showDetails: false
      }
    case 'invalid_agent':
      return {
        title: L(`Agent 参数无效 (${error.code})`, `Invalid agent (${error.code})`),
        message: error.message,
        showDetails: false
      }
    case 'invalid_tag':
    case 'INVALID_TAG':
      return {
        title: L(`分类格式无效 (${error.code})`, `Invalid category (${error.code})`),
        message: L('分类规则：每个分类 1–32 个字符，不能包含逗号或换行；多个分类用逗号分隔。', 'Each category is 1–32 characters with no commas or line breaks; separate several with commas.'),
        showDetails: false
      }
    case 'invalid_name':
    case 'INVALID_NAME':
      return {
        title: L(`Skill 名称无效 (${error.code})`, `Invalid skill name (${error.code})`),
        message: error.message,
        showDetails: false
      }
    case 'plugin_repo_dirty':
      return {
        title: L('本地插件仓库有未提交的改动', 'The local plugin repo has uncommitted changes'),
        message: L('为避免覆盖您的本地修改，已取消更新。请先在仓库中清理或提交以下改动：', 'The update was cancelled so your local changes are not overwritten. Clean up or commit these changes first:'),
        showDetails: Boolean(error.output),
        detailsText: error.output
      }
    case 'plugin_repo_diverged':
      return {
        title: L('本地插件仓库与远程分叉', 'The local plugin repo has diverged'),
        message: L('本地分支包含未推送的提交，无法自动快进更新，请手动处理。', 'The local branch has unpushed commits, so it cannot fast-forward. Sort it out by hand.'),
        showDetails: false
      }
    case 'plugin_managed_by_orca':
      return {
        title: L('由 Orca 自动更新', 'Updated by Orca'),
        message: L('这份 Skill Loadout 是从 Orca 插件市场安装的，Orca 会自动更新它，无需在面板里更新。', 'This Skill Loadout was installed from the Orca plugin catalog, and Orca keeps it up to date.'),
        showDetails: false
      }
    case 'plugin_repo_not_found':
      return {
        title: L('未找到插件仓库目录', 'Plugin repo folder not found'),
        message: L('请去插件设置中填写「Plugin repo path」为本机 skill-loadout 仓库目录。', 'Set "Plugin repo path" in the plugin settings to your local skill-loadout clone.'),
        showDetails: false
      }
    case 'plugin_repo_mismatch':
      return {
        title: L('插件仓库地址不匹配', 'Plugin repo address does not match'),
        message: L('该目录的 origin 远程仓库不是 skill-loadout，请检查「Plugin repo path」设置。', 'The origin remote of that folder is not skill-loadout. Check the "Plugin repo path" setting.'),
        showDetails: false
      }
    case 'git_not_found':
      return {
        title: L('未找到本地 Git', 'Git not found'),
        message: L('未在 PATH 或默认安装目录找到 git，请先安装 Git 后再试。', 'git was not found on PATH or in the default install folder. Install Git and try again.'),
        showDetails: false
      }
    case 'git_failed':
      return {
        title: L('Git 操作失败', 'Git failed'),
        // Name the likely cause from git's own output, so a flaky network is not read as a permission problem.
        message: gitFailureHint(error.output || error.message),
        showDetails: Boolean(error.output),
        detailsText: error.output || error.message
      }
    default:
      return {
        title: L(`操作失败 (${error.code})`, `Something went wrong (${error.code})`),
        message: error.message,
        showDetails: true,
        detailsText: error.output || `${error.code}: ${error.message}`
      }
  }
}

/** Distinct hues for categories, shown only as a small dot (never as a fill). A category named with a leading number ("03 笔记与知识")
 *  takes the hue at that number, so 00–09 never collide; other names fall back to a hash. */
export const CATEGORY_COLORS = [
  '#2dd4bf', // 0 teal
  '#a78bfa', // 1 violet
  '#fb923c', // 2 orange
  '#34d399', // 3 emerald
  '#f472b6', // 4 pink
  '#a3e635', // 5 lime
  '#fbbf24', // 6 amber
  '#38bdf8', // 7 sky
  '#f87171', // 8 red
  '#818cf8' // 9 indigo
] as const

export function categoryColorIndex(tag: string): number {
  const match = /^\s*(\d+)/.exec(tag)
  if (match) return Number(match[1]) % CATEGORY_COLORS.length
  let hash = 2166136261
  for (let i = 0; i < tag.length; i += 1) {
    hash ^= tag.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % CATEGORY_COLORS.length
}

export function collectTagCounts(
  skills: readonly { tags?: readonly string[] }[]
): { tag: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const skill of skills) {
    for (const tag of skill.tags ?? []) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => a.tag.localeCompare(b.tag, 'zh-Hans-CN', { numeric: true }))
}

export const TAG_RULES_HINT = (): string =>
  L(
    '分类规则：每个分类 1–32 个字符，不能包含逗号或换行；多个分类用逗号分隔。',
    'Each category is 1–32 characters with no commas or line breaks; separate several with commas.'
  )
export const SINGLE_TAG_RULES_HINT = (): string =>
  L('分类名需为 1–32 个字符，不能包含逗号或换行。', 'A category name is 1–32 characters with no commas or line breaks.')

/** Distills a verbose SKILL.md description into a clean one-line summary for the card. */
export function formatShortDescription(raw: string | undefined): string {
  let text = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''

  // Strip common LLM trigger boilerplate at the start.
  text = text.replace(
    /^(?:this skill (?:should be used|helps users) (?:when|to)\s+|use (?:this skill )?when (?:the user (?:wants to|asks to|mentions|needs to)\s+)?)/i,
    ''
  )

  // Drop trailing trigger clauses ("Use when ...", "This skill should be used when ...").
  const triggerIdx = text.search(
    /(?:[。.!！?？]\s*|\s+)(?:use (?:this skill )?when|this skill should be used when|trigger when|不做[：:])/i
  )
  if (triggerIdx > 6) {
    text = text.slice(0, triggerIdx)
  }

  // Keep only the first sentence.
  const sentenceMatch = /^(.*?)(?:[。！？]|(?:\.\s|[!?]\s))/.exec(text)
  if (sentenceMatch && sentenceMatch[1].trim().length >= 6) {
    text = sentenceMatch[1].trim()
  }

  // If still long, trim at a natural clause boundary (" when ...", ": ...", "；...").
  if (text.length > 64) {
    const clauseMatch = /^(.{18,64}?)(?:\s+when\s+|[:：;；])/.exec(text)
    if (clauseMatch) {
      text = clauseMatch[1].trim()
    }
  }

  text = text.replace(/[。.!！?？:：,，;；]+$/, '').trim()
  if (/^[a-z]/.test(text)) {
    text = text[0].toUpperCase() + text.slice(1)
  }
  return text
}

export function parseSingleCategoryName(raw: string): { name: string | null; error: string | null } {
  const trimmed = raw.trim()
  if (
    !trimmed ||
    Array.from(trimmed).length > 32 ||
    /[\r\n,，]/.test(trimmed) ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return { name: null, error: SINGLE_TAG_RULES_HINT() }
  }
  return { name: trimmed, error: null }
}

export function parseTagInput(raw: string): { tags: string[]; error: string | null } {
  const parts = raw
    .split(/[,，、\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const tags: string[] = []
  for (const part of parts) {
    if (part.length < 1 || part.length > 32 || /[\r\n,，]/.test(part)) {
      return { tags: [], error: TAG_RULES_HINT() }
    }
    if (!tags.includes(part)) tags.push(part)
  }
  if (tags.length > 20) {
    return { tags: [], error: TAG_RULES_HINT() }
  }
  return { tags, error: null }
}

function folderNameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

/** Where the edited copies are, for the delete question: "project-a（.agents/skills）". */
export function formatModifiedCopies(copies: readonly ModifiedCopy[]): string[] {
  return copies.map((copy) => {
    const where = copy.scope === 'global' || !copy.workspace ? L('全局', 'Global') : folderNameOf(copy.workspace)
    return L(`${where}（${copy.target}）`, `${where} (${copy.target})`)
  })
}

/** Wording of the two outcomes for edited copies; what "trash" leads to depends on the change that asked. */
export function modifiedChoiceTexts(kind: 'turn-off' | 'relink' | 'delete', global = false): {
  trash: string
  keep: string
  explain: string
} {
  const trash = {
    'turn-off': L('移到回收站并停用', 'Move to recycle bin and turn off'),
    relink: L('移到回收站，换回库里的版本', 'Move to recycle bin, use the library version'),
    delete: L('副本移到回收站，删除 skill', 'Move copies to recycle bin, delete skill')
  }[kind]
  const keep =
    kind === 'delete'
      ? L('副本原地保留，删除 skill', 'Keep copies, delete skill')
      : global
        ? L('保留在全局目录（插件不再管理）', 'Keep in global folder (unmanaged)')
        : L('原地保留（插件不再管理）', 'Keep here (unmanaged)')
  return {
    trash,
    keep,
    // After a delete the library has no version left to replace.
    explain: (kind === 'delete'
      ? L('从回收站还原改过的副本，它会作为这个 skill 放回库里。', 'Restoring an edited copy from the recycle bin puts it back into the library as this skill. ')
      : L('从回收站还原改过的副本，会用它替换库里的版本。', 'Restoring an edited copy from the recycle bin replaces the library version with it. ')) +
      L(
        '保留的话，文件夹原样留下，智能体仍会读到它，但插件不再管理。',
        'If you keep it, the folder stays and agents still read it, but Skill Loadout no longer manages it.'
      )
  }
}

/**
 * `isGlobal`: the skill is on for all projects through the user-level folders. The CLI preview lists
 * workspaces only, so without it a global skill reads as unused, while deleting it takes it away
 * from every project.
 */
export function formatRemoveConfirm(
  name: string,
  result: RemoveResult,
  location?: Location,
  isGlobal = false
): string {
  const trash = libraryDir(result.library, '.trash')
  const bin = location === 'local' ? L('回收目录', 'the recycle bin') : L('服务器的回收目录', 'the recycle bin on the server')
  const affected = result.workspaces.filter(
    (w) => w.action === 'would_disable' || w.action === 'disabled' || w.present
  )
  if (affected.length === 0) {
    if (isGlobal) {
      return L(
        `删除 ${name}？它正在全局启用，删除后所有 Bot 和项目都不能再用，并移到${bin} ${trash}。`,
        `Delete ${name}? It is on globally, so every Bot and project loses it. It moves to ${bin} ${trash}.`
      )
    }
    return L(
      `删除 ${name}？当前没有 Bot 或项目启用它，将移到${bin} ${trash}。`,
      `Delete ${name}? No Bot or project has it on. It moves to ${bin} ${trash}.`
    )
  }
  const names = affected.map((w) => folderNameOf(w.path))
  if (isGlobal) {
    return L(
      `删除 ${name}？它正在全局启用，还在 ${affected.length} 个 Bot / 项目中单独启用（${joinNames(names)}）。删除后所有 Bot 和项目都不能再用，并移到${bin} ${trash}。`,
      `Delete ${name}? It is on globally and also in ${affected.length} ${affected.length === 1 ? 'Bot or project' : 'Bots and projects'} (${joinNames(names)}). Every Bot and project loses it, and it moves to ${bin} ${trash}.`
    )
  }
  return L(
    `删除 ${name}？它会从 ${affected.length} 个 Bot / 项目中移除（${joinNames(names)}），并移到${bin} ${trash}。`,
    `Delete ${name}? It is removed from ${affected.length} ${affected.length === 1 ? 'Bot or project' : 'Bots and projects'} (${joinNames(names)}) and moves to ${bin} ${trash}.`
  )
}
