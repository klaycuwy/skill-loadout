import {
  AGENT_IDS,
  type AgentDef,
  type AgentId,
  type DoctorResult,
  type LinkInfo,
  type ListResult,
  type RemoveResult,
  type SkillError,
  type TargetInfo,
  type ToggleResult
} from '../protocol'

export type TargetDef = ListResult['targets'][number]

export const DEFAULT_AGENTS: readonly AgentDef[] = [
  { id: 'claude', label: 'Claude', dirs: ['.claude/skills'] },
  { id: 'antigravity', label: 'Antigravity', dirs: ['.agent/skills', '.agents/skills'] },
  { id: 'codebuddy', label: 'CodeBuddy', dirs: ['.codebuddy/skills'] },
  { id: 'codex', label: 'Codex', dirs: ['.agents/skills'] }
]

export const COUPLED_CODEX_ANTIGRAVITY_HINT =
  'Codex 和 Antigravity 共用一个目录，所以会一起开关。'

export const FOOTER_HINT = '开关后，当前对话即可生效。'
export const CODEBUDDY_CURRENT_SESSION_HINT =
  'CodeBuddy 例外：新开启的 skill 需在当前对话里点名使用，或开新对话。'

export const INSTALL_URL_PLACEHOLDER = 'GitHub 链接：仓库或其中的文件夹'
export const INSTALL_TOOLTIP = '从 GitHub 安装'
export const TRASH_TOOLTIP = '回收站'

export function formatTrashButtonTooltip(count: number): string {
  return count > 0 ? `回收站（${count} 个已删除）` : '回收站（空）'
}

export function formatTrashedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatTrashRestoredNotice(name: string, replaced: boolean): string {
  return replaced
    ? `已从回收站覆盖还原「${name}」（原库中版本已移入回收站）。`
    : `已从回收站还原「${name}」。`
}

export function formatTrashDeletedNotice(name: string): string {
  return `已永久删除「${name}」。`
}

export function formatTrashEmptiedNotice(count: number): string {
  return `已清空回收站，永久删除 ${count} 个 Skill。`
}

/** Why a skill found in a repository cannot be installed. */
export function formatInstallProblem(code: string): string {
  switch (code) {
    case 'INVALID_NAME':
      return '名称不合法'
    case 'DUPLICATE_NAME':
      return '与仓库里另一个 skill 重名'
    case 'IMPORT_TOO_MANY_FILES':
      return '文件超过 2000 个'
    case 'IMPORT_TOO_LARGE':
      return '超过 50 MiB'
    case 'SYMLINK_ESCAPE':
      return '含指向文件夹外的链接'
    case 'UNSUPPORTED_FILE_TYPE':
      return '含不支持的特殊文件'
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
  return `${owner}/${repo}${at ? ` · ${at}` : ''} · 找到 ${scan.candidates.length} 个`
}

export function formatInstallOverwrite(names: readonly string[]): string {
  return `将覆盖库里已有的 ${names.join('、')}，旧版本移到服务器回收目录。`
}

export function formatInstallButton(count: number, overwrite: boolean): string {
  return `${overwrite ? '覆盖并安装' : '安装'}${count > 0 ? ` ${count} 个` : ''}`
}

export function formatInstallDone(names: readonly string[]): string {
  return `已安装 ${names.join('、')}，在下方列表里按 Agent 开启。`
}

export const GLOBAL_SWITCH_LABEL = '设为全局（服务器上所有项目都安装）'
export const GLOBAL_INSTALLED_TEXT = '已安装到服务器所有项目、所有 Agent'
export const PANEL_TITLE = 'Skill Loadout'
export const SECTION_GLOBAL = '全局 · 所有项目'
export const SECTION_ENABLED = '本 Workspace · 已启用'
export const SECTION_DISABLED = '本 Workspace · 未启用'
export const ENABLED_SECTION_TIP = '当前 Workspace 里至少有一个 Agent 已打开'
export const DISABLED_SECTION_TIP = '当前 Workspace 里还没有 Agent 打开；点亮 logo 即可启用'
export const GLOBAL_DISABLE_CONFIRM =
  '取消全局后，这些 skill 会从所有项目中移除，需要时再在项目里单独开启。'

export function formatGlobalEnableConfirm(category: string, count: number): string {
  return `「${category}」里的 ${count} 个 skill 会安装到服务器上所有项目、所有 Agent，并从各项目里的单独设置中移除。`
}

export function formatAgentTooltip(label: string, on: boolean): string {
  return on ? `${label}：已安装，点击移除` : `${label}：点击安装`
}

export function formatAllAgentsTooltip(allOn: boolean): string {
  return allOn ? '从所有 Agent 移除' : '给所有 Agent 安装'
}

export function formatGlobalToggleTooltip(category: string, isGlobal: boolean): string {
  return isGlobal
    ? `「${category}」已设为全局，点击取消全局`
    : `将「${category}」设为全局（所有项目、所有 Agent）`
}

/** However many commits behind, an update always goes straight to the latest one. */
export function formatUpdateTooltip(): string {
  return '更新到最新版'
}

const TARGET_LABELS: Record<string, string> = {
  '.claude/skills': 'Claude',
  '.agents/skills': 'Codex/Antigravity',
  '.agent/skills': 'Antigravity',
  '.codebuddy/skills': 'CodeBuddy',
  '~/.claude/skills': 'Claude 全局',
  '~/.agents/skills': 'Codex/Antigravity 全局',
  '~/.codebuddy/skills': 'CodeBuddy 全局'
}

export function targetLabel(dir: string, targets?: TargetDef[]): string {
  const mapped = TARGET_LABELS[dir]
  if (mapped) return mapped
  const found = targets?.find((t) => t.dir === dir)
  if (found && found.agents.length > 0) return found.agents.join('/')
  return dir
}

export function formatTargetLine(target: TargetInfo): string {
  if (target.location === 'local') return '本机'
  return `服务器 ${target.environmentName || '未指定'}`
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

/**
 * Computes the next canonical agent set when toggling `toggled`.
 * Rule: turning Codex ON also turns Antigravity ON; turning Antigravity OFF while Codex is ON
 * also turns Codex OFF (both read `.agents/skills`).
 */
export function computeNextAgents(
  current: readonly AgentId[],
  toggled: AgentId
): { next: AgentId[]; coupled: boolean } {
  const set = new Set<AgentId>(current)
  let coupled = false
  if (set.has(toggled)) {
    set.delete(toggled)
    if (toggled === 'antigravity' && set.has('codex')) {
      set.delete('codex')
      coupled = true
    }
  } else {
    set.add(toggled)
    if (toggled === 'codex' && !set.has('antigravity')) {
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
}

export function summarizeSkillStatus(
  agents: readonly AgentId[],
  links: Record<string, LinkInfo>,
  targets: TargetDef[]
): StatusSummary | null {
  const orderedDirs = targets.length > 0 ? targets.map((t) => t.dir) : Object.keys(links)
  const expected = expectedDirsForAgents(agents)
  const entries = orderedDirs.map((dir) => ({
    dir,
    label: targetLabel(dir, targets),
    info: links[dir]
  }))

  const conflicts = entries.filter((e) => e.info?.status === 'conflict').map((e) => e.label)
  const broken = entries.filter((e) => e.info?.status === 'broken').map((e) => e.label)
  const missing = entries
    .filter((e) => expected.has(e.dir) && (!e.info || e.info.status === 'missing'))
    .map((e) => e.label)
  const leftover = entries
    .filter((e) => !expected.has(e.dir) && e.info?.status === 'linked')
    .map((e) => e.label)

  const parts: string[] = []
  if (conflicts.length > 0) parts.push(`${conflicts.join('、')} 有同名文件冲突（已保留原样）`)
  if (broken.length > 0) {
    parts.push(
      agents.length > 0 ? `${broken.join('、')} 链接已失效` : `${broken.join('、')} 存在失效链接`
    )
  }
  if (missing.length > 0) parts.push(`${missing.join('、')} 缺少链接`)
  if (leftover.length > 0) parts.push(`${leftover.join('、')} 仍有残留链接`)

  if (parts.length === 0) return null
  return {
    tone: conflicts.length > 0 || broken.length > 0 || leftover.length > 0 ? 'warning' : 'neutral',
    text: parts.join('；')
  }
}

export function summarizeGlobalLinks(
  globalLinks?: Record<string, LinkInfo>
): StatusSummary | null {
  if (!globalLinks) return null
  const parts: string[] = []
  for (const [dir, info] of Object.entries(globalLinks)) {
    if (info.status === 'linked') continue
    if (info.status === 'conflict') {
      parts.push(`${dir} 里已有同名 skill，未覆盖`)
    } else if (info.status === 'broken') {
      parts.push(`${dir} 链接已失效`)
    } else if (info.status === 'missing') {
      parts.push(`${dir} 缺少全局链接`)
    }
  }
  if (parts.length === 0) return null
  return { tone: 'warning', text: parts.join('；') }
}

export function summarizeMissingEntry(
  links: Record<string, LinkInfo>,
  targets: TargetDef[]
): string {
  const dirs = targets.length > 0 ? targets.map((t) => t.dir) : Object.keys(links)
  const broken = dirs.filter((d) => links[d]?.status === 'broken').map((d) => targetLabel(d, targets))
  const linked = dirs.filter((d) => links[d]?.status === 'linked').map((d) => targetLabel(d, targets))
  const conflicts = dirs.filter((d) => links[d]?.status === 'conflict').map((d) => targetLabel(d, targets))

  const parts: string[] = []
  if (broken.length > 0) parts.push(`${broken.join('、')} 存在失效链接`)
  if (linked.length > 0) parts.push(`${linked.join('、')} 仍有链接`)
  if (conflicts.length > 0) parts.push(`${conflicts.join('、')} 有同名文件冲突（不会删除）`)
  return parts.join('；') || '仅 Workspace 记录中残留'
}

export function formatToggleConflict(
  entry: ToggleResult['results'][number],
  targets: TargetDef[],
  errors: ToggleResult['errors']
): string | null {
  const conflictDirs = Object.entries(entry.links)
    .filter(([, info]) => info.status === 'conflict' || info.action === 'conflict' || info.action === 'skipped_conflict')
    .map(([dir]) => `${targetLabel(dir, targets)}（${dir}）`)

  if (conflictDirs.length > 0) {
    return `${conflictDirs.join('、')} 已存在同名文件或文件夹，已保留原样未覆盖。`
  }

  const relatedErrors = errors.filter((e) => !e.name || e.name === entry.name)
  if (relatedErrors.length > 0) {
    return relatedErrors.map((e) => e.message).join('；')
  }
  return null
}

const ISSUE_TYPE_LABELS: Record<string, string> = {
  missing_link: '缺少链接',
  broken_link: '链接失效',
  conflict: '同名冲突（需手动处理）',
  unrecorded_link: '未记录的残留链接',
  missing_from_library: '仓库中已不存在'
}

export function formatDoctorIssue(
  issue: DoctorResult['issues'][number],
  targets: TargetDef[]
): string {
  const kind = ISSUE_TYPE_LABELS[issue.type] ?? issue.type
  const where = issue.target ? ` [${targetLabel(issue.target, targets)}]` : ''
  return `${kind}：${issue.name}${where}`
}

export type FormattedError = {
  title: string
  message: string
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
    return '无法访问插件仓库：GitHub 登录凭据缺失或没有权限，请在终端里运行一次 git fetch 完成登录后重试。'
  }
  if (GIT_NETWORK_PATTERN.test(output)) {
    return '连接 GitHub 失败，请检查网络或代理后重试。'
  }
  return '拉取更新时发生错误，请查看详细信息。'
}

export function formatSkillError(error: SkillError): FormattedError {
  switch (error.code) {
    case 'UNKNOWN_COMMAND':
      return {
        title: '服务器上的同步工具版本太旧',
        message: '服务器上的 orca-skill 不支持这个操作，请按 docs/INSTALL.md 更新服务器端后再试。',
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'INVALID_URL':
      return {
        title: '链接无法识别',
        message: '请粘贴 GitHub 仓库链接，例如 https://github.com/owner/repo，或仓库里某个文件夹的链接（…/tree/main/路径）。',
        showDetails: false
      }
    case 'REPO_NOT_FOUND':
      return {
        title: '找不到这个仓库',
        message: '仓库不存在，或者是私有仓库（目前只支持公开仓库）。',
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'REF_NOT_FOUND':
      return {
        title: '找不到这个分支或版本',
        message: '链接里的分支、标签或提交在仓库中不存在。提交号需要完整的 40 位。',
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'PATH_NOT_FOUND':
      return {
        title: '找不到这个文件夹',
        message: '链接里的路径在仓库中不存在。',
        showDetails: false
      }
    case 'DOWNLOAD_FAILED':
      return {
        title: '下载失败',
        message: '服务器没能从 GitHub 下载这个仓库，请检查服务器网络后重试。',
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'DOWNLOAD_EXPIRED':
      return {
        title: '下载已过期',
        message: '检测结果只保留一小时，请重新检测这个链接。',
        showDetails: false
      }
    case 'GIT_NOT_FOUND':
      return {
        title: '未安装 git',
        message: '从 GitHub 安装需要当前环境有 git 命令。',
        showDetails: false
      }
    case 'no_focused_workspace':
      return {
        title: '未选中 Workspace',
        message: '请先在 Orca 中打开或选中一个 Workspace，然后再点「刷新」。',
        showDetails: false
      }
    case 'workspace_path_unknown':
      return {
        title: '找不到 Workspace 的文件夹',
        message: '服务器没有告诉我这个 Workspace 在哪个文件夹。如果是刚建好的 Workspace，稍等几秒再点「刷新」。',
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'server_cli_not_installed':
      return {
        title: '服务器未安装同步工具',
        // Catalog users never cloned the repo, so point at the public page, not "the project".
        message:
          '服务器上尚未安装 orca-skill 工具。请按 github.com/klaycuwy/skill-loadout 中 docs/INSTALL.md 第一节在服务器上安装后再试。',
        showDetails: Boolean(error.output),
        detailsText: error.output
      }
    case 'local_cli_not_installed':
      return {
        title: '本机未找到 orca-skill 脚本',
        message:
          // The plugin ships its own copy since v1.1.0, so a miss means a damaged install.
          '插件自带的 orca-skill 脚本不见了。请在 Orca 里重新安装 Skill Loadout，或在插件设置中填写「Plugin repo path」指向本机仓库目录。',
        showDetails: Boolean(error.output || error.message),
        detailsText: error.output || error.message
      }
    case 'node_not_found':
      return {
        title: '本机未找到 Node.js',
        message: '本机 Windows 工作区需要 Node.js 20+ 运行 orca-skill。请安装 Node.js 并重启 Orca 后重试。',
        showDetails: Boolean(error.output || error.message),
        detailsText: error.output || error.message
      }
    case 'local_command_failed':
      return {
        title: `本机同步工具执行失败 (${error.code})`,
        message: `本机 orca-skill 执行出错，请展开详细信息查看日志。${error.message}`,
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'environment_ambiguous': {
      const names = extractParenNames(error.message)
      const listHint = names ? `（${names}）` : ''
      return {
        title: '检测到多个服务器环境',
        message: `本机保存了多个服务器环境${listHint}，请在插件设置中填写「Server environment」指定其中一个。`,
        showDetails: false
      }
    }
    case 'environment_not_found':
      return {
        title: '未找到服务器环境',
        message: '未找到可用的服务器环境。请在插件设置中填写「Server environment」（可在终端运行 orca environment list 查看名称）。',
        showDetails: false
      }
    case 'orca_cli_not_found':
      return {
        title: '未找到本地 Orca CLI',
        message: '无法找到本地 orca 命令。请在插件设置中填写「Orca CLI path」为本地 orca 可执行文件的完整路径。',
        showDetails: false
      }
    case 'unsupported_workspace':
      return {
        title: `不支持的 Workspace (${error.code})`,
        message: `Skill Loadout 支持本机工作区以及 Linux / macOS 远程服务器工作区，暂不支持远程 Windows 服务器。${error.message}`,
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'timeout':
      return {
        title: `操作超时 (${error.code})`,
        message: `请求服务器超时，请稍后重试。${error.message}`,
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'output_truncated':
      return {
        title: `输出被截断 (${error.code})`,
        message: `终端返回内容过长被截断，请点「刷新」重试。${error.message}`,
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'REMOVE_BLOCKED':
      return {
        title: '无法删除 Skill (REMOVE_BLOCKED)',
        message: `删除被阻止，服务器仓库中的文件未做改动。${error.message}`,
        showDetails: true,
        detailsText: error.output || `${error.code}: ${error.message}`
      }
    case 'remote_runtime_unavailable':
      return {
        title: '暂时连不上服务器',
        message: '本机的 orca 命令连不上服务器，已自动重试 3 次。通常是网络走了中转、太慢，稍后点「刷新」再试。',
        showDetails: true,
        detailsText: error.output || error.message
      }
    case 'WORKSPACE_CHANGED':
      return {
        title: 'Workspace 已切换',
        message: '列表已刷新为当前 Workspace，刚才的操作没有执行，请再点一次。',
        showDetails: false
      }
    case 'SKILL_IS_GLOBAL':
      return {
        title: '该 Skill 属于全局分类',
        message: '全局分类里的 Skill 已自动安装到所有项目和所有 Agent，不能在单个项目里单独开关。',
        showDetails: false
      }
    case 'TRASH_NOT_FOUND':
      return {
        title: '回收站中已找不到该记录',
        message: '该 Skill 可能已被还原或永久删除，请刷新回收站列表。',
        showDetails: false
      }
    case 'SKILL_EXISTS':
      return {
        title: '库中已存在同名 Skill',
        message: '目标名称已在 Skill 库中存在，请选择「覆盖还原」或先处理库中的同名 Skill。',
        showDetails: false
      }
    case 'invalid_agent':
      return {
        title: `Agent 参数无效 (${error.code})`,
        message: error.message,
        showDetails: false
      }
    case 'invalid_tag':
    case 'INVALID_TAG':
      return {
        title: `分类格式无效 (${error.code})`,
        message: '分类规则：每个分类 1–32 个字符，不能包含逗号或换行；多个分类用逗号分隔。',
        showDetails: false
      }
    case 'invalid_name':
    case 'INVALID_NAME':
      return {
        title: `Skill 名称无效 (${error.code})`,
        message: error.message,
        showDetails: false
      }
    case 'plugin_repo_dirty':
      return {
        title: '本地插件仓库有未提交的改动',
        message: '为避免覆盖您的本地修改，已取消更新。请先在仓库中清理或提交以下改动：',
        showDetails: Boolean(error.output),
        detailsText: error.output
      }
    case 'plugin_repo_diverged':
      return {
        title: '本地插件仓库与远程分叉',
        message: '本地分支包含未推送的提交，无法自动快进更新，请手动处理。',
        showDetails: false
      }
    case 'plugin_managed_by_orca':
      return {
        title: '由 Orca 自动更新',
        message: '这份 Skill Loadout 是从 Orca 插件市场安装的，Orca 会自动更新它，无需在面板里更新。',
        showDetails: false
      }
    case 'plugin_repo_not_found':
      return {
        title: '未找到插件仓库目录',
        message: '请去插件设置中填写「Plugin repo path」为本机 skill-loadout 仓库目录。',
        showDetails: false
      }
    case 'plugin_repo_mismatch':
      return {
        title: '插件仓库地址不匹配',
        message: '该目录的 origin 远程仓库不是 skill-loadout，请检查「Plugin repo path」设置。',
        showDetails: false
      }
    case 'git_not_found':
      return {
        title: '未找到本地 Git',
        message: '未在 PATH 或默认安装目录找到 git，请先安装 Git 后再试。',
        showDetails: false
      }
    case 'git_failed':
      return {
        title: 'Git 操作失败',
        // Name the likely cause from git's own output, so a flaky network is not read as a permission problem.
        message: gitFailureHint(error.output || error.message),
        showDetails: Boolean(error.output),
        detailsText: error.output || error.message
      }
    default:
      return {
        title: `操作失败 (${error.code})`,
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

export const TAG_RULES_HINT = '分类规则：每个分类 1–32 个字符，不能包含逗号或换行；多个分类用逗号分隔。'
export const SINGLE_TAG_RULES_HINT = '分类名需为 1–32 个字符，不能包含逗号或换行。'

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
    return { name: null, error: SINGLE_TAG_RULES_HINT }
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
      return { tags: [], error: TAG_RULES_HINT }
    }
    if (!tags.includes(part)) tags.push(part)
  }
  if (tags.length > 20) {
    return { tags: [], error: TAG_RULES_HINT }
  }
  return { tags, error: null }
}

function folderNameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

export function formatRemoveConfirm(name: string, result: RemoveResult): string {
  const affected = result.workspaces.filter(
    (w) => w.action === 'would_disable' || w.action === 'disabled' || w.present
  )
  if (affected.length === 0) {
    return `删除 ${name}？当前没有 Workspace 启用它，将移到服务器的回收目录 ~/.orca-skill-library/.trash/。`
  }
  const names = affected.map((w) => folderNameOf(w.path))
  return `删除 ${name}？它会从 ${affected.length} 个 Workspace 中移除（${names.join('、')}），并移到服务器的回收目录 ~/.orca-skill-library/.trash/。`
}
