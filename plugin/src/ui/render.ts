import { AGENT_IDS, type AgentDef, type AgentId, type DoctorResult, type SkillError, type SkillItem, type TargetInfo } from '../protocol'
import type { PanelController } from './controller'
import { L } from './i18n'
import {
  iconPower,
  iconAlertTriangle,
  iconBrand,
  iconChevronRight,
  iconCircleCheck,
  iconCircleDashed,
  iconMinus,
  iconMore,
  iconCheck,
  iconClose,
  iconCopy,
  iconDownload,
  iconGlobe,
  iconLayers,
  iconPackage,
  iconPencil,
  iconEye,
  iconRefresh,
  iconRotateCcw,
  iconSpinner,
  iconStethoscope,
  iconTrash,
  iconPlus,
  iconSearch,
  iconUnlink,
  iconWrench
} from './icons'
import {
  CODEBUDDY_CURRENT_SESSION_HINT,
  COUPLED_CODEX_ANTIGRAVITY_HINT,
  FILTER_PLACEHOLDER,
  FOOTER_HINT,
  formatFilterEmpty,
  formatModifiedCopies,
  modifiedChoiceTexts,
  MORE_TOOLTIP,
  formatInstallButton,
  formatInstallCount,
  formatInstallOverwrite,
  formatInstallProblem,
  formatInstallSourceLine,
  formatSearchMeta,
  INSTALL_TOOLTIP,
  INSTALL_URL_PLACEHOLDER,
  SEARCH_EMPTY_TEXT,
  SEARCH_ERROR_TEXT,
  SEARCH_GITHUB_ONLY_TIP,
  truncateDescription,
  formatAgentTooltip,
  isEditedSecondCopy,
  sharedAgentGroup,
  formatAllAgentsTooltip,
  formatDoctorIssue,
  formatGlobalEnableConfirm,
  GLOBAL_OFF_STATUS,
  GLOBAL_OFF_TOOLTIP,
  GLOBAL_RESTORE_LABEL,
  BOT_OWN_SKILL_HINT,
  RESTORE_COPY_LABEL,
  COPY_RESTORED_NOTICE,
  GLOBAL_RESTORED_NOTICE,
  formatRestoredToast,
  formatGlobalToggleTooltip,
  formatRemoveConfirm,
  formatShortDescription,
  formatSkillError,
  formatTargetLine,
  cliUpdateAdvice,
  isCliOutdated,
  formatTrashButtonTooltip,
  formatTrashedAt,
  formatUpdateTooltip,
  GLOBAL_DISABLE_CONFIRM,
  GLOBAL_INSTALLED_TEXT,
  libraryDir,
  type Location,
  DISABLED_SECTION_TIP,
  ENABLED_SECTION_TIP,
  PANEL_TITLE,
  SECTION_DISABLED,
  SECTION_ENABLED,
  SECTION_GLOBAL,
  TRASH_TOOLTIP,
  summarizeGlobalLinks,
  summarizeMissingEntry,
  summarizeSkillStatus,
  categoryColorIndex
} from './messages'
import {
  getGlobalOffCount,
  isInGlobalCategory,
  canInstallCandidate,
  cliNoticeKey,
  getCategorySkillCount,
  getInstallOverwrites,
  getOrderedTagCounts,
  getSearchLibraryStatus,
  selectableAgents,
  getResolvedAgents,
  activeCardAgents,
  detectedChoices,
  getSkillSections,
  summarizeCategoryGlobalWorkspace,
  hasModifiedCopy,
  isPromptedLocalSkill,
  isPromptedSource,
  isFiltering,
  matchesFilter,
  getTrashBadgeCount,
  isCategoryGlobal,
  isGithubLinkInput,
  isGithubRepoSource,
  isPanelBusy,
  isSectionCollapsed,
  searchEntryKey,
  type PanelState,
  type SectionId
} from './state'
import { PANEL_STYLES } from './styles'

export type AgentAssets = Record<AgentId, string>

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Copies the command next to the button. It is selected first, so that where the frame may not write
 * the clipboard it can still be copied by hand.
 */
function copyCommand(button: HTMLElement): void {
  const code = button.parentElement?.querySelector('code')
  const doc = button.ownerDocument
  if (!code) return
  const range = doc.createRange()
  range.selectNodeContents(code)
  const selection = doc.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  const done = (): void => {
    button.innerHTML = iconCheck(13)
  }
  const fallback = (): void => {
    if (doc.execCommand('copy')) done()
  }
  const clipboard = doc.defaultView?.navigator.clipboard
  if (clipboard) void clipboard.writeText(code.textContent ?? '').then(done, fallback)
  else fallback()
}

/** A command to run elsewhere: shown in full, selectable, with a copy button. */
function renderCommandBox(command: string): string {
  const copy = L('复制命令', 'Copy the command')
  return `<div class="command-box"><code class="command-text">${escapeHtml(command)}</code><button type="button" class="icon-btn icon-btn--sm" data-action="copy-command" title="${copy}" aria-label="${copy}">${iconCopy(13)}</button></div>`
}

/** Told only from a fresh list: the plugin updates itself, the tool on that machine does not. */
function renderCliNotice(state: PanelState): string {
  const { cliCheck, pluginInfo, target } = state
  const plugin = pluginInfo?.version
  if (!cliCheck || !plugin || !target || !isCliOutdated(cliCheck.version, plugin)) return ''
  if (state.cliNoticeDismissed.includes(cliNoticeKey(target))) return ''
  const advice = cliUpdateAdvice(target)
  const have = cliCheck.version ?? L('更早版本', 'an older one')
  const close = L('关闭', 'Close')
  return `<aside class="cli-notice callout callout--warning" role="status">
    <div class="callout-header">
      <div class="callout-title">${L('同步工具版本较旧', 'The sync tool is out of date')}</div>
      <button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-cli-notice" title="${close}" aria-label="${close}">${iconClose(13)}</button>
    </div>
    <p class="callout-body">${escapeHtml(L(`插件是 ${plugin}，orca-skill 是 ${have}，新功能和修复不会全部生效。${advice.text}`, `The plugin is ${plugin} but orca-skill is ${have}, so some fixes and features do not work. ${advice.text}`))}</p>
    ${advice.command ? renderCommandBox(advice.command) : ''}
  </aside>`
}

function renderErrorCallout(error: SkillError, location: Location, target?: TargetInfo | null): string {
  const formatted = formatSkillError(error, location, target)
  const details =
    formatted.showDetails && formatted.detailsText
      ? `<details class="details-box"><summary>${L('详细信息', 'Details')}</summary><pre class="details-pre">${escapeHtml(formatted.detailsText)}</pre></details>`
      : ''
  return `<section class="callout callout--danger" role="alert">
    <div class="callout-title">${escapeHtml(formatted.title)}</div>
    <p class="callout-body">${escapeHtml(formatted.message)}</p>
    ${formatted.command ? renderCommandBox(formatted.command) : ''}
    ${details}
  </section>`
}

/** The two outcomes for copies the user edited. There is no default: nothing happens without a click. */
function renderChoiceButtons(
  action: string,
  skillName: string,
  texts: { trash: string; keep: string },
  isBusy: boolean
): string {
  const button = (choice: 'trash' | 'keep', tone: string) =>
    `<button type="button" class="dialog-btn${tone}" data-action="${action}" data-choice="${choice}" data-skill="${escapeHtml(skillName)}"${isBusy ? ' disabled' : ''}>${escapeHtml(texts[choice])}</button>`
  return button('trash', ' dialog-btn--warning') + button('keep', '')
}

/** Asks what to do with edited copies before a skill is turned off or a global copy is settled. */
function renderModifiedChoice(
  name: string,
  kind: 'turn-off' | 'relink',
  isBusy: boolean,
  global: boolean
): string {
  const texts = modifiedChoiceTexts(kind, global)
  return `<section class="callout callout--warning" data-role="modified-choice" role="alert">
    <div class="callout-title">${L('这里的副本被你改过，怎么处理？', 'You edited this copy. What should happen to it?')}</div>
    <p class="callout-body">${escapeHtml(texts.explain)}</p>
    <div class="callout-actions">
      ${renderChoiceButtons('settle-modified', name, texts, isBusy)}
      <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-modified" data-skill="${escapeHtml(name)}"${isBusy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
    </div>
  </section>`
}

function renderDoctorBanner(
  doctor: DoctorResult,
  list: PanelState['list'],
  isBusy: boolean
): string {
  const targets = list?.targets ?? []
  // The folders of each skill, to name every agent that shares the one with a problem.
  const linksOf = new Map([...(list?.skills ?? []), ...(list?.missingFromLibrary ?? [])].map((s) => [s.name, s.links]))
  const dismissBtn = `<button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-doctor" title="${L('关闭体检结果', 'Close check results')}" aria-label="${L('关闭体检结果', 'Close check results')}">${iconClose(13)}</button>`
  if (doctor.healthy && doctor.issues.length === 0) {
    const body =
      doctor.fixed.length > 0
        ? L(`已自动修复 ${doctor.fixed.length} 项问题，当前 Bot / 项目状态正常。`, `Fixed ${doctor.fixed.length} ${doctor.fixed.length === 1 ? 'problem' : 'problems'}. This Bot / project is in good shape.`)
        : L('当前 Bot / 项目的 Skill 链接状态正常，没有发现问题。', 'All skill links of this Bot / project are fine.')
    return `<section class="callout callout--success" role="status">
      <div class="callout-header">
        <div class="callout-title">${L('体检通过', 'Check passed')}</div>
        ${dismissBtn}
      </div>
      <p class="callout-body">${escapeHtml(body)}</p>
    </section>`
  }

  const hasFixable = doctor.issues.some((i) => i.fixable)
  const fixedNote =
    doctor.fixed.length > 0
      ? `<p class="callout-body" style="color:var(--ss-success)">${L(`本次已修复 ${doctor.fixed.length} 项问题，以下问题仍需留意：`, `Fixed ${doctor.fixed.length}. These still need attention:`)}</p>`
      : ''
  // Edited copies are never fixed on their own; the two buttons are the user's decision for all of them.
  const texts = modifiedChoiceTexts('turn-off')
  const choiceHtml = doctor.issues.some((i) => i.userModified)
    ? `<p class="callout-body">${escapeHtml(texts.explain)}</p>
      <div class="callout-actions">${renderChoiceButtons('doctor-modified', '', texts, isBusy)}</div>`
    : ''
  const items = doctor.issues
    .map((issue) => `<li>${escapeHtml(formatDoctorIssue(issue, targets, linksOf.get(issue.name)))}</li>`)
    .join('')
  const fixBtn = hasFixable
    ? `<button type="button" class="icon-btn icon-btn--sm icon-btn--accent" data-action="doctor-fix" title="${L('自动修复可修复的问题', 'Fix what can be fixed')}" aria-label="${L('修复', 'Fix')}"${isBusy ? ' disabled' : ''}>${iconWrench(13)}</button>`
    : ''

  return `<section class="callout callout--warning" role="status">
    <div class="callout-header">
      <div class="callout-title">${L(`体检发现 ${doctor.issues.length} 个问题`, `Found ${doctor.issues.length} ${doctor.issues.length === 1 ? 'problem' : 'problems'}`)}</div>
      <div class="header-actions">${fixBtn}${dismissBtn}</div>
    </div>
    ${fixedNote}
    <ul class="doctor-issues">${items}</ul>
    ${choiceHtml}
  </section>`
}

function renderLocalSkills(state: PanelState, assets: AgentAssets): string {
  const agentsByLabel = getResolvedAgents(state.list)
  const rows = state.localSkills
  const available = rows.filter(isPromptedLocalSkill)
  const n = available.length
  const busy = isPanelBusy(state) ? ' disabled' : ''
  const close = (action: string) => `<button class="icon-btn" data-action="${action}" aria-label="${L('关闭', 'Close')}"${busy}>${iconClose(13)}</button>`
  if (!state.localOpen) {
    if (!n || state.localDismissed || state.install || state.trash) return ''
    const agents = new Set(available.flatMap((r) => r.sources.filter(isPromptedSource).flatMap((s) => s.agents)))
    return `<aside class="local-banner install-row">
      <div><strong>${L(`发现 ${n} 个不在库里的 skill`, n === 1 ? 'Found 1 skill that is not in the library' : `Found ${n} skills that are not in the library`)}</strong>
      <small>${escapeHtml([...agents].join(' · '))}</small></div>
      <button class="dialog-btn dialog-btn--primary" data-action="local-open"${busy}>${L('查看', 'View')}</button>
      ${close('local-dismiss')}</aside>`
  }
  const groups = ['global', 'workspace'].map((scope) => {
    // Listed by where it can be imported from; a row with nothing importable by where it is.
    const items = rows.filter((r) => {
      const usable = r.sources.filter((s) => !s.blocked)
      return (usable.length ? usable : r.sources).some((s) => s.scope === 'global') === (scope === 'global')
    })
    if (!items.length) return ''
    return `<h4>${scope === 'global' ? L('全局', 'Global') : L('当前 Bot / 项目', 'This Bot / project')}</h4>` + items.map((r) => {
      const selectedMain = state.localMain[r.name]
      const main = typeof selectedMain === 'number' ? selectedMain : Math.max(0, r.sources.findIndex((s) => !s.ignored && !s.blocked))
      const source = r.sources[main]!
      const name = escapeHtml(r.name)
      const disabled = busy || (r.blocked || r.ignored ? ' disabled' : '')
      const chips = r.sources.map((s, i) => {
        const choose = r.differs && !s.ignored && !s.blocked && !disabled
        const names = s.agents.map((label) => label === 'Claude' ? 'Claude Code' : label)
        const tip = [names.join(' + '), s.path, choose ? L('选为主版本', 'Use this version') : ''].filter(Boolean).join(' · ')
        const logos = s.agents.map((label, j) => {
          const agent = agentsByLabel.find((a) => a.label === label)
          return agent ? `<img width="14" height="14" src="${escapeHtml(assets[agent.id])}" alt="${escapeHtml(names[j]!)}">` : escapeHtml(label)
        }).join('')
        return `<button class="local-chip" title="${escapeHtml(tip)}" data-action="local-main" data-skill="${name}" data-index="${i}"${choose ? '' : ' disabled'}>${r.differs && main === i ? iconCheck(11) : ''}${logos}<span>${escapeHtml(s.folder)}</span>${s.ignored ? L('（已忽略）', ' (ignored)') : s.blocked && !r.blocked ? L('（不导入）', ' (not imported)') : ''}</button>`
      }).join('')
      const warnings = []
      if (r.blocked === 'orca') warnings.push(L('Orca 自带，由 Orca 自己更新', 'Included with Orca and updated by Orca'))
      else if (r.blocked === 'category') warnings.push(L('全局分类已覆盖此 skill，请先更新库里的版本。', 'A global category covers this skill. Update the library version first.'))
      else if (r.blocked === 'global-off') warnings.push(L('已从全局单独关闭，先恢复全局再导入', 'Turned off globally. Restore global before importing it.'))
      else if (r.blocked) warnings.push(L('目录或管理标记异常，请先检查来源。', 'Check the source folder and ownership marker before importing.'))
      else {
        if (r.sources.some((s) => s.blocked)) warnings.push(L('全局目录里的那份不会导入，也不会移动：这个 skill 已从全局单独关闭。', 'The copy in the global folder is not imported or moved: this skill is turned off globally.'))
        if (r.differs) warnings.push(L('内容不同，点击来源选择主版本。其他未忽略的副本会进入回收站。', 'Copies differ. Select a source to keep. Other non-ignored copies go to the recycle bin.'))
        if (r.category) warnings.push(L('全局分类已覆盖，同版冗余副本会进入回收站。', 'Already covered globally. Redundant copies go to the recycle bin.'))
        else if (r.libraryHash && source.hash !== r.libraryHash) warnings.push(L('库里已有同名 skill，内容不同。导入会把库里旧版放进回收站。', 'Different library version. Import moves the old version to the recycle bin.'))
      }
      const own = r.sources.filter((s) => s.botOwn).length
      if (own && !r.blocked) warnings.unshift(BOT_OWN_SKILL_HINT(own === r.sources.length))
      const ignored = r.sources.some((s) => s.ignored)
      // Nothing to ignore on the Bot's own skill: it never prompts. One ignored earlier can be taken back.
      const ignorable = ignored || own < r.sources.length
      const tip = ignored ? L('取消忽略', 'Unignore') : L('忽略', 'Ignore')
      return `<div class="local-item${r.blocked || r.ignored ? ' local-muted' : ''}">
        <input type="checkbox" data-action="local-pick" data-skill="${name}" aria-label="${name}"${state.localPicked.includes(r.name) ? ' checked' : ''}${disabled}>
        <div><strong>${name}</strong><small>${escapeHtml(source.description)}</small>${chips}
        ${warnings.map((w) => `<small class="local-warning">${w}</small>`).join('')}</div>
        ${ignorable ? `<button class="icon-btn" title="${tip}" aria-label="${tip}" data-action="${ignored ? 'local-undo' : 'local-ignore'}" data-skill="${name}"${busy}>${ignored ? iconRotateCcw(13) : iconMinus(13)}</button>` : ''}
      </div>`
    }).join('')
  }).join('')
  const count = state.localPicked.length
  return `<section class="install-box local-view">
    <div class="install-row"><strong>${L('导入本地 skill', 'Import local skills')}</strong>${close('local-close')}</div>
    ${groups}
    <p>${L('导入后由插件管理，原文件夹换成链接或镜像，智能体照常可用。', 'Skill Loadout replaces original folders with links or mirrors. Agents keep their access.')}</p>
    <div class="install-row"><button class="dialog-btn" data-action="local-ignore"${busy || (!n ? ' disabled' : '')}>${L('全部忽略', 'Ignore all')}</button>
    <button class="dialog-btn dialog-btn--primary" data-action="local-import"${busy || (!count ? ' disabled' : '')}>${L(`导入 ${count} 个`, `Import ${count}`)}</button></div>
  </section>`
}

function renderInstallBox(state: PanelState): string {
  const install = state.install
  if (!install) return ''
  const scanning = state.pendingAction?.kind === 'installScan'
  const installing = state.pendingAction?.kind === 'install'
  const searchInstalling = state.pendingAction?.kind === 'installSearch'
  const searchInstallKey = searchInstalling && state.pendingAction?.kind === 'installSearch'
    ? state.pendingAction.key
    : null
  const busy = isPanelBusy(state)
  const linkMode = isGithubLinkInput(install.url)
  const submitLabel = linkMode ? L('检测', 'Scan') : L('搜索', 'Search')

  const inputRow = `<div class="install-row">
    <input type="text" class="install-input" data-action="install-url" placeholder="${escapeHtml(INSTALL_URL_PLACEHOLDER())}" value="${escapeHtml(install.url)}" spellcheck="false" autocomplete="off"${busy ? ' disabled' : ''} />
    <button type="button" class="icon-btn icon-btn--sm icon-btn--accent" data-action="install-scan" title="${escapeHtml(submitLabel)}" aria-label="${escapeHtml(submitLabel)}"${busy ? ' disabled' : ''}>${scanning || install.searchLoading ? iconSpinner(13) : iconSearch(13)}</button>
    <button type="button" class="icon-btn icon-btn--sm" data-action="close-install" title="${L('关闭', 'Close')}" aria-label="${L('关闭', 'Close')}"${scanning || installing || searchInstalling ? ' disabled' : ''}>${iconClose(13)}</button>
  </div>`

  const errorHtml = install.error ? renderErrorCallout(install.error, state.target?.location, state.target) : ''

  const confirm = install.quickConfirm
  const confirmHtml = confirm
    ? `<section class="callout callout--warning install-search-confirm" role="alert">
        <p class="callout-body">${escapeHtml(formatInstallOverwrite([confirm.name], state.target?.location))}</p>
        <div class="callout-actions">
          <button type="button" class="dialog-btn dialog-btn--warning" data-action="install-search-confirm"${busy ? ' disabled' : ''}>${searchInstallKey === confirm.key ? iconSpinner(12) : ''}${L('覆盖并安装', 'Replace and install')}</button>
          <button type="button" class="dialog-btn dialog-btn--ghost" data-action="install-search-cancel"${busy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
        </div>
      </section>`
    : ''

  let resultHtml = ''
  const scan = install.scan
  if (scan) {
    const sourceLine = `<div class="install-source" title="${escapeHtml(scan.source.url)}">${escapeHtml(formatInstallSourceLine(scan))}</div>`
    if (scan.candidates.length === 0) {
      resultHtml = `${sourceLine}<p class="install-empty">${L('这个位置没有找到 SKILL.md。', 'No SKILL.md found here.')}</p>`
    } else {
      const items = scan.candidates
        .map((c) => {
          const ok = canInstallCandidate(c)
          const checked = install.selected.includes(c.name)
          const badge = !ok
            ? `<span class="install-badge install-badge--danger">${escapeHtml(formatInstallProblem(c.problem?.code ?? ''))}</span>`
            : c.exists
              ? `<span class="install-badge install-badge--warning">${L('已存在', 'Exists')}</span>`
              : ''
          const desc = c.description
            ? `<span class="install-desc" title="${escapeHtml(c.description)}">${escapeHtml(truncateDescription(c.description, 80))}</span>`
            : ''
          return `<li class="install-item${ok ? '' : ' install-item--disabled'}">
            <label class="install-label">
              <input type="checkbox" data-action="install-pick" data-name="${escapeHtml(c.name)}"${checked ? ' checked' : ''}${!ok || busy ? ' disabled' : ''} />
              <span class="install-text">
                <span class="install-name-row"><span class="install-name">${escapeHtml(c.name)}</span>${badge}</span>
                ${desc}
              </span>
            </label>
          </li>`
        })
        .join('')
      const overwrites = getInstallOverwrites(install)
      const overwriteHtml =
        overwrites.length > 0 ? `<p class="install-warning">${escapeHtml(formatInstallOverwrite(overwrites, state.target?.location))}</p>` : ''
      const count = install.selected.length
      const btnTone = overwrites.length > 0 ? 'dialog-btn--warning' : 'dialog-btn--primary'
      const truncatedHtml = scan.truncated ? `<p class="install-empty">${L('只列出了前 200 个。', 'Only the first 200 are listed.')}</p>` : ''
      resultHtml = `${sourceLine}
        <ul class="install-list">${items}</ul>
        ${truncatedHtml}
        ${overwriteHtml}
        <div class="callout-actions">
          <button type="button" class="dialog-btn ${btnTone}" data-action="install-confirm"${busy || count === 0 ? ' disabled' : ''}>${installing ? iconSpinner(12) : ''}${escapeHtml(formatInstallButton(count, overwrites.length > 0))}</button>
        </div>`
    }
  } else if (install.searchError) {
    resultHtml = `<p class="install-search-error" role="status">${escapeHtml(SEARCH_ERROR_TEXT())}</p>`
  } else if (install.searchResults !== null) {
    if (install.searchResults.length === 0) {
      resultHtml = `<p class="install-empty">${escapeHtml(SEARCH_EMPTY_TEXT())}</p>`
    } else {
      const rows = install.searchResults
        .map((entry, index) => {
          const key = searchEntryKey(entry)
          const rowBusy = searchInstallKey === key
          const libStatus = getSearchLibraryStatus(state.list?.skills, entry)
          const githubOk = isGithubRepoSource(entry.source)
          const countHtml = `<span class="install-search-count" title="${escapeHtml(String(entry.installs))}">${iconDownload(11)}<span>${escapeHtml(formatInstallCount(entry.installs))}</span></span>`
          let actionHtml: string
          if (libStatus === 'in_library') {
            actionHtml = `<span class="install-badge install-badge--success">✓ ${L('库里有', 'In library')}</span>`
          } else {
            const warnBadge =
              libStatus === 'same_name'
                ? `<span class="install-badge install-badge--warning">${L('同名', 'Same name')}</span>`
                : ''
            const btnTip = githubOk ? L('安装', 'Install') : SEARCH_GITHUB_ONLY_TIP()
            const btnDisabled = !githubOk || busy
            actionHtml = `${warnBadge}<button type="button" class="install-search-add" data-action="install-search-pick" data-index="${index}" data-skill="${escapeHtml(entry.skillId)}" data-source="${escapeHtml(entry.source)}" title="${escapeHtml(btnTip)}" aria-label="${escapeHtml(btnTip)}"${btnDisabled ? ' disabled' : ''}>${rowBusy ? iconSpinner(12) : iconPlus(12)}</button>`
          }
          return `<li class="install-search-row">
            <div class="install-search-main">
              <span class="install-search-name" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</span>
              <span class="install-search-source" title="${escapeHtml(entry.source)}">${escapeHtml(entry.source)}</span>
            </div>
            ${countHtml}
            ${actionHtml}
          </li>`
        })
        .join('')
      resultHtml = `<div class="install-search-meta"><span>${escapeHtml(formatSearchMeta(install.searchResults.length))}</span><span>${L('按安装量', 'By installs')}</span></div>
        <ul class="install-search-list">${rows}</ul>`
    }
  }

  return `<section class="install-box" aria-label="${escapeHtml(INSTALL_TOOLTIP())}">
    ${state.localSkills.length ? `<button class="dialog-btn" data-action="local-open"${busy ? ' disabled' : ''}>${L('导入本地 skill（含已忽略）', 'Import local skills (including ignored)')}</button>` : ''}
    ${inputRow}
    ${errorHtml}
    ${confirmHtml}
    ${resultHtml}
  </section>`
}

/** A restored skill moves into the global section; while that is folded, say where it went. */
function renderRestoreToast(state: PanelState): string {
  if (!state.list || !isSectionCollapsed(state, 'global')) return ''
  const skill = getSkillSections(state).global.find((s) => state.skillNotices[s.name] === GLOBAL_RESTORED_NOTICE())
  if (!skill) return ''
  return `<div class="restore-toast" role="status">
    <span>${escapeHtml(formatRestoredToast(skill.displayName || skill.name))}</span>
    <button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-restored" data-skill="${escapeHtml(skill.name)}" title="${L('关闭', 'Close')}" aria-label="${L('关闭', 'Close')}">${iconClose(13)}</button>
  </div>`
}

function renderInstallNotice(state: PanelState): string {
  if (!state.installNotice) return ''
  return `<section class="callout callout--success" role="status">
    <div class="callout-header">
      <p class="callout-body">${escapeHtml(state.installNotice)}</p>
      <button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-install-notice" title="${L('关闭', 'Close')}" aria-label="${L('关闭', 'Close')}">${iconClose(13)}</button>
    </div>
  </section>`
}

function renderTrashNotice(state: PanelState): string {
  if (!state.trashNotice) return ''
  return `<section class="callout callout--success" role="status">
    <div class="callout-header">
      <p class="callout-body">${escapeHtml(state.trashNotice)}</p>
      <button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-trash-notice" title="${L('关闭', 'Close')}" aria-label="${L('关闭', 'Close')}">${iconClose(13)}</button>
    </div>
  </section>`
}

function renderTrashBox(state: PanelState): string {
  const trash = state.trash
  if (!trash) return ''
  const loading = state.pendingAction?.kind === 'trashList'
  const busy = isPanelBusy(state)
  const items = trash.items
  const count = items?.length ?? 0

  const emptyBtn =
    count > 0
      ? `<button type="button" class="trash-empty-btn" data-action="trash-empty" title="${L('清空回收站', 'Empty the recycle bin')}"${busy ? ' disabled' : ''}>${L('清空', 'Empty')}</button>`
      : ''

  const headerHtml = `<div class="trash-header">
    <div class="trash-title-group">
      ${iconTrash(13)}
      <span class="trash-title">${TRASH_TOOLTIP()}</span>
      ${items !== null ? `<span class="trash-count">${count}</span>` : ''}
    </div>
    <div class="header-actions">
      ${emptyBtn}
      <button type="button" class="icon-btn icon-btn--sm" data-action="close-trash" title="${L('关闭', 'Close')}" aria-label="${L('关闭', 'Close')}"${busy ? ' disabled' : ''}>${iconClose(13)}</button>
    </div>
  </div>`

  const errorHtml = trash.error ? renderErrorCallout(trash.error, state.target?.location, state.target) : ''

  let confirmHtml = ''
  if (trash.confirm?.kind === 'empty') {
    const emptying = state.pendingAction?.kind === 'trashEmpty'
    confirmHtml = `<section class="callout callout--danger trash-confirm" data-role="trash-empty-confirm">
      <p class="callout-body">${L(`确定永久清空回收站中的全部 ${count} 个 Skill？此操作不可撤销。`, `Permanently delete all ${count} ${count === 1 ? 'skill' : 'skills'} in the recycle bin? This cannot be undone.`)}</p>
      <div class="callout-actions">
        <button type="button" class="dialog-btn dialog-btn--danger" data-action="trash-empty-confirm"${busy ? ' disabled' : ''}>${emptying ? iconSpinner(12) : ''}${L('确认清空', 'Empty it')}</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="trash-cancel-confirm"${busy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
      </div>
    </section>`
  }

  let bodyHtml = ''
  if (loading && items === null) {
    bodyHtml = `<div class="trash-loading">${iconSpinner(13)}<span>${L('正在读取回收站…', 'Loading the recycle bin…')}</span></div>`
  } else if (items !== null && items.length === 0) {
    bodyHtml = `<p class="trash-empty-hint">${L('回收站为空。删除或覆盖替换的 Skill 会先暂存在这里，随时可以还原。', 'The recycle bin is empty. Deleted or replaced skills wait here and can be restored any time.')}</p>`
  } else if (items !== null) {
    const rows = items
      .map((item) => {
        const restoringThis = state.pendingAction?.kind === 'trashRestore' && state.pendingAction.id === item.id
        const deletingThis = state.pendingAction?.kind === 'trashDelete' && state.pendingAction.id === item.id
        const badges: string[] = []
        if (item.reason === 'import-local') {
          badges.push(`<span class="install-badge">${L('本地原件', 'Local original')}</span>`)
        }
        if (item.reason === 'modified-mirror') {
          badges.push(`<span class="install-badge">${L('改过的副本', 'Edited copy')}</span>`)
        }
        if (item.reason === 'replace') {
          badges.push(`<span class="install-badge">${L('覆盖备份', 'Replaced copy')}</span>`)
        }
        if (item.existsInLibrary) {
          badges.push(`<span class="install-badge install-badge--warning">${L('库中已有同名', 'Name taken in library')}</span>`)
        }
        const tagsHtml =
          item.tags && item.tags.length > 0
            ? item.tags
                .map(
                  (tag) =>
                    `<span class="trash-tag cat-c${categoryColorIndex(tag)}"><span class="tag-dot" aria-hidden="true"></span>${escapeHtml(tag)}</span>`
                )
                .join('')
            : ''
        const metaParts = [formatTrashedAt(item.trashedAt)]
        if (typeof item.fileCount === 'number' && item.fileCount > 0) {
          metaParts.push(L(`${item.fileCount} 个文件`, `${item.fileCount} ${item.fileCount === 1 ? 'file' : 'files'}`))
        }
        // Several projects can hold an edited copy of one skill: the folder tells them apart.
        const fromHtml = item.from
          ? `<div class="trash-desc" title="${escapeHtml(item.from)}">${L('来自', 'From')} ${escapeHtml(item.from)}</div>`
          : ''
        const descHtml = item.description
          ? `<div class="trash-desc" title="${escapeHtml(item.description)}">${escapeHtml(truncateDescription(item.description, 72))}</div>`
          : ''

        let rowConfirmHtml = ''
        if (trash.confirm?.kind === 'restoreReplace' && trash.confirm.id === item.id) {
          rowConfirmHtml = `<div class="trash-inline-confirm callout callout--warning" data-role="trash-restore-confirm">
            <p class="callout-body">${L(`库中已存在同名「${escapeHtml(item.name)}」，是否覆盖还原？（当前库中版本会移入回收站）`, `The library already has "${escapeHtml(item.name)}". Restore and replace it? (The library copy goes to the recycle bin.)`)}</p>
            <div class="callout-actions">
              <button type="button" class="dialog-btn dialog-btn--warning" data-action="trash-restore-confirm" data-id="${escapeHtml(item.id)}"${busy ? ' disabled' : ''}>${restoringThis ? iconSpinner(12) : ''}${L('覆盖还原', 'Restore and replace')}</button>
              <button type="button" class="dialog-btn dialog-btn--ghost" data-action="trash-cancel-confirm"${busy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
            </div>
          </div>`
        } else if (trash.confirm?.kind === 'delete' && trash.confirm.id === item.id) {
          rowConfirmHtml = `<div class="trash-inline-confirm callout callout--danger" data-role="trash-delete-confirm">
            <p class="callout-body">${L(`永久删除「${escapeHtml(item.name)}」？此操作不可撤销。`, `Permanently delete "${escapeHtml(item.name)}"? This cannot be undone.`)}</p>
            <div class="callout-actions">
              <button type="button" class="dialog-btn dialog-btn--danger" data-action="trash-delete-confirm" data-id="${escapeHtml(item.id)}"${busy ? ' disabled' : ''}>${deletingThis ? iconSpinner(12) : ''}${L('永久删除', 'Delete permanently')}</button>
              <button type="button" class="dialog-btn dialog-btn--ghost" data-action="trash-cancel-confirm"${busy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
            </div>
          </div>`
        }

        return `<li class="trash-item" data-trash-id="${escapeHtml(item.id)}">
          <div class="trash-item-main">
            <div class="trash-item-info">
              <div class="trash-name-row">
                <span class="trash-name" title="${escapeHtml(item.id)}">${escapeHtml(item.name)}</span>
                ${badges.join('')}
              </div>
              <div class="trash-meta">${escapeHtml(metaParts.join(' · '))}${tagsHtml ? `<span class="trash-tags">${tagsHtml}</span>` : ''}</div>
              ${descHtml}
              ${fromHtml}
            </div>
            <div class="trash-item-actions">
              ${item.restorable === false ? '' : `<button type="button" class="icon-btn icon-btn--sm" data-action="trash-restore" data-id="${escapeHtml(item.id)}" title="${item.existsInLibrary ? L('覆盖还原', 'Restore and replace') : L('还原到 Skill 库', 'Restore to the library')}" aria-label="${L('还原', 'Restore')}"${busy ? ' disabled' : ''}>${restoringThis ? iconSpinner(13) : iconRotateCcw(13)}</button>`}
              <button type="button" class="icon-btn icon-btn--sm icon-btn--danger" data-action="trash-delete" data-id="${escapeHtml(item.id)}" title="${L('永久删除', 'Delete permanently')}" aria-label="${L('永久删除', 'Delete permanently')}"${busy ? ' disabled' : ''}>${deletingThis ? iconSpinner(13) : iconTrash(13)}</button>
            </div>
          </div>
          ${rowConfirmHtml}
        </li>`
      })
      .join('')
    bodyHtml = `<ul class="trash-list">${rows}</ul>`
  }

  return `<section class="trash-box" aria-label="${TRASH_TOOLTIP()}">
    ${headerHtml}
    ${errorHtml}
    ${confirmHtml}
    ${state.localOpen ? '' : bodyHtml}
  </section>`
}

function renderCategorySection(state: PanelState, isBusy: boolean): string {
  const tagCounts = getOrderedTagCounts(state.list, state.categoryOrder)
  if (tagCounts.length === 0 && state.selectedTag === null) return ''

  const globalSet = new Set(state.list?.globalCategories ?? [])
  const allActive = state.selectedTag === null
  const totalCount = state.list?.skills.length ?? 0
  const renaming = state.renamingCategory
  const isSavingRename = state.pendingAction?.kind === 'renameCategory'

  const headerHtml = `<div class="category-header">
    <span class="category-heading">${L('分类', 'Categories')}</span>
    <button type="button" class="cat-all-btn${allActive ? ' cat-all-btn--active' : ''}" data-action="select-tag" data-tag="" aria-pressed="${allActive ? 'true' : 'false'}">${allActive ? `<span class="cat-check">${iconCheck(11)}</span>` : ''}<span>${L('全部', 'All')}</span><span class="cat-all-count">${totalCount}</span></button>
  </div>`

  const tagChips = tagCounts
    .map(({ tag, count }) => {
      const colorClass = `cat-c${categoryColorIndex(tag)}`
      if (renaming && renaming.tag === tag) {
        return `<div class="cat-chip cat-chip--renaming ${colorClass}" data-category-chip="${escapeHtml(tag)}" draggable="false">
          <span class="cat-dot" aria-hidden="true"></span>
          <input type="text" class="cat-rename-input" data-action="rename-category-input" value="${escapeHtml(renaming.input)}" maxlength="32" aria-label="${L('重命名分类', 'Rename category')}"${isBusy ? ' disabled' : ''} />
          <button type="button" class="icon-btn icon-btn--xs" data-action="save-rename-category" title="${L('保存', 'Save')}" aria-label="${L('保存', 'Save')}"${isBusy ? ' disabled' : ''}>${isSavingRename ? iconSpinner(11) : iconCheck(11)}</button>
          <button type="button" class="icon-btn icon-btn--xs" data-action="cancel-rename-category" title="${L('取消', 'Cancel')}" aria-label="${L('取消', 'Cancel')}"${isBusy ? ' disabled' : ''}>${iconClose(11)}</button>
        </div>`
      }
      const active = state.selectedTag === tag
      const isGlobal = globalSet.has(tag)
      const globeTip = formatGlobalToggleTooltip(tag, isGlobal, getGlobalOffCount(state.list, tag))
      return `<div class="cat-chip cat-chip--has-globe ${colorClass}${active ? ' cat-chip--active' : ''}${isGlobal ? ' cat-chip--global' : ''}" data-category-chip="${escapeHtml(tag)}" draggable="${isBusy ? 'false' : 'true'}">
        <button type="button" class="cat-chip-label" data-action="select-tag" data-tag="${escapeHtml(tag)}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(tag)}${L('（右键重命名，拖动排序）', ' (right-click to rename, drag to reorder)')}">
          ${active ? `<span class="cat-check">${iconCheck(11)}</span>` : '<span class="cat-dot" aria-hidden="true"></span>'}<span class="cat-chip-name">${escapeHtml(tag)}</span><span class="cat-chip-count">${count}</span>
        </button>
        <button type="button" class="cat-globe-btn${isGlobal ? ' cat-globe-btn--global' : ''}" data-action="toggle-global" data-tag="${escapeHtml(tag)}" title="${escapeHtml(globeTip)}" aria-label="${escapeHtml(globeTip)}" aria-pressed="${isGlobal ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}>${iconGlobe(12, isGlobal)}</button>
      </div>`
    })
    .join('')

  const renameErrorHtml = renaming?.error
    ? `<p class="tag-error">${escapeHtml(renaming.error)}</p>`
    : ''

  let confirmHtml = ''
  if (state.pendingGlobalConfirm) {
    const { category, targetGlobal } = state.pendingGlobalConfirm
    const count = getCategorySkillCount(state.list, category)
    const msg = targetGlobal
      ? formatGlobalEnableConfirm(category, count, state.target?.location, getGlobalOffCount(state.list, category))
      : GLOBAL_DISABLE_CONFIRM()
    const confirmLabel = targetGlobal ? L('确认设为全局', 'Make global') : L('确认取消全局', 'Undo global')
    const btnTone = targetGlobal ? 'dialog-btn--primary' : 'dialog-btn--warning'
    confirmHtml = `<section class="callout callout--warning" data-role="global-confirm">
      <p class="callout-body">${escapeHtml(msg)}</p>
      <div class="callout-actions">
        <button type="button" class="dialog-btn ${btnTone}" data-action="confirm-global" data-tag="${escapeHtml(category)}" data-target-global="${targetGlobal ? '1' : '0'}"${isBusy ? ' disabled' : ''}>${confirmLabel}</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-global"${isBusy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
      </div>
    </section>`
  }

  return `<section class="category-section" aria-label="${L('分类筛选', 'Category filter')}">
    ${headerHtml}
    <div class="category-grid">${tagChips}</div>
    ${renameErrorHtml}
    ${confirmHtml}
  </section>`
}

function renderCategoryContextMenu(state: PanelState): string {
  const menu = state.categoryMenu
  if (!menu) return ''
  const isGlobal = isCategoryGlobal(state.list, menu.tag)
  return `<div class="cat-context-menu" role="menu" style="left:${Math.round(menu.x)}px;top:${Math.round(menu.y)}px">
    <button type="button" class="cat-menu-item" role="menuitem" data-action="start-rename-category" data-tag="${escapeHtml(menu.tag)}">${iconPencil(12)}<span>${L('重命名', 'Rename')}</span></button>
    <button type="button" class="cat-menu-item" role="menuitem" data-action="menu-toggle-global" data-tag="${escapeHtml(menu.tag)}">${iconGlobe(12, isGlobal)}<span>${isGlobal ? L('取消全局', 'Undo global') : L('设为全局', 'Make global')}</span></button>
  </div>`
}

function renderSkillCategoryPicker(skill: SkillItem, state: PanelState, isBusy: boolean): string {
  const picker = state.skillCategoryMenu
  if (!picker || picker.skill !== skill.name) return ''
  const ownTags = skill.tags ?? []
  const chips = getOrderedTagCounts(state.list, state.categoryOrder)
    .map((c) => c.tag)
    .map((tag) => {
      const isCurrent = tag === picker.tag
      const alsoIn = !isCurrent && ownTags.includes(tag)
      const cls = `pick-chip cat-c${categoryColorIndex(tag)}${isCurrent ? ' pick-chip--current' : ''}${alsoIn ? ' pick-chip--has' : ''}`
      const title = isCurrent
        ? L('当前分类', 'Current category')
        : alsoIn
          ? L(`已在「${tag}」，选它会移出当前分类`, `Already in "${tag}"; picking it removes the current category`)
          : L(`移动到「${tag}」`, `Move to "${tag}"`)
      const mark = isCurrent ? iconCheck(11) : '<span class="tag-dot" aria-hidden="true"></span>'
      return `<button type="button" class="${cls}" role="menuitemradio" aria-checked="${isCurrent ? 'true' : 'false'}" data-action="move-skill-category" data-skill="${escapeHtml(skill.name)}" data-from="${escapeHtml(picker.tag)}" data-tag="${escapeHtml(tag)}" title="${escapeHtml(title)}"${isCurrent || isBusy ? ' disabled' : ''}>${mark}<span class="pick-chip-label">${escapeHtml(tag)}</span></button>`
    })
    .join('')
  const newChip = `<button type="button" class="pick-chip pick-chip--new" data-action="edit-tags" data-skill="${escapeHtml(skill.name)}" title="${L('输入一个新分类', 'Type a new category')}"${isBusy ? ' disabled' : ''}>${iconPlus(11)}<span class="pick-chip-label">${L('新分类', 'New category')}</span></button>`
  return `<div class="skill-cat-picker" role="menu" aria-label="${L('移动到分类', 'Move to category')}" data-role="skill-cat-picker">
    <div class="skill-cat-picker-title">${picker.tag ? L('移动到', 'Move to') : L('选择分类', 'Pick a category')}</div>
    <div class="skill-cat-picker-chips">${chips}${newChip}</div>
  </div>`
}

function renderCardActions(skillName: string, disabled: boolean): string {
  return `<div class="card-actions">
    <button type="button" class="icon-btn icon-btn--sm" data-action="edit-tags" data-skill="${escapeHtml(skillName)}" title="${L('改分类', 'Edit category')}" aria-label="${L('改分类', 'Edit category')}"${disabled ? ' disabled' : ''}>${iconPencil(13)}</button>
    <button type="button" class="icon-btn icon-btn--sm icon-btn--danger" data-action="start-delete" data-skill="${escapeHtml(skillName)}" title="${L('删除', 'Delete')}" aria-label="${L('删除', 'Delete')}"${disabled ? ' disabled' : ''}>${iconTrash(13)}</button>
  </div>`
}

function renderAgentButton(
  skillName: string,
  agent: AgentDef,
  on: boolean,
  disabled: boolean,
  isPendingThisLogo: boolean,
  logoUrl: string,
  together: readonly string[]
): string {
  const tip = formatAgentTooltip(agent.label, on, together)
  const fullBleed = agent.id === 'claude'
  const logoClass =
    agent.id === 'codex' || agent.id === 'antigravity'
      ? 'agent-logo agent-logo--padded'
      : agent.id === 'codebuddy'
        ? 'agent-logo agent-logo--codebuddy'
        : 'agent-logo'
  const tileClass = fullBleed ? 'agent-tile agent-tile--full' : 'agent-tile'
  const overlay = isPendingThisLogo
    ? `<span class="agent-spinner-overlay" aria-label="${L('正在同步', 'Syncing')}">${iconSpinner(12)}</span>`
    : ''
  return `<button type="button" class="agent-btn ${on ? 'agent-btn--on' : 'agent-btn--off'}${isPendingThisLogo ? ' agent-btn--pending' : ''}" data-action="toggle-agent" data-skill="${escapeHtml(skillName)}" data-agent="${agent.id}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" aria-pressed="${on ? 'true' : 'false'}"${disabled ? ' disabled' : ''}>
    <span class="${tileClass}"><img class="${logoClass}" src="${escapeHtml(logoUrl)}" alt="" draggable="false" /></span>
    ${overlay}
  </button>`
}

function renderSkillCard(
  skill: SkillItem,
  state: PanelState,
  agents: readonly AgentDef[],
  assets: AgentAssets,
  isBusy: boolean
): string {
  const targets = state.list?.targets ?? []
  const title = skill.displayName || skill.name
  const isGlobal = skill.global === true
  const choices = selectableAgents(state)
  const activeAgents = activeCardAgents(skill, choices)
  const allAgentsOn = !isGlobal && choices.every((id) => activeAgents.includes(id))
  // An edited copy can stay behind in a global folder after its category stopped being global, and in
  // this workspace after the category became global. Both must stay visible until the user decides.
  const globalWarning =
    isGlobal || skill.globalTargets?.length || hasModifiedCopy(skill.globalLinks)
      ? summarizeGlobalLinks(
          isGlobal || skill.globalTargets?.length
            ? skill.globalLinks
            : Object.fromEntries(Object.entries(skill.globalLinks ?? {}).filter(([, link]) => link.userModified))
        )
      : null
  const workspaceStatus = isGlobal
    ? summarizeCategoryGlobalWorkspace(skill, targets)
    : globalWarning && !hasModifiedCopy(skill.links) && !hasModifiedCopy(skill.globalLinks)
      ? null
      : summarizeSkillStatus(activeAgents, skill.links, targets)
  const statuses = [
    { scope: 'global' as const, status: globalWarning },
    { scope: 'agents' as const, status: workspaceStatus }
  ]
  const visibleTags = (skill.tags ?? []).filter((tag) => tag !== state.selectedTag)
  const notice = state.skillNotices[skill.name]
  const showCoupledHint = !isGlobal && state.coupledHint.skill === skill.name
  const isEditing = state.editingTags?.name === skill.name
  const isConfirmingDelete = state.pendingDelete?.name === skill.name
  const pendingAgent =
    state.pendingAction?.kind === 'skillAgent' && state.pendingAction.skill === skill.name
      ? state.pendingAction.agent
      : null

  let row1Right = ''
  if (!isGlobal) {
    // Keep existing links removable even when detection misses their agent.
    const shown = agents.filter(({ id }) => choices.includes(id) || activeAgents.includes(id))
    // One click in a shared folder switches several: all of them wait, and the tooltip names them.
    const pendingGroup = pendingAgent && pendingAgent !== 'all' ? sharedAgentGroup(pendingAgent, skill.links) : []
    const agentButtons = shown
      .map((agent) => {
        const on = activeAgents.includes(agent.id)
        const group = sharedAgentGroup(agent.id, skill.links)
        return renderAgentButton(
          skill.name,
          agent,
          on,
          isBusy,
          pendingGroup.includes(agent.id),
          assets[agent.id],
          shown.filter((a) => a.id !== agent.id && group.includes(a.id) && activeAgents.includes(a.id) === on).map((a) => a.label)
        )
      })
      .join('')
    const allTip = formatAllAgentsTooltip(allAgentsOn)
    const allPending = pendingAgent === 'all'
    const someAgentsOn = !allAgentsOn && activeAgents.length > 0
    const allBtn = `<button type="button" class="all-agents-btn${allAgentsOn ? ' all-agents-btn--on' : ''}${someAgentsOn ? ' all-agents-btn--some' : ''}${allPending ? ' agent-btn--pending' : ''}" data-action="toggle-all-agents" data-skill="${escapeHtml(skill.name)}" title="${escapeHtml(allTip)}" aria-label="${escapeHtml(allTip)}" aria-pressed="${allAgentsOn ? 'true' : someAgentsOn ? 'mixed' : 'false'}"${isBusy ? ' disabled' : ''}>${allPending ? iconSpinner(12) : someAgentsOn ? iconMinus(13) : iconLayers(13)}</button>`
    row1Right = `<div class="agent-controls">${agentButtons}<span class="agent-divider" aria-hidden="true"></span>${allBtn}</div>`
  }

  // Global folders and per-workspace switches are independent. Clearing all
  // explicit folders leaves category-managed coverage intact.
  const coverage = skill.globalTargets ?? []
  if (coverage.length) {
    const labels = new Set(coverage.flatMap((t) => t.agents.map((a) => a === 'Claude Code' ? 'Claude' : a)))
    const logos = agents.filter((a) => labels.has(a.label)).map((a) =>
      `<img width="18" height="18" src="${escapeHtml(assets[a.id])}" alt="${escapeHtml(a.label)}" title="${escapeHtml(a.label)}">`
    ).join('')
    const tip = isGlobal ? L('移除单独导入的全局链接，保留分类设置', 'Remove imported global links and keep category settings') :
      L('关闭此 skill 的全部全局链接', 'Turn off all global links for this skill')
    // Only this skill: its category and the other skills in it stay global.
    const offTip = GLOBAL_OFF_TOOLTIP()
    const isTurning = state.pendingAction?.kind === 'skillGlobal' && state.pendingAction.skill === skill.name
    const offButton = isGlobal && state.list?.canGlobalOff
      ? `<button type="button" class="icon-btn icon-btn--sm" data-action="global-off" data-skill="${escapeHtml(skill.name)}" title="${offTip}" aria-label="${offTip}"${isBusy ? ' disabled' : ''}>${isTurning ? iconSpinner(12) : iconPower(13)}</button>`
      : ''
    row1Right = `<div class="global-coverage" title="${L('全局', 'Global')}">${iconGlobe(13)}${logos}
      ${offButton}
      ${coverage.some((t) => t.explicit) ? `<button class="icon-btn" data-action="clear-global" data-skill="${escapeHtml(skill.name)}" title="${tip}" aria-label="${tip}"${isBusy ? ' disabled' : ''}>${iconUnlink(13)}</button>` : ''}
    </div>` + row1Right
  }

  const desc = skill.description?.replace(/\s+/g, ' ').trim() || ''
  const customSummary = state.skillSummaries[skill.name] ?? ''
  const shortDesc = customSummary || formatShortDescription(desc)
  const canExpand = Boolean(desc) && desc !== shortDesc
  const isDescExpanded = canExpand && state.expandedSkills.includes(skill.name)
  const actionsHtml = renderCardActions(skill.name, isBusy)

  const titleTip = desc && desc !== title ? `${title}\n${desc}` : title
  const titleHtml = canExpand
    ? `<button type="button" class="skill-title skill-title--toggle" data-action="toggle-skill-desc" data-skill="${escapeHtml(skill.name)}" title="${escapeHtml(titleTip)}" aria-expanded="${isDescExpanded ? 'true' : 'false'}">${escapeHtml(title)}</button>`
    : `<span class="skill-title" title="${escapeHtml(titleTip)}">${escapeHtml(title)}</span>`

  const summaryHtml = isDescExpanded
    ? `<p class="skill-desc">${escapeHtml(desc)}</p>`
    : shortDesc
      ? `<p class="skill-summary" title="${escapeHtml(desc || shortDesc)}">${escapeHtml(shortDesc)}</p>`
      : ''

  const pickerTag =
    state.skillCategoryMenu?.skill === skill.name ? state.skillCategoryMenu.tag : null
  const tagParts: string[] = []
  for (const tag of visibleTags) {
    tagParts.push(
      `<button type="button" class="tag-badge tag-badge--colored tag-badge--pick${pickerTag === tag ? ' tag-badge--open' : ''} cat-c${categoryColorIndex(tag)}" data-action="open-skill-category" data-skill="${escapeHtml(skill.name)}" data-tag="${escapeHtml(tag)}" title="${L('移动到其他分类', 'Move to another category')}" aria-haspopup="menu" aria-expanded="${pickerTag === tag ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}><span class="tag-dot" aria-hidden="true"></span><span class="tag-badge-text">${escapeHtml(tag)}</span><span class="tag-badge-caret" aria-hidden="true">${iconChevronRight(10)}</span></button>`
    )
  }
  if ((skill.tags ?? []).length === 0) {
    tagParts.push(
      `<button type="button" class="tag-badge tag-badge--pick tag-badge--uncategorized${pickerTag === '' ? ' tag-badge--open' : ''}" data-action="open-skill-category" data-skill="${escapeHtml(skill.name)}" data-tag="" title="${L('选择分类', 'Pick a category')}" aria-haspopup="menu" aria-expanded="${pickerTag === '' ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}><span class="tag-dot" aria-hidden="true"></span><span class="tag-badge-text">${L('未分类', 'Uncategorized')}</span><span class="tag-badge-caret" aria-hidden="true">${iconChevronRight(10)}</span></button>`
    )
  }

  const row3Html =
    tagParts.length > 0
      ? `<div class="skill-row-3"><div class="skill-meta">${tagParts.join('')}</div></div>`
      : ''

  const pendingModified = state.pendingModified?.name === skill.name ? state.pendingModified : null
  const restoring = state.pendingAction?.kind === 'resolveModified' && state.pendingAction.skill === skill.name
    ? state.pendingAction.restore
    : undefined
  const statusHtml = statuses
    .map(({ scope, status }) => {
      if (!status) return ''
      // A global copy only where the skill is global there, so that the library version comes back.
      const canRestore = state.list?.canRestore && pendingModified?.scope !== scope &&
        (scope === 'global' ? status.resolvable && (isGlobal || Boolean(skill.globalTargets?.length)) : status.restorable)
      const restore = canRestore
        ? `<button type="button" class="status-action" data-action="restore-copy" data-scope="${scope}" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${restoring === scope ? iconSpinner(11) : RESTORE_COPY_LABEL()}</button>`
        : ''
      const icon = status.tone === 'warning' || status.tone === 'danger' ? iconAlertTriangle(12) : ''
      const resolve =
        status.resolvable && pendingModified?.scope !== scope
          ? `<button type="button" class="status-action" data-action="ask-modified" data-scope="${scope}" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${L('处理', 'Resolve')}</button>`
          : ''
      return `<div class="skill-status"><span class="status-line status-line--${status.tone}${restore ? ' status-line--restore' : ''}">${icon}<span>${escapeHtml(status.text)}</span>${restore}${resolve}</span></div>`
    })
    .join('')

  const offHtml = skill.globalOff && isInGlobalCategory(state.list, skill)
    ? `<div class="skill-status"><span class="status-line status-line--neutral status-line--off">${iconGlobe(12)}<span>${GLOBAL_OFF_STATUS()}</span>${
        state.list?.canGlobalOff
          ? `<button type="button" class="status-action" data-action="global-on" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${state.pendingAction?.kind === 'skillGlobal' && state.pendingAction.skill === skill.name ? iconSpinner(11) : GLOBAL_RESTORE_LABEL()}</button>`
          : ''
      }</span></div>`
    : ''

  const modifiedHtml = pendingModified
    ? renderModifiedChoice(
        skill.name,
        // Covered globally by a category or by its own imported links, or a second copy beside a
        // shared folder: settling it leaves the library version in use, it does not turn anything off.
        (pendingModified.scope === 'global' && (isGlobal || Boolean(skill.globalTargets?.length))) ||
          (pendingModified.scope === 'agents' && isEditedSecondCopy(pendingModified.agents, skill.links))
          ? 'relink'
          : 'turn-off',
        isBusy,
        pendingModified.scope === 'global' || pendingModified.scope === 'globalOff'
      )
    : ''

  let tagEditorHtml = ''
  if (isEditing && state.editingTags) {
    const errHtml = state.editingTags.error
      ? `<div class="tag-error">${escapeHtml(state.editingTags.error)}</div>`
      : ''
    tagEditorHtml = `<div class="tag-editor" data-role="tag-editor" data-skill="${escapeHtml(skill.name)}">
      <input type="text" class="tag-input" data-action="tag-input" data-skill="${escapeHtml(skill.name)}" value="${escapeHtml(state.editingTags.input)}" placeholder="${L('分类名，例如：网页与界面（多个用逗号分隔）', 'Category, e.g. Web & UI (separate several with commas)')}" aria-label="${L(`修改 ${escapeHtml(title)} 的分类`, `Categories of ${escapeHtml(title)}`)}"${isBusy ? ' disabled' : ''} />
      <input type="text" class="tag-input" data-action="summary-input" data-skill="${escapeHtml(skill.name)}" value="${escapeHtml(state.editingTags.summary)}" placeholder="${L('一句话简短介绍（留空自动提炼）', 'One-line summary (leave empty to generate)')}" maxlength="80" aria-label="${L(`修改 ${escapeHtml(title)} 的简短介绍`, `Summary of ${escapeHtml(title)}`)}"${isBusy ? ' disabled' : ''} />
      ${errHtml}
      <div class="callout-actions">
        <button type="button" class="dialog-btn dialog-btn--primary" data-action="save-tags" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${L('保存', 'Save')}</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-tags" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
      </div>
    </div>`
  }

  let deleteConfirmHtml = ''
  if (isConfirmingDelete && state.pendingDelete) {
    const confirmText = formatRemoveConfirm(
      skill.name,
      state.pendingDelete.preview,
      state.target?.location,
      // Same rule as the "global" section: by category, or by links imported for this skill alone.
      isGlobal || Boolean(skill.globalTargets?.length)
    )
    const copies = state.pendingDelete.preview.modified ?? []
    const texts = modifiedChoiceTexts('delete')
    deleteConfirmHtml = copies.length > 0
      ? `<section class="callout callout--warning" data-role="delete-confirm">
      <div class="callout-title">${L('确认删除', 'Delete?')}</div>
      <p class="callout-body">${escapeHtml(confirmText)}</p>
      <p class="callout-body">${L('这些地方的副本被你改过：', 'You edited the copies in:')}</p>
      <ul class="doctor-issues">${formatModifiedCopies(copies).map((text, i) => `<li title="${escapeHtml(copies[i]!.path)}">${escapeHtml(text)}</li>`).join('')}</ul>
      <p class="callout-body">${escapeHtml(texts.explain)}</p>
      <div class="callout-actions">
        ${renderChoiceButtons('confirm-delete', skill.name, texts, isBusy)}
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-delete" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
      </div>
    </section>`
      : `<section class="callout callout--warning" data-role="delete-confirm">
      <div class="callout-title">${L('确认删除', 'Delete?')}</div>
      <p class="callout-body">${escapeHtml(confirmText)}</p>
      <div class="callout-actions">
        <button type="button" class="dialog-btn dialog-btn--danger" data-action="confirm-delete" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${L('确认删除', 'Delete')}</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-delete" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>${L('取消', 'Cancel')}</button>
      </div>
    </section>`
  }

  // Success is not a warning. "Global again" stays one while something in the global folders is in the way.
  const succeeded = notice === COPY_RESTORED_NOTICE(true) || (notice === GLOBAL_RESTORED_NOTICE() && !globalWarning)
  const noticeHtml = notice ? `<div class="skill-notice${succeeded ? ' skill-notice--neutral' : ''}">${escapeHtml(notice)}</div>` : ''
  const coupledHtml = showCoupledHint
    ? `<div class="coupled-hint">${COUPLED_CODEX_ANTIGRAVITY_HINT()}</div>`
    : ''

  const cardClasses = [
    'skill-card',
    isGlobal ? 'skill-card--global' : '',
    isDescExpanded ? 'skill-card--expanded' : '',
    isEditing || isConfirmingDelete || pendingModified || pickerTag !== null ? 'skill-card--open' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return `<div class="skill-group">
    <article class="${cardClasses}" data-skill="${escapeHtml(skill.name)}">
      <div class="skill-row-1">
        <div class="skill-title-wrap">
          ${titleHtml}
        </div>
        ${actionsHtml}
      </div>
      ${summaryHtml}
      ${row3Html}
      ${row1Right}
      ${offHtml}
      ${statusHtml}
      ${renderSkillCategoryPicker(skill, state, isBusy)}
      ${tagEditorHtml}
      ${modifiedHtml}
      ${deleteConfirmHtml}
      ${noticeHtml}
    </article>
    ${coupledHtml}
  </div>`
}

function renderMissingSection(state: PanelState, isBusy: boolean): string {
  const list = state.list
  const entries = (list?.missingFromLibrary ?? []).filter((e) => matchesFilter(state.filterText, [e.name]))
  if (!list || entries.length === 0) return ''
  const cards = entries
    .map((entry) => {
      const summary = summarizeMissingEntry(entry.links, list.targets)
      const pendingThis =
        state.pendingAction?.kind === 'disableMissing' && state.pendingAction.skill === entry.name
      return `<div class="missing-card" data-missing="${escapeHtml(entry.name)}">
        <div class="missing-info">
          <span class="missing-name">${escapeHtml(entry.name)}</span>
          <span class="status-line status-line--warning">${escapeHtml(summary)}</span>
        </div>
        <button type="button" class="icon-btn icon-btn--danger" data-action="disable-missing" data-skill="${escapeHtml(entry.name)}" title="${L('停用并清理残留链接', 'Turn off and clean up leftover links')}" aria-label="${L('停用', 'Turn off')}"${isBusy ? ' disabled' : ''}>${pendingThis ? iconSpinner(13) : iconUnlink(14)}</button>
        ${state.pendingModified?.scope === 'missing' && state.pendingModified.name === entry.name ? renderModifiedChoice(entry.name, 'turn-off', isBusy) : ''}
      </div>`
    })
    .join('')

  return `<section class="missing-section" aria-label="${L('仓库里已不存在', 'No longer in the library')}">
    <h2 class="section-heading">${L('仓库里已不存在', 'No longer in the library')}</h2>
    <p class="section-sub">${L(`以下 Skill 已不在${state.target?.location === 'local' ? '技能库' : '服务器仓库'}中，可点击停用以清理残留链接与记录。`, 'These skills are gone from the library. Turn them off to clean up leftover links and records.')}</p>
    ${cards}
  </section>`
}

function renderFooter(state: PanelState): string {
  // Installed from Orca's plugin catalog: Orca updates it, so show only the version.
  if (state.pluginInfo?.selfUpdate === false) {
    const version = state.pluginInfo.version ? `v${state.pluginInfo.version}` : ''
    const versionHtml = version
      ? `<code class="version-hash" title="${L('由 Orca 插件市场自动更新', 'Kept up to date by the Orca plugin catalog')}">${escapeHtml(version)}</code>`
      : ''
    return `<footer class="panel-footer">
    <div class="update-row">
      <div class="update-left">${versionHtml}</div>
    </div>
    <p class="footer-hint">${FOOTER_HINT()}</p>
    <p class="footer-hint footer-hint--small">${CODEBUDDY_CURRENT_SESSION_HINT()}</p>
  </footer>`
  }

  const updateBusy = state.updateBusy || state.updateChecking
  const checkResult = state.updateCheck?.result ?? null

  const leftParts: string[] = []
  if (checkResult) {
    leftParts.push(`<code class="version-hash" title="${L('当前版本', 'Current version')} ${escapeHtml(checkResult.head)}">${escapeHtml(checkResult.head)}</code>`)
    if (checkResult.behind > 0) {
      const tip = formatUpdateTooltip()
      leftParts.push(
        `<button type="button" class="update-btn" data-action="run-update" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"${updateBusy ? ' disabled' : ''}>${state.updateBusy ? iconSpinner(12) : iconDownload(12)}</button>`
      )
    } else {
      leftParts.push(
        `<span class="up-to-date-icon" title="${L('已是最新', 'Up to date')}" aria-label="${L('已是最新', 'Up to date')}">${iconCheck(12)}</span>`
      )
    }
  }

  let updateStatusHtml = ''
  if (state.updateState.kind === 'reloading') {
    updateStatusHtml = `<section class="callout callout--accent" role="status">
      <div class="callout-title">${L('插件正在重新加载', 'Reloading the plugin')}</div>
      <p class="callout-body">${L('插件正在重新加载，请稍候再打开面板查看', 'The plugin is reloading. Open the panel again in a moment.')}</p>
    </section>`
  } else if (state.updateState.kind === 'updated') {
    const commits = state.updateState.commits
      .map((c) => `<li><code>${escapeHtml(c.hash)}</code> ${escapeHtml(c.subject)}</li>`)
      .join('')
    updateStatusHtml = `<section class="callout callout--success" role="status">
      <div class="callout-title">${L('已更新：', 'Updated: ')}${escapeHtml(state.updateState.from)} → ${escapeHtml(state.updateState.to)}</div>
      ${commits ? `<ul class="commit-list">${commits}</ul>` : ''}
      <p class="callout-body" style="color:var(--orca-muted-foreground)">${L('插件会自动重新加载；如果几秒后界面没有变化，请关闭再打开这个面板。', 'The plugin reloads by itself. If nothing changes in a few seconds, close and reopen this panel.')}</p>
    </section>`
  } else if (state.updateState.kind === 'error') {
    updateStatusHtml = renderErrorCallout(state.updateState.error, state.target?.location, state.target)
  }

  return `<footer class="panel-footer">
    <div class="update-row">
      <div class="update-left">${leftParts.join('')}</div>
      <div class="update-right">
        <button type="button" class="icon-btn icon-btn--sm" data-action="check-update" title="${state.updateChecking ? L('正在检查更新', 'Checking for updates') : L('检查更新', 'Check for updates')}" aria-label="${state.updateChecking ? L('正在检查更新', 'Checking for updates') : L('检查更新', 'Check for updates')}"${updateBusy ? ' disabled' : ''}>${state.updateChecking ? iconSpinner(13) : iconRefresh(13)}</button>
      </div>
    </div>
    ${updateStatusHtml}
    <p class="footer-hint">${FOOTER_HINT()}</p>
    <p class="footer-hint footer-hint--small">${CODEBUDDY_CURRENT_SESSION_HINT()}</p>
  </footer>`
}

export function renderPanelHtml(state: PanelState, assets: AgentAssets): string {
  const isBusy = isPanelBusy(state)
  const agents = getResolvedAgents(state.list)
  const sections = getSkillSections(state)

  const headerSpinner = isBusy || state.revalidating
    ? `<span class="header-spinner" aria-label="${L('正在同步', 'Syncing')}">${iconSpinner(14)}</span>`
    : ''

  const targetRow = state.target
    ? `<div class="target-row">
        <span class="target-label">${L('当前：', 'Current:\u00a0')}</span><span class="target-name" title="${escapeHtml(state.target.name || L('未命名', 'Untitled'))}">${escapeHtml(state.target.name || L('未命名', 'Untitled'))}</span>
        <span class="location-chip location-chip--${state.target.location === 'local' ? 'local' : 'remote'}" title="${escapeHtml(formatTargetLine(state.target))}"><span class="status-dot" aria-hidden="true"></span><span class="location-text">${escapeHtml(formatTargetLine(state.target))}</span></span>
      </div>`
    : ''

  const errorHtml = state.error ? renderErrorCallout(state.error, state.target?.location, state.target) : ''
  const doctorHtml = state.doctor
    ? renderDoctorBanner(state.doctor, state.list, isBusy)
    : ''

  let bodyHtml = ''
  if (state.list) {
    if (state.list.skills.length === 0 && state.list.missingFromLibrary.length === 0) {
      const skillsDir = libraryDir(state.list.library, 'skills')
      const emptyDesc =
        state.target?.location === 'local'
          ? L(`点右上角的 ＋ 搜索 skills.sh 或从 GitHub 安装；也可以把 Skill 放到本机的 ${skillsDir} 目录（或运行同步脚本从服务器拉取），再点刷新。`, `Click ＋ at the top right to search skills.sh or install from GitHub, or put skills in ${skillsDir} on this computer (or pull them from the server with the sync script), then refresh.`)
          : L(`点右上角的 ＋ 搜索 skills.sh 或从 GitHub 安装；也可以把 Skill 放到服务器的 ${skillsDir} 目录中，再点刷新。`, `Click ＋ at the top right to search skills.sh or install from GitHub, or put skills in ${skillsDir} on the server, then refresh.`)
      bodyHtml = `<section class="empty-state">
        <span class="empty-state-icon">${iconPackage(22)}</span>
        <div class="empty-state-title">${L('Skill 仓库为空', 'The skill library is empty')}</div>
        <p class="empty-state-desc">${escapeHtml(emptyDesc)}</p>
        <button type="button" class="dialog-btn dialog-btn--primary empty-state-btn" data-action="open-install"${isBusy ? ' disabled' : ''}>${iconPlus(12)}${INSTALL_TOOLTIP()}</button>
      </section>`
    } else {
      const renderGroup = (id: SectionId, label: string, icon: string, tip: string): string => {
        const skills = sections[id]
        if (skills.length === 0) return ''
        const open = !isSectionCollapsed(state, id)
        // Folding is local to the panel, so the header stays usable while a change runs.
        return `<section class="skill-section${open ? '' : ' skill-section--collapsed'}" aria-label="${escapeHtml(label)}">
            <h2 class="section-heading"><button type="button" class="section-label" data-action="toggle-section" data-section="${id}" aria-expanded="${open}" title="${escapeHtml(tip)}"><span class="section-chevron">${iconChevronRight(12)}</span>${icon}<span>${escapeHtml(label)}</span><span class="section-count">${skills.length}</span></button></h2>
            ${open ? `<div class="skill-list">${skills.map((skill) => renderSkillCard(skill, state, agents, assets, isBusy)).join('')}</div>` : ''}
          </section>`
      }
      // Skill matches only; leftovers of removed skills are filtered in their own section.
      const nothingFound =
        isFiltering(state) &&
        sections.global.length + sections.enabled.length + sections.disabled.length === 0 &&
        !state.list.missingFromLibrary.some((e) => matchesFilter(state.filterText, [e.name]))
      const emptyFilterHtml = nothingFound
        ? `<div class="filter-empty" role="status"><p>${escapeHtml(formatFilterEmpty(state.filterText.trim(), state.selectedTag))}</p>${state.selectedTag !== null ? `<button type="button" class="dialog-btn" data-action="select-tag" data-tag="">${L('在全部分类里找', 'Search all categories')}</button>` : ''}</div>`
        : ''
      bodyHtml = `${renderFilterBox(state)}
        ${renderCategorySection(state, isBusy)}
        ${emptyFilterHtml}
        ${renderGroup('global', SECTION_GLOBAL(), iconGlobe(12), sections.global.some((s) => !s.global)
          ? L('地球图标旁显示全局可用的智能体', 'Logos beside the globe show which agents have global access')
          : GLOBAL_INSTALLED_TEXT(state.target?.location))}
        ${renderGroup('enabled', SECTION_ENABLED(), iconCircleCheck(12), ENABLED_SECTION_TIP())}
        ${renderGroup('disabled', SECTION_DISABLED(), iconCircleDashed(12), DISABLED_SECTION_TIP())}
        ${renderMissingSection(state, isBusy)}`
    }
  }

  const trashCount = getTrashBadgeCount(state)
  // The badge is a bare number, so the tooltip says what it counts.
  const moreTip = trashCount > 0 ? `${MORE_TOOLTIP()} · ${formatTrashButtonTooltip(trashCount)}` : MORE_TOOLTIP()
  const trashBadge =
    trashCount > 0
      ? `<span class="icon-btn-badge" aria-hidden="true">${trashCount > 99 ? '99+' : trashCount}</span>`
      : ''

  return `<main class="panel">
    <header class="panel-header">
      <div class="header-top">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">${iconBrand(15)}</span>
          <h1 class="panel-title">${PANEL_TITLE}</h1>
        </div>
        <div class="header-actions">
          ${headerSpinner}
          <button type="button" class="icon-btn${state.install ? ' icon-btn--active' : ''}" data-action="open-install" title="${INSTALL_TOOLTIP()}" aria-label="${INSTALL_TOOLTIP()}"${isBusy ? ' disabled' : ''}>${iconPlus(15)}</button>
          <button type="button" class="icon-btn" data-action="refresh" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}"${isBusy ? ' disabled' : ''}>${iconRefresh(15)}</button>
          <div class="more-host">
            <button type="button" class="icon-btn icon-btn--badge-host${state.moreMenuOpen ? ' icon-btn--active' : ''}" data-action="toggle-more" title="${moreTip}" aria-label="${moreTip}" aria-haspopup="menu" aria-expanded="${state.moreMenuOpen}">${iconMore(15)}${trashBadge}</button>
            ${renderMoreMenu(state, trashCount, isBusy)}
          </div>
        </div>
      </div>
      ${targetRow}
    </header>
    ${renderCliNotice(state)}
    ${renderLocalSkills(state, assets)}
    ${renderInstallBox(state)}
    ${renderInstallNotice(state)}
    ${renderRestoreToast(state)}
    ${renderTrashBox(state)}
    ${renderTrashNotice(state)}
    ${errorHtml}
    ${doctorHtml}
    ${bodyHtml}
    ${renderFooter(state)}
    ${renderCategoryContextMenu(state)}
  </main>`
}

/** Filters the installed library; unlike the install box it never leaves the panel. Not disabled while busy. */
function renderFilterBox(state: PanelState): string {
  const clear = state.filterText
    ? `<button type="button" class="icon-btn icon-btn--xs" data-action="clear-filter" title="${L('清除', 'Clear')}" aria-label="${L('清除', 'Clear')}">${iconClose(11)}</button>`
    : ''
  return `<div class="filter-box">${iconSearch(12)}
    <input type="text" class="filter-input" data-action="filter-input" value="${escapeHtml(state.filterText)}" placeholder="${escapeHtml(FILTER_PLACEHOLDER())}" aria-label="${escapeHtml(FILTER_PLACEHOLDER())}" spellcheck="false" autocomplete="off" />${clear}
  </div>`
}

/** Rarely used actions, with words. The recycle bin count also shows on the ⋯ button itself. */
function renderMoreMenu(state: PanelState, trashCount: number, isBusy: boolean): string {
  if (!state.moreMenuOpen) return ''
  const disabled = isBusy ? ' disabled' : ''
  const agentsItem =
    detectedChoices(state).length < AGENT_IDS.length
      ? `<button type="button" class="cat-menu-item" role="menuitemcheckbox" aria-checked="${state.showAllAgents}" data-action="show-all-agents">${iconEye(13)}<span>${L('显示所有智能体', 'Show all agents')}</span>${state.showAllAgents ? `<span class="menu-end">${iconCheck(12)}</span>` : ''}</button>`
      : ''
  return `<div class="more-menu" role="menu" aria-label="${MORE_TOOLTIP()}">
    <button type="button" class="cat-menu-item" role="menuitem" data-action="toggle-trash"${disabled}>${iconTrash(13)}<span>${TRASH_TOOLTIP()}</span>${trashCount > 0 ? `<span class="menu-end">${trashCount}</span>` : ''}</button>
    <button type="button" class="cat-menu-item" role="menuitem" data-action="doctor"${disabled}>${iconStethoscope(13)}<span>${L('体检', 'Health check')}</span></button>
    ${agentsItem}
  </div>`
}

export function injectPanelStyles(doc: Document = document): void {
  if (doc.getElementById('skill-sync-styles')) return
  const style = doc.createElement('style')
  style.id = 'skill-sync-styles'
  style.textContent = PANEL_STYLES
  doc.head.appendChild(style)
}

/** Where keyboard focus goes when the control that had it is gone after a repaint, best choice first. */
const FOCUS_FALLBACK: Record<string, readonly string[]> = {
  'toggle-trash': ['toggle-more'],
  doctor: ['toggle-more'],
  'show-all-agents': ['toggle-more'],
  'close-trash': ['toggle-more'],
  'dismiss-doctor': ['toggle-more'],
  'close-install': ['open-install'],
  'install-url': ['open-install'],
  'save-tags': ['edit-tags'],
  'cancel-tags': ['edit-tags'],
  'tag-input': ['edit-tags'],
  'summary-input': ['edit-tags'],
  'cancel-delete': ['start-delete'],
  'settle-modified': ['ask-modified', 'global-off', 'toggle-all-agents'],
  'restore-copy': ['ask-modified', 'toggle-all-agents', 'global-off'],
  'cancel-modified': ['ask-modified', 'global-off', 'toggle-all-agents', 'disable-missing'],
  'clear-filter': ['filter-input']
}

export function mountPanelView(
  root: HTMLElement,
  controller: PanelController,
  assets: AgentAssets
): () => void {
  injectPanelStyles(root.ownerDocument ?? document)

  const doc = root.ownerDocument ?? document
  let lastEditingSkill: string | null = null
  let lastRenamingCategory: string | null = null
  let lastInstallOpen = false
  let draggedCategory: string | null = null
  let dragOverEl: HTMLElement | null = null

  const clearDragState = () => {
    if (dragOverEl) {
      dragOverEl.classList.remove('cat-chip--drag-over')
      dragOverEl = null
    }
    root.querySelectorAll('.cat-chip--dragging').forEach((el) => {
      el.classList.remove('cat-chip--dragging')
    })
    draggedCategory = null
  }

  // --- Input methods (Chinese, Japanese …) ---
  // While text is being composed its input must neither be read (it holds raw pinyin) nor replaced
  // (that would cancel the composition), so repaints wait until the composition ends.
  let composing = false
  let paintDeferred = false

  // --- Keyboard focus ---
  // A repaint replaces every element, which drops focus to <body>. `lostFocus` remembers the control
  // until an enabled copy of it is back (it is disabled while its own action runs).
  let lostFocus: { key: string; selection: [number, number] | null } | null = null

  const focusKeyOf = (el: HTMLElement): string => JSON.stringify(Object.entries(el.dataset).sort())

  const rememberFocus = () => {
    const active = doc.activeElement
    if (!(active instanceof HTMLElement) || !root.contains(active) || !active.dataset.action) return
    lostFocus = {
      key: focusKeyOf(active),
      selection:
        active instanceof HTMLInputElement && active.type === 'text'
          ? [active.selectionStart ?? active.value.length, active.selectionEnd ?? active.value.length]
          : null
    }
  }

  const restoreFocus = () => {
    // Never pull focus out of a terminal or another Orca pane; the window focus event tries again.
    if (!lostFocus || !doc.hasFocus()) return
    const controls = [...root.querySelectorAll<HTMLElement>('[data-action]')]
    let el = controls.find((c) => focusKeyOf(c) === lostFocus!.key)
    if (!el) {
      // The control is gone (a closed menu, an answered question): go back to what opened it.
      const gone = Object.fromEntries(JSON.parse(lostFocus.key) as [string, string][])
      const openers = FOCUS_FALLBACK[gone.action ?? ''] ?? []
      el = openers
        .map((action) => controls.find((c) => c.dataset.action === action && (!c.dataset.skill || c.dataset.skill === gone.skill)))
        .find(Boolean)
    }
    if (!el) {
      lostFocus = null
      return
    }
    if ((el as HTMLButtonElement | HTMLInputElement).disabled) return
    const { selection } = lostFocus
    lostFocus = null
    el.focus({ preventScroll: true })
    if (selection && el instanceof HTMLInputElement) el.setSelectionRange(...selection)
  }

  /** The user moved on: do not bring focus back to where it was. */
  const forgetFocus = () => {
    lostFocus = null
  }

  let lastMoreMenuOpen = false

  const paint = (state: PanelState, meta?: { inputOnly?: boolean }) => {
    if (meta?.inputOnly) return
    if (composing) {
      paintDeferred = true
      return
    }
    paintDeferred = false
    rememberFocus()
    root.innerHTML = renderPanelHtml(state, assets)
    restoreFocus()
    if (state.moreMenuOpen && !lastMoreMenuOpen) {
      root.querySelector<HTMLElement>('.more-menu .cat-menu-item:not(:disabled)')?.focus()
    }
    lastMoreMenuOpen = state.moreMenuOpen
    const currentEditingSkill = state.editingTags?.name ?? null
    if (currentEditingSkill && currentEditingSkill !== lastEditingSkill) {
      const input = root.querySelector<HTMLInputElement>('input[data-action="tag-input"]')
      if (input) {
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
      }
    }
    lastEditingSkill = currentEditingSkill
    const currentRenamingCategory = state.renamingCategory?.tag ?? null
    if (currentRenamingCategory && currentRenamingCategory !== lastRenamingCategory) {
      const input = root.querySelector<HTMLInputElement>(
        'input[data-action="rename-category-input"]'
      )
      if (input) {
        input.focus()
        input.select()
      }
    }
    lastRenamingCategory = currentRenamingCategory
    const installOpen = state.install !== null
    if (installOpen && !lastInstallOpen) {
      root.querySelector<HTMLInputElement>('input[data-action="install-url"]')?.focus()
    }
    lastInstallOpen = installOpen
  }

  const onClick = (event: Event) => {
    const target = event.target as HTMLElement | null
    const openSkillMenu = controller.getState().skillCategoryMenu
    if (controller.getState().categoryMenu && !target?.closest('.cat-context-menu')) {
      controller.closeCategoryMenu()
    }
    if (openSkillMenu && !target?.closest('.skill-cat-picker')) {
      controller.closeSkillCategoryMenu()
    }
    if (controller.getState().moreMenuOpen && !target?.closest('.more-host')) controller.closeMoreMenu()
    const btn = target?.closest<HTMLElement>('[data-action]')
    if (!btn) return
    if (btn instanceof HTMLButtonElement && btn.disabled) return

    const action = btn.dataset.action
    switch (action) {
      case 'open-skill-category': {
        const skill = btn.dataset.skill
        const tag = btn.dataset.tag ?? ''
        if (!skill) break
        // A second click on the same badge just closes the picker.
        if (openSkillMenu && openSkillMenu.skill === skill && openSkillMenu.tag === tag) break
        controller.openSkillCategoryMenu(skill, tag)
        break
      }
      case 'move-skill-category': {
        const skill = btn.dataset.skill
        const from = btn.dataset.from ?? ''
        const tag = btn.dataset.tag
        if (skill && tag) void controller.moveSkillToCategory(skill, from, tag)
        break
      }
      case 'start-rename-category': {
        const tag = btn.dataset.tag
        if (tag) controller.startCategoryRename(tag)
        break
      }
      case 'menu-toggle-global': {
        const tag = btn.dataset.tag
        if (tag) controller.toggleGlobalCategoryConfirm(tag)
        break
      }
      case 'save-rename-category':
        void controller.saveCategoryRename()
        break
      case 'cancel-rename-category':
        controller.cancelCategoryRename()
        break
      case 'show-all-agents':
        controller.toggleShowAllAgents()
        break
      case 'refresh':
        void controller.refreshList()
        break
      case 'doctor':
        void controller.runDoctor(false)
        break
      case 'doctor-fix':
        void controller.runDoctor(true)
        break
      case 'dismiss-doctor':
        controller.dismissDoctor()
        break
      case 'toggle-section': {
        const id = btn.dataset.section
        if (id === 'global' || id === 'enabled' || id === 'disabled') controller.toggleSection(id)
        break
      }
      case 'select-tag': {
        const tag = btn.dataset.tag ?? ''
        controller.selectCategory(tag === '' ? null : tag)
        break
      }
      case 'toggle-global': {
        const tag = btn.dataset.tag
        if (tag) controller.toggleGlobalCategoryConfirm(tag)
        break
      }
      case 'confirm-global': {
        const tag = btn.dataset.tag
        const targetGlobal = btn.dataset.targetGlobal === '1'
        if (tag) void controller.confirmGlobalCategory(tag, targetGlobal)
        break
      }
      case 'cancel-global':
        controller.cancelGlobalCategoryConfirm()
        break
      case 'toggle-agent': {
        const skill = btn.dataset.skill
        const agent = btn.dataset.agent as AgentId | undefined
        if (skill && agent && AGENT_IDS.includes(agent)) {
          void controller.toggleSkillAgent(skill, agent)
        }
        break
      }
      case 'toggle-all-agents': {
        const skill = btn.dataset.skill
        if (skill) void controller.toggleAllSkillAgents(skill)
        break
      }
      case 'toggle-skill-desc': {
        const skill = btn.dataset.skill
        if (skill) controller.toggleSkillDescription(skill)
        break
      }
      case 'edit-tags': {
        const skill = btn.dataset.skill
        if (skill) controller.openTagEditor(skill)
        break
      }
      case 'save-tags': {
        const skill = btn.dataset.skill
        if (skill) void controller.saveTags(skill)
        break
      }
      case 'cancel-tags':
        controller.cancelTagEditor()
        break
      case 'start-delete': {
        const skill = btn.dataset.skill
        if (skill) void controller.startDelete(skill)
        break
      }
      case 'confirm-delete': {
        const skill = btn.dataset.skill
        const choice = btn.dataset.choice
        if (skill) void controller.confirmDelete(skill, choice === 'trash' || choice === 'keep' ? choice : undefined)
        break
      }
      case 'ask-modified': {
        const skill = btn.dataset.skill
        if (skill) controller.askAboutModified(skill, btn.dataset.scope === 'global' ? 'global' : 'agents')
        break
      }
      case 'restore-copy': {
        const skill = btn.dataset.skill
        if (skill) void controller.restoreLibraryCopy(skill, btn.dataset.scope === 'global' ? 'global' : 'agents')
        break
      }
      case 'settle-modified': {
        const choice = btn.dataset.choice
        if (choice === 'trash' || choice === 'keep') void controller.settleModified(choice)
        break
      }
      case 'cancel-modified':
        controller.cancelModified()
        break
      case 'doctor-modified': {
        const choice = btn.dataset.choice
        if (choice === 'trash' || choice === 'keep') void controller.runDoctor(true, choice)
        break
      }
      case 'toggle-more':
        controller.toggleMoreMenu()
        break
      case 'clear-filter':
        controller.updateFilter('')
        break
      case 'cancel-delete':
        controller.cancelDelete()
        break
      case 'disable-missing': {
        const skill = btn.dataset.skill
        if (skill) void controller.disableMissing(skill)
        break
      }
      case 'dismiss-cli-notice':
        controller.dismissCliNotice()
        break
      case 'copy-command':
        copyCommand(btn)
        break
      case 'local-open':
      case 'local-close':
      case 'local-dismiss':
      case 'local-pick':
      case 'local-main':
        controller.localView(action, btn.dataset.skill ?? '', Number(btn.dataset.index))
        break
      case 'local-undo':
      case 'local-ignore':
        void controller.updateLocal('ignore-local', btn.dataset.skill, action === 'local-undo')
        break
      case 'local-import':
        void controller.updateLocal('import-local')
        break
      case 'global-off':
      case 'global-on':
        if (btn.dataset.skill) void controller.setSkillGlobal(btn.dataset.skill, action === 'global-on')
        break
      case 'dismiss-restored':
        if (btn.dataset.skill) controller.dismissSkillNotice(btn.dataset.skill)
        break
      case 'clear-global':
        void controller.updateLocal('clear-global', btn.dataset.skill)
        break
      case 'open-install':
        if (controller.getState().install) controller.closeInstall()
        else controller.openInstall()
        break
      case 'close-install':
        controller.closeInstall()
        break
      case 'install-scan':
        void controller.scanInstall()
        break
      case 'install-pick': {
        const name = btn.dataset.name
        if (name) controller.toggleInstallPick(name)
        break
      }
      case 'install-confirm':
        void controller.installSelected()
        break
      case 'install-search-pick': {
        const index = Number(btn.dataset.index)
        const entry = Number.isInteger(index)
          ? controller.getState().install?.searchResults?.[index]
          : undefined
        if (entry) void controller.installFromSearch(entry)
        break
      }
      case 'install-search-confirm':
        void controller.confirmSearchInstall()
        break
      case 'install-search-cancel':
        controller.cancelSearchInstallConfirm()
        break
      case 'dismiss-install-notice':
        controller.dismissInstallNotice()
        break
      case 'toggle-trash':
        controller.closeMoreMenu()
        if (controller.getState().trash) controller.closeTrash()
        else void controller.openTrash()
        break
      case 'close-trash':
        controller.closeTrash()
        break
      case 'dismiss-trash-notice':
        controller.dismissTrashNotice()
        break
      case 'trash-restore': {
        const id = btn.dataset.id
        if (id) controller.requestTrashRestore(id)
        break
      }
      case 'trash-restore-confirm': {
        const id = btn.dataset.id
        if (id) void controller.restoreFromTrash(id, true)
        break
      }
      case 'trash-delete': {
        const id = btn.dataset.id
        if (id) controller.requestTrashDelete(id)
        break
      }
      case 'trash-delete-confirm': {
        const id = btn.dataset.id
        if (id) void controller.confirmTrashDelete(id)
        break
      }
      case 'trash-empty':
        controller.requestTrashEmpty()
        break
      case 'trash-empty-confirm':
        void controller.confirmTrashEmpty()
        break
      case 'trash-cancel-confirm':
        controller.cancelTrashConfirm()
        break
      case 'check-update':
        void controller.checkPluginUpdate({ silent: false })
        break
      case 'run-update':
        void controller.updatePlugin()
        break
    }
  }

  /** Hands the finished text of one of the panel's inputs to the controller. */
  const readInput = (target: EventTarget | null) => {
    if (!(target instanceof HTMLInputElement)) return
    if (target.dataset.action === 'tag-input') controller.updateTagInput(target.value)
    else if (target.dataset.action === 'summary-input') controller.updateSummaryInput(target.value)
    else if (target.dataset.action === 'install-url') controller.updateInstallUrl(target.value)
    else if (target.dataset.action === 'rename-category-input') controller.updateCategoryRenameInput(target.value)
    else if (target.dataset.action === 'filter-input') controller.updateFilter(target.value)
  }

  const onInput = (event: Event) => {
    if (composing || (event as InputEvent).isComposing) return
    readInput(event.target)
  }

  const onCompositionStart = () => {
    composing = true
  }

  const onCompositionEnd = (event: Event) => {
    if (!composing) return
    composing = false
    // Chrome sends the last `input` before this event, so the committed text is read here.
    readInput(event.target)
    if (paintDeferred) paint(controller.getState())
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null
    // Enter and Escape belong to the input method while it is composing. Safari reports the key that
    // ends a composition after compositionend, recognisable only by keyCode 229.
    if (composing || event.isComposing || event.keyCode === 229) return
    if (controller.getState().moreMenuOpen) {
      if (event.key === 'Escape') {
        event.preventDefault()
        controller.closeMoreMenu()
        return
      }
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && target?.closest('.more-host')) {
        event.preventDefault()
        const items = [...root.querySelectorAll<HTMLElement>('.more-menu .cat-menu-item:not(:disabled)')]
        const step = event.key === 'ArrowDown' ? 1 : -1
        const at = items.indexOf(target)
        items[at === -1 ? (step === 1 ? 0 : items.length - 1) : (at + step + items.length) % items.length]?.focus()
        return
      }
    }
    if (target instanceof HTMLInputElement && target.dataset.action === 'filter-input') {
      if (event.key === 'Escape' && target.value) {
        event.preventDefault()
        controller.updateFilter('')
      }
      return
    }
    if (event.key === 'Escape' && controller.getState().categoryMenu) {
      event.preventDefault()
      controller.closeCategoryMenu()
      return
    }
    if (event.key === 'Escape' && controller.getState().skillCategoryMenu) {
      event.preventDefault()
      controller.closeSkillCategoryMenu()
      return
    }
    if (target instanceof HTMLInputElement && target.dataset.action === 'rename-category-input') {
      if (event.key === 'Enter') {
        event.preventDefault()
        void controller.saveCategoryRename()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        controller.cancelCategoryRename()
      }
      return
    }
    if (target instanceof HTMLInputElement && target.dataset.action === 'install-url') {
      if (event.key === 'Enter') {
        event.preventDefault()
        void controller.scanInstall()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        controller.closeInstall()
      }
      return
    }
    if (
      !(target instanceof HTMLInputElement) ||
      (target.dataset.action !== 'tag-input' && target.dataset.action !== 'summary-input')
    )
      return
    if (event.key === 'Enter') {
      event.preventDefault()
      const skill = target.dataset.skill
      if (skill) void controller.saveTags(skill)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      controller.cancelTagEditor()
    }
  }

  const onContextMenu = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null
    const chip = target?.closest<HTMLElement>('[data-category-chip]')
    if (!chip || chip.classList.contains('cat-chip--renaming')) return
    const tag = chip.dataset.categoryChip
    if (!tag) return
    event.preventDefault()
    const win = root.ownerDocument?.defaultView
    const maxX = Math.max(8, (win?.innerWidth ?? 360) - 148)
    const maxY = Math.max(8, (win?.innerHeight ?? 600) - 88)
    const x = Math.min(Math.max(8, event.clientX), maxX)
    const y = Math.min(Math.max(8, event.clientY), maxY)
    controller.openCategoryMenu(tag, x, y)
  }

  const onDragStart = (event: DragEvent) => {
    const target = event.target as HTMLElement | null
    const chip = target?.closest<HTMLElement>('[data-category-chip]')
    if (!chip || chip.getAttribute('draggable') !== 'true') return
    const tag = chip.dataset.categoryChip
    if (!tag) return
    draggedCategory = tag
    controller.closeCategoryMenu()
    chip.classList.add('cat-chip--dragging')
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', tag)
    }
  }

  const onDragOver = (event: DragEvent) => {
    if (!draggedCategory) return
    const target = event.target as HTMLElement | null
    const chip = target?.closest<HTMLElement>('[data-category-chip]')
    const tag = chip?.dataset.categoryChip
    if (!chip || !tag || tag === draggedCategory) {
      if (dragOverEl) {
        dragOverEl.classList.remove('cat-chip--drag-over')
        dragOverEl = null
      }
      return
    }
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    if (dragOverEl !== chip) {
      dragOverEl?.classList.remove('cat-chip--drag-over')
      dragOverEl = chip
      chip.classList.add('cat-chip--drag-over')
    }
  }

  const onDrop = (event: DragEvent) => {
    if (!draggedCategory) return
    const target = event.target as HTMLElement | null
    const chip = target?.closest<HTMLElement>('[data-category-chip]')
    const toTag = chip?.dataset.categoryChip
    const fromTag = draggedCategory
    clearDragState()
    if (!toTag || toTag === fromTag) return
    event.preventDefault()
    controller.reorderCategory(fromTag, toTag)
  }

  const onDragEnd = () => {
    clearDragState()
  }

  const onDocClick = (event: Event) => {
    const { categoryMenu, skillCategoryMenu, moreMenuOpen } = controller.getState()
    if (!categoryMenu && !skillCategoryMenu && !moreMenuOpen) return
    // A click inside the panel re-renders it (innerHTML), so by the time this document
    // listener runs the target may already be detached. The dispatch-time path still
    // tells whether the click started inside the panel.
    const path = typeof event.composedPath === 'function' ? event.composedPath() : []
    if (path.includes(root)) return
    const target = event.target as Node | null
    if (!target || !root.contains(target)) {
      controller.closeCategoryMenu()
      controller.closeSkillCategoryMenu()
      controller.closeMoreMenu()
    }
  }

  // The right-click category menu is fixed-position: once the list scrolls or the panel
  // resizes it no longer sits next to its chip, so fade it out and close it.
  let menuFadeTimer: ReturnType<typeof setTimeout> | null = null
  const fadeOutCategoryMenu = (event: Event) => {
    if (!controller.getState().categoryMenu || menuFadeTimer !== null) return
    const target = event.target
    if (target instanceof Element && target.closest('.cat-context-menu')) return
    const menuEl = root.querySelector<HTMLElement>('.cat-context-menu')
    if (!menuEl) {
      controller.closeCategoryMenu()
      return
    }
    menuEl.classList.add('cat-context-menu--leaving')
    menuFadeTimer = setTimeout(() => {
      menuFadeTimer = null
      controller.closeCategoryMenu()
    }, 120)
  }
  const win = doc.defaultView

  root.addEventListener('click', onClick)
  root.addEventListener('input', onInput)
  root.addEventListener('compositionstart', onCompositionStart)
  root.addEventListener('compositionend', onCompositionEnd)
  root.addEventListener('keydown', onKeyDown)
  doc.addEventListener('focusin', forgetFocus)
  doc.addEventListener('pointerdown', forgetFocus)
  win?.addEventListener('focus', restoreFocus)
  root.addEventListener('contextmenu', onContextMenu)
  root.addEventListener('dragstart', onDragStart)
  root.addEventListener('dragover', onDragOver)
  root.addEventListener('drop', onDrop)
  root.addEventListener('dragend', onDragEnd)
  doc.addEventListener('click', onDocClick)
  doc.addEventListener('scroll', fadeOutCategoryMenu, true)
  win?.addEventListener('resize', fadeOutCategoryMenu)

  const unsub = controller.subscribe(paint)
  paint(controller.getState())

  return () => {
    unsub()
    root.removeEventListener('click', onClick)
    root.removeEventListener('input', onInput)
    root.removeEventListener('compositionstart', onCompositionStart)
    root.removeEventListener('compositionend', onCompositionEnd)
    root.removeEventListener('keydown', onKeyDown)
    doc.removeEventListener('focusin', forgetFocus)
    doc.removeEventListener('pointerdown', forgetFocus)
    win?.removeEventListener('focus', restoreFocus)
    root.removeEventListener('contextmenu', onContextMenu)
    root.removeEventListener('dragstart', onDragStart)
    root.removeEventListener('dragover', onDragOver)
    root.removeEventListener('drop', onDrop)
    root.removeEventListener('dragend', onDragEnd)
    doc.removeEventListener('click', onDocClick)
    doc.removeEventListener('scroll', fadeOutCategoryMenu, true)
    win?.removeEventListener('resize', fadeOutCategoryMenu)
    if (menuFadeTimer !== null) clearTimeout(menuFadeTimer)
  }
}
