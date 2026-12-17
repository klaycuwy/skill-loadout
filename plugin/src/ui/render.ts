import { AGENT_IDS, type AgentDef, type AgentId, type DoctorResult, type SkillError, type SkillItem } from '../protocol'
import type { PanelController } from './controller'
import {
  iconAlertTriangle,
  iconBrand,
  iconChevronRight,
  iconCircleCheck,
  iconCircleDashed,
  iconMinus,
  iconCheck,
  iconClose,
  iconDownload,
  iconGlobe,
  iconLayers,
  iconPackage,
  iconPencil,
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
  FOOTER_HINT,
  formatInstallButton,
  formatInstallOverwrite,
  formatInstallProblem,
  formatInstallSourceLine,
  INSTALL_TOOLTIP,
  INSTALL_URL_PLACEHOLDER,
  truncateDescription,
  formatAgentTooltip,
  formatAllAgentsTooltip,
  formatDoctorIssue,
  formatGlobalEnableConfirm,
  formatGlobalToggleTooltip,
  formatRemoveConfirm,
  formatShortDescription,
  formatSkillError,
  formatTargetLine,
  formatTrashButtonTooltip,
  formatTrashedAt,
  formatUpdateTooltip,
  GLOBAL_DISABLE_CONFIRM,
  GLOBAL_INSTALLED_TEXT,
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
  canInstallCandidate,
  getCategorySkillCount,
  getInstallOverwrites,
  getOrderedTagCounts,
  getResolvedAgents,
  getSkillActiveAgents,
  getSkillSections,
  getTrashBadgeCount,
  isCategoryGlobal,
  isPanelBusy,
  isSectionCollapsed,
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

function renderErrorCallout(error: SkillError): string {
  const formatted = formatSkillError(error)
  const details =
    formatted.showDetails && formatted.detailsText
      ? `<details class="details-box"><summary>详细信息</summary><pre class="details-pre">${escapeHtml(formatted.detailsText)}</pre></details>`
      : ''
  return `<section class="callout callout--danger" role="alert">
    <div class="callout-title">${escapeHtml(formatted.title)}</div>
    <p class="callout-body">${escapeHtml(formatted.message)}</p>
    ${details}
  </section>`
}

function renderDoctorBanner(
  doctor: DoctorResult,
  targets: NonNullable<PanelState['list']>['targets'],
  isBusy: boolean
): string {
  const dismissBtn = `<button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-doctor" title="关闭体检结果" aria-label="关闭体检结果">${iconClose(13)}</button>`
  if (doctor.healthy && doctor.issues.length === 0) {
    const body =
      doctor.fixed.length > 0
        ? `已自动修复 ${doctor.fixed.length} 项问题，当前 Workspace 状态正常。`
        : '当前 Workspace 的 Skill 链接状态正常，没有发现问题。'
    return `<section class="callout callout--success" role="status">
      <div class="callout-header">
        <div class="callout-title">体检通过</div>
        ${dismissBtn}
      </div>
      <p class="callout-body">${escapeHtml(body)}</p>
    </section>`
  }

  const hasFixable = doctor.issues.some((i) => i.fixable)
  const fixedNote =
    doctor.fixed.length > 0
      ? `<p class="callout-body" style="color:var(--ss-success)">本次已修复 ${doctor.fixed.length} 项问题，以下问题仍需留意：</p>`
      : ''
  const items = doctor.issues
    .map((issue) => `<li>${escapeHtml(formatDoctorIssue(issue, targets))}</li>`)
    .join('')
  const fixBtn = hasFixable
    ? `<button type="button" class="icon-btn icon-btn--sm icon-btn--accent" data-action="doctor-fix" title="自动修复可修复的问题" aria-label="修复"${isBusy ? ' disabled' : ''}>${iconWrench(13)}</button>`
    : ''

  return `<section class="callout callout--warning" role="status">
    <div class="callout-header">
      <div class="callout-title">体检发现 ${doctor.issues.length} 个问题</div>
      <div class="header-actions">${fixBtn}${dismissBtn}</div>
    </div>
    ${fixedNote}
    <ul class="doctor-issues">${items}</ul>
  </section>`
}

function renderInstallBox(state: PanelState): string {
  const install = state.install
  if (!install) return ''
  const scanning = state.pendingAction?.kind === 'installScan'
  const installing = state.pendingAction?.kind === 'install'
  const busy = isPanelBusy(state)

  const inputRow = `<div class="install-row">
    <input type="text" class="install-input" data-action="install-url" placeholder="${escapeHtml(INSTALL_URL_PLACEHOLDER)}" value="${escapeHtml(install.url)}" spellcheck="false" autocomplete="off"${busy ? ' disabled' : ''} />
    <button type="button" class="icon-btn icon-btn--sm icon-btn--accent" data-action="install-scan" title="检测" aria-label="检测"${busy ? ' disabled' : ''}>${scanning ? iconSpinner(13) : iconSearch(13)}</button>
    <button type="button" class="icon-btn icon-btn--sm" data-action="close-install" title="关闭" aria-label="关闭"${scanning || installing ? ' disabled' : ''}>${iconClose(13)}</button>
  </div>`

  const errorHtml = install.error ? renderErrorCallout(install.error) : ''

  let resultHtml = ''
  const scan = install.scan
  if (scan) {
    const sourceLine = `<div class="install-source" title="${escapeHtml(scan.source.url)}">${escapeHtml(formatInstallSourceLine(scan))}</div>`
    if (scan.candidates.length === 0) {
      resultHtml = `${sourceLine}<p class="install-empty">这个位置没有找到 SKILL.md。</p>`
    } else {
      const items = scan.candidates
        .map((c) => {
          const ok = canInstallCandidate(c)
          const checked = install.selected.includes(c.name)
          const badge = !ok
            ? `<span class="install-badge install-badge--danger">${escapeHtml(formatInstallProblem(c.problem?.code ?? ''))}</span>`
            : c.exists
              ? '<span class="install-badge install-badge--warning">已存在</span>'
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
        overwrites.length > 0 ? `<p class="install-warning">${escapeHtml(formatInstallOverwrite(overwrites))}</p>` : ''
      const count = install.selected.length
      const btnTone = overwrites.length > 0 ? 'dialog-btn--warning' : 'dialog-btn--primary'
      const truncatedHtml = scan.truncated ? '<p class="install-empty">只列出了前 200 个。</p>' : ''
      resultHtml = `${sourceLine}
        <ul class="install-list">${items}</ul>
        ${truncatedHtml}
        ${overwriteHtml}
        <div class="callout-actions">
          <button type="button" class="dialog-btn ${btnTone}" data-action="install-confirm"${busy || count === 0 ? ' disabled' : ''}>${installing ? iconSpinner(12) : ''}${escapeHtml(formatInstallButton(count, overwrites.length > 0))}</button>
        </div>`
    }
  }

  return `<section class="install-box" aria-label="${escapeHtml(INSTALL_TOOLTIP)}">
    ${inputRow}
    ${errorHtml}
    ${resultHtml}
  </section>`
}

function renderInstallNotice(state: PanelState): string {
  if (!state.installNotice) return ''
  return `<section class="callout callout--success" role="status">
    <div class="callout-header">
      <p class="callout-body">${escapeHtml(state.installNotice)}</p>
      <button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-install-notice" title="关闭" aria-label="关闭">${iconClose(13)}</button>
    </div>
  </section>`
}

function renderTrashNotice(state: PanelState): string {
  if (!state.trashNotice) return ''
  return `<section class="callout callout--success" role="status">
    <div class="callout-header">
      <p class="callout-body">${escapeHtml(state.trashNotice)}</p>
      <button type="button" class="icon-btn icon-btn--sm" data-action="dismiss-trash-notice" title="关闭" aria-label="关闭">${iconClose(13)}</button>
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
      ? `<button type="button" class="trash-empty-btn" data-action="trash-empty" title="清空回收站"${busy ? ' disabled' : ''}>清空</button>`
      : ''

  const headerHtml = `<div class="trash-header">
    <div class="trash-title-group">
      ${iconTrash(13)}
      <span class="trash-title">${TRASH_TOOLTIP}</span>
      ${items !== null ? `<span class="trash-count">${count}</span>` : ''}
    </div>
    <div class="header-actions">
      ${emptyBtn}
      <button type="button" class="icon-btn icon-btn--sm" data-action="close-trash" title="关闭" aria-label="关闭"${busy ? ' disabled' : ''}>${iconClose(13)}</button>
    </div>
  </div>`

  const errorHtml = trash.error ? renderErrorCallout(trash.error) : ''

  let confirmHtml = ''
  if (trash.confirm?.kind === 'empty') {
    const emptying = state.pendingAction?.kind === 'trashEmpty'
    confirmHtml = `<section class="callout callout--danger trash-confirm" data-role="trash-empty-confirm">
      <p class="callout-body">确定永久清空回收站中的全部 ${count} 个 Skill？此操作不可撤销。</p>
      <div class="callout-actions">
        <button type="button" class="dialog-btn dialog-btn--danger" data-action="trash-empty-confirm"${busy ? ' disabled' : ''}>${emptying ? iconSpinner(12) : ''}确认清空</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="trash-cancel-confirm"${busy ? ' disabled' : ''}>取消</button>
      </div>
    </section>`
  }

  let bodyHtml = ''
  if (loading && items === null) {
    bodyHtml = `<div class="trash-loading">${iconSpinner(13)}<span>正在读取回收站…</span></div>`
  } else if (items !== null && items.length === 0) {
    bodyHtml = `<p class="trash-empty-hint">回收站为空。删除或覆盖替换的 Skill 会先暂存在这里，随时可以还原。</p>`
  } else if (items !== null) {
    const rows = items
      .map((item) => {
        const restoringThis = state.pendingAction?.kind === 'trashRestore' && state.pendingAction.id === item.id
        const deletingThis = state.pendingAction?.kind === 'trashDelete' && state.pendingAction.id === item.id
        const badges: string[] = []
        if (item.reason === 'replace') {
          badges.push('<span class="install-badge">覆盖备份</span>')
        }
        if (item.existsInLibrary) {
          badges.push('<span class="install-badge install-badge--warning">库中已有同名</span>')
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
          metaParts.push(`${item.fileCount} 个文件`)
        }
        const descHtml = item.description
          ? `<div class="trash-desc" title="${escapeHtml(item.description)}">${escapeHtml(truncateDescription(item.description, 72))}</div>`
          : ''

        let rowConfirmHtml = ''
        if (trash.confirm?.kind === 'restoreReplace' && trash.confirm.id === item.id) {
          rowConfirmHtml = `<div class="trash-inline-confirm callout callout--warning" data-role="trash-restore-confirm">
            <p class="callout-body">库中已存在同名「${escapeHtml(item.name)}」，是否覆盖还原？（当前库中版本会移入回收站）</p>
            <div class="callout-actions">
              <button type="button" class="dialog-btn dialog-btn--warning" data-action="trash-restore-confirm" data-id="${escapeHtml(item.id)}"${busy ? ' disabled' : ''}>${restoringThis ? iconSpinner(12) : ''}覆盖还原</button>
              <button type="button" class="dialog-btn dialog-btn--ghost" data-action="trash-cancel-confirm"${busy ? ' disabled' : ''}>取消</button>
            </div>
          </div>`
        } else if (trash.confirm?.kind === 'delete' && trash.confirm.id === item.id) {
          rowConfirmHtml = `<div class="trash-inline-confirm callout callout--danger" data-role="trash-delete-confirm">
            <p class="callout-body">永久删除「${escapeHtml(item.name)}」？此操作不可撤销。</p>
            <div class="callout-actions">
              <button type="button" class="dialog-btn dialog-btn--danger" data-action="trash-delete-confirm" data-id="${escapeHtml(item.id)}"${busy ? ' disabled' : ''}>${deletingThis ? iconSpinner(12) : ''}永久删除</button>
              <button type="button" class="dialog-btn dialog-btn--ghost" data-action="trash-cancel-confirm"${busy ? ' disabled' : ''}>取消</button>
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
            </div>
            <div class="trash-item-actions">
              <button type="button" class="icon-btn icon-btn--sm" data-action="trash-restore" data-id="${escapeHtml(item.id)}" title="${item.existsInLibrary ? '覆盖还原' : '还原到 Skill 库'}" aria-label="还原"${busy ? ' disabled' : ''}>${restoringThis ? iconSpinner(13) : iconRotateCcw(13)}</button>
              <button type="button" class="icon-btn icon-btn--sm icon-btn--danger" data-action="trash-delete" data-id="${escapeHtml(item.id)}" title="永久删除" aria-label="永久删除"${busy ? ' disabled' : ''}>${deletingThis ? iconSpinner(13) : iconTrash(13)}</button>
            </div>
          </div>
          ${rowConfirmHtml}
        </li>`
      })
      .join('')
    bodyHtml = `<ul class="trash-list">${rows}</ul>`
  }

  return `<section class="trash-box" aria-label="${TRASH_TOOLTIP}">
    ${headerHtml}
    ${errorHtml}
    ${confirmHtml}
    ${bodyHtml}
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
    <span class="category-heading">分类</span>
    <button type="button" class="cat-all-btn${allActive ? ' cat-all-btn--active' : ''}" data-action="select-tag" data-tag="" aria-pressed="${allActive ? 'true' : 'false'}">${allActive ? `<span class="cat-check">${iconCheck(11)}</span>` : ''}<span>全部</span><span class="cat-all-count">${totalCount}</span></button>
  </div>`

  const tagChips = tagCounts
    .map(({ tag, count }) => {
      const colorClass = `cat-c${categoryColorIndex(tag)}`
      if (renaming && renaming.tag === tag) {
        return `<div class="cat-chip cat-chip--renaming ${colorClass}" data-category-chip="${escapeHtml(tag)}" draggable="false">
          <span class="cat-dot" aria-hidden="true"></span>
          <input type="text" class="cat-rename-input" data-action="rename-category-input" value="${escapeHtml(renaming.input)}" maxlength="32" aria-label="重命名分类"${isBusy ? ' disabled' : ''} />
          <button type="button" class="icon-btn icon-btn--xs" data-action="save-rename-category" title="保存" aria-label="保存"${isBusy ? ' disabled' : ''}>${isSavingRename ? iconSpinner(11) : iconCheck(11)}</button>
          <button type="button" class="icon-btn icon-btn--xs" data-action="cancel-rename-category" title="取消" aria-label="取消"${isBusy ? ' disabled' : ''}>${iconClose(11)}</button>
        </div>`
      }
      const active = state.selectedTag === tag
      const isGlobal = globalSet.has(tag)
      const globeTip = formatGlobalToggleTooltip(tag, isGlobal)
      return `<div class="cat-chip cat-chip--has-globe ${colorClass}${active ? ' cat-chip--active' : ''}${isGlobal ? ' cat-chip--global' : ''}" data-category-chip="${escapeHtml(tag)}" draggable="${isBusy ? 'false' : 'true'}">
        <button type="button" class="cat-chip-label" data-action="select-tag" data-tag="${escapeHtml(tag)}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(tag)}（右键重命名，拖动排序）">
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
      ? formatGlobalEnableConfirm(category, count)
      : GLOBAL_DISABLE_CONFIRM
    const confirmLabel = targetGlobal ? '确认设为全局' : '确认取消全局'
    const btnTone = targetGlobal ? 'dialog-btn--primary' : 'dialog-btn--warning'
    confirmHtml = `<section class="callout callout--warning" data-role="global-confirm">
      <p class="callout-body">${escapeHtml(msg)}</p>
      <div class="callout-actions">
        <button type="button" class="dialog-btn ${btnTone}" data-action="confirm-global" data-tag="${escapeHtml(category)}" data-target-global="${targetGlobal ? '1' : '0'}"${isBusy ? ' disabled' : ''}>${confirmLabel}</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-global"${isBusy ? ' disabled' : ''}>取消</button>
      </div>
    </section>`
  }

  return `<section class="category-section" aria-label="分类筛选">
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
    <button type="button" class="cat-menu-item" role="menuitem" data-action="start-rename-category" data-tag="${escapeHtml(menu.tag)}">${iconPencil(12)}<span>重命名</span></button>
    <button type="button" class="cat-menu-item" role="menuitem" data-action="menu-toggle-global" data-tag="${escapeHtml(menu.tag)}">${iconGlobe(12, isGlobal)}<span>${isGlobal ? '取消全局' : '设为全局'}</span></button>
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
      const title = isCurrent ? '当前分类' : alsoIn ? `已在「${tag}」，选它会移出当前分类` : `移动到「${tag}」`
      const mark = isCurrent ? iconCheck(11) : '<span class="tag-dot" aria-hidden="true"></span>'
      return `<button type="button" class="${cls}" role="menuitemradio" aria-checked="${isCurrent ? 'true' : 'false'}" data-action="move-skill-category" data-skill="${escapeHtml(skill.name)}" data-from="${escapeHtml(picker.tag)}" data-tag="${escapeHtml(tag)}" title="${escapeHtml(title)}"${isCurrent || isBusy ? ' disabled' : ''}>${mark}<span class="pick-chip-label">${escapeHtml(tag)}</span></button>`
    })
    .join('')
  const newChip = `<button type="button" class="pick-chip pick-chip--new" data-action="edit-tags" data-skill="${escapeHtml(skill.name)}" title="输入一个新分类"${isBusy ? ' disabled' : ''}>${iconPlus(11)}<span class="pick-chip-label">新分类</span></button>`
  return `<div class="skill-cat-picker" role="menu" aria-label="移动到分类" data-role="skill-cat-picker">
    <div class="skill-cat-picker-title">${picker.tag ? '移动到' : '选择分类'}</div>
    <div class="skill-cat-picker-chips">${chips}${newChip}</div>
  </div>`
}

function renderCardActions(skillName: string, disabled: boolean): string {
  return `<div class="card-actions">
    <button type="button" class="icon-btn icon-btn--sm" data-action="edit-tags" data-skill="${escapeHtml(skillName)}" title="改分类" aria-label="改分类"${disabled ? ' disabled' : ''}>${iconPencil(13)}</button>
    <button type="button" class="icon-btn icon-btn--sm icon-btn--danger" data-action="start-delete" data-skill="${escapeHtml(skillName)}" title="删除" aria-label="删除"${disabled ? ' disabled' : ''}>${iconTrash(13)}</button>
  </div>`
}

function renderAgentButton(
  skillName: string,
  agent: AgentDef,
  on: boolean,
  disabled: boolean,
  isPendingThisLogo: boolean,
  logoUrl: string
): string {
  const tip = formatAgentTooltip(agent.label, on)
  const fullBleed = agent.id === 'claude'
  const logoClass =
    agent.id === 'codex' || agent.id === 'antigravity'
      ? 'agent-logo agent-logo--padded'
      : agent.id === 'codebuddy'
        ? 'agent-logo agent-logo--codebuddy'
        : 'agent-logo'
  const tileClass = fullBleed ? 'agent-tile agent-tile--full' : 'agent-tile'
  const overlay = isPendingThisLogo
    ? `<span class="agent-spinner-overlay" aria-label="正在同步">${iconSpinner(12)}</span>`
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
  const activeAgents = getSkillActiveAgents(skill)
  const allAgentsOn = !isGlobal && AGENT_IDS.every((id) => activeAgents.includes(id))
  const status = isGlobal
    ? summarizeGlobalLinks(skill.globalLinks)
    : summarizeSkillStatus(activeAgents, skill.links, targets)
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
    const agentButtons = agents
      .map((agent) =>
        renderAgentButton(
          skill.name,
          agent,
          activeAgents.includes(agent.id),
          isBusy,
          pendingAgent === agent.id,
          assets[agent.id]
        )
      )
      .join('')
    const allTip = formatAllAgentsTooltip(allAgentsOn)
    const allPending = pendingAgent === 'all'
    const someAgentsOn = !allAgentsOn && activeAgents.length > 0
    const allBtn = `<button type="button" class="all-agents-btn${allAgentsOn ? ' all-agents-btn--on' : ''}${someAgentsOn ? ' all-agents-btn--some' : ''}${allPending ? ' agent-btn--pending' : ''}" data-action="toggle-all-agents" data-skill="${escapeHtml(skill.name)}" title="${escapeHtml(allTip)}" aria-label="${escapeHtml(allTip)}" aria-pressed="${allAgentsOn ? 'true' : someAgentsOn ? 'mixed' : 'false'}"${isBusy ? ' disabled' : ''}>${allPending ? iconSpinner(12) : someAgentsOn ? iconMinus(13) : iconLayers(13)}</button>`
    row1Right = `<div class="agent-controls">${agentButtons}<span class="agent-divider" aria-hidden="true"></span>${allBtn}</div>`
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
      `<button type="button" class="tag-badge tag-badge--colored tag-badge--pick${pickerTag === tag ? ' tag-badge--open' : ''} cat-c${categoryColorIndex(tag)}" data-action="open-skill-category" data-skill="${escapeHtml(skill.name)}" data-tag="${escapeHtml(tag)}" title="移动到其他分类" aria-haspopup="menu" aria-expanded="${pickerTag === tag ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}><span class="tag-dot" aria-hidden="true"></span><span class="tag-badge-text">${escapeHtml(tag)}</span><span class="tag-badge-caret" aria-hidden="true">${iconChevronRight(10)}</span></button>`
    )
  }
  if ((skill.tags ?? []).length === 0) {
    tagParts.push(
      `<button type="button" class="tag-badge tag-badge--pick tag-badge--uncategorized${pickerTag === '' ? ' tag-badge--open' : ''}" data-action="open-skill-category" data-skill="${escapeHtml(skill.name)}" data-tag="" title="选择分类" aria-haspopup="menu" aria-expanded="${pickerTag === '' ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}><span class="tag-dot" aria-hidden="true"></span><span class="tag-badge-text">未分类</span><span class="tag-badge-caret" aria-hidden="true">${iconChevronRight(10)}</span></button>`
    )
  }

  const row3Html =
    tagParts.length > 0
      ? `<div class="skill-row-3"><div class="skill-meta">${tagParts.join('')}</div></div>`
      : ''

  const statusHtml = status
    ? `<div class="skill-status"><span class="status-line status-line--${status.tone}">${status.tone === 'warning' || status.tone === 'danger' ? iconAlertTriangle(12) : ''}<span>${escapeHtml(status.text)}</span></span></div>`
    : ''

  let tagEditorHtml = ''
  if (isEditing && state.editingTags) {
    const errHtml = state.editingTags.error
      ? `<div class="tag-error">${escapeHtml(state.editingTags.error)}</div>`
      : ''
    tagEditorHtml = `<div class="tag-editor" data-role="tag-editor" data-skill="${escapeHtml(skill.name)}">
      <input type="text" class="tag-input" data-action="tag-input" data-skill="${escapeHtml(skill.name)}" value="${escapeHtml(state.editingTags.input)}" placeholder="分类名，例如：网页与界面（多个用逗号分隔）" aria-label="修改 ${escapeHtml(title)} 的分类"${isBusy ? ' disabled' : ''} />
      <input type="text" class="tag-input" data-action="summary-input" data-skill="${escapeHtml(skill.name)}" value="${escapeHtml(state.editingTags.summary)}" placeholder="一句话简短介绍（留空自动提炼）" maxlength="80" aria-label="修改 ${escapeHtml(title)} 的简短介绍"${isBusy ? ' disabled' : ''} />
      ${errHtml}
      <div class="callout-actions">
        <button type="button" class="dialog-btn dialog-btn--primary" data-action="save-tags" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>保存</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-tags"${isBusy ? ' disabled' : ''}>取消</button>
      </div>
    </div>`
  }

  let deleteConfirmHtml = ''
  if (isConfirmingDelete && state.pendingDelete) {
    const confirmText = formatRemoveConfirm(skill.name, state.pendingDelete.preview)
    deleteConfirmHtml = `<section class="callout callout--warning" data-role="delete-confirm">
      <div class="callout-title">确认删除</div>
      <p class="callout-body">${escapeHtml(confirmText)}</p>
      <div class="callout-actions">
        <button type="button" class="dialog-btn dialog-btn--danger" data-action="confirm-delete" data-skill="${escapeHtml(skill.name)}"${isBusy ? ' disabled' : ''}>确认删除</button>
        <button type="button" class="dialog-btn dialog-btn--ghost" data-action="cancel-delete"${isBusy ? ' disabled' : ''}>取消</button>
      </div>
    </section>`
  }

  const noticeHtml = notice ? `<div class="skill-notice">${escapeHtml(notice)}</div>` : ''
  const coupledHtml = showCoupledHint
    ? `<div class="coupled-hint">${COUPLED_CODEX_ANTIGRAVITY_HINT}</div>`
    : ''

  const cardClasses = [
    'skill-card',
    isGlobal ? 'skill-card--global' : '',
    isDescExpanded ? 'skill-card--expanded' : '',
    isEditing || isConfirmingDelete || pickerTag !== null ? 'skill-card--open' : ''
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
      ${statusHtml}
      ${renderSkillCategoryPicker(skill, state, isBusy)}
      ${tagEditorHtml}
      ${deleteConfirmHtml}
      ${noticeHtml}
    </article>
    ${coupledHtml}
  </div>`
}

function renderMissingSection(state: PanelState, isBusy: boolean): string {
  const list = state.list
  if (!list || list.missingFromLibrary.length === 0) return ''
  const cards = list.missingFromLibrary
    .map((entry) => {
      const summary = summarizeMissingEntry(entry.links, list.targets)
      const pendingThis =
        state.pendingAction?.kind === 'disableMissing' && state.pendingAction.skill === entry.name
      return `<div class="missing-card" data-missing="${escapeHtml(entry.name)}">
        <div class="missing-info">
          <span class="missing-name">${escapeHtml(entry.name)}</span>
          <span class="status-line status-line--warning">${escapeHtml(summary)}</span>
        </div>
        <button type="button" class="icon-btn icon-btn--danger" data-action="disable-missing" data-skill="${escapeHtml(entry.name)}" title="停用并清理残留链接" aria-label="停用"${isBusy ? ' disabled' : ''}>${pendingThis ? iconSpinner(13) : iconUnlink(14)}</button>
      </div>`
    })
    .join('')

  return `<section class="missing-section" aria-label="仓库里已不存在">
    <h2 class="section-heading">仓库里已不存在</h2>
    <p class="section-sub">以下 Skill 已不在服务器仓库中，可点击停用以清理残留链接与记录。</p>
    ${cards}
  </section>`
}

function renderFooter(state: PanelState): string {
  // Installed from Orca's plugin catalog: Orca updates it, so show only the version.
  if (state.pluginInfo?.selfUpdate === false) {
    const version = state.pluginInfo.version ? `v${state.pluginInfo.version}` : ''
    const versionHtml = version
      ? `<code class="version-hash" title="由 Orca 插件市场自动更新">${escapeHtml(version)}</code>`
      : ''
    return `<footer class="panel-footer">
    <div class="update-row">
      <div class="update-left">${versionHtml}</div>
    </div>
    <p class="footer-hint">${FOOTER_HINT}</p>
    <p class="footer-hint footer-hint--small">${CODEBUDDY_CURRENT_SESSION_HINT}</p>
  </footer>`
  }

  const updateBusy = state.updateBusy || state.updateChecking
  const checkResult = state.updateCheck?.result ?? null

  const leftParts: string[] = []
  if (checkResult) {
    leftParts.push(`<code class="version-hash" title="当前版本 ${escapeHtml(checkResult.head)}">${escapeHtml(checkResult.head)}</code>`)
    if (checkResult.behind > 0) {
      const tip = formatUpdateTooltip()
      leftParts.push(
        `<button type="button" class="update-btn" data-action="run-update" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"${updateBusy ? ' disabled' : ''}>${state.updateBusy ? iconSpinner(12) : iconDownload(12)}</button>`
      )
    } else {
      leftParts.push(
        `<span class="up-to-date-icon" title="已是最新" aria-label="已是最新">${iconCheck(12)}</span>`
      )
    }
  }

  let updateStatusHtml = ''
  if (state.updateState.kind === 'reloading') {
    updateStatusHtml = `<section class="callout callout--accent" role="status">
      <div class="callout-title">插件正在重新加载</div>
      <p class="callout-body">插件正在重新加载，请稍候再打开面板查看</p>
    </section>`
  } else if (state.updateState.kind === 'updated') {
    const commits = state.updateState.commits
      .map((c) => `<li><code>${escapeHtml(c.hash)}</code> ${escapeHtml(c.subject)}</li>`)
      .join('')
    updateStatusHtml = `<section class="callout callout--success" role="status">
      <div class="callout-title">已更新：${escapeHtml(state.updateState.from)} → ${escapeHtml(state.updateState.to)}</div>
      ${commits ? `<ul class="commit-list">${commits}</ul>` : ''}
      <p class="callout-body" style="color:var(--orca-muted-foreground)">插件会自动重新加载；如果几秒后界面没有变化，请关闭再打开这个面板。</p>
    </section>`
  } else if (state.updateState.kind === 'error') {
    updateStatusHtml = renderErrorCallout(state.updateState.error)
  }

  return `<footer class="panel-footer">
    <div class="update-row">
      <div class="update-left">${leftParts.join('')}</div>
      <div class="update-right">
        <button type="button" class="icon-btn icon-btn--sm" data-action="check-update" title="${state.updateChecking ? '正在检查更新' : '检查更新'}" aria-label="${state.updateChecking ? '正在检查更新' : '检查更新'}"${updateBusy ? ' disabled' : ''}>${state.updateChecking ? iconSpinner(13) : iconRefresh(13)}</button>
      </div>
    </div>
    ${updateStatusHtml}
    <p class="footer-hint">${FOOTER_HINT}</p>
    <p class="footer-hint footer-hint--small">${CODEBUDDY_CURRENT_SESSION_HINT}</p>
  </footer>`
}

export function renderPanelHtml(state: PanelState, assets: AgentAssets): string {
  const isBusy = isPanelBusy(state)
  const agents = getResolvedAgents(state.list)
  const sections = getSkillSections(state)

  const headerSpinner = isBusy || state.revalidating
    ? `<span class="header-spinner" aria-label="正在同步">${iconSpinner(14)}</span>`
    : ''

  const targetRow = state.target
    ? `<div class="target-row">
        <span class="target-label">Workspace：</span><span class="target-name" title="${escapeHtml(state.target.name || '未命名 Workspace')}">${escapeHtml(state.target.name || '未命名 Workspace')}</span>
        <span class="location-chip location-chip--${state.target.location === 'local' ? 'local' : 'remote'}" title="${escapeHtml(formatTargetLine(state.target))}"><span class="status-dot" aria-hidden="true"></span><span class="location-text">${escapeHtml(formatTargetLine(state.target))}</span></span>
      </div>`
    : ''

  const errorHtml = state.error ? renderErrorCallout(state.error) : ''
  const doctorHtml = state.doctor
    ? renderDoctorBanner(state.doctor, state.list?.targets ?? [], isBusy)
    : ''

  let bodyHtml = ''
  if (state.list) {
    if (state.list.skills.length === 0 && state.list.missingFromLibrary.length === 0) {
      const emptyDesc =
        state.target?.location === 'local'
          ? '点右上角的 ＋ 从 GitHub 安装；也可以把 Skill 放到本机的 ~/.orca-skill-library/skills/ 目录（或运行同步脚本从服务器拉取），再点刷新。'
          : '点右上角的 ＋ 从 GitHub 安装；也可以把 Skill 放到服务器的 ~/.orca-skill-library/skills/ 目录中，再点刷新。'
      bodyHtml = `<section class="empty-state">
        <span class="empty-state-icon">${iconPackage(22)}</span>
        <div class="empty-state-title">Skill 仓库为空</div>
        <p class="empty-state-desc">${emptyDesc}</p>
        <button type="button" class="dialog-btn dialog-btn--primary empty-state-btn" data-action="open-install"${isBusy ? ' disabled' : ''}>${iconPlus(12)}从 GitHub 安装</button>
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
      bodyHtml = `${renderCategorySection(state, isBusy)}
        ${renderGroup('global', SECTION_GLOBAL, iconGlobe(12), GLOBAL_INSTALLED_TEXT)}
        ${renderGroup('enabled', SECTION_ENABLED, iconCircleCheck(12), ENABLED_SECTION_TIP)}
        ${renderGroup('disabled', SECTION_DISABLED, iconCircleDashed(12), DISABLED_SECTION_TIP)}
        ${renderMissingSection(state, isBusy)}`
    }
  }

  const trashCount = getTrashBadgeCount(state)
  const trashTip = formatTrashButtonTooltip(trashCount)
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
          <button type="button" class="icon-btn${state.install ? ' icon-btn--active' : ''}" data-action="open-install" title="${INSTALL_TOOLTIP}" aria-label="${INSTALL_TOOLTIP}"${isBusy ? ' disabled' : ''}>${iconPlus(15)}</button>
          <button type="button" class="icon-btn icon-btn--badge-host${state.trash ? ' icon-btn--active' : ''}" data-action="toggle-trash" title="${escapeHtml(trashTip)}" aria-label="${escapeHtml(trashTip)}" aria-expanded="${state.trash ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}>${iconTrash(14)}${trashBadge}</button>
          <button type="button" class="icon-btn" data-action="refresh" title="刷新" aria-label="刷新"${isBusy ? ' disabled' : ''}>${iconRefresh(15)}</button>
          <button type="button" class="icon-btn" data-action="doctor" title="体检" aria-label="体检"${isBusy ? ' disabled' : ''}>${iconStethoscope(15)}</button>
        </div>
      </div>
      ${targetRow}
    </header>
    ${renderInstallBox(state)}
    ${renderInstallNotice(state)}
    ${renderTrashBox(state)}
    ${renderTrashNotice(state)}
    ${errorHtml}
    ${doctorHtml}
    ${bodyHtml}
    ${renderFooter(state)}
    ${renderCategoryContextMenu(state)}
  </main>`
}

export function injectPanelStyles(doc: Document = document): void {
  if (doc.getElementById('skill-sync-styles')) return
  const style = doc.createElement('style')
  style.id = 'skill-sync-styles'
  style.textContent = PANEL_STYLES
  doc.head.appendChild(style)
}

export function mountPanelView(
  root: HTMLElement,
  controller: PanelController,
  assets: AgentAssets
): () => void {
  injectPanelStyles(root.ownerDocument ?? document)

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

  const paint = (state: PanelState, meta?: { inputOnly?: boolean }) => {
    if (meta?.inputOnly) return
    // A repaint replaces the link field; keep typing in it if it had focus.
    const active = root.ownerDocument?.activeElement
    const caret =
      active instanceof HTMLInputElement && active.dataset.action === 'install-url'
        ? active.selectionStart
        : null
    root.innerHTML = renderPanelHtml(state, assets)
    if (caret !== null) {
      const input = root.querySelector<HTMLInputElement>('input[data-action="install-url"]')
      if (input && !input.disabled) {
        input.focus()
        input.setSelectionRange(caret, caret)
      }
    }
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
        if (skill) void controller.confirmDelete(skill)
        break
      }
      case 'cancel-delete':
        controller.cancelDelete()
        break
      case 'disable-missing': {
        const skill = btn.dataset.skill
        if (skill) void controller.disableMissing(skill)
        break
      }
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
      case 'dismiss-install-notice':
        controller.dismissInstallNotice()
        break
      case 'toggle-trash':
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

  const onInput = (event: Event) => {
    const target = event.target as HTMLElement | null
    if (target instanceof HTMLInputElement && target.dataset.action === 'tag-input') {
      controller.updateTagInput(target.value)
    } else if (target instanceof HTMLInputElement && target.dataset.action === 'summary-input') {
      controller.updateSummaryInput(target.value)
    } else if (target instanceof HTMLInputElement && target.dataset.action === 'install-url') {
      controller.updateInstallUrl(target.value)
    } else if (
      target instanceof HTMLInputElement &&
      target.dataset.action === 'rename-category-input'
    ) {
      controller.updateCategoryRenameInput(target.value)
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null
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

  const doc = root.ownerDocument ?? document
  const onDocClick = (event: Event) => {
    if (!controller.getState().categoryMenu && !controller.getState().skillCategoryMenu) return
    // A click inside the panel re-renders it (innerHTML), so by the time this document
    // listener runs the target may already be detached. The dispatch-time path still
    // tells whether the click started inside the panel.
    const path = typeof event.composedPath === 'function' ? event.composedPath() : []
    if (path.includes(root)) return
    const target = event.target as Node | null
    if (!target || !root.contains(target)) {
      controller.closeCategoryMenu()
      controller.closeSkillCategoryMenu()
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
  root.addEventListener('keydown', onKeyDown)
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
    root.removeEventListener('keydown', onKeyDown)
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
