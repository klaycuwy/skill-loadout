import { AGENT_IDS, type AgentDef, type AgentId, type DoctorResult, type SkillError, type SkillItem } from '../protocol'
import type { PanelController } from './controller'
import {
  iconAlertTriangle,
  iconCheck,
  iconClose,
  iconDownload,
  iconGlobe,
  iconLayers,
  iconPackage,
  iconPencil,
  iconRefresh,
  iconSpinner,
  iconStethoscope,
  iconTrash,
  iconUnlink,
  iconWrench
} from './icons'
import {
  COUPLED_CODEX_ANTIGRAVITY_HINT,
  formatAgentTooltip,
  formatAllAgentsTooltip,
  formatDoctorIssue,
  formatGlobalEnableConfirm,
  formatGlobalToggleTooltip,
  formatRemoveConfirm,
  formatSkillError,
  formatTargetLine,
  formatUpdateTooltip,
  GLOBAL_DISABLE_CONFIRM,
  GLOBAL_INSTALLED_TEXT,
  summarizeGlobalLinks,
  summarizeMissingEntry,
  summarizeSkillStatus,
  tagTone
} from './messages'
import {
  getCategorySkillCount,
  getResolvedAgents,
  getSkillActiveAgents,
  getTagCounts,
  getVisibleSkills,
  isPanelBusy,
  type PanelState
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
        ? `已自动修复 ${doctor.fixed.length} 项问题，当前工作区状态正常。`
        : '当前工作区的 Skill 链接状态正常，没有发现问题。'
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

function renderCategorySection(state: PanelState, isBusy: boolean): string {
  const tagCounts = getTagCounts(state.list)
  if (tagCounts.length === 0 && state.selectedTag === null) return ''

  const globalSet = new Set(state.list?.globalCategories ?? [])
  const allChip = `<div class="cat-chip${state.selectedTag === null ? ' cat-chip--active' : ''}">
    <button type="button" class="cat-chip-label" data-action="select-tag" data-tag="" aria-pressed="${state.selectedTag === null ? 'true' : 'false'}">全部</button>
  </div>`

  const tagChips = tagCounts
    .map(({ tag, count }) => {
      const active = state.selectedTag === tag
      const isGlobal = globalSet.has(tag)
      const globeTip = formatGlobalToggleTooltip(tag, isGlobal)
      return `<div class="cat-chip cat-chip--has-globe${active ? ' cat-chip--active' : ''}">
        <button type="button" class="cat-chip-label" data-action="select-tag" data-tag="${escapeHtml(tag)}" aria-pressed="${active ? 'true' : 'false'}">
          <span>${escapeHtml(tag)}</span><span class="cat-chip-count">· ${count}</span>
        </button>
        <button type="button" class="cat-globe-btn${isGlobal ? ' cat-globe-btn--global' : ''}" data-action="toggle-global" data-tag="${escapeHtml(tag)}" title="${escapeHtml(globeTip)}" aria-label="${escapeHtml(globeTip)}" aria-pressed="${isGlobal ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}>${iconGlobe(12, isGlobal)}</button>
      </div>`
    })
    .join('')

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
    <div class="category-row">${allChip}${tagChips}</div>
    ${confirmHtml}
  </section>`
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

  const globalBadge = isGlobal
    ? `<span class="global-badge" title="全局：已安装到服务器所有项目、所有 Agent" aria-label="全局">${iconGlobe(12, true)}</span>`
    : ''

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
    const allBtn = `<button type="button" class="all-agents-btn${allAgentsOn ? ' all-agents-btn--on' : ''}${allPending ? ' agent-btn--pending' : ''}" data-action="toggle-all-agents" data-skill="${escapeHtml(skill.name)}" title="${escapeHtml(allTip)}" aria-label="${escapeHtml(allTip)}" aria-pressed="${allAgentsOn ? 'true' : 'false'}"${isBusy ? ' disabled' : ''}>${allPending ? iconSpinner(12) : iconLayers(13)}</button>`
    row1Right = `<div class="agent-controls">${agentButtons}<span class="agent-divider" aria-hidden="true"></span>${allBtn}</div>`
  }

  const desc = skill.description?.replace(/\s+/g, ' ').trim() || ''
  const actionsHtml = renderCardActions(skill.name, isBusy)

  let row2Html = ''
  let actionsPlaced = false
  if (desc) {
    row2Html = `<div class="skill-row-2"><span class="skill-desc" title="${escapeHtml(desc)}">${escapeHtml(desc)}</span>${actionsHtml}</div>`
    actionsPlaced = true
  } else if (isGlobal) {
    row2Html = `<div class="skill-row-2"><span class="global-installed-text">${GLOBAL_INSTALLED_TEXT}</span>${actionsHtml}</div>`
    actionsPlaced = true
  }

  const globalLineHtml =
    isGlobal && desc ? `<div class="skill-global-line">${GLOBAL_INSTALLED_TEXT}</div>` : ''

  const metaParts: string[] = []
  for (const tag of visibleTags) {
    metaParts.push(`<span class="tag-badge tag-badge--${tagTone(tag)}">${escapeHtml(tag)}</span>`)
  }
  if (status) {
    const warnIcon = status.tone === 'warning' || status.tone === 'danger' ? iconAlertTriangle(12) : ''
    metaParts.push(
      `<span class="status-line status-line--${status.tone}">${warnIcon}<span>${escapeHtml(status.text)}</span></span>`
    )
  }

  let row3Html = ''
  if (metaParts.length > 0 || !actionsPlaced) {
    row3Html = `<div class="skill-row-3"><div class="skill-meta">${metaParts.join('')}</div>${actionsPlaced ? '' : actionsHtml}</div>`
  }

  let tagEditorHtml = ''
  if (isEditing && state.editingTags) {
    const errHtml = state.editingTags.error
      ? `<div class="tag-error">${escapeHtml(state.editingTags.error)}</div>`
      : ''
    tagEditorHtml = `<div class="tag-editor" data-role="tag-editor" data-skill="${escapeHtml(skill.name)}">
      <input type="text" class="tag-input" data-action="tag-input" data-skill="${escapeHtml(skill.name)}" value="${escapeHtml(state.editingTags.input)}" placeholder="分类名，例如：04 网页与界面（多个用逗号分隔）" aria-label="修改 ${escapeHtml(title)} 的分类"${isBusy ? ' disabled' : ''} />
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

  return `<div class="skill-group">
    <article class="skill-card" data-skill="${escapeHtml(skill.name)}">
      <div class="skill-row-1">
        <div class="skill-title-wrap">
          <span class="skill-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
          ${globalBadge}
        </div>
        ${row1Right}
      </div>
      ${row2Html}
      ${globalLineHtml}
      ${row3Html}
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
  const updateBusy = state.updateBusy || state.updateChecking
  const checkResult = state.updateCheck?.result ?? null

  const leftParts: string[] = []
  if (checkResult) {
    leftParts.push(`<code class="version-hash" title="当前版本 ${escapeHtml(checkResult.head)}">${escapeHtml(checkResult.head)}</code>`)
    if (checkResult.behind > 0) {
      const tip = formatUpdateTooltip(checkResult.behind)
      leftParts.push(
        `<button type="button" class="update-btn" data-action="run-update" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"${updateBusy ? ' disabled' : ''}>${iconDownload(12)}<span class="update-count">${checkResult.behind}</span></button>`
      )
    } else {
      leftParts.push(
        `<span class="up-to-date-icon" title="已是最新" aria-label="已是最新">${iconCheck(12)}</span>`
      )
    }
  }

  const spinnerHtml = updateBusy
    ? `<span class="header-spinner" aria-label="${state.updateBusy ? '正在更新插件' : '正在检查更新'}">${iconSpinner(13)}</span>`
    : ''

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
        ${spinnerHtml}
        <button type="button" class="icon-btn icon-btn--sm" data-action="check-update" title="检查更新" aria-label="检查更新"${updateBusy ? ' disabled' : ''}>${iconRefresh(13)}</button>
      </div>
    </div>
    ${updateStatusHtml}
    <p class="footer-hint">开关后，新开的对话才会生效。</p>
  </footer>`
}

export function renderPanelHtml(state: PanelState, assets: AgentAssets): string {
  const isBusy = isPanelBusy(state)
  const agents = getResolvedAgents(state.list)
  const visibleSkills = getVisibleSkills(state)

  const headerSpinner = isBusy
    ? `<span class="header-spinner" aria-label="正在同步">${iconSpinner(14)}</span>`
    : ''

  const targetRow = state.target
    ? `<div class="target-row">
        <span class="target-name" title="${escapeHtml(state.target.name || '未命名工作区')}">${escapeHtml(state.target.name || '未命名工作区')}</span>
        <span class="location-chip location-chip--${state.target.location === 'local' ? 'local' : 'remote'}">${escapeHtml(formatTargetLine(state.target))}</span>
      </div>`
    : ''

  const errorHtml = state.error ? renderErrorCallout(state.error) : ''
  const doctorHtml = state.doctor
    ? renderDoctorBanner(state.doctor, state.list?.targets ?? [], isBusy)
    : ''

  let bodyHtml = ''
  if (state.list) {
    if (state.list.skills.length === 0 && state.list.missingFromLibrary.length === 0) {
      bodyHtml = `<section class="empty-state">
        ${iconPackage(26)}
        <div class="empty-state-title">Skill 仓库为空</div>
        <p class="empty-state-desc">请将 Skill 放到服务器的 ~/.orca-skill-library/skills/ 目录中，或在服务器运行 orca-skill import &lt;路径&gt; 导入后再点刷新。</p>
      </section>`
    } else {
      const cardsHtml = visibleSkills
        .map((skill) => renderSkillCard(skill, state, agents, assets, isBusy))
        .join('')
      bodyHtml = `${renderCategorySection(state, isBusy)}
        <section class="skill-list" aria-label="Skill 列表">${cardsHtml}</section>
        ${renderMissingSection(state, isBusy)}`
    }
  }

  return `<main class="panel">
    <header class="panel-header">
      <div class="header-top">
        <h1 class="panel-title">Skill 同步</h1>
        <div class="header-actions">
          ${headerSpinner}
          <button type="button" class="icon-btn" data-action="refresh" title="刷新" aria-label="刷新"${isBusy ? ' disabled' : ''}>${iconRefresh(15)}</button>
          <button type="button" class="icon-btn" data-action="doctor" title="体检" aria-label="体检"${isBusy ? ' disabled' : ''}>${iconStethoscope(15)}</button>
        </div>
      </div>
      ${targetRow}
    </header>
    ${errorHtml}
    ${doctorHtml}
    ${bodyHtml}
    ${renderFooter(state)}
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

  const paint = (state: PanelState, meta?: { inputOnly?: boolean }) => {
    if (meta?.inputOnly) return
    root.innerHTML = renderPanelHtml(state, assets)
    const currentEditingSkill = state.editingTags?.name ?? null
    if (currentEditingSkill && currentEditingSkill !== lastEditingSkill) {
      const input = root.querySelector<HTMLInputElement>('input[data-action="tag-input"]')
      if (input) {
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
      }
    }
    lastEditingSkill = currentEditingSkill
  }

  const onClick = (event: Event) => {
    const target = event.target as HTMLElement | null
    const btn = target?.closest<HTMLElement>('[data-action]')
    if (!btn) return
    if (btn instanceof HTMLButtonElement && btn.disabled) return

    const action = btn.dataset.action
    switch (action) {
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
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null
    if (!(target instanceof HTMLInputElement) || target.dataset.action !== 'tag-input') return
    if (event.key === 'Enter') {
      event.preventDefault()
      const skill = target.dataset.skill
      if (skill) void controller.saveTags(skill)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      controller.cancelTagEditor()
    }
  }

  root.addEventListener('click', onClick)
  root.addEventListener('input', onInput)
  root.addEventListener('keydown', onKeyDown)

  const unsub = controller.subscribe(paint)
  paint(controller.getState())

  return () => {
    unsub()
    root.removeEventListener('click', onClick)
    root.removeEventListener('input', onInput)
    root.removeEventListener('keydown', onKeyDown)
  }
}
