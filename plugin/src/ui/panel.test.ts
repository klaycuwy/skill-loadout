import { assert, hostError, test } from 'orca/testing'
import {
  makeGlobalLinks,
  makeGlobalResultFixture,
  makeListResultFixture,
  makeProjectLinks,
  makeSkillFixture
} from '../fakeOrca'
import {
  AGENT_IDS,
  type AgentId,
  type DoctorResult,
  type LinkInfo,
  type ListResult,
  type RemoveResult,
  type TargetInfo,
  type ToggleResult
} from '../protocol'
import { AGENT_LOGOS } from './agentLogos'
import {
  LIST_CACHE_STORAGE_KEY,
  NO_WORKSPACE_RETRY_MAX,
  NO_WORKSPACE_RETRY_MS,
  PanelController,
  SEARCH_DEBOUNCE_MS,
  type FrameBridge,
  type Scheduler
} from './controller'
import {
  collectTagCounts,
  computeNextAgents,
  modifiedChoiceTexts,
  sharedAgentGroup,
  formatAgentTooltip,
  formatAllAgentsTooltip,
  formatDoctorIssue,
  formatToggleConflict,
  formatGlobalEnableConfirm,
  formatGlobalToggleTooltip,
  formatInstallCount,
  formatInstallOverwrite,
  formatRemoveConfirm,
  formatSearchMeta,
  formatTargetLine,
  formatUpdateTooltip,
  cliUpdateAdvice,
  formatSkillError,
  gitFailureHint,
  INSTALL_URL_PLACEHOLDER,
  parseTagInput,
  SEARCH_EMPTY_TEXT,
  SEARCH_ERROR_TEXT,
  SEARCH_GITHUB_ONLY_TIP,
  summarizeSkillStatus,
  formatSearchSkillNotFound
} from './messages'
import { getLang, langFromLocale, setLang } from './i18n'
import { renderPanelHtml } from './render'
import { PANEL_STYLES } from './styles'
import {
  createInitialState,
  getSkillSections,
  getVisibleSkills,
  isPanelBusy,
  selectCategory,
  toggleGlobalConfirm,
  UPDATE_CHECK_STORAGE_KEY,
  COLLAPSED_SECTIONS_STORAGE_KEY,
  CATEGORY_ORDER_STORAGE_KEY,
  SKILL_SUMMARIES_STORAGE_KEY
} from './state'

const TEST_ASSETS = AGENT_LOGOS

const remoteTarget: TargetInfo = {
  workspaceId: 'r::/srv/w',
  name: 'orca skill',
  path: '/srv/w',
  location: 'remote',
  environment: 'env-1',
  environmentName: 'my-server'
}

const localTarget: TargetInfo = {
  workspaceId: 'l::/home/user/proj',
  name: 'local-proj',
  path: '/home/user/proj',
  location: 'local',
  environment: null,
  environmentName: null
}

const LIB = '/home/u/.orca-skill-library'

function makeList(overrides: Partial<ListResult> = {}): ListResult {
  const skills = [
    makeSkillFixture('/srv/w', LIB, 'alpha', {
      displayName: 'Alpha 助手',
      description: '用于测试的第一个技能描述',
      agents: ['claude', 'antigravity', 'codebuddy', 'codex']
    }),
    makeSkillFixture('/srv/w', LIB, 'beta', {
      description: '第二个技能，用于测试关闭状态',
      agents: []
    }),
    makeSkillFixture('/srv/w', LIB, 'gamma', {
      displayName: 'Gamma 工具',
      description: '存在部分冲突和失效链接',
      agents: ['claude', 'antigravity', 'codebuddy', 'codex'],
      links: makeProjectLinks('/srv/w', 'gamma', ['claude', 'antigravity', 'codebuddy', 'codex'], {
        '.agents/skills': { status: 'broken' },
        '.codebuddy/skills': { status: 'conflict' }
      })
    })
  ]
  return makeListResultFixture('/srv/w', LIB, skills, overrides)
}

function makeSetAgentsResponse(name: string, agents: AgentId[]): {
  ok: true
  target: TargetInfo
  result: ToggleResult
} {
  return {
    ok: true,
    target: remoteTarget,
    result: {
      ok: true,
      command: agents.length === 0 ? 'disable' : 'enable',
      workspace: '/srv/w',
      library: LIB,
      record: {
        path: '/srv/w/.orca-skills.json',
        exists: true,
        version: 2,
        enabled: agents.length > 0 ? { [name]: agents } : {}
      },
      results: [
        {
          name,
          ok: true,
          enabled: agents.length > 0,
          agents,
          links: makeProjectLinks('/srv/w', name, agents)
        }
      ],
      errors: []
    }
  }
}

type MockBridge = FrameBridge & {
  emit(event: string, payload: unknown): void
  stored: Map<string, unknown>
}

function hasNestedUndefined(value: unknown): boolean {
  if (value === undefined) return true
  if (value === null || typeof value !== 'object') return false
  return Object.values(value).some(hasNestedUndefined)
}

function createMockBridge(options: {
  requests?: Record<
    string,
    (input: unknown, reqOptions?: { signal?: AbortSignal; timeoutMs?: number }) => unknown | Promise<unknown>
  >
  storage?: Record<string, unknown>
}): MockBridge {
  const listeners = new Map<string, Set<(payload: unknown) => unknown>>()
  const stored = new Map<string, unknown>(Object.entries(options.storage ?? {}))
  return {
    stored,
    plugin: {
      async request(name, input, reqOptions) {
        if (input !== undefined && hasNestedUndefined(input)) {
          throw hostError('invalid_params', 'input: Invalid input')
        }
        const handler = options.requests?.[name]
        if (!handler) {
          return { ok: false, error: { code: 'unknown_method', message: `Unhandled ${name}` } }
        }
        return await handler(input, reqOptions)
      }
    },
    on(event, handler) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(handler)
      return {
        dispose() {
          set?.delete(handler)
        }
      }
    },
    storage: {
      async get(key) {
        return stored.has(key) ? stored.get(key) : null
      },
      async set(key, value) {
        stored.set(key, value)
      }
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) {
        fn(payload)
      }
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function assertCleanHtml(html: string): void {
  assert.ok(!html.includes('开关 '), 'unexpected "开关 " prefix')
  assert.ok(!html.includes('个文件'), 'unexpected "个文件" text')
  assert.ok(!html.includes('未开启'), 'unexpected "未开启" text')
  assert.ok(!/共\s*\d+\s*个/.test(html), 'unexpected "共 N 个" text')
  assert.ok(!/已同步\s*\d+\s*个目录/.test(html), 'unexpected "已同步 N 个目录" text')
}

test('pure helpers: computeNextAgents, parseTagInput, collectTagCounts, and formatters', () => {
  // Codex ON -> Antigravity ON (coupled)
  assert.deepEqual(computeNextAgents([], 'codex'), {
    next: ['antigravity', 'codex'],
    coupled: true
  })
  // Antigravity OFF while Codex ON -> Codex OFF (coupled)
  assert.deepEqual(computeNextAgents(['claude', 'antigravity', 'codex'], 'antigravity'), {
    next: ['claude'],
    coupled: true
  })
  // Codex OFF keeps Antigravity ON
  assert.deepEqual(computeNextAgents(['antigravity', 'codex'], 'codex'), {
    next: ['antigravity'],
    coupled: false
  })

  // Tag parsing keeps spaces inside names, splits Chinese/English commas, deduplicates
  assert.deepEqual(parseTagInput('00 通用辅助，04 网页与界面, 00 通用辅助'), {
    tags: ['00 通用辅助', '04 网页与界面'],
    error: null
  })
  assert.ok(parseTagInput('a'.repeat(33)).error)

  // Tag counting sorts numerically in zh-Hans-CN
  const counts = collectTagCounts([
    { tags: ['04 网页与界面', '00 通用辅助'] },
    { tags: ['00 通用辅助'] }
  ])
  assert.deepEqual(counts, [
    { tag: '00 通用辅助', count: 2 },
    { tag: '04 网页与界面', count: 1 }
  ])

  // Tooltips and labels
  assert.equal(formatAgentTooltip('Claude', true), 'Claude：已安装，点击移除')
  assert.equal(formatAgentTooltip('Claude', false), 'Claude：点击安装')
  assert.equal(formatAllAgentsTooltip(false), '给所有 Agent 安装')
  assert.equal(formatAllAgentsTooltip(true), '从所有 Agent 移除')
  assert.equal(formatUpdateTooltip(), '更新到最新版')
  assert.match(formatGlobalToggleTooltip('00 通用辅助', false), /设为全局/)
  assert.match(formatGlobalToggleTooltip('00 通用辅助', true), /取消全局/)
  assert.equal(formatTargetLine(localTarget), '本机')
  assert.equal(formatTargetLine(remoteTarget), '服务器 my-server')
  assert.equal(
    formatGlobalEnableConfirm('00 通用辅助', 4),
    '「00 通用辅助」里的 4 个 skill 会安装到服务器上所有 Bot 和项目、所有 Agent，并从各处的单独设置中移除。'
  )
  assert.match(
    formatRemoveConfirm('alpha', {
      ok: true,
      command: 'remove',
      workspace: '/srv/w',
      library: LIB,
      name: 'alpha',
      dryRun: true,
      workspaces: [{ path: '/srv/proj-a', present: true, action: 'would_disable' }],
      trashedTo: null,
      errors: []
    }),
    /删除 alpha？它会从 1 个 Bot \/ 项目中移除（proj-a）/
  )
})

test('clicking a category chip selects it; clicking the selected chip again clears the filter', () => {
  let state = createInitialState()
  state = selectCategory(state, '00 通用辅助')
  assert.equal(state.selectedTag, '00 通用辅助')

  // Clicking the same chip again unselects it: the state is the one the 全部 chip produces.
  const cleared = selectCategory(state, '00 通用辅助')
  assert.equal(cleared.selectedTag, null)
  assert.deepEqual(cleared, selectCategory(state, null))

  // A third click selects it again.
  assert.equal(selectCategory(cleared, '00 通用辅助').selectedTag, '00 通用辅助')

  // 全部 stays 全部 however often it is clicked.
  assert.equal(selectCategory(cleared, null).selectedTag, null)
  assert.equal(selectCategory(selectCategory(cleared, null), null).selectedTag, null)
})

test('unselecting a category keeps the filter text and searches every skill', () => {
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'alpha', { tags: ['00 通用辅助'] }),
    makeSkillFixture('/srv/w', LIB, 'beta', { tags: ['04 网页与界面'] })
  ])
  let state = { ...createInitialState(), list }
  state = selectCategory(state, '00 通用辅助')
  state = { ...state, filterText: 'a' }
  assert.deepEqual(getVisibleSkills(state).map((s) => s.name), ['alpha'])

  const cleared = selectCategory(state, '00 通用辅助')
  assert.equal(cleared.selectedTag, null)
  assert.equal(cleared.filterText, 'a')
  // The word is still typed, now matched against every skill.
  assert.deepEqual(getVisibleSkills(cleared).map((s) => s.name), ['alpha', 'beta'])
})

test('bug #2: globe toggle opens global confirm for any category regardless of active filter', () => {
  let state = createInitialState()
  state = {
    ...state,
    list: makeList({ globalCategories: ['00 通用辅助'] })
  }

  // While 全部 is selected, clicking globe on a non-global category opens ON confirm
  state = toggleGlobalConfirm(state, '04 网页与界面')
  assert.deepEqual(state.pendingGlobalConfirm, { category: '04 网页与界面', targetGlobal: true })

  // Clicking globe on an already-global category opens OFF confirm
  state = toggleGlobalConfirm(state, '00 通用辅助')
  assert.deepEqual(state.pendingGlobalConfirm, { category: '00 通用辅助', targetGlobal: false })

  // Clicking same globe again closes confirm
  state = toggleGlobalConfirm(state, '00 通用辅助')
  assert.equal(state.pendingGlobalConfirm, null)
})

test('renders header, remote/local target, real agent logo buttons, all-agents icon, warnings, and footer', async () => {
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.checkUpdate': () => ({
        ok: true,
        result: {
          root: '/repo',
          branch: 'main',
          head: 'fc2d419',
          upstream: 'origin/main',
          behind: 0,
          ahead: 0,
          dirty: false
        }
      })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assertCleanHtml(html)
  assert.ok(html.includes('<h1 class="panel-title">Skill Loadout</h1>'))
  assert.ok(!html.includes('技能装配'))
  assert.ok(html.includes('<span class="target-label">当前：</span>'))
  assert.ok(!html.includes('Skill 同步'))
  assert.ok(html.includes('data-action="refresh" title="刷新" aria-label="刷新"'))
  // Health check lives in the ⋯ menu, with its name spelled out
  assert.ok(!html.includes('data-action="doctor"'))
  controller.toggleMoreMenu()
  assert.match(renderPanelHtml(controller.getState(), TEST_ASSETS), /data-action="doctor"[^>]*>.*?<span>体检<\/span>/s)
  controller.closeMoreMenu()
  assert.ok(html.includes('orca skill'))
  assert.ok(html.includes('服务器 my-server'))
  assert.ok(html.includes('Alpha 助手'))
  assert.ok(html.includes('beta'))
  // Real agent logo images embedded as data: URIs
  assert.ok(AGENT_LOGOS.claude.startsWith('data:image/png;base64,'))
  assert.ok(AGENT_LOGOS.antigravity.startsWith('data:image/png;base64,'))
  assert.ok(AGENT_LOGOS.codebuddy.startsWith('data:image/svg+xml;base64,'))
  assert.ok(AGENT_LOGOS.codex.startsWith('data:image/png;base64,'))
  assert.ok(html.includes(`src="${AGENT_LOGOS.claude}"`))
  assert.ok(html.includes(`src="${AGENT_LOGOS.antigravity}"`))
  assert.ok(html.includes(`src="${AGENT_LOGOS.codebuddy}"`))
  assert.ok(html.includes(`src="${AGENT_LOGOS.codex}"`))
  // Edit/delete buttons are hidden at rest and shown on hover, focus, or while editing/confirming
  assert.match(PANEL_STYLES, /\.card-actions\s*\{[^}]*opacity:\s*0;/)
  assert.match(PANEL_STYLES, /\.skill-card--open \.card-actions\s*\{[^}]*opacity:\s*1/)
  // Only workspace skills here: enabled and not-enabled sections, no global section header
  assert.ok(html.includes('<span>当前 Bot / 项目 · 已启用</span>'))
  assert.ok(html.includes('<span>当前 Bot / 项目 · 未启用</span>'))
  assert.ok(!html.includes('<span>全局 · 所有 Bot 和项目</span>'))
  // Tooltips on agent buttons and all-agents icon button
  assert.ok(html.includes('title="Claude：已安装，点击移除"'))
  assert.ok(html.includes('title="Claude：点击安装"'))
  assert.ok(html.includes('title="从所有 Agent 移除"'))
  assert.ok(html.includes('title="给所有 Agent 安装"'))
  // Edit/delete ghost icon buttons
  assert.ok(html.includes('data-action="edit-tags" data-skill="alpha" title="改分类"'))
  assert.ok(html.includes('data-action="start-delete" data-skill="alpha" title="删除"'))
  // Warnings
  assert.ok(html.includes('CodeBuddy 有同名文件冲突（已保留原样）'))
  assert.ok(html.includes('Codex/Antigravity 链接已失效'))
  // Footer: update row above muted hint; up-to-date check icon (no update button)
  assert.ok(html.includes('fc2d419'))
  assert.ok(html.includes('title="已是最新"'))
  assert.ok(!html.includes('data-action="run-update"'))
  assert.ok(html.includes('data-action="check-update" title="检查更新"'))
  assert.ok(html.includes('新对话一定生效，已打开的通常要重开。'))
  assert.ok(html.includes('CodeBuddy 例外：新开启的 skill 需在当前对话里点名使用，或开新对话。'))
  assert.ok(html.indexOf('class="update-row"') < html.indexOf('class="footer-hint"'))

  controller.dispose()

  // Local target badge
  const localBridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: localTarget, result: makeList() })
    }
  })
  const localCtrl = new PanelController(localBridge)
  localCtrl.start()
  await flushMicrotasks()
  assert.ok(renderPanelHtml(localCtrl.getState(), TEST_ASSETS).includes('本机'))
  localCtrl.dispose()
})

test('skills are grouped global, enabled, not enabled; a toggled row moves to its new section at once', async () => {
  const server: Record<string, AgentId[]> = { alpha: [], beta: ['claude'], gamma: [], delta: [] }
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [
          makeSkillFixture('/srv/w', LIB, 'alpha', { agents: server.alpha, tags: ['t'] }),
          makeSkillFixture('/srv/w', LIB, 'beta', { agents: server.beta, tags: ['t'] }),
          makeSkillFixture('/srv/w', LIB, 'gamma', { agents: server.gamma }),
          makeSkillFixture('/srv/w', LIB, 'delta', {
            globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }]
          })
        ])
      }),
      'skills.setAgents': (input) => {
        const { name, agents } = input as { name: string; agents: AgentId[] }
        server[name] = agents
        return makeSetAgentsResponse(name, agents)
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  const names = () => getVisibleSkills(controller.getState()).map((s) => s.name)
  const sections = () => {
    const s = getSkillSections(controller.getState())
    return { global: s.global.map((x) => x.name), enabled: s.enabled.map((x) => x.name), disabled: s.disabled.map((x) => x.name) }
  }
  // Global first, then enabled, then not enabled; each in library order.
  assert.deepEqual(names(), ['delta', 'beta', 'alpha', 'gamma'])

  // Switching a skill on moves it up to 已启用 at once, before the server answers.
  const toggled = controller.toggleSkillAgent('gamma', 'claude')
  assert.deepEqual(sections(), { global: ['delta'], enabled: ['beta', 'gamma'], disabled: ['alpha'] })
  await toggled
  assert.deepEqual(sections(), { global: ['delta'], enabled: ['beta', 'gamma'], disabled: ['alpha'] })
  // Switching all agents on moves it up too; switching off moves it back down.
  await controller.toggleAllSkillAgents('alpha')
  assert.deepEqual(sections(), { global: ['delta'], enabled: ['alpha', 'beta', 'gamma'], disabled: [] })
  await controller.toggleSkillAgent('beta', 'claude')
  assert.deepEqual(sections(), { global: ['delta'], enabled: ['alpha', 'gamma'], disabled: ['beta'] })

  // A refresh keeps the same sections.
  await controller.refreshList()
  assert.deepEqual(sections(), { global: ['delta'], enabled: ['alpha', 'gamma'], disabled: ['beta'] })

  // A category view uses the same sections.
  controller.selectCategory('t')
  assert.deepEqual(sections(), { global: [], enabled: ['alpha'], disabled: ['beta'] })
  controller.dispose()
})

test('All omits healthy category globals across categories but keeps individually global and workspace skills', () => {
  const skills = [
    makeSkillFixture('/srv/w', LIB, 'helper-one', { tags: ['Common'], global: true }),
    makeSkillFixture('/srv/w', LIB, 'helper-two', { tags: ['Tools'], global: true }),
    makeSkillFixture('/srv/w', LIB, 'helper-private', {
      tags: ['Common'], globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }]
    }),
    makeSkillFixture('/srv/w', LIB, 'workspace-on', { agents: ['claude'] }),
    makeSkillFixture('/srv/w', LIB, 'workspace-off')
  ]
  const list = makeListResultFixture('/srv/w', LIB, skills, { globalCategories: ['Common', 'Tools'] })
  const state = { ...createInitialState(), list, collapsedSections: { global: false, enabled: false, disabled: false } }
  assert.deepEqual(getSkillSections({ ...state, filterText: '  ' }), {
    global: [skills[2]], enabled: [skills[3]], disabled: [skills[4]]
  })
  assert.deepEqual(getVisibleSkills({ ...state, selectedTag: 'Common' }), [skills[0], skills[2]])
  assert.deepEqual(getVisibleSkills({ ...state, filterText: 'helper' }), skills.slice(0, 3))
  assert.deepEqual(getVisibleSkills({ ...state, selectedTag: 'Tools', filterText: 'two' }), [skills[1]])

  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.match(html, /data-section="global"[^>]*>[\s\S]*?<span class="section-count">1<\/span>/)
  assert.match(html, /data-skill="helper-private"/)
  assert.doesNotMatch(html, /data-skill="helper-(?:one|two)"/)
  assert.match(html, /class="cat-all-count">5<\/span>/)
  assert.match(html, />Common<\/span><span class="cat-chip-count">2<\/span>/)
  assert.match(html, />Tools<\/span><span class="cat-chip-count">1<\/span>/)
})

test('All keeps global category chips when every skill card is hidden', () => {
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'helper', { tags: ['Tools'], global: true })
  ], { globalCategories: ['Tools'] })
  const state = { ...createInitialState(), list }
  assert.deepEqual(getVisibleSkills(state), [])
  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.doesNotMatch(html, /data-action="toggle-section"|class="empty-state"|class="filter-empty"/)
  assert.match(html, /class="cat-all-count">1<\/span>/)
  assert.match(html, /data-action="toggle-global" data-tag="Tools"[^>]*aria-pressed="true"/)
})

test('All keeps global cards with link problems, errors and decisions', () => {
  const globalSkill = (name: string, links = {}, globalLinks = {}, agents: AgentId[] = []) =>
    makeSkillFixture('/srv/w', LIB, name, {
      global: true, tags: ['Tools'], agents,
      links: makeProjectLinks('/srv/w', name, agents, links),
      globalLinks: makeGlobalLinks(name, true, globalLinks)
    })
  const skills = [
    globalSkill('global-conflict', {}, { '~/.claude/skills': { status: 'conflict' } }),
    globalSkill('global-missing', {}, { '~/.claude/skills': { status: 'missing' } }),
    globalSkill('global-broken', {}, { '~/.claude/skills': { status: 'broken' } }),
    globalSkill('global-edited', {}, { '~/.agents/skills': { status: 'conflict', userModified: true } }),
    globalSkill('workspace-edited', { '.agents/skills': { status: 'conflict', userModified: true } }),
    globalSkill('workspace-conflict', { '.claude/skills': { status: 'conflict' } }),
    globalSkill('workspace-broken', { '.claude/skills': { status: 'broken' } }),
    globalSkill('workspace-missing', { '.claude/skills': { status: 'missing' } }, {}, ['claude']),
    globalSkill('failed'),
    globalSkill('await-choice'),
    globalSkill('in-flight'),
    globalSkill('healthy')
  ]
  const state = {
    ...createInitialState(),
    list: makeListResultFixture('/srv/w', LIB, skills, { globalCategories: ['Tools'] }),
    collapsedSections: { global: false, enabled: false, disabled: false },
    skillNotices: { failed: 'Operation failed on this skill' },
    pendingModified: { scope: 'global' as const, name: 'await-choice' },
    pendingAction: { kind: 'deletePreview' as const, skill: 'in-flight' }
  }
  assert.deepEqual(getSkillSections(state), { global: skills.slice(0, -1), enabled: [], disabled: [] })
  const html = renderPanelHtml(state, TEST_ASSETS)
  for (const skill of skills.slice(0, 8)) {
    const card = html.split(`data-skill="${skill.name}">`)[1]?.split('</article>')[0] ?? ''
    assert.match(card, /class="status-line/, skill.name)
  }
  assert.match(html, /Operation failed on this skill/)
  assert.match(html, /data-role="modified-choice"/)
  assert.doesNotMatch(html, /data-skill="healthy"/)
})

test('a global skill with a failed card operation stays in All alongside its error', async () => {
  const skill = makeSkillFixture('/srv/w', LIB, 'helper', { tags: ['Tools'], global: true })
  const list = makeListResultFixture('/srv/w', LIB, [skill], { globalCategories: ['Tools'] })
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.remove': () => ({ ok: false, error: { code: 'IO_ERROR', message: 'Could not inspect the skill' } })
    }
  }), { list, selectedTag: 'Tools', collapsedSections: { global: false, enabled: false, disabled: false } })
  await panel.startDelete('helper')
  panel.selectCategory(null)
  const state = panel.getState()
  assert.deepEqual(getVisibleSkills(state), [skill])
  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.match(html, /Could not inspect the skill/)
  assert.match(html, /data-skill="helper"/)
  panel.dispose()
})

test('a named error from a category-wide change keeps its skill card in All', async () => {
  const skill = makeSkillFixture('/srv/w', LIB, 'helper', { tags: ['Tools'], global: true })
  const list = makeListResultFixture('/srv/w', LIB, [skill], { globalCategories: ['Tools'] })
  const error = { name: 'helper', code: 'IO_ERROR', message: 'Could not clean up a copy in another workspace' }
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
      'skills.setGlobalCategory': () => ({ ok: false, error, result: { errors: [error] } })
    }
  }), { list, collapsedSections: { global: false, enabled: false, disabled: false } })
  await panel.confirmGlobalCategory('Tools', true)
  const state = panel.getState()
  assert.deepEqual(getVisibleSkills(state), [skill])
  assert.match(renderPanelHtml(state, TEST_ASSETS), /class="skill-notice">Could not clean up a copy/)
  panel.dispose()
})

test('agent logo toggle sends skills.setAgents, shows per-logo spinner overlay while pending, and updates state', async () => {
  const received: unknown[] = []
  let resolveReq!: (value: unknown) => void
  const reqPromise = new Promise((resolve) => {
    resolveReq = resolve
  })

  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [
          makeSkillFixture('/srv/w', LIB, 'beta', { description: 'desc', agents: [] })
        ])
      }),
      'skills.setAgents': (input) => {
        received.push(input)
        return reqPromise
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  const beforeHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(beforeHtml.includes('class="agent-btn agent-btn--off" data-action="toggle-agent" data-skill="beta" data-agent="claude"'))

  const togglePromise = controller.toggleSkillAgent('beta', 'claude')
  const pendingHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(pendingHtml.includes('agent-btn--pending'))
  assert.ok(pendingHtml.includes('class="agent-spinner-overlay"'))
  assert.ok(pendingHtml.includes('class="header-spinner"'))

  resolveReq(makeSetAgentsResponse('beta', ['claude']))
  await togglePromise

  assert.deepEqual(received, [{ name: 'beta', agents: ['claude'], workspaceId: remoteTarget.workspaceId }])
  const afterHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(afterHtml.includes('class="agent-btn agent-btn--on" data-action="toggle-agent" data-skill="beta" data-agent="claude"'))
  assert.ok(afterHtml.includes('title="Claude：已安装，点击移除"'))
  assert.ok(!afterHtml.includes('agent-spinner-overlay'))
  controller.dispose()
})

test('codex and antigravity coupling toggles together and shows muted hint once', async () => {
  const received: unknown[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [
          makeSkillFixture('/srv/w', LIB, 'beta', { agents: [] })
        ])
      }),
      'skills.setAgents': (input) => {
        received.push(input)
        const { name, agents } = input as { name: string; agents: AgentId[] }
        return makeSetAgentsResponse(name, agents)
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  // Codex ON -> Antigravity ON + one-time hint
  await controller.toggleSkillAgent('beta', 'codex')
  assert.deepEqual(received[0], { name: 'beta', agents: ['antigravity', 'codex'], workspaceId: remoteTarget.workspaceId })
  const html1 = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html1.includes('Codex 和 Antigravity 共用一个目录，所以会一起开关。'))

  // Antigravity OFF -> Codex OFF; hint is one-time so no longer shown
  await controller.toggleSkillAgent('beta', 'antigravity')
  assert.deepEqual(received[1], { name: 'beta', agents: [], workspaceId: remoteTarget.workspaceId })
  const html2 = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!html2.includes('Codex 和 Antigravity 共用一个目录，所以会一起开关。'))

  // Codex ON then Codex OFF -> keeps Antigravity ON
  await controller.toggleSkillAgent('beta', 'codex')
  await controller.toggleSkillAgent('beta', 'codex')
  assert.deepEqual(received[3], { name: 'beta', agents: ['antigravity'], workspaceId: remoteTarget.workspaceId })
  controller.dispose()
})

test('all-agents icon button turns all 4 on when partial and clears all when all 4 on', async () => {
  const received: unknown[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [
          makeSkillFixture('/srv/w', LIB, 'beta', { agents: ['claude'] })
        ])
      }),
      'skills.setAgents': (input) => {
        received.push(input)
        const { name, agents } = input as { name: string; agents: AgentId[] }
        return makeSetAgentsResponse(name, agents)
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  // One of four on: the all-agents button shows the mixed (indeterminate) state
  const partial = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(partial.includes('all-agents-btn--some'))
  assert.ok(partial.includes('aria-pressed="mixed"'))

  await controller.toggleAllSkillAgents('beta')
  assert.deepEqual(received[0], { name: 'beta', agents: [...AGENT_IDS], workspaceId: remoteTarget.workspaceId })
  const allOn = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(allOn.includes('all-agents-btn--on'))
  assert.ok(!allOn.includes('all-agents-btn--some'))

  await controller.toggleAllSkillAgents('beta')
  assert.deepEqual(received[1], { name: 'beta', agents: [], workspaceId: remoteTarget.workspaceId })
  assert.ok(!renderPanelHtml(controller.getState(), TEST_ASSETS).includes('all-agents-btn--on'))
  controller.dispose()
})

test('shows conflict notice when setAgents encounters LINK_CONFLICT', async () => {
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [
          makeSkillFixture('/srv/w', LIB, 'beta', { agents: [] })
        ])
      }),
      'skills.setAgents': () => ({
        ok: false,
        target: remoteTarget,
        result: {
          ok: false,
          command: 'enable',
          workspace: '/srv/w',
          library: LIB,
          record: {
            path: '/srv/w/.orca-skills.json',
            exists: true,
            version: 2,
            enabled: { beta: ['codebuddy'] }
          },
          results: [
            {
              name: 'beta',
              ok: false,
              enabled: true,
              agents: ['codebuddy'],
              links: makeProjectLinks('/srv/w', 'beta', ['codebuddy'], {
                '.codebuddy/skills': {
                  status: 'conflict',
                  action: 'conflict',
                  detail: 'existing directory'
                }
              })
            }
          ],
          errors: [{ code: 'LINK_CONFLICT', message: 'existing directory', name: 'beta' }]
        },
        error: { code: 'LINK_CONFLICT', message: 'existing directory' }
      })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  await controller.toggleSkillAgent('beta', 'codebuddy')
  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('已存在同名文件或文件夹，已保留原样未覆盖'))
  assert.equal(controller.getState().error, null)
  controller.dispose()
})

test('renders global skills in their own neutral section, with globalLinks warning and no agent buttons', async () => {
  const listWithGlobals = makeListResultFixture(
    '/srv/w',
    LIB,
    [
      makeSkillFixture('/srv/w', LIB, 'global-clean', {
        displayName: '全局技能',
        description: '所有项目通用',
        tags: ['00 通用辅助'],
        global: true
      }),
      makeSkillFixture('/srv/w', LIB, 'global-conflict', {
        displayName: '冲突全局技能',
        tags: ['00 通用辅助'],
        global: true,
        globalLinks: makeGlobalLinks('global-conflict', true, {
          '~/.claude/skills': { status: 'conflict', detail: 'existing directory' }
        })
      })
    ],
    { globalCategories: ['00 通用辅助'] }
  )
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: listWithGlobals })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  // The global section starts folded: header and count only.
  const folded = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(folded.includes('data-action="toggle-section" data-section="global" aria-expanded="false"'))
  assert.ok(!folded.includes('data-skill="global-clean"'))

  controller.toggleSection('global')
  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  // Scope is shown by a section header (tooltip explains it), not by a coloured badge per card
  assert.ok(html.includes('aria-expanded="true" title="已安装到服务器所有 Bot 和项目、所有 Agent"'))
  assert.ok(html.includes('<span>全局 · 所有 Bot 和项目</span>'))
  assert.ok(!html.includes('<span>当前 Bot / 项目 · 已启用</span>'))
  assert.ok(!html.includes('global-badge'))
  assert.ok(!html.includes('>已安装到服务器所有 Bot 和项目、所有 Agent<'))
  // The global globe is never drawn in the accent colour
  assert.match(PANEL_STYLES, /\.cat-globe-btn--global\s*\{[^}]*color:\s*var\(--orca-foreground\)/)
  assert.ok(html.includes('~/.claude/skills 里已有同名 skill，未覆盖'))
  assert.ok(!html.includes('data-action="toggle-agent"'))
  assert.ok(!html.includes('data-action="toggle-all-agents"'))
  assert.ok(html.includes('cat-globe-btn--global'))
  assert.doesNotMatch(html, /data-skill="global-clean"/)

  controller.selectCategory('00 通用辅助')
  const categoryHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(categoryHtml.includes('data-action="edit-tags" data-skill="global-clean"'))
  assert.ok(categoryHtml.includes('data-action="start-delete" data-skill="global-clean"'))
  controller.dispose()
})

test('category globe toggle confirms ON/OFF, calls skills.setGlobalCategory, and refreshes list', async () => {
  const globalCalls: unknown[] = []
  let isGlobalNow = false
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return {
          ok: true,
          target: remoteTarget,
          result: makeListResultFixture(
            '/srv/w',
            LIB,
            [
              makeSkillFixture('/srv/w', LIB, 'alpha', {
                tags: ['00 通用辅助'],
                agents: isGlobalNow ? [] : ['claude'],
                global: isGlobalNow
              }),
              makeSkillFixture('/srv/w', LIB, 'beta', {
                tags: ['00 通用辅助'],
                agents: [],
                global: isGlobalNow
              }),
              makeSkillFixture('/srv/w', LIB, 'gamma', {
                tags: ['其他分类'],
                agents: ['claude']
              })
            ],
            { globalCategories: isGlobalNow ? ['00 通用辅助'] : [] }
          )
        }
      },
      'skills.setGlobalCategory': (input) => {
        globalCalls.push(input)
        const { category, global } = input as { category: string; global: boolean }
        isGlobalNow = global
        return {
          ok: true,
          target: remoteTarget,
          result: makeGlobalResultFixture('/srv/w', LIB, {
            globalCategories: global ? [category] : []
          })
        }
      }
    }
  })

  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  assert.equal(listCalls, 1)

  // Open global confirm directly from 全部 via the chip's globe button
  controller.toggleGlobalCategoryConfirm('00 通用辅助')
  const confirmOnHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(
    confirmOnHtml.includes(
      '「00 通用辅助」里的 2 个 skill 会安装到服务器上所有 Bot 和项目、所有 Agent，并从各处的单独设置中移除。'
    )
  )
  assert.ok(confirmOnHtml.includes('确认设为全局'))
  assert.equal(globalCalls.length, 0)

  // Cancel dismisses without sending
  controller.cancelGlobalCategoryConfirm()
  assert.equal(controller.getState().pendingGlobalConfirm, null)

  // Reopen and confirm ON
  controller.toggleGlobalCategoryConfirm('00 通用辅助')
  await controller.confirmGlobalCategory('00 通用辅助', true)
  assert.deepEqual(globalCalls, [{ category: '00 通用辅助', global: true, workspaceId: remoteTarget.workspaceId }])
  assert.equal(listCalls, 2)
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('cat-globe-btn--global'))

  // Toggle OFF -> shows OFF confirm
  controller.toggleGlobalCategoryConfirm('00 通用辅助')
  const confirmOffHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(
    confirmOffHtml.includes(
      '取消全局后，这些 skill 会从所有 Bot 和项目中移除，需要时再单独开启。'
    )
  )
  assert.ok(confirmOffHtml.includes('确认取消全局'))

  // Confirm OFF
  await controller.confirmGlobalCategory('00 通用辅助', false)
  assert.deepEqual(globalCalls, [
    { category: '00 通用辅助', global: true, workspaceId: remoteTarget.workspaceId },
    { category: '00 通用辅助', global: false, workspaceId: remoteTarget.workspaceId }
  ])
  assert.equal(listCalls, 3)
  assert.ok(!renderPanelHtml(controller.getState(), TEST_ASSETS).includes('cat-globe-btn--global'))
  controller.dispose()
})

test('category filter hides selected badge, unselects on repeat click, survives refresh, and 全部 stays 全部', async () => {
  const listWithTags = makeList({
    skills: [
      { ...makeList().skills[0], tags: ['00 通用辅助', '04 网页与界面'], fileCount: 4 },
      { ...makeList().skills[1], tags: ['00 通用辅助'], fileCount: 12 },
      makeSkillFixture('/srv/w', LIB, 'gamma', {
        displayName: 'Gamma 工具',
        agents: [],
        tags: []
      })
    ]
  })
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: listWithTags })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  controller.selectCategory('00 通用辅助')
  const filtered = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(filtered.includes('Alpha 助手'))
  assert.ok(filtered.includes('beta'))
  assert.ok(!filtered.includes('Gamma 工具'))
  // Selected category badge hidden from skill cards, non-selected badge kept
  assert.ok(!filtered.includes('class="tag-badge tag-badge--accent">00 通用辅助'))
  assert.ok(!filtered.includes('>00 通用辅助</span></span>'))
  assert.ok(filtered.includes('>04 网页与界面</span>'))

  // Survives refresh
  await controller.refreshList()
  assert.equal(controller.getState().selectedTag, '00 通用辅助')

  // Repeat click unselects: the list is the 全部 view again, not empty
  controller.selectCategory('00 通用辅助')
  assert.equal(controller.getState().selectedTag, null)
  const cleared = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(cleared.includes('Alpha 助手'))
  assert.ok(cleared.includes('beta'))
  assert.ok(cleared.includes('Gamma 工具'))
  // The 全部 chip is the pressed one again, the category chip is not
  assert.match(cleared, /class="cat-all-btn cat-all-btn--active"[^>]*aria-pressed="true"/)
  assert.match(cleared, /data-action="select-tag" data-tag="00 通用辅助" aria-pressed="false"/)

  // 全部 stays 全部
  controller.selectCategory(null)
  assert.equal(controller.getState().selectedTag, null)
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('Gamma 工具'))
  controller.dispose()
})

test('selecting and unselecting a category only filters the list: no skill request is sent', async () => {
  const calls: string[] = []
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'alpha', { tags: ['00 通用辅助'], agents: ['claude'] }),
    makeSkillFixture('/srv/w', LIB, 'beta', { tags: ['04 网页与界面'], agents: [] })
  ])
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
      'skills.setAgents': (input) => {
        calls.push('skills.setAgents')
        return { ok: true, target: remoteTarget, result: { ok: true, record: list.record, results: [], errors: [] } }
      },
      'skills.setTags': () => {
        calls.push('skills.setTags')
        return { ok: true, target: remoteTarget, result: { ok: true, errors: [] } }
      },
      'skills.setGlobalCategory': () => {
        calls.push('skills.setGlobalCategory')
        return { ok: true, target: remoteTarget, result: makeGlobalResultFixture('/srv/w', LIB, {}) }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  const before = JSON.stringify(controller.getState().list)

  controller.selectCategory('00 通用辅助')
  assert.deepEqual(getVisibleSkills(controller.getState()).map((s) => s.name), ['alpha'])
  controller.selectCategory('00 通用辅助')
  await flushMicrotasks()
  assert.deepEqual(getVisibleSkills(controller.getState()).map((s) => s.name), ['alpha', 'beta'])

  assert.deepEqual(calls, [])
  assert.equal(JSON.stringify(controller.getState().list), before)
  assert.deepEqual(bridge.stored.get(CATEGORY_ORDER_STORAGE_KEY) ?? null, null)
  controller.dispose()
})

test('missingFromLibrary section disables leftover links via icon button', async () => {
  const disabledNames: unknown[] = []
  const listWithMissing = makeList({
    missingFromLibrary: [
      {
        name: 'old-skill',
        enabled: true,
        links: makeProjectLinks('/srv/w', 'old-skill', [], {
          '.claude/skills': { status: 'broken' }
        })
      }
    ]
  })
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: listWithMissing }),
      'skills.disable': (input) => {
        disabledNames.push(input)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'disable',
            workspace: '/srv/w',
            library: LIB,
            record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: {} },
            results: [
              {
                name: 'old-skill',
                ok: true,
                wasEnabled: true,
                enabled: false,
                agents: [],
                links: makeProjectLinks('/srv/w', 'old-skill', [])
              }
            ],
            errors: []
          }
        }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('仓库里已不存在'))
  assert.ok(html.includes('old-skill'))
  assert.ok(html.includes('data-action="disable-missing" data-skill="old-skill"'))

  await controller.disableMissing('old-skill')
  assert.deepEqual(disabledNames, [{ names: ['old-skill'], workspaceId: remoteTarget.workspaceId }])
  assert.ok(!renderPanelHtml(controller.getState(), TEST_ASSETS).includes('仓库里已不存在'))
  controller.dispose()
})

test('doctor and fix flow shows issues, fixes via icon button, refreshes list, and can dismiss', async () => {
  const doctorInputs: unknown[] = []
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: remoteTarget, result: makeList() }
      },
      'skills.doctor': (input) => {
        doctorInputs.push(input)
        if ((input as { fix?: boolean } | undefined)?.fix) {
          const fixed: DoctorResult = {
            ok: true,
            command: 'doctor',
            workspace: '/srv/w',
            library: LIB,
            fix: true,
            healthy: true,
            record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: {} },
            issues: [],
            fixed: [{ action: 'created_link', name: 'alpha', target: '.claude/skills' }],
            errors: []
          }
          return { ok: true, target: remoteTarget, result: fixed }
        }
        const issueResult: DoctorResult = {
          ok: false,
          command: 'doctor',
          workspace: '/srv/w',
          library: LIB,
          fix: false,
          healthy: false,
          record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: {} },
          issues: [
            {
              type: 'missing_link',
              name: 'alpha',
              target: '.claude/skills',
              message: 'missing link',
              fixable: true
            }
          ],
          fixed: [],
          errors: []
        }
        return { ok: true, target: remoteTarget, result: issueResult }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  assert.equal(listCalls, 1)

  await controller.runDoctor(false)
  const warnHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(warnHtml.includes('缺少链接：alpha [Claude]'))
  assert.ok(warnHtml.includes('data-action="doctor-fix"'))

  await controller.runDoctor(true)
  assert.deepEqual(doctorInputs, [{ workspaceId: remoteTarget.workspaceId }, { fix: true, workspaceId: remoteTarget.workspaceId }])
  assert.equal(listCalls, 2)
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('已自动修复 1 项问题'))

  controller.dismissDoctor()
  assert.equal(controller.getState().doctor, null)
  controller.dispose()
})

test('empty library and known error codes render Chinese messages and expandable details', async () => {
  const emptyBridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeList({ skills: [], missingFromLibrary: [] })
      })
    }
  })
  const emptyCtrl = new PanelController(emptyBridge)
  emptyCtrl.start()
  await flushMicrotasks()
  const emptyHtml = renderPanelHtml(emptyCtrl.getState(), TEST_ASSETS)
  // The library's real folder, not the default one: it can be moved.
  assert.ok(emptyHtml.includes(`${LIB}/skills/`))
  assert.ok(emptyHtml.includes('搜索 skills.sh 或从 GitHub 安装'))
  emptyCtrl.dispose()

  const cases = [
    { code: 'no_focused_workspace', message: 'No workspace.', expected: /请先在 Orca 中打开一个 Bot 或项目/ },
    { code: 'server_cli_not_installed', message: 'missing', expected: /docs\/INSTALL\.md/ },
    { code: 'environment_ambiguous', message: 'Several (srv-a, srv-b).', expected: /srv-a, srv-b.*Server environment/ },
    { code: 'environment_not_found', message: 'None', expected: /Server environment/ },
    { code: 'orca_cli_not_found', message: 'Not found', expected: /Orca CLI path/ },
    { code: 'SKILL_IS_GLOBAL', message: 'Global', expected: /全局分类里的 Skill 已自动安装到所有 Bot、项目和 Agent/ },
    { code: 'timeout', message: 'Timed out', output: 'last terminal line', expected: /timeout/, expectDetails: true },
    { code: 'REMOVE_BLOCKED', message: 'Conflict', output: 'conflict at /srv/a', expected: /REMOVE_BLOCKED/, expectDetails: true }
  ]

  for (const c of cases) {
    const errBridge = createMockBridge({
      requests: {
        'skills.list': () => ({
          ok: false,
          target: null,
          error: { code: c.code, message: c.message, ...(c.output ? { output: c.output } : {}) }
        })
      }
    })
    const ctrl = new PanelController(errBridge)
    ctrl.start()
    await flushMicrotasks()
    const html = renderPanelHtml(ctrl.getState(), TEST_ASSETS)
    assert.match(html, c.expected)
    if (c.expectDetails) {
      assert.ok(html.includes('<details class="details-box">'))
      assert.ok(html.includes(c.output!))
    }
    ctrl.dispose()
  }
})

test('workspace.changed reloads only when the focused workspace really changes', async () => {
  const other: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/other', name: 'other', path: '/srv/other' }
  let focused = remoteTarget
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: focused, result: makeList() }
      },
      'skills.target': () => ({ ok: true, target: focused })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  assert.equal(listCalls, 1)

  bridge.emit('workspace.changed', {
    context: { workspaceId: remoteTarget.workspaceId, branch: 'main', displayName: 'orca skill', terminals: [] }
  })
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'orca skill', terminals: [] } })
  await flushMicrotasks()
  assert.equal(listCalls, 1)

  focused = other
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'other', terminals: [] } })
  await flushMicrotasks()
  assert.equal(listCalls, 2)
  assert.equal(controller.getState().target?.workspaceId, other.workspaceId)
  controller.dispose()
})

test('a freshly created workspace Orca does not know yet is picked up without pressing 刷新', async () => {
  // A paired client learns about a new server workspace a few seconds late: until then Orca says
  // nothing is focused, and no event follows when it catches up. The panel must keep asking.
  let known = false
  let listCalls = 0
  let targetCalls = 0
  const none = { ok: false, target: null, error: { code: 'no_focused_workspace', message: 'No workspace.' } }
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return known ? { ok: true, target: remoteTarget, result: makeList() } : none
      },
      'skills.target': () => {
        targetCalls += 1
        return known ? { ok: true, target: remoteTarget } : none
      }
    }
  })
  // Fake timers: hold the queued retry instead of waiting NO_WORKSPACE_RETRY_MS for real.
  const queued: Array<() => void> = []
  const controller = new PanelController(bridge, undefined, undefined, (fn, ms) => {
    assert.equal(ms, NO_WORKSPACE_RETRY_MS)
    queued.push(fn)
    return () => {
      const at = queued.indexOf(fn)
      if (at !== -1) queued.splice(at, 1)
    }
  })
  controller.start()
  await flushMicrotasks()
  assert.equal(controller.getState().error?.code, 'no_focused_workspace')
  assert.equal(queued.length, 1, 'one retry is queued')

  // A retry that still finds nothing only asks for the id again: no list reload, no flicker.
  const listCallsBefore = listCalls
  queued.shift()!()
  await flushMicrotasks()
  assert.equal(listCalls, listCallsBefore)
  assert.equal(queued.length, 1, 'the next retry is queued')

  // Orca catches up: the next retry finds the workspace and loads its list.
  known = true
  queued.shift()!()
  await flushMicrotasks()
  assert.equal(controller.getState().target?.workspaceId, remoteTarget.workspaceId)
  assert.ok(controller.getState().list, 'the list is shown')
  assert.equal(controller.getState().error, null)
  assert.equal(queued.length, 0, 'no retry is left once a workspace is shown')
  assert.ok(targetCalls >= 3)
  controller.dispose()
})

test('the "no workspace focused" retries stop after NO_WORKSPACE_RETRY_MAX tries', async () => {
  const none = { ok: false, target: null, error: { code: 'no_focused_workspace', message: 'No workspace.' } }
  const bridge = createMockBridge({
    requests: { 'skills.list': () => none, 'skills.target': () => none }
  })
  const queued: Array<() => void> = []
  const controller = new PanelController(bridge, undefined, undefined, (fn) => {
    queued.push(fn)
    return () => undefined
  })
  controller.start()
  await flushMicrotasks()
  let ran = 0
  while (queued.length > 0 && ran < NO_WORKSPACE_RETRY_MAX + 5) {
    queued.shift()!()
    ran += 1
    await flushMicrotasks()
  }
  // Nothing is focused for real: polling forever would be waste.
  assert.equal(ran, NO_WORKSPACE_RETRY_MAX)
  assert.equal(queued.length, 0)
  controller.dispose()
})

test('workspace.changed with the same name still reloads when the focused workspace differs', async () => {
  // Every repo's main worktree is called "main", so the name fallback cannot tell them apart.
  const other: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/ppt-master', name: 'main', path: '/srv/ppt-master' }
  let focused = remoteTarget
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: focused, result: makeList() }
      },
      'skills.target': () => ({ ok: true, target: focused })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  await flushMicrotasks()
  assert.equal(listCalls, 1)

  focused = other
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  await flushMicrotasks()
  assert.equal(listCalls, 2)
  assert.equal(controller.getState().target?.workspaceId, other.workspaceId)
  controller.dispose()
})

test("the panel's own terminal events during a reload do not cause endless reloads", async () => {
  let listCalls = 0
  let targetCalls = 0
  let bridge!: ReturnType<typeof createMockBridge>
  bridge = createMockBridge({
    requests: {
      'skills.list': async () => {
        listCalls += 1
        // The worker opens and closes a terminal in the workspace: Orca reports both.
        bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [{ id: 't' }] } })
        bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
        return { ok: true, target: remoteTarget, result: makeList() }
      },
      'skills.target': () => {
        targetCalls += 1
        return { ok: true, target: remoteTarget }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  for (let i = 0; i < 10; i += 1) await flushMicrotasks()
  assert.equal(listCalls, 1)
  // The id checks start no process; they settle instead of reloading.
  const settled = targetCalls
  assert.ok(settled <= 3, `expected at most three id checks, got ${settled}`)
  for (let i = 0; i < 10; i += 1) await flushMicrotasks()
  assert.equal(targetCalls, settled)
  assert.equal(listCalls, 1)
  controller.dispose()
})

test('switching back shows the cached list at once; a switch drops the load in flight', async () => {
  const other: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/ppt-master', name: 'main', path: '/srv/ppt-master' }
  let focused = remoteTarget
  const pending: { target: TargetInfo; signal?: AbortSignal; resolve: (v: unknown) => void }[] = []
  const bridge = createMockBridge({ requests: { 'skills.target': () => ({ ok: true, target: focused }) } })
  const request = bridge.plugin.request
  bridge.plugin.request = (name, input, options) => {
    if (name !== 'skills.list') return request(name, input, options)
    return new Promise((resolve) => pending.push({ target: focused, signal: options?.signal, resolve }))
  }
  const listFor = (t: TargetInfo, agents: AgentId[]) => ({
    ok: true,
    target: t,
    result: makeListResultFixture(t.path, LIB, [makeSkillFixture(t.path, LIB, 'beta', { agents })])
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  pending[0].resolve(listFor(remoteTarget, ['claude']))
  await flushMicrotasks()
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude'])

  // Switch to ppt-master: nothing cached yet, its load starts.
  focused = other
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  await flushMicrotasks()
  assert.equal(controller.getState().target?.workspaceId, other.workspaceId)
  assert.equal(controller.getState().list, null)
  assert.equal(pending.length, 2)

  // Switch back before it answers: the cached list shows at once and the old load is dropped.
  focused = remoteTarget
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  await flushMicrotasks()
  assert.equal(pending[1].signal?.aborted, true)
  assert.equal(controller.getState().target?.workspaceId, remoteTarget.workspaceId)
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude'])
  // A late answer for the dropped load changes nothing.
  pending[1].resolve(listFor(other, []))
  await flushMicrotasks()
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude'])
  pending[2].resolve(listFor(remoteTarget, ['claude', 'codebuddy']))
  await flushMicrotasks()
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude', 'codebuddy'])
  assert.equal(controller.getState().pendingAction, null)

  // The cache is stored, so a new panel shows the list before its own load answers.
  const stored = bridge.stored.get(LIST_CACHE_STORAGE_KEY)
  const bridge2 = createMockBridge({
    requests: { 'skills.target': () => ({ ok: true, target: remoteTarget }), 'skills.list': () => new Promise(() => {}) },
    storage: { [LIST_CACHE_STORAGE_KEY]: stored }
  })
  const controller2 = new PanelController(bridge2)
  controller2.start()
  await flushMicrotasks()
  assert.deepEqual(controller2.getState().list?.skills[0].agents, ['claude', 'codebuddy'])
  controller.dispose()
  controller2.dispose()
})

test('a cached workspace is usable at once; a toggle drops the background reload', async () => {
  const other: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/ppt-master', name: 'main', path: '/srv/ppt-master' }
  let focused = remoteTarget
  const loads: { signal?: AbortSignal; resolve: (v: unknown) => void }[] = []
  const sent: unknown[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: focused }),
      'skills.setAgents': (input) => {
        sent.push(input)
        return makeSetAgentsResponse('beta', ['claude'])
      }
    }
  })
  const request = bridge.plugin.request
  bridge.plugin.request = (name, input, options) =>
    name === 'skills.list'
      ? new Promise((resolve) => loads.push({ signal: options?.signal, resolve }))
      : request(name, input, options)
  const listFor = (t: TargetInfo) => ({
    ok: true,
    target: t,
    result: makeListResultFixture(t.path, LIB, [makeSkillFixture(t.path, LIB, 'beta', { agents: [] })])
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  loads[0].resolve(listFor(remoteTarget))
  await flushMicrotasks()
  focused = other
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  await flushMicrotasks()
  loads[1].resolve(listFor(other))
  await flushMicrotasks()

  // Back to the first workspace: its cached list is shown and usable while it reloads.
  focused = remoteTarget
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  await flushMicrotasks()
  let state = controller.getState()
  assert.equal(state.target?.workspaceId, remoteTarget.workspaceId)
  assert.equal(state.pendingAction, null)
  assert.equal(state.revalidating, true)
  assert.ok(renderPanelHtml(state, TEST_ASSETS).includes('class="header-spinner"'))

  await controller.toggleSkillAgent('beta', 'claude')
  assert.equal(loads[2].signal?.aborted, true)
  assert.deepEqual(sent, [{ name: 'beta', agents: ['claude'], workspaceId: remoteTarget.workspaceId }])
  state = controller.getState()
  assert.deepEqual(state.list?.skills[0].agents, ['claude'])
  // Once the change is done, the dropped reload runs again in the background.
  assert.equal(loads.length, 4)
  assert.equal(state.revalidating, true)
  assert.equal(state.pendingAction, null)
  // The dropped reload's late answer changes nothing.
  loads[2].resolve(listFor(remoteTarget))
  await flushMicrotasks()
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude'])
  const fresh = listFor(remoteTarget)
  fresh.result.skills[0].agents = ['claude', 'codebuddy']
  loads[3].resolve(fresh)
  await flushMicrotasks()
  assert.equal(controller.getState().revalidating, false)
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude', 'codebuddy'])
  controller.dispose()
})

test('a toggle shows at once and is put back when the change fails', async () => {
  let answer!: (v: unknown) => void
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [makeSkillFixture('/srv/w', LIB, 'beta', { agents: [] })])
      }),
      'skills.setAgents': () => new Promise((resolve) => (answer = resolve))
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  const toggled = controller.toggleSkillAgent('beta', 'claude')
  assert.deepEqual(controller.getState().list?.skills[0].agents, ['claude'])
  answer({ ok: false, target: remoteTarget, error: { code: 'remote_command_failed', message: 'x' } })
  await toggled
  assert.deepEqual(controller.getState().list?.skills[0].agents, [])
  assert.equal(controller.getState().error?.code, 'remote_command_failed')
  controller.dispose()
})

test('a toggle on a stale list is refused, the list reloads and nothing is applied', async () => {
  const other: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/ppt-master', name: 'ppt-master', path: '/srv/ppt-master' }
  let focused = remoteTarget
  const sent: unknown[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: focused,
        result: makeListResultFixture(focused.path, LIB, [
          makeSkillFixture(focused.path, LIB, 'beta', {
            agents: focused === remoteTarget ? ['claude', 'antigravity', 'codebuddy', 'codex'] : []
          })
        ])
      }),
      'skills.setAgents': (input) => {
        sent.push(input)
        return {
          ok: false,
          target: focused,
          error: { code: 'WORKSPACE_CHANGED', message: 'changed' }
        }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  // Focus moves to ppt-master but no workspace.changed event reaches the panel.
  focused = other
  await controller.toggleSkillAgent('beta', 'claude')
  await flushMicrotasks()

  assert.deepEqual(sent, [
    { name: 'beta', agents: ['antigravity', 'codebuddy', 'codex'], workspaceId: remoteTarget.workspaceId }
  ])
  const state = controller.getState()
  assert.equal(state.target?.workspaceId, other.workspaceId)
  assert.deepEqual(state.list?.skills[0].agents, [])
  assert.equal(state.error?.code, 'WORKSPACE_CHANGED')
  controller.dispose()
})

test('checkWorkspace reloads the list when another workspace is focused', async () => {
  let listCalls = 0
  let focused = remoteTarget
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: focused, result: makeList() }
      },
      'skills.target': () => ({ ok: true, target: focused })
    }
  })
  let t = 0
  const controller = new PanelController(bridge, undefined, () => t)
  controller.start()
  await flushMicrotasks()
  t = 10_000
  await controller.checkWorkspace()
  await flushMicrotasks()
  assert.equal(listCalls, 1)
  focused = { ...remoteTarget, workspaceId: 'r::/srv/other', name: 'other' }
  t = 20_000
  await controller.checkWorkspace()
  await flushMicrotasks()
  assert.equal(listCalls, 2)
  controller.dispose()
})

// Regression (v1.0.0 review B#3): a toggle started while the focus check was waiting for its
// answer must finish on its own workspace; the switch happens only after it.
test('checkWorkspace waits for a change started during the focus check before switching', async () => {
  const other = { ...remoteTarget, workspaceId: 'r::/srv/other', name: 'other' }
  let focused = remoteTarget
  let releaseTarget: () => void = () => {}
  let releaseToggle: () => void = () => {}
  let holdTarget = false
  const listed: string[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listed.push(focused.workspaceId)
        return { ok: true, target: focused, result: makeList() }
      },
      // Answers at once, except while the test holds it to start a toggle in between.
      'skills.target': () =>
        holdTarget
          ? new Promise((resolve) => {
              releaseTarget = () => resolve({ ok: true, target: focused })
            })
          : { ok: true, target: focused },
      'skills.setAgents': (input) =>
        new Promise((resolve) => {
          const { name, agents } = input as { name: string; agents: AgentId[] }
          releaseToggle = () => resolve({ ...makeSetAgentsResponse(name, agents), target: remoteTarget })
        })
    }
  })
  let t = 0
  const controller = new PanelController(bridge, undefined, () => t)
  controller.start()
  await flushMicrotasks()
  assert.deepEqual(listed, [remoteTarget.workspaceId])

  focused = other
  t = 10_000
  holdTarget = true
  const check = controller.checkWorkspace()
  await flushMicrotasks()
  const toggle = controller.toggleSkillAgent('beta', 'claude')
  await flushMicrotasks()
  releaseTarget()
  await check
  await flushMicrotasks()
  holdTarget = false
  // Still on the first workspace while the toggle runs.
  assert.deepEqual(listed, [remoteTarget.workspaceId])
  assert.equal(controller.getState().target?.workspaceId, remoteTarget.workspaceId)

  releaseToggle()
  await toggle
  await flushMicrotasks()
  await flushMicrotasks()
  assert.deepEqual(listed, [remoteTarget.workspaceId, other.workspaceId])
  controller.dispose()
})

test('inline tag editor validates, normalizes, saves, and refreshes', async () => {
  const sent: unknown[] = []
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return {
          ok: true,
          target: remoteTarget,
          result: makeList({ skills: [{ ...makeList().skills[0], tags: ['旧标签'] }] })
        }
      },
      'skills.setTags': (input) => {
        sent.push(input)
        return {
          ok: true,
          target: remoteTarget,
          result: { ok: true, command: 'tags', workspace: '/srv/w', library: LIB, name: 'alpha', tags: [], errors: [] }
        }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  controller.openTagEditor('alpha')
  controller.updateTagInput('a'.repeat(33))
  await controller.saveTags('alpha')
  assert.equal(sent.length, 0)
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('分类规则：每个分类 1–32 个字符'))

  controller.updateTagInput('00 通用辅助，04 网页与界面, 00 通用辅助')
  await controller.saveTags('alpha')
  assert.deepEqual(sent, [{ name: 'alpha', tags: ['00 通用辅助', '04 网页与界面'], workspaceId: remoteTarget.workspaceId }])
  assert.equal(listCalls, 2)
  assert.equal(controller.getState().editingTags, null)
  controller.dispose()
})

test('delete flow runs dry-run preview, cancels or confirms, and refreshes', async () => {
  const removeCalls: unknown[] = []
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: remoteTarget, result: makeList({ skills: [makeList().skills[0]] }) }
      },
      'skills.remove': (input) => {
        removeCalls.push(input)
        const dryRun = Boolean((input as { dryRun?: boolean } | undefined)?.dryRun)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'remove',
            workspace: '/srv/w',
            library: LIB,
            name: 'alpha',
            dryRun,
            workspaces: [
              { path: '/srv/proj-a', present: true, action: dryRun ? 'would_disable' : 'disabled' },
              { path: '/srv/proj-b', present: true, action: dryRun ? 'would_disable' : 'disabled' }
            ],
            trashedTo: dryRun ? null : `${LIB}/.trash/alpha-1`,
            errors: []
          }
        }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  await controller.startDelete('alpha')
  assert.deepEqual(removeCalls, [{ name: 'alpha', dryRun: true, workspaceId: remoteTarget.workspaceId }])
  assert.ok(
    renderPanelHtml(controller.getState(), TEST_ASSETS).includes(
      '删除 alpha？它会从 2 个 Bot / 项目中移除（proj-a、proj-b）'
    )
  )

  controller.cancelDelete()
  assert.equal(controller.getState().pendingDelete, null)

  await controller.startDelete('alpha')
  await controller.confirmDelete('alpha')
  assert.deepEqual(removeCalls, [
    { name: 'alpha', dryRun: true, workspaceId: remoteTarget.workspaceId },
    { name: 'alpha', dryRun: true, workspaceId: remoteTarget.workspaceId },
    { name: 'alpha', workspaceId: remoteTarget.workspaceId }
  ])
  assert.equal(listCalls, 2)
  controller.dispose()
})

// Regression (2026-12-24): an older server CLI answers a finished remove with ok:false when an
// unrelated skill has a global LINK_CONFLICT. The panel used to skip the reload, so the deleted
// card stayed and the next click failed with SKILL_NOT_FOUND.
function removeResult(overrides: Record<string, unknown>) {
  return {
    ok: false,
    command: 'remove',
    workspace: '/srv/w',
    library: LIB,
    name: 'alpha',
    dryRun: false,
    workspaces: [],
    trashedTo: `${LIB}/.trash/alpha-1`,
    errors: [],
    ...overrides
  }
}

function deleteHarness(removeReply: (dryRun: boolean) => unknown) {
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: remoteTarget, result: makeList() }
      },
      'skills.remove': (input) => removeReply(Boolean((input as { dryRun?: boolean } | undefined)?.dryRun))
    }
  })
  return { bridge, lists: () => listCalls }
}

const dryRunOk = {
  ok: true,
  target: remoteTarget,
  result: removeResult({ ok: true, dryRun: true, trashedTo: null })
}

test('delete reloads and stays quiet when an old CLI reports only unrelated conflicts', async () => {
  const conflict = { code: 'LINK_CONFLICT', message: 'Left user-modified global mirror untouched', name: 'beta' }
  const h = deleteHarness((dryRun) =>
    dryRun
      ? dryRunOk
      : { ok: false, target: remoteTarget, result: removeResult({ errors: [conflict] }), error: { code: 'LINK_CONFLICT', message: conflict.message } }
  )
  const controller = new PanelController(h.bridge)
  controller.start()
  await flushMicrotasks()
  await controller.startDelete('alpha')
  await controller.confirmDelete('alpha')
  assert.equal(h.lists(), 2)
  assert.equal(controller.getState().error, null)
  assert.equal(controller.getState().pendingDelete, null)
  assert.equal(controller.getState().pendingAction, null)
  controller.dispose()
})

test('delete reloads first, then shows a real error left after the skill was trashed', async () => {
  const h = deleteHarness((dryRun) =>
    dryRun
      ? dryRunOk
      : {
          ok: false,
          target: remoteTarget,
          // The worker drops `result` for old builds with empty workspaces; the error alone must not block the reload.
          result: removeResult({ errors: [{ code: 'IO_ERROR', message: 'meta.json write failed' }] }),
          error: { code: 'IO_ERROR', message: 'meta.json write failed' }
        }
  )
  const controller = new PanelController(h.bridge)
  controller.start()
  await flushMicrotasks()
  await controller.startDelete('alpha')
  await controller.confirmDelete('alpha')
  assert.equal(h.lists(), 2)
  assert.equal(controller.getState().error?.code, 'IO_ERROR')
  controller.dispose()
})

test('delete reloads after a timeout, since the server may have finished it', async () => {
  const h = deleteHarness((dryRun) =>
    dryRun ? dryRunOk : { ok: false, target: remoteTarget, error: { code: 'orca_cli_timeout', message: 'timed out' } }
  )
  const controller = new PanelController(h.bridge)
  controller.start()
  await flushMicrotasks()
  await controller.startDelete('alpha')
  await controller.confirmDelete('alpha')
  assert.equal(h.lists(), 2)
  assert.equal(controller.getState().error?.code, 'orca_cli_timeout')
  controller.dispose()
})

test('a definite delete failure does not reload', async () => {
  const h = deleteHarness((dryRun) =>
    dryRun
      ? dryRunOk
      : { ok: false, target: remoteTarget, error: { code: 'REMOVE_BLOCKED', message: 'mirror modified by user' } }
  )
  const controller = new PanelController(h.bridge)
  controller.start()
  await flushMicrotasks()
  await controller.startDelete('alpha')
  await controller.confirmDelete('alpha')
  assert.equal(h.lists(), 1)
  assert.equal(controller.getState().error?.code, 'REMOVE_BLOCKED')
  controller.dispose()
})

test('SKILL_NOT_FOUND on the delete preview reloads the list and explains it', async () => {
  const h = deleteHarness(() => ({
    ok: false,
    target: remoteTarget,
    error: { code: 'SKILL_NOT_FOUND', message: 'Skill "alpha" not found in library' }
  }))
  const controller = new PanelController(h.bridge)
  controller.start()
  await flushMicrotasks()
  await controller.startDelete('alpha')
  assert.equal(h.lists(), 2)
  assert.equal(controller.getState().error?.code, 'SKILL_NOT_FOUND')
  assert.equal(controller.getState().pendingAction, null)
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('该 Skill 已不在技能库中'))
  controller.dispose()
})

test('saving tags treats an old CLI conflict-only failure as saved and reloads', async () => {
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: remoteTarget, result: makeList() }
      },
      'skills.setTags': () => ({
        ok: false,
        target: remoteTarget,
        error: { code: 'LINK_CONFLICT', message: 'Left user-modified global mirror untouched' }
      })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  controller.openTagEditor('alpha')
  controller.updateTagInput('x')
  await controller.saveTags('alpha')
  assert.equal(listCalls, 2)
  assert.equal(controller.getState().error, null)
  assert.equal(controller.getState().editingTags, null)
  controller.dispose()
})

test('two-step update flow: check throttle, behind badge button, up-to-date check icon, update commits, dirty error, reloading', async () => {
  let checkCalls = 0
  let behindCount = 2
  const makeCheckRes = () => ({
    root: '/repo',
    branch: 'main',
    head: 'abc1234',
    upstream: 'origin/main',
    behind: behindCount,
    ahead: 0,
    dirty: false
  })

  // Fresh open -> auto-checks once and reveals accent update button with count badge
  const bridge1 = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.checkUpdate': () => {
        checkCalls += 1
        return { ok: true, result: makeCheckRes() }
      },
      'plugin.update': () => ({
        ok: true,
        result: {
          updated: true,
          from: 'abc1234',
          to: 'def5678',
          commits: [{ hash: 'def5678', subject: 'feat: custom html panel' }]
        }
      })
    }
  })
  const ctrl1 = new PanelController(bridge1)
  ctrl1.start()
  await flushMicrotasks()
  assert.equal(checkCalls, 1)

  const availHtml = renderPanelHtml(ctrl1.getState(), TEST_ASSETS)
  assert.ok(availHtml.includes('abc1234'))
  assert.ok(availHtml.includes('data-action="run-update"'))
  assert.ok(availHtml.includes('title="更新到最新版"'))
  assert.ok(!availHtml.includes('update-count'))
  assert.ok(!availHtml.includes('title="已是最新"'))

  // Step 2: run update -> commits shown, behind resets to 0, update button disappears
  await ctrl1.updatePlugin()
  const updatedHtml = renderPanelHtml(ctrl1.getState(), TEST_ASSETS)
  assert.ok(updatedHtml.includes('已更新：abc1234 → def5678'))
  assert.ok(updatedHtml.includes('feat: custom html panel'))
  assert.ok(!updatedHtml.includes('data-action="run-update"'))
  assert.ok(updatedHtml.includes('title="已是最新"'))
  ctrl1.dispose()

  // Cached check 1 hour ago -> auto-check throttled, up-to-date check icon shown, manual check still runs
  const nowMs = 1_700_000_000_000
  behindCount = 0
  const bridge2 = createMockBridge({
    storage: {
      [UPDATE_CHECK_STORAGE_KEY]: {
        checkedAt: nowMs - 60 * 60 * 1000,
        result: makeCheckRes()
      }
    },
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.checkUpdate': () => {
        checkCalls += 1
        return { ok: true, result: { ...makeCheckRes(), behind: 1 } }
      }
    }
  })
  const ctrl2 = new PanelController(bridge2, undefined, () => nowMs)
  ctrl2.start()
  await flushMicrotasks()
  assert.equal(checkCalls, 1) // Throttled on open
  assert.ok(renderPanelHtml(ctrl2.getState(), TEST_ASSETS).includes('title="已是最新"'))

  // Manual 检查更新 runs immediately and reveals update button
  await ctrl2.checkPluginUpdate({ silent: false })
  assert.equal(checkCalls, 2)
  assert.ok(renderPanelHtml(ctrl2.getState(), TEST_ASSETS).includes('title="更新到最新版"'))
  ctrl2.dispose()

  // Dirty repo error & reload-in-flight rejection
  const bridge3 = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.update': () => ({
        ok: false,
        error: {
          code: 'plugin_repo_dirty',
          message: 'Local changes exist.',
          output: 'plugin/src/panel.ts\nREADME.md'
        }
      })
    }
  })
  const ctrl3 = new PanelController(bridge3)
  ctrl3.start({ skipInitialLoad: true })
  await ctrl3.updatePlugin()
  const dirtyHtml = renderPanelHtml(ctrl3.getState(), TEST_ASSETS)
  assert.ok(dirtyHtml.includes('本地插件仓库有未提交的改动'))
  assert.ok(dirtyHtml.includes('plugin/src/panel.ts'))
  ctrl3.dispose()

  const bridge4 = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.update': () => {
        throw hostError('unavailable', 'Worker reloading')
      }
    }
  })
  const ctrl4 = new PanelController(bridge4)
  ctrl4.start({ skipInitialLoad: true })
  await ctrl4.updatePlugin()
  assert.ok(
    renderPanelHtml(ctrl4.getState(), TEST_ASSETS).includes(
      '插件正在重新加载，请稍候再打开面板查看'
    )
  )
  ctrl4.dispose()
})

test('categoryColorIndex: numbered categories get their own fixed colour, stable for others', async () => {
  const { categoryColorIndex } = await import('./messages')
  const indexes = ['00 通用辅助', '03 笔记与知识', '04 网页与界面', '06 系统学习'].map(categoryColorIndex)
  assert.deepEqual(indexes, [0, 3, 4, 6])
  assert.equal(new Set(indexes).size, 4)
  assert.equal(categoryColorIndex('自定义'), categoryColorIndex('自定义'))
})

test('switching workspaces keeps the known server name while the new list loads', async () => {
  const other: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/ppt-master', name: 'main', path: '/srv/ppt-master' }
  let focused = remoteTarget
  let releaseList: (() => void) | undefined
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': async () => {
        listCalls += 1
        if (listCalls > 1) await new Promise<void>((resolve) => { releaseList = resolve })
        return { ok: true, target: focused, result: makeList() }
      },
      // The quick check answers with the id only, no server.
      'skills.target': () => ({ ok: true, target: { ...focused, environment: null, environmentName: null } })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  for (let i = 0; i < 6; i += 1) await flushMicrotasks()
  assert.equal(controller.getState().target?.environmentName, remoteTarget.environmentName)

  focused = other
  bridge.emit('workspace.changed', { context: { branch: 'main', displayName: 'main', terminals: [] } })
  for (let i = 0; i < 6; i += 1) await flushMicrotasks()
  try {
    assert.equal(controller.getState().target?.workspaceId, other.workspaceId)
    assert.equal(controller.getState().target?.environmentName, remoteTarget.environmentName)
  } finally {
    releaseList?.()
    controller.dispose()
  }
})

test('install from GitHub: check a link, pick skills, confirm an overwrite, then reload the list', async () => {
  const received: { name: string; input: unknown }[] = []
  const source = {
    owner: 'acme',
    repo: 'pack',
    ref: null,
    path: '',
    url: 'https://github.com/acme/pack',
    commit: 'c'.repeat(40)
  }
  const candidate = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    displayName: name,
    description: `${name} desc`,
    path: `skills/${name}`,
    fileCount: 1,
    totalBytes: 10,
    exists: false,
    problem: null,
    ...extra
  })
  let listCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return {
          ok: true,
          target: remoteTarget,
          result: makeListResultFixture('/srv/w', LIB, [
            makeSkillFixture('/srv/w', LIB, 'beta', { description: 'desc', agents: [] })
          ])
        }
      },
      'skills.installScan': (input) => {
        received.push({ name: 'skills.installScan', input })
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'install',
            phase: 'scan',
            workspace: '/srv/w',
            library: LIB,
            token: 'f'.repeat(24),
            source,
            truncated: false,
            errors: [],
            candidates: [
              candidate('fresh'),
              candidate('beta', { exists: true }),
              candidate('huge', { problem: { code: 'IMPORT_TOO_LARGE', message: 'too big' } })
            ]
          }
        }
      },
      'skills.install': (input) => {
        received.push({ name: 'skills.install', input })
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'install',
            phase: 'install',
            workspace: '/srv/w',
            library: LIB,
            installed: [
              { name: 'fresh', path: 'skills/fresh', replaced: false, trashedPath: null, fileCount: 1 },
              { name: 'beta', path: 'skills/beta', replaced: true, trashedPath: '/t', fileCount: 1 }
            ],
            failed: [],
            errors: []
          }
        }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-action="open-install" title="搜索 skills.sh 或从 GitHub 安装"'))
  assert.ok(!html.includes('class="install-box"'))

  controller.openInstall()
  controller.updateInstallUrl('  https://github.com/acme/pack ')
  await controller.scanInstall()
  assert.deepEqual(received[0], {
    name: 'skills.installScan',
    input: { url: 'https://github.com/acme/pack', workspaceId: remoteTarget.workspaceId }
  })
  // New skills are ticked; an existing one is offered but not ticked; a broken one cannot be.
  assert.deepEqual(controller.getState().install?.selected, ['fresh'])
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('acme/pack · ccccccc · 找到 3 个'))
  assert.ok(html.includes('data-action="install-pick" data-name="fresh" checked'))
  assert.ok(html.includes('data-action="install-pick" data-name="huge" disabled'))
  assert.ok(html.includes('已存在'))
  assert.ok(html.includes('超过 50 MiB'))
  assert.ok(html.includes('>安装 1 个</button>'))
  assert.ok(!html.includes('将覆盖'))

  controller.toggleInstallPick('huge')
  assert.deepEqual(controller.getState().install?.selected, ['fresh'])
  controller.toggleInstallPick('beta')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('将覆盖库里已有的 beta'))
  assert.ok(html.includes('覆盖并安装 2 个'))

  const before = listCalls
  await controller.installSelected()
  assert.deepEqual(received[1], {
    name: 'skills.install',
    input: { token: 'f'.repeat(24), names: ['fresh', 'beta'], replace: true, workspaceId: remoteTarget.workspaceId }
  })
  assert.equal(listCalls, before + 1)
  const state = controller.getState()
  assert.equal(state.install, null)
  assert.equal(state.pendingAction, null)
  html = renderPanelHtml(state, TEST_ASSETS)
  assert.ok(html.includes('已安装 fresh、beta，在下方列表里按 Agent 开启。'))
  controller.dismissInstallNotice()
  assert.equal(controller.getState().installNotice, null)
  controller.dispose()
})

test('install from GitHub: a failed check shows the error inside the box, and editing the link clears it', async () => {
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, [])
      }),
      'skills.installScan': () => ({
        ok: false,
        target: remoteTarget,
        error: { code: 'REPO_NOT_FOUND', message: 'nope' }
      })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  controller.openInstall()
  controller.updateInstallUrl('https://github.com/acme/missing')
  await controller.scanInstall()
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('找不到这个仓库'))
  assert.equal(controller.getState().error, null)
  controller.updateInstallUrl('https://github.com/acme/other')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!html.includes('找不到这个仓库'))
  controller.closeInstall()
  assert.equal(controller.getState().install, null)
  controller.dispose()
})

test('section folding is remembered in plugin storage and restored on the next open', async () => {
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'on-one', { agents: ['claude'] }),
    makeSkillFixture('/srv/w', LIB, 'off-one', { agents: [] })
  ])
  const bridge = createMockBridge({
    requests: { 'skills.list': () => ({ ok: true, target: remoteTarget, result: list }) }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  assert.deepEqual(controller.getState().collapsedSections, { global: true, enabled: false, disabled: false })

  controller.toggleSection('disabled')
  await flushMicrotasks()
  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-skill="on-one"'))
  assert.ok(!html.includes('data-skill="off-one"'))
  assert.ok(html.includes('data-section="disabled" aria-expanded="false"'))
  assert.deepEqual(bridge.stored.get(COLLAPSED_SECTIONS_STORAGE_KEY), { global: true, enabled: false, disabled: true })
  controller.dispose()

  const reopened = new PanelController(
    createMockBridge({
      requests: { 'skills.list': () => ({ ok: true, target: remoteTarget, result: list }) },
      storage: { [COLLAPSED_SECTIONS_STORAGE_KEY]: { global: false, enabled: true, disabled: 'x' } }
    })
  )
  reopened.start()
  await flushMicrotasks()
  // Bad values fall back to the default.
  assert.deepEqual(reopened.getState().collapsedSections, { global: false, enabled: true, disabled: false })
  reopened.dispose()
})

test('categories can be reordered by drag and the order is persisted across reloads', async () => {
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 's1', { tags: ['通用辅助'] }),
    makeSkillFixture('/srv/w', LIB, 's2', { tags: ['笔记与知识'] }),
    makeSkillFixture('/srv/w', LIB, 's3', { tags: ['系统学习'] })
  ])
  const bridge = createMockBridge({
    requests: { 'skills.list': () => ({ ok: true, target: remoteTarget, result: list }) }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  const chipOrder = (html: string) =>
    [...html.matchAll(/data-category-chip="([^"]+)"/g)].map((m) => m[1])

  const initial = chipOrder(renderPanelHtml(controller.getState(), TEST_ASSETS))
  assert.equal(initial.length, 3)

  controller.reorderCategory(initial[2], initial[0])
  await flushMicrotasks()
  const reordered = chipOrder(renderPanelHtml(controller.getState(), TEST_ASSETS))
  assert.deepEqual(reordered, [initial[2], initial[0], initial[1]])
  assert.deepEqual(bridge.stored.get(CATEGORY_ORDER_STORAGE_KEY), reordered)
  controller.dispose()

  // Reopen with saved order: the order is restored and a new category appends at the end.
  const listWithNew = makeListResultFixture('/srv/w', LIB, [
    ...list.skills,
    makeSkillFixture('/srv/w', LIB, 's4', { tags: ['网页与界面'] })
  ])
  const reopened = new PanelController(
    createMockBridge({
      requests: { 'skills.list': () => ({ ok: true, target: remoteTarget, result: listWithNew }) },
      storage: { [CATEGORY_ORDER_STORAGE_KEY]: reordered }
    })
  )
  reopened.start()
  await flushMicrotasks()
  assert.deepEqual(chipOrder(renderPanelHtml(reopened.getState(), TEST_ASSETS)), [
    ...reordered,
    '网页与界面'
  ])
  reopened.dispose()
})

test('right-click context menu opens inline rename and renames global category cleanly', async () => {
  const calls: { name: string; input: unknown }[] = []
  let skills = [
    makeSkillFixture('/srv/w', LIB, 'a', { tags: ['00 通用辅助', '其他'], global: true }),
    makeSkillFixture('/srv/w', LIB, 'b', { tags: ['00 通用辅助'], global: true }),
    makeSkillFixture('/srv/w', LIB, 'c', { tags: ['笔记与知识'] })
  ]
  let globalCategories = ['00 通用辅助']
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeListResultFixture('/srv/w', LIB, skills, { globalCategories })
      }),
      'skills.setGlobalCategory': (input) => {
        calls.push({ name: 'skills.setGlobalCategory', input })
        const { category, global } = input as { category: string; global: boolean }
        globalCategories = global
          ? [...new Set([...globalCategories, category])]
          : globalCategories.filter((c) => c !== category)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'global',
            action: 'set',
            workspace: '/srv/w',
            library: LIB,
            globalCategories,
            linked: [],
            removed: [],
            conflicts: [],
            workspacesCleaned: [],
            errors: []
          }
        }
      },
      'skills.setTags': (input) => {
        calls.push({ name: 'skills.setTags', input })
        const { name, tags } = input as { name: string; tags: string[] }
        skills = skills.map((s) => (s.name === name ? { ...s, tags } : s))
        return {
          ok: true,
          target: remoteTarget,
          result: { ok: true, command: 'tags', workspace: '/srv/w', library: LIB, name, tags, errors: [] }
        }
      }
    }
  })

  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  controller.selectCategory('00 通用辅助')
  controller.openCategoryMenu('00 通用辅助', 40, 80)
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('class="cat-context-menu"'))
  assert.ok(html.includes('data-action="start-rename-category" data-tag="00 通用辅助"'))
  assert.ok(html.includes('取消全局'))

  controller.startCategoryRename('00 通用辅助')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-action="rename-category-input"'))
  assert.ok(!html.includes('class="cat-context-menu"'))

  // Invalid name (contains comma) shows inline error without calling server.
  controller.updateCategoryRenameInput('坏,名字')
  await controller.saveCategoryRename()
  assert.equal(calls.length, 0)
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('不能包含逗号或换行'))

  // Valid rename: enables new global first, updates both skills, then disables old global.
  controller.updateCategoryRenameInput('通用辅助')
  await controller.saveCategoryRename()

  assert.deepEqual(calls, [
    { name: 'skills.setGlobalCategory', input: { category: '通用辅助', global: true, workspaceId: remoteTarget.workspaceId } },
    { name: 'skills.setTags', input: { name: 'a', tags: ['通用辅助', '其他'], workspaceId: remoteTarget.workspaceId } },
    { name: 'skills.setTags', input: { name: 'b', tags: ['通用辅助'], workspaceId: remoteTarget.workspaceId } },
    { name: 'skills.setGlobalCategory', input: { category: '00 通用辅助', global: false, workspaceId: remoteTarget.workspaceId } }
  ])
  assert.equal(controller.getState().selectedTag, '通用辅助')
  assert.equal(controller.getState().renamingCategory, null)
  assert.ok((bridge.stored.get(CATEGORY_ORDER_STORAGE_KEY) as string[]).includes('通用辅助'))
  assert.ok(!(bridge.stored.get(CATEGORY_ORDER_STORAGE_KEY) as string[]).includes('00 通用辅助'))
  controller.dispose()
})

test('selecting a category always starts with all sections expanded without altering the All-view fold state', async () => {
  const list = makeListResultFixture(
    '/srv/w',
    LIB,
    [
      makeSkillFixture('/srv/w', LIB, 'g1', { tags: ['通用辅助'], global: true }),
      makeSkillFixture('/srv/w', LIB, 'off1', { tags: ['网页与界面'], agents: [] })
    ],
    { globalCategories: ['通用辅助'] }
  )
  const bridge = createMockBridge({
    requests: { 'skills.list': () => ({ ok: true, target: remoteTarget, result: list }) }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  // In "全部", global is collapsed by default; user also collapses disabled.
  controller.toggleSection('disabled')
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!html.includes('data-skill="g1"'))
  assert.ok(!html.includes('data-skill="off1"'))

  // Selecting a category expands its sections automatically.
  controller.selectCategory('网页与界面')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-skill="off1"'))
  assert.ok(html.includes('data-section="disabled" aria-expanded="true"'))

  // Folding inside a category is transient and does not touch the saved "全部" state.
  controller.toggleSection('disabled')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!html.includes('data-skill="off1"'))

  // Selecting the global category also starts expanded.
  controller.selectCategory('通用辅助')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-skill="g1"'))
  assert.ok(html.includes('data-section="global" aria-expanded="true"'))

  // Returning to "全部" restores the saved fold state.
  controller.selectCategory(null)
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!html.includes('data-skill="g1"'))
  assert.ok(!html.includes('data-skill="off1"'))
  controller.dispose()
})

test('skill cards show a distilled one-line summary, expand full description on click, and support custom summaries', async () => {
  const fullDesc =
    'Recursively deep-dive into a concept. AI explains, identifies deeper sub-topics, and lets you choose your own depth direction.'
  let setTagsCalls = 0
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'explain', {
      tags: ['系统学习'],
      description: fullDesc
    })
  ])
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
      'skills.setTags': () => {
        setTagsCalls += 1
        return { ok: true, target: remoteTarget, result: { ok: true, command: 'tags', workspace: '/srv/w', library: LIB, name: 'explain', tags: ['系统学习'], errors: [] } }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  // Distilled first sentence is shown as a clean one-line summary.
  assert.ok(html.includes('<p class="skill-summary" title="' + fullDesc + '">Recursively deep-dive into a concept</p>'))
  assert.ok(!html.includes('class="skill-desc"'))

  // Clicking title expands full description.
  controller.toggleSkillDescription('explain')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes(`<p class="skill-desc">${fullDesc}</p>`))
  assert.ok(html.includes('aria-expanded="true"'))

  controller.toggleSkillDescription('explain')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!html.includes('class="skill-desc"'))

  // Editing only the summary saves locally without calling skills.setTags.
  controller.openTagEditor('explain')
  controller.updateSummaryInput('递归深入讲解一个概念')
  await controller.saveTags('explain')
  assert.equal(setTagsCalls, 0)
  assert.deepEqual(bridge.stored.get(SKILL_SUMMARIES_STORAGE_KEY), { explain: '递归深入讲解一个概念' })
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('>递归深入讲解一个概念</p>'))
  controller.dispose()
})

test('header trash button shows badge count and drawer supports restore, overwrite confirm, delete confirm, and empty', async () => {
  const trashItems = [
    {
      id: 'alpha-20261216T083000Z',
      name: 'alpha',
      displayName: 'Alpha',
      description: 'First deleted skill',
      trashedAt: '2026-12-16T08:30:00.000Z',
      reason: 'remove',
      tags: ['00 通用辅助'],
      fileCount: 2,
      existsInLibrary: false
    },
    {
      id: 'beta-20261216T082500Z',
      name: 'beta',
      displayName: 'Beta',
      description: 'Conflicting deleted skill',
      trashedAt: '2026-12-16T08:25:00.000Z',
      reason: 'replace',
      tags: [],
      fileCount: 1,
      existsInLibrary: true
    }
  ]

  let currentTrash = [...trashItems]
  const restoredCalls: { id: string; replace?: boolean }[] = []
  const deletedCalls: string[] = []
  let emptiedCount = 0

  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: {
          ...makeListResultFixture('/srv/w', LIB, [makeSkillFixture('/srv/w', LIB, 'beta', { description: 'Current beta' })]),
          trashCount: currentTrash.length
        }
      }),
      'skills.trashList': () => ({
        ok: true,
        target: remoteTarget,
        result: {
          ok: true,
          command: 'trash',
          action: 'list',
          workspace: '/srv/w',
          library: LIB,
          items: [...currentTrash],
          errors: []
        }
      }),
      'skills.trashRestore': (input) => {
        const req = input as { id: string; replace?: boolean }
        restoredCalls.push(req)
        const item = currentTrash.find((i) => i.id === req.id)
        currentTrash = currentTrash.filter((i) => i.id !== req.id)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'trash',
            action: 'restore',
            workspace: '/srv/w',
            library: LIB,
            id: req.id,
            name: item?.name ?? req.id,
            replaced: req.replace === true,
            trashedPath: null,
            tags: item?.tags ?? [],
            errors: []
          }
        }
      },
      'skills.trashDelete': (input) => {
        const req = input as { id: string }
        deletedCalls.push(req.id)
        const item = currentTrash.find((i) => i.id === req.id)
        currentTrash = currentTrash.filter((i) => i.id !== req.id)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'trash',
            action: 'delete',
            workspace: '/srv/w',
            library: LIB,
            id: req.id,
            name: item?.name ?? req.id,
            errors: []
          }
        }
      },
      'skills.trashEmpty': () => {
        const deletedIds = currentTrash.map((i) => i.id)
        emptiedCount += deletedIds.length
        currentTrash = []
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'trash',
            action: 'empty',
            workspace: '/srv/w',
            library: LIB,
            deletedCount: deletedIds.length,
            deletedIds,
            errors: []
          }
        }
      }
    }
  })

  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  // The ⋯ button displays badge count 2 from list.trashCount before the drawer or menu is opened
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-action="toggle-more" title="更多 · 回收站（2 个已删除）"'))
  assert.ok(html.includes('<span class="icon-btn-badge" aria-hidden="true">2</span>'))
  assert.ok(!html.includes('class="trash-box"'))

  // Open trash drawer -> loads items
  await controller.openTrash()
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('class="trash-box"'))
  assert.ok(html.includes('alpha'))
  assert.ok(html.includes('00 通用辅助'))
  assert.ok(html.includes('库中已有同名'))
  assert.ok(html.includes('覆盖备份'))

  // Direct restore for non-conflicting item (alpha)
  await controller.requestTrashRestore('alpha-20261216T083000Z')
  assert.deepEqual(restoredCalls, [{ id: 'alpha-20261216T083000Z', workspaceId: remoteTarget.workspaceId }])
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('已从回收站还原「alpha」'))
  assert.ok(html.includes('<span class="icon-btn-badge" aria-hidden="true">1</span>'))

  // Conflicting item (beta) asks for overwrite confirmation first
  await controller.requestTrashRestore('beta-20261216T082500Z')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-role="trash-restore-confirm"'))
  assert.equal(restoredCalls.length, 1)

  // Cancel confirm, then request permanent delete confirm & execute
  controller.cancelTrashConfirm()
  controller.requestTrashDelete('beta-20261216T082500Z')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-role="trash-delete-confirm"'))
  await controller.confirmTrashDelete('beta-20261216T082500Z')
  assert.deepEqual(deletedCalls, ['beta-20261216T082500Z'])
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('回收站为空'))
  assert.ok(!html.includes('icon-btn-badge'))

  // Re-populate and test empty confirm flow
  currentTrash = [...trashItems]
  await controller.openTrash()
  controller.requestTrashEmpty()
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-role="trash-empty-confirm"'))
  await controller.confirmTrashEmpty()
  assert.equal(emptiedCount, 2)
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('已清空回收站，永久删除 2 个 Skill'))

  controller.dispose()
})

test('trash restore switches to overwrite confirm when SKILL_EXISTS is returned for stale existsInLibrary', async () => {
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: { ...makeListResultFixture('/srv/w', LIB, []), trashCount: 1 }
      }),
      'skills.trashList': () => ({
        ok: true,
        target: remoteTarget,
        result: {
          ok: true,
          command: 'trash',
          action: 'list',
          workspace: '/srv/w',
          library: LIB,
          items: [
            {
              id: 'gamma-20261216T083000Z',
              name: 'gamma',
              trashedAt: '2026-12-16T08:30:00.000Z',
              existsInLibrary: false
            }
          ],
          errors: []
        }
      }),
      'skills.trashRestore': () => ({
        ok: false,
        target: remoteTarget,
        result: {
          ok: false,
          command: 'trash',
          action: 'restore',
          workspace: '/srv/w',
          library: LIB,
          id: 'gamma-20261216T083000Z',
          name: 'gamma',
          replaced: false,
          trashedPath: null,
          tags: [],
          errors: [{ code: 'SKILL_EXISTS', message: 'already exists' }]
        },
        error: { code: 'SKILL_EXISTS', message: 'already exists' }
      })
    }
  })

  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  await controller.openTrash()
  await controller.requestTrashRestore('gamma-20261216T083000Z')

  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-role="trash-restore-confirm"'))
  assert.equal(controller.getState().trash?.error, null)
  assert.equal(controller.getState().trash?.items?.[0].existsInLibrary, true)
  controller.dispose()
})

test('clicking a skill category badge opens a picker; choosing a category moves the skill via skills.setTags', async () => {
  let tagsOnServer: Record<string, string[]> = {
    alpha: ['00 通用辅助', '04 网页与界面'],
    beta: ['05 图解与架构'],
    gamma: []
  }
  const listNow = () =>
    makeList({
      skills: makeList().skills.map((s) => ({ ...s, tags: tagsOnServer[s.name] ?? [] }))
    })
  const setTagsCalls: unknown[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: listNow() }),
      'skills.setTags': (input) => {
        setTagsCalls.push(input)
        const { name, tags } = input as { name: string; tags: string[] }
        tagsOnServer = { ...tagsOnServer, [name]: tags }
        return { ok: true, target: remoteTarget, result: { ok: true, command: 'tags', errors: [] } }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('data-action="open-skill-category" data-skill="beta" data-tag="05 图解与架构"'))
  assert.ok(!html.includes('skill-cat-picker'))

  controller.openSkillCategoryMenu('beta', '05 图解与架构')
  const menuHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  // The picker is rendered inline, inside beta's own card, so it scrolls with the card.
  const betaCard = menuHtml.slice(
    menuHtml.indexOf('<article class="skill-card skill-card--open" data-skill="beta"'),
    menuHtml.indexOf('</article>', menuHtml.indexOf('data-skill="beta"'))
  )
  assert.ok(betaCard.includes('skill-cat-picker'))
  assert.equal(menuHtml.split('class="skill-cat-picker"').length - 1, 1)
  assert.ok(menuHtml.includes('aria-expanded="true"'))
  // Every known category is offered; the current one is checked and disabled.
  assert.ok(menuHtml.includes('data-action="move-skill-category" data-skill="beta" data-from="05 图解与架构" data-tag="04 网页与界面"'))
  assert.ok(menuHtml.includes('data-action="move-skill-category" data-skill="beta" data-from="05 图解与架构" data-tag="00 通用辅助"'))
  assert.ok(/aria-checked="true"[^>]*data-tag="05 图解与架构" title="当前分类" disabled/.test(menuHtml))

  // Opening the tag editor (the 新分类 chip) folds the picker away.
  controller.openTagEditor('beta')
  assert.equal(controller.getState().skillCategoryMenu, null)
  controller.cancelTagEditor()

  await controller.moveSkillToCategory('beta', '05 图解与架构', '04 网页与界面')
  assert.deepEqual(setTagsCalls, [{ name: 'beta', tags: ['04 网页与界面'], workspaceId: remoteTarget.workspaceId }])
  assert.equal(controller.getState().skillCategoryMenu, null)
  assert.deepEqual(
    controller.getState().list?.skills.find((s) => s.name === 'beta')?.tags,
    ['04 网页与界面']
  )

  // Moving into a category the skill already has just drops the old one; other tags stay in place.
  await controller.moveSkillToCategory('alpha', '00 通用辅助', '04 网页与界面')
  assert.deepEqual(setTagsCalls[1], { name: 'alpha', tags: ['04 网页与界面'], workspaceId: remoteTarget.workspaceId })

  // Same category is a no-op.
  await controller.moveSkillToCategory('beta', '04 网页与界面', '04 网页与界面')
  assert.equal(setTagsCalls.length, 2)

  // A skill without categories shows a 未分类 badge; picking a category adds it.
  const uncatHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(uncatHtml.includes('data-action="open-skill-category" data-skill="gamma" data-tag=""'))
  assert.ok(uncatHtml.includes('<span class="tag-badge-text">未分类</span><span class="tag-badge-caret"'))
  assert.ok(!uncatHtml.includes('data-skill="beta" data-tag="" '))
  controller.openSkillCategoryMenu('gamma', '')
  const uncatMenu = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(!uncatMenu.includes('aria-checked="true"'))
  await controller.moveSkillToCategory('gamma', '', '04 网页与界面')
  assert.deepEqual(setTagsCalls[2], { name: 'gamma', tags: ['04 网页与界面'], workspaceId: remoteTarget.workspaceId })
  assert.ok(!renderPanelHtml(controller.getState(), TEST_ASSETS).includes('data-skill="gamma" data-tag=""'))
  controller.dispose()
})

test('footer update buttons turn into their own spinner while busy, with no spinner beside them', () => {
  const base = createInitialState()
  const withCheck = {
    ...base,
    updateCheck: {
      checkedAt: 0,
      result: { root: '/r', branch: 'main', head: 'abc1234', upstream: 'origin/main', behind: 2, ahead: 0, dirty: false }
    }
  } as typeof base
  const footerOf = (html: string) => html.slice(html.indexOf('<footer'))

  const idle = footerOf(renderPanelHtml(withCheck, TEST_ASSETS))
  assert.ok(!idle.includes('header-spinner'))
  assert.ok(!idle.includes('class="spinner"'))

  const checking = footerOf(renderPanelHtml({ ...withCheck, updateChecking: true }, TEST_ASSETS))
  assert.ok(!checking.includes('header-spinner'))
  assert.ok(/data-action="check-update"[^>]*disabled><span class="spinner"/.test(checking))
  assert.ok(!/data-action="run-update"[^>]*disabled><span class="spinner"/.test(checking))

  const updating = footerOf(renderPanelHtml({ ...withCheck, updateBusy: true }, TEST_ASSETS))
  assert.ok(/data-action="run-update"[^>]*disabled><span class="spinner"/.test(updating))
  assert.ok(!/data-action="check-update"[^>]*disabled><span class="spinner"/.test(updating))
})

test('narrow sidebar reflow keeps agent controls outside skill-row-1 and expands full skill title', () => {
  const list = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'architecture-diagram', {
      description: 'Create validated architecture, workflow, and system diagrams in Mermaid or SVG.',
      tags: ['02 图解绘制', 'Test category'],
      agents: ['claude', 'antigravity']
    }),
    makeSkillFixture('/srv/w', LIB, 'global-helper', {
      description: 'Global helper skill',
      tags: ['00 通用辅助', 'Test category'],
      global: true
    })
  ])
  const state = {
    ...createInitialState(),
    collapsedSections: { global: false, enabled: false, disabled: false },
    target: remoteTarget,
    selectedTag: 'Test category',
    list
  }

  const collapsedHtml = renderPanelHtml(state, TEST_ASSETS)
  // Agent controls sit after .skill-row-3 as a direct child of .skill-card so narrow sidebars
  // can pair Category (left) with Agent controls (right) without squeezing the title on row 1.
  assert.ok(
    /<article class="skill-card" data-skill="architecture-diagram">[\s\S]*?<div class="skill-row-1">[\s\S]*?<div class="card-actions">[\s\S]*?<\/div>\s*<\/div>\s*<p class="skill-summary"[\s\S]*?<div class="skill-row-3">[\s\S]*?<\/div>\s*<div class="agent-controls">/.test(
      collapsedHtml
    )
  )
  // Global cards get the --global modifier so their header spans the full card width.
  assert.ok(collapsedHtml.includes('class="skill-card skill-card--global" data-skill="global-helper"'))
  // Hover tooltip on the title always starts with the full skill name.
  assert.ok(
    collapsedHtml.includes(
      'title="architecture-diagram\nCreate validated architecture, workflow, and system diagrams in Mermaid or SVG."'
    )
  )

  // Expanding a skill adds --expanded so very long titles can wrap cleanly too.
  const expandedHtml = renderPanelHtml({ ...state, expandedSkills: ['architecture-diagram'] }, TEST_ASSETS)
  assert.ok(expandedHtml.includes('class="skill-card skill-card--expanded" data-skill="architecture-diagram"'))

  // Responsive container query rules for narrow sidebars are present.
  assert.match(PANEL_STYLES, /container-name:\s*skill-list;/)
  assert.match(PANEL_STYLES, /@container skill-list \(max-width:\s*360px\)/)
  assert.match(PANEL_STYLES, /\.skill-card--expanded \.skill-title\s*\{[^}]*white-space:\s*normal;/)
})

// v1.1.0: installed from Orca's plugin catalog -> Orca updates it, so the panel never runs its
// git check and the footer shows only the version.
test('catalog install shows the version only and skips the git update check', async () => {
  let checkCalls = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.info': () => ({ selfUpdate: false, version: '1.1.0' }),
      'plugin.checkUpdate': () => {
        checkCalls += 1
        return { ok: false, error: { code: 'plugin_managed_by_orca', message: 'managed' } }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  await controller.checkPluginUpdate({ silent: false })

  assert.equal(checkCalls, 0)
  const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('v1.1.0'))
  assert.ok(html.includes('由 Orca 插件市场自动更新'))
  assert.ok(!html.includes('data-action="check-update"'))
  assert.ok(!html.includes('data-action="run-update"'))
  controller.dispose()
})

// A git failure names its likely cause from git's output instead of one vague sentence.
test('gitFailureHint tells a network failure from a sign-in failure', () => {
  const tls =
    "fatal: unable to access 'https://github.com/klaycuwy/skill-loadout.git/': schannel: failed to receive handshake, SSL/TLS connection failed"
  assert.equal(gitFailureHint(tls), '连接 GitHub 失败，请检查网络或代理后重试。')
  assert.equal(
    gitFailureHint("fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com"),
    '连接 GitHub 失败，请检查网络或代理后重试。'
  )
  assert.match(
    gitFailureHint("fatal: could not read Username for 'https://github.com': terminal prompts disabled"),
    /登录凭据/
  )
  assert.match(gitFailureHint('remote: Repository not found.'), /登录凭据/)
  assert.equal(gitFailureHint('error: something else'), '拉取更新时发生错误，请查看详细信息。')
  const formatted = formatSkillError({ code: 'git_failed', message: 'git fetch failed (exit 128).', output: tls })
  assert.equal(formatted.message, '连接 GitHub 失败，请检查网络或代理后重试。')
  assert.equal(formatted.detailsText, tls)
})

// ---- Language: the panel follows Orca's locale (window.orca.locale) ----

test('langFromLocale: every Chinese variant is Chinese, everything else English, unknown stays Chinese', () => {
  for (const locale of ['zh', 'zh-CN', 'zh-Hans', 'zh-TW', 'zh_HK', 'ZH-cn']) {
    assert.equal(langFromLocale(locale), 'zh', locale)
  }
  for (const locale of ['en', 'en-US', 'ja-JP', 'de', 'fr-FR', 'zhx']) {
    assert.equal(langFromLocale(locale), 'en', locale)
  }
  // No window.orca (tests, scripts): keep the original Chinese UI.
  assert.equal(langFromLocale(undefined), 'zh')
  assert.equal(langFromLocale(''), 'zh')
})

/** Runs `fn` in English and always switches back, so other tests keep seeing Chinese. */
async function inEnglish(fn: () => void | Promise<void>): Promise<void> {
  const before = getLang()
  setLang('en')
  try {
    await fn()
  } finally {
    setLang(before)
  }
}

const CJK = /[\u4e00-\u9fff]/

test('English: messages and errors have no Chinese left', async () => {
  await inEnglish(() => {
    assert.equal(formatTargetLine(localTarget), 'This computer')
    assert.equal(formatTargetLine(remoteTarget), 'Server my-server')
    assert.equal(formatAgentTooltip('Claude', true), 'Claude: on, click to remove')
    assert.equal(formatUpdateTooltip(), 'Update to the latest version')
    assert.ok(formatGlobalEnableConfirm('01 Dev', 3).includes('"01 Dev"'))
    assert.ok(!CJK.test(formatGlobalToggleTooltip('Web', false)))
    assert.ok(!CJK.test(formatAllAgentsTooltip(true)))
    assert.ok(!CJK.test(parseTagInput('x'.repeat(40)).error ?? ''))
    assert.ok(!CJK.test(gitFailureHint('fatal: unable to access: Could not resolve host: github.com')))
    for (const code of [
      'UNKNOWN_COMMAND', 'INVALID_URL', 'REPO_NOT_FOUND', 'REF_NOT_FOUND', 'PATH_NOT_FOUND', 'DOWNLOAD_FAILED',
      'DOWNLOAD_EXPIRED', 'GIT_NOT_FOUND', 'no_focused_workspace', 'workspace_path_unknown',
      'server_cli_not_installed', 'local_cli_not_installed', 'node_not_found', 'local_command_failed',
      'environment_ambiguous', 'environment_not_found', 'orca_cli_not_found', 'unsupported_workspace', 'timeout',
      'output_truncated', 'REMOVE_BLOCKED', 'remote_runtime_unavailable', 'WORKSPACE_CHANGED', 'SKILL_IS_GLOBAL',
      'TRASH_NOT_FOUND', 'SKILL_EXISTS', 'invalid_agent', 'INVALID_TAG', 'INVALID_NAME', 'plugin_repo_dirty',
      'plugin_repo_diverged', 'plugin_managed_by_orca', 'plugin_repo_not_found', 'plugin_repo_mismatch',
      'git_not_found', 'git_failed', 'SEARCH_SKILL_NOT_FOUND', 'SEARCH_CANDIDATE_PROBLEM', 'something_else'
    ]) {
      const f = formatSkillError({ code, message: 'detail (a, b)' })
      assert.ok(!CJK.test(f.title) && !CJK.test(f.message), `${code}: ${f.title} / ${f.message}`)
    }
    for (const text of [
      INSTALL_URL_PLACEHOLDER(),
      SEARCH_EMPTY_TEXT(),
      SEARCH_ERROR_TEXT(),
      SEARCH_GITHUB_ONLY_TIP(),
      formatSearchMeta(1),
      formatSearchMeta(8)
    ]) {
      assert.ok(!CJK.test(text), `Chinese left in search string: ${text}`)
    }
    const skill = makeList().skills.find((s) => s.name === 'gamma')!
    const summary = summarizeSkillStatus(skill.agents, skill.links, makeList().targets)
    assert.ok(summary && !CJK.test(summary.text) && summary.text.includes('; '), summary?.text)
  })
})

test('English: the whole panel renders without Chinese UI text', async () => {
  await inEnglish(async () => {
    const list = makeList()
    // Fixture skills carry Chinese names and descriptions (user data, shown as is); use English ones here.
    for (const skill of list.skills) {
      skill.displayName = skill.name
      skill.description = `${skill.name} description`
    }
    const bridge = createMockBridge({
      requests: {
        'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
        'plugin.checkUpdate': () => ({
          ok: true,
          result: { root: '/repo', branch: 'main', head: 'fc2d419', upstream: 'origin/main', behind: 0, ahead: 0, dirty: false }
        })
      }
    })
    const controller = new PanelController(bridge)
    controller.start()
    await flushMicrotasks()
    const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
    const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '')
    assert.ok(!CJK.test(text), `Chinese left: ${text.match(/.{0,40}[\u4e00-\u9fff]+.{0,40}/)?.[0]}`)
    assert.ok(html.includes('This Bot / project · on'))
    assert.ok(html.includes('Server my-server'))
  })
})

test('agent buttons follow host detection with per-card exceptions and legacy fallbacks', () => {
  const list = makeList({ installedAgents: ['claude'] })
  const html = () => renderPanelHtml({ ...createInitialState(), list }, TEST_ASSETS)
  const buttons = (name: string) => [...html().matchAll(/data-skill="([^"]+)" data-agent="([^"]+)"/g)]
    .filter((match) => match[1] === name).map((match) => match[2])
  assert.deepEqual(buttons('beta'), ['claude'])
  assert.deepEqual(buttons('alpha'), ['claude', 'codebuddy', 'codex'])
  list.skills[0].agents = ['antigravity']
  assert.deepEqual(buttons('alpha'), ['claude', 'antigravity'])
  list.installedAgents = []
  assert.equal(buttons('beta').length, 4)
  delete list.installedAgents
  assert.equal(buttons('beta').length, 4)
})

test('stack sends only detected IDs and show all persists across panel opens', async () => {
  const sent: AgentId[][] = []
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList({ installedAgents: ['claude', 'codex'] }) }),
      'skills.setAgents': (input) => {
        const { name, agents } = input as { name: string; agents: AgentId[] }
        sent.push(agents)
        return makeSetAgentsResponse(name, agents)
      }
    }
  })
  const panel = new PanelController(bridge)
  panel.start()
  await flushMicrotasks()
  await panel.toggleAllSkillAgents('beta')
  assert.deepEqual(sent, [['claude', 'codex']])
  panel.toggleShowAllAgents()
  assert.match(renderPanelHtml(panel.getState(), TEST_ASSETS), /data-skill="beta" data-agent="codebuddy"/)
  panel.dispose()
  const reopened = new PanelController(bridge)
  reopened.start()
  await flushMicrotasks()
  assert.equal(reopened.getState().showAllAgents, true)
  reopened.dispose()
})

test('eye appears only when detection can hide some agents', () => {
  const list = makeList()
  const eye = () => renderPanelHtml({ ...createInitialState(), list, moreMenuOpen: true }, TEST_ASSETS).includes('data-action="show-all-agents"')
  assert.equal(eye(), false)
  list.installedAgents = []
  assert.equal(eye(), false)
  list.installedAgents = ['claude', 'antigravity', 'codebuddy', 'codex']
  assert.equal(eye(), false)
  list.installedAgents = ['codex']
  assert.equal(eye(), true)
})

test('CLI-implied Antigravity stays hidden and is cleared by Codex off and stack off', async () => {
  const sent: AgentId[][] = []
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList({ installedAgents: ['claude', 'codex'] }) }),
      'skills.setAgents': (input) => {
        const { name, agents } = input as { name: string; agents: AgentId[] }
        sent.push(agents)
        return makeSetAgentsResponse(name, agents.includes('codex') ? ['claude', 'antigravity', 'codex'] : agents)
      }
    }
  }))
  panel.start()
  await flushMicrotasks()
  await panel.toggleAllSkillAgents('beta')
  const html = () => renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.doesNotMatch(html(), /data-skill="beta" data-agent="antigravity"/)
  await panel.toggleSkillAgent('beta', 'codex')
  assert.doesNotMatch(html(), /data-skill="beta" data-agent="antigravity"/)
  await panel.toggleSkillAgent('beta', 'codex')
  await panel.toggleAllSkillAgents('beta')
  assert.deepEqual(sent, [['claude', 'codex'], ['claude'], ['claude', 'codex'], []])
  panel.dispose()
})

test('local discovery counts only eligible names, dismisses for the session and sends the chosen source', async () => {
  await inEnglish(async () => {
    const row = {
      name: 'pdf', revision: '123', differs: true, libraryHash: 'old', ignored: false,
      sources: [
        { path: '/home/u/.codex/skills/pdf', scope: 'global', agents: ['Codex'], folder: '~/.codex/skills', description: 'Read PDF' },
        { path: '/srv/w/.claude/skills/pdf', scope: 'workspace', agents: ['Claude'], folder: '.claude/skills', description: 'Write PDF' }
      ]
    }
    let imported = false
    const panel = new PanelController(createMockBridge({
      requests: {
        'skills.list': () => ({ ok: true, target: remoteTarget, result: { ...makeList(), skills: [], canDiscover: true } }),
        'skills.discover': () => ({ ok: true, result: { skills: [
          ...(imported ? [] : [row]), { ...row, name: 'blocked', blocked: 'category' },
          { ...row, name: 'orchestration', blocked: 'orca' },
          { ...row, name: 'ignored', ignored: true, sources: row.sources.map((s) => ({ ...s, ignored: true })) }
        ] } }),
        'skills.local': (input) => {
          assert.deepEqual(input, {
            workspaceId: remoteTarget.workspaceId, action: 'import-local',
            choices: [{ name: 'pdf', revision: '123', main: 1, undo: false }]
          })
          imported = true
          return { ok: true, result: { results: [{ name: 'pdf', ok: true }] } }
        }
      }
    }))
    const html = () => renderPanelHtml(panel.getState(), TEST_ASSETS)
    panel.start()
    await flushMicrotasks()
    await flushMicrotasks()
    assert.match(html(), /Found 1 skill/)
    panel.localView('local-dismiss', '', 0)
    await panel.refreshList()
    assert.ok(!html().includes('Found 1 skill'))
    panel.openInstall()
    assert.match(html(), /including ignored/)
    panel.localView('local-open', '', 0)
    assert.match(html(), /Read PDF/)
    assert.match(html(), /alt="Claude Code"><span>.claude\/skills/)
    assert.match(html(), /Included with Orca and updated by Orca/)
    assert.match(html(), /aria-label="orchestration" disabled/)
    assert.match(html(), /alt="Codex"><span>~\/.codex\/skills/)
    assert.match(html(), /Update the library version first/)
    assert.match(html(), /Unignore/)
    assert.match(html(), /Import 0/)
    assert.ok(!CJK.test(html()))
    panel.localView('local-main', 'pdf', 1)
    panel.localView('local-pick', 'pdf', 0)
    assert.match(html(), /Write PDF/)
    await panel.updateLocal('import-local')
    assert.ok(imported)
    assert.match(html(), /Imported 1 skill/)
    assert.ok(!renderPanelHtml({ ...panel.getState(), localDismissed: false }, TEST_ASSETS).includes('Found 1 skill'))
    panel.dispose()
  })
})

for (const scenario of ['default import', 'ignore one', 'ignore all', 'explicit first source'] as const) {
  test(`local discovery sends JSON-safe choices for ${scenario}`, async () => {
    const first = {
      path: '/home/u/.codex/skills/pdf', scope: 'global' as const, agents: ['Codex'],
      folder: '~/.codex/skills', description: 'First version', ignored: scenario === 'default import'
    }
    const second = {
      path: '/srv/w/.claude/skills/pdf', scope: 'workspace' as const, agents: ['Claude'],
      folder: '.claude/skills', description: 'Second version'
    }
    const row = { name: 'pdf', revision: 'r1', differs: true, ignored: false, sources: [first, second] }
    const other = { ...row, name: 'notes', revision: 'r2', sources: [second] }
    const requests: unknown[] = []
    const panel = new PanelController(createMockBridge({
      requests: {
        'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
        'skills.local': (input) => {
          requests.push(input)
          return { ok: true, result: { results: [{ name: 'pdf', ok: true }] } }
        }
      }
    }), { localSkills: [row, other], localOpen: true })
    const isImport = scenario === 'default import' || scenario === 'explicit first source'
    const action = isImport ? 'import-local' : 'ignore-local'
    const choice = { name: 'pdf', revision: 'r1', undo: false }
    if (isImport) {
      panel.localView('local-pick', 'pdf', 0)
      if (scenario === 'explicit first source') panel.localView('local-main', 'pdf', 0)
      assert.match(renderPanelHtml(panel.getState(), TEST_ASSETS),
        scenario === 'default import' ? /<small>Second version<\/small>/ : /<small>First version<\/small>/)
    }

    await panel.updateLocal(action, scenario === 'ignore one' ? 'pdf' : undefined)
    assert.equal(panel.getState().error, null)
    assert.deepEqual(requests, [{
      action,
      choices: scenario === 'ignore all' ? [choice, { name: 'notes', revision: 'r2', undo: false }] :
        [scenario === 'explicit first source' ? { ...choice, main: 0 } : choice]
    }])
    panel.dispose()
  })
}

for (const mixed of [false, true]) {
  test(`local import keeps its notice and locates category-covered skills (${mixed ? 'mixed batch' : 'single category'})`, async () => {
    const tools = makeSkillFixture('/srv/w', LIB, 'covered', { tags: ['Tools'], global: true })
    const privateGlobal = makeSkillFixture('/srv/w', LIB, 'private', {
      globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }]
    })
    const skills = mixed ? [tools, privateGlobal] : [tools]
    const names = skills.map((skill) => skill.name)
    const panel = new PanelController(createMockBridge({
      requests: {
        'skills.list': () => ({
          ok: true, target: remoteTarget,
          result: makeListResultFixture('/srv/w', LIB, skills, { globalCategories: ['Tools'] })
        }),
        'skills.local': () => ({ ok: true, result: { results: names.map((name) => ({ name, ok: true })) } })
      }
    }), {
      selectedTag: 'Old', filterText: 'unrelated', localOpen: true, localPicked: names,
      localSkills: names.map((name) => ({
        name, revision: 'r1', differs: false, ignored: false,
        sources: [{ path: '/srv/w/.claude/skills/' + name, scope: 'workspace', agents: ['Claude'],
          folder: '.claude/skills', description: '' }]
      }))
    })

    await panel.updateLocal('import-local')
    const state = panel.getState()
    const html = renderPanelHtml(state, TEST_ASSETS)
    assert.equal(state.selectedTag, mixed ? null : 'Tools')
    assert.equal(state.filterText, '')
    assert.match(html, new RegExp(`已导入 ${names.length} 个 skill`))
    if (mixed) {
      assert.match(html, /data-skill="private"/)
      assert.doesNotMatch(html, /data-skill="covered"/)
      assert.match(state.installNotice ?? '', /covered.*Tools/)
    } else {
      assert.match(html, /data-skill="covered"/)
    }
    panel.dispose()
  })
}

test('imported global cards show coverage and allow removing all explicit global folders', () => {
  const list = makeList()
  list.skills = [{ ...list.skills[0]!, globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }] }]
  const state = { ...createInitialState(), list }
  state.collapsedSections.global = false
  assert.equal(getSkillSections(state).global.length, 1)
  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.match(html, /alt="Codex"/)
  assert.match(html, /data-action="clear-global"/)
  assert.match(html, /data-action="toggle-agent"/)
})

test('bundled skills stay out of the banner and show every linked agent in a single disabled row', () => {
  const state = createInitialState()
  state.list = makeList()
  state.localSkills = [{
    name: 'orchestration', blocked: 'orca', revision: 'rev', differs: false, ignored: false,
    sources: [{
      scope: 'global', folder: '~/.agents/skills', path: '/tmp/.agents/skills/orchestration',
      description: 'Orca', agents: ['Claude', 'CodeBuddy', 'Codex', 'Antigravity']
    }]
  }]
  assert.ok(!renderPanelHtml(state, TEST_ASSETS).includes('local-banner'))
  const view = renderPanelHtml({ ...state, localOpen: true }, TEST_ASSETS)
  assert.equal(view.match(/class="local-chip"/g)?.length, 1)
  assert.match(view, /Claude Code \+ CodeBuddy \+ Codex \+ Antigravity/)
  assert.match(view, /Orca 自带，由 Orca 自己更新/)
  assert.match(view, /data-action="local-import" disabled/)
})

test('auto-resyncs stale mirrors on list and silently reloads once; skips resync on legacy CLIs', async () => {
  // 1. New CLI reports staleMirrors -> panel calls skills.resync({ stale: true }) -> reloads list once
  const calls: { method: string; input: unknown }[] = []
  let listCount = 0
  const staleList = makeList()
  staleList.staleMirrors = ['alpha']
  staleList.skills[0] = {
    ...staleList.skills[0]!,
    links: {
      ...staleList.skills[0]!.links,
      '.agents/skills': { status: 'broken', mode: 'mirror', path: '/srv/w/.agents/skills/alpha', detail: 'mirror out of date' }
    }
  }
  const freshList = makeList()
  freshList.staleMirrors = []

  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': (input) => {
        calls.push({ method: 'skills.list', input })
        listCount += 1
        return { ok: true, target: remoteTarget, result: listCount === 1 ? staleList : freshList }
      },
      'skills.resync': (input) => {
        calls.push({ method: 'skills.resync', input })
        return { ok: true, target: remoteTarget, result: { ok: true, command: 'resync', workspace: '/srv/w', library: '/lib', stale: true, synced: ['alpha'], errors: [] } }
      }
    }
  }))

  panel.start()
  await flushMicrotasks()
  await flushMicrotasks()
  await flushMicrotasks()

  assert.deepEqual(
    calls.map((c) => c.method),
    ['skills.list', 'skills.resync', 'skills.list']
  )
  assert.deepEqual(calls[1]?.input, { stale: true, workspaceId: remoteTarget.workspaceId })
  assert.equal(panel.getState().list?.skills[0]?.links['.agents/skills']?.status, 'linked')
  assert.equal(panel.getState().error, null)
  panel.dispose()

  // 2. Resync reports a protected copy / per-skill error -> surfaces as card notice without looping
  const noticeCalls: string[] = []
  const protectedPanel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => {
        noticeCalls.push('skills.list')
        return { ok: true, target: remoteTarget, result: staleList }
      },
      'skills.resync': () => {
        noticeCalls.push('skills.resync')
        return {
          ok: false,
          target: remoteTarget,
          result: {
            ok: false,
            command: 'resync',
            workspace: '/srv/w',
            library: '/lib',
            stale: true,
            synced: ['alpha'],
            errors: [{ code: 'LINK_CONFLICT', name: 'alpha', message: 'Conflict at /srv/wsB/.agents/skills/alpha (mirror modified by user); left untouched' }]
          },
          error: { code: 'LINK_CONFLICT', message: 'Conflict at /srv/wsB/.agents/skills/alpha (mirror modified by user); left untouched' }
        }
      }
    }
  }))
  protectedPanel.start()
  await flushMicrotasks()
  await flushMicrotasks()
  await flushMicrotasks()
  assert.deepEqual(noticeCalls, ['skills.list', 'skills.resync', 'skills.list'])
  assert.match(protectedPanel.getState().skillNotices['alpha'] ?? '', /mirror modified by user/)
  assert.equal(protectedPanel.getState().error, null)
  protectedPanel.dispose()

  // 3. Legacy server CLI omits staleMirrors -> panel never calls skills.resync
  const legacyCalls: string[] = []
  const legacyList = makeList()
  delete legacyList.staleMirrors
  const legacyPanel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => {
        legacyCalls.push('skills.list')
        return { ok: true, target: remoteTarget, result: legacyList }
      },
      'skills.resync': () => {
        legacyCalls.push('skills.resync')
        throw new Error('should not be called for legacy CLI')
      }
    }
  }))
  legacyPanel.start()
  await flushMicrotasks()
  await flushMicrotasks()
  assert.deepEqual(legacyCalls, ['skills.list'])
  legacyPanel.dispose()
})

test('skills.sh search: input mode switching, debounce, stale response drop, badges, empty and error states', async () => {
  // Verify install count formatting matches the spec in both zh and en.
  assert.equal(formatInstallCount(0), '0')
  assert.equal(formatInstallCount(999), '999')
  assert.equal(formatInstallCount(1000), '1K')
  assert.equal(formatInstallCount(1300), '1.3K')
  assert.equal(formatInstallCount(9950), '10K')
  assert.equal(formatInstallCount(48_000), '48K')
  assert.equal(formatInstallCount(916_000), '916K')
  assert.equal(formatInstallCount(999_500), '1M')
  assert.equal(formatInstallCount(1_300_000), '1.3M')

  // Manual scheduler so debounce timers run deterministically without real sleeps.
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = []
  const schedule: Scheduler = (fn, ms) => {
    const entry = { fn, ms, cancelled: false }
    timers.push(entry)
    return () => {
      entry.cancelled = true
    }
  }
  const flushTimers = () => {
    for (const t of [...timers]) {
      if (!t.cancelled) {
        t.cancelled = true
        t.fn()
      }
    }
  }

  const searchCalls: { query: string; signal?: AbortSignal }[] = []
  const pendingSearches = new Map<string, (value: unknown) => void>()
  const scanCalls: string[] = []

  const libraryList = makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'impeccable', {
      agents: [],
      source: { type: 'github', repo: 'PBAKAUS/impeccable' }
    }),
    makeSkillFixture('/srv/w', LIB, 'frontend-design', {
      agents: [],
      source: { type: 'github', repo: 'anthropics/skills' }
    }),
    makeSkillFixture('/srv/w', LIB, 'no-source-skill', {
      agents: []
    })
  ])

  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: libraryList }),
      'skills.search': (input, options) => {
        const query = (input as { query: string }).query
        searchCalls.push({ query, signal: options?.signal })
        return new Promise((resolve) => {
          pendingSearches.set(query, resolve)
        })
      },
      'skills.installScan': (input) => {
        const url = (input as { url: string }).url
        scanCalls.push(url)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'install',
            phase: 'scan',
            workspace: '/srv/w',
            library: LIB,
            token: 'a'.repeat(24),
            source: { owner: 'acme', repo: 'pack', ref: null, path: '', url, commit: '1'.repeat(40) },
            candidates: [],
            truncated: false,
            errors: []
          }
        }
      }
    }
  })

  const controller = new PanelController(bridge, undefined, undefined, schedule)
  controller.start()
  await flushMicrotasks()

  controller.openInstall()
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('搜索 skills.sh，或粘贴 GitHub 链接'))

  // Fewer than 2 non-space characters must not schedule a search.
  controller.updateInstallUrl('f')
  controller.updateInstallUrl(' f ')
  assert.equal(timers.length, 0)
  assert.equal(searchCalls.length, 0)

  // Typing triggers a 300 ms debounce; typing again cancels the first timer.
  controller.updateInstallUrl('fr')
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, SEARCH_DEBOUNCE_MS)
  controller.updateInstallUrl('old')
  assert.equal(timers[0].cancelled, true)
  assert.equal(timers.length, 2)
  flushTimers()
  await flushMicrotasks()
  assert.deepEqual(searchCalls.map((c) => c.query), ['old'])
  assert.equal(controller.getState().install?.searchLoading, true)
  // Searching must not lock the panel or disable typing.
  assert.equal(isPanelBusy(controller.getState()), false)

  // Start a newer query while "old" is still in flight; "old" is aborted and its late reply ignored.
  controller.updateInstallUrl('frontend')
  assert.equal(searchCalls[0].signal?.aborted, true)
  flushTimers()
  await flushMicrotasks()
  assert.deepEqual(searchCalls.map((c) => c.query), ['old', 'frontend'])

  // Resolve the newer query first, then resolve the stale older query afterwards.
  pendingSearches.get('frontend')!({
    ok: true,
    target: null,
    result: {
      query: 'frontend',
      results: [
        { name: 'frontend-design', source: 'anthropics/skills', skillId: 'frontend-design', installs: 1_300_000 },
        { name: 'design-taste-frontend', source: 'leonxlnx/taste-skill', skillId: 'design-taste-frontend', installs: 916_000 },
        { name: 'frontend-design', source: 'pbakaus/impeccable', skillId: 'frontend-design', installs: 53_000 },
        { name: 'impeccable', source: 'pbakaus/impeccable', skillId: 'impeccable', installs: 48_000 },
        { name: 'no-source-skill', source: 'other/repo', skillId: 'no-source-skill', installs: 999 },
        { name: 'external-one', source: 'gitlab.com/org/repo', skillId: 'external-one', installs: 500 }
      ]
    }
  })
  await flushMicrotasks()
  pendingSearches.get('old')!({
    ok: true,
    target: null,
    result: {
      query: 'old',
      results: [{ name: 'stale-entry', source: 'stale/repo', skillId: 'stale-entry', installs: 10 }]
    }
  })
  await flushMicrotasks()

  assert.equal(controller.getState().install?.searchQuery, 'frontend')
  assert.equal(controller.getState().install?.searchResults?.length, 6)
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('skills.sh · 6 个结果'))
  assert.ok(!html.includes('stale-entry'))
  assert.ok(html.includes('1.3M'))
  assert.ok(html.includes('916K'))
  assert.ok(html.includes('53K'))
  assert.ok(html.includes('48K'))
  assert.ok(html.includes('999'))
  // Same name + same source (case-insensitive) -> green "✓ 库里有" badge and NO "+" button for those rows.
  assert.ok(html.includes('install-badge--success">✓ 库里有</span>'))
  assert.ok(!html.includes('data-action="install-search-pick" data-index="0"'))
  assert.ok(!html.includes('data-action="install-search-pick" data-index="3"'))
  // Fresh row keeps an enabled "+" button.
  assert.ok(html.includes('data-action="install-search-pick" data-index="1" data-skill="design-taste-frontend" data-source="leonxlnx/taste-skill" title="安装" aria-label="安装">'))
  // Same name + different source (index 2) and same name + missing source (index 4) -> yellow "同名" + keep "+".
  assert.ok(html.includes('install-badge--warning">同名</span>'))
  assert.ok(html.includes('data-action="install-search-pick" data-index="2"'))
  assert.ok(html.includes('data-action="install-search-pick" data-index="4"'))
  // Non-GitHub source (index 5) -> disabled "+" with tooltip "只支持 GitHub 来源".
  assert.ok(html.includes('data-index="5" data-skill="external-one" data-source="gitlab.com/org/repo" title="只支持 GitHub 来源" aria-label="只支持 GitHub 来源" disabled'))

  // English rendering of search results has no Chinese left.
  await inEnglish(() => {
    const enHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
    const text = enHtml.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '')
    assert.ok(!CJK.test(text), `Chinese left: ${text.match(/.{0,40}[\u4e00-\u9fff]+.{0,40}/)?.[0]}`)
    assert.ok(enHtml.includes('skills.sh · 6 results'))
    assert.ok(enHtml.includes('✓ In library'))
    assert.ok(enHtml.includes('Same name'))
    assert.ok(enHtml.includes('GitHub sources only'))
  })

  // Empty search result renders the empty hint.
  controller.updateInstallUrl('zzznope')
  flushTimers()
  await flushMicrotasks()
  pendingSearches.get('zzznope')!({ ok: true, target: null, result: { query: 'zzznope', results: [] } })
  await flushMicrotasks()
  assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('skills.sh 上没有找到'))

  // Unreachable / error renders fallback hint and never breaks the GitHub link path.
  controller.updateInstallUrl('broken')
  flushTimers()
  await flushMicrotasks()
  pendingSearches.get('broken')!({
    ok: false,
    target: null,
    error: { code: 'search_unreachable', message: 'offline' }
  })
  await flushMicrotasks()
  assert.ok(
    renderPanelHtml(controller.getState(), TEST_ASSETS).includes(
      'skills.sh 暂时连不上，可以直接粘贴 GitHub 链接'
    )
  )

  // Pasting a GitHub link clears search state, skips skills.search, and runs skills.installScan.
  const searchCountBeforeLink = searchCalls.length
  for (const link of ['github.com/acme/pack', 'www.github.com/acme/pack', 'https://github.com/acme/pack']) {
    controller.updateInstallUrl(link)
    flushTimers()
    assert.equal(searchCalls.length, searchCountBeforeLink)
    assert.equal(controller.getState().install?.searchResults, null)
    assert.equal(controller.getState().install?.searchError, false)
  }
  await controller.scanInstall()
  assert.deepEqual(scanCalls, ['https://github.com/acme/pack'])
  controller.dispose()
})

test('skills.sh search "+" click: scan and install single, overwrite confirm, not found, and problem error', async () => {
  const received: { name: string; input: unknown }[] = []
  let listCalls = 0
  let resolveScan: ((value: unknown) => void) | null = null
  let nextScanResult: unknown = null

  const candidate = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    displayName: name,
    description: `${name} desc`,
    path: `skills/${name}`,
    fileCount: 1,
    totalBytes: 10,
    exists: false,
    problem: null,
    ...extra
  })

  const makeScanResponse = (url: string, candidates: unknown[]) => ({
    ok: true,
    target: remoteTarget,
    result: {
      ok: true,
      command: 'install',
      phase: 'scan',
      workspace: '/srv/w',
      library: LIB,
      token: 'b'.repeat(24),
      source: { owner: 'owner', repo: 'repo', ref: null, path: '', url, commit: '2'.repeat(40) },
      candidates,
      truncated: false,
      errors: []
    }
  })

  const bridge = createMockBridge({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return {
          ok: true,
          target: remoteTarget,
          result: makeListResultFixture('/srv/w', LIB, [
            makeSkillFixture('/srv/w', LIB, 'existing-skill', { agents: [] })
          ])
        }
      },
      'skills.search': (input) => ({
        ok: true,
        target: null,
        result: {
          query: (input as { query: string }).query,
          results: [
            { name: 'Fresh Display', source: 'acme/fresh-repo', skillId: 'fresh-skill', installs: 12_000 },
            { name: 'existing-skill', source: 'acme/other-repo', skillId: 'existing-skill', installs: 5_000 },
            { name: 'missing-skill', source: 'acme/empty-repo', skillId: 'missing-skill', installs: 1_000 },
            { name: 'huge-skill', source: 'acme/huge-repo', skillId: 'huge-skill', installs: 500 }
          ]
        }
      }),
      'skills.installScan': (input) => {
        received.push({ name: 'skills.installScan', input })
        if (nextScanResult === 'DEFER') {
          return new Promise((resolve) => {
            resolveScan = resolve
          })
        }
        return nextScanResult
      },
      'skills.install': (input) => {
        received.push({ name: 'skills.install', input })
        const names = (input as { names: string[] }).names
        const replace = (input as { replace?: boolean }).replace === true
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'install',
            phase: 'install',
            workspace: '/srv/w',
            library: LIB,
            installed: names.map((name) => ({
              name,
              path: `skills/${name}`,
              replaced: replace,
              trashedPath: replace ? '/trash' : null,
              fileCount: 1
            })),
            failed: [],
            errors: []
          }
        }
      }
    }
  })

  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()

  // 1. Click "+" on a fresh skill: spinner on clicked row, other "+" disabled, scan -> install single -> refresh list.
  controller.openInstall()
  controller.updateInstallUrl('fresh')
  await controller.scanInstall() // triggers immediate skills.search for non-URL input
  const entries = controller.getState().install!.searchResults!
  assert.equal(entries.length, 4)

  nextScanResult = 'DEFER'
  const freshPromise = controller.installFromSearch(entries[0])
  await flushMicrotasks()
  assert.equal(isPanelBusy(controller.getState()), true)
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  // Clicked row (index 0) shows spinner; all "+" buttons are disabled while busy.
  assert.ok(html.includes('data-index="0" data-skill="fresh-skill" data-source="acme/fresh-repo" title="安装" aria-label="安装" disabled><span class="spinner"'))
  assert.ok(html.includes('data-index="1" data-skill="existing-skill" data-source="acme/other-repo" title="安装" aria-label="安装" disabled><svg'))

  const listsBefore = listCalls
  resolveScan!(
    makeScanResponse('https://github.com/acme/fresh-repo', [
      candidate('other-in-repo'),
      candidate('fresh-skill')
    ])
  )
  await freshPromise
  assert.deepEqual(received, [
    {
      name: 'skills.installScan',
      input: { url: 'https://github.com/acme/fresh-repo', workspaceId: remoteTarget.workspaceId }
    },
    {
      name: 'skills.install',
      input: {
        token: 'b'.repeat(24),
        names: ['fresh-skill'],
        replace: false,
        workspaceId: remoteTarget.workspaceId
      }
    }
  ])
  assert.equal(controller.getState().install, null)
  assert.equal(listCalls, listsBefore + 1)
  assert.ok(controller.getState().installNotice?.includes('fresh-skill'))

  // 2. Click "+" on an existing skill -> warning overwrite confirmation -> confirm installs with replace: true.
  received.length = 0
  controller.openInstall()
  controller.updateInstallUrl('existing')
  await controller.scanInstall()
  const existingEntries = controller.getState().install!.searchResults!
  nextScanResult = makeScanResponse('https://github.com/acme/other-repo', [
    candidate('existing-skill', { exists: true })
  ])
  await controller.installFromSearch(existingEntries[1])
  // Must stop for confirmation before calling skills.install.
  assert.equal(received.length, 1)
  assert.equal(received[0].name, 'skills.installScan')
  assert.equal(controller.getState().install?.quickConfirm?.name, 'existing-skill')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('将覆盖库里已有的 existing-skill'))
  assert.ok(html.includes('data-action="install-search-confirm"'))
  assert.ok(html.includes('覆盖并安装'))

  // English confirmation has no Chinese left.
  await inEnglish(() => {
    const enHtml = renderPanelHtml(controller.getState(), TEST_ASSETS)
    const text = enHtml.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '')
    assert.ok(!CJK.test(text), `Chinese left: ${text.match(/.{0,40}[\u4e00-\u9fff]+.{0,40}/)?.[0]}`)
    assert.ok(enHtml.includes('Replace and install'))
  })

  const listsBeforeReplace = listCalls
  await controller.confirmSearchInstall()
  assert.deepEqual(received[1], {
    name: 'skills.install',
    input: {
      token: 'b'.repeat(24),
      names: ['existing-skill'],
      replace: true,
      workspaceId: remoteTarget.workspaceId
    }
  })
  assert.equal(controller.getState().install, null)
  assert.equal(listCalls, listsBeforeReplace + 1)

  // 3. Candidate not found in scanned repo -> error callout in the box naming the skill/repo.
  received.length = 0
  controller.openInstall()
  controller.updateInstallUrl('missing')
  await controller.scanInstall()
  const missEntries = controller.getState().install!.searchResults!
  nextScanResult = makeScanResponse('https://github.com/acme/empty-repo', [candidate('unrelated')])
  await controller.installFromSearch(missEntries[2])
  assert.equal(received.length, 1)
  assert.equal(controller.getState().install?.error?.code, 'SEARCH_SKILL_NOT_FOUND')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('acme/empty-repo'))
  assert.ok(html.includes('missing-skill'))

  // 4. Candidate has a problem (e.g. IMPORT_TOO_LARGE) -> error callout naming the reason.
  nextScanResult = makeScanResponse('https://github.com/acme/huge-repo', [
    candidate('huge-skill', { problem: { code: 'IMPORT_TOO_LARGE', message: 'too big' } })
  ])
  await controller.installFromSearch(missEntries[3])
  assert.equal(controller.getState().install?.error?.code, 'SEARCH_CANDIDATE_PROBLEM')
  html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('huge-skill'))
  assert.ok(html.includes('超过 50 MiB'))

  controller.dispose()
})

// A skill missing from a scanned repo has two real causes (seen on live skills.sh data): a repo
// with more than 200 skills where the scan stopped early, and a stale skills.sh index entry.
test('search install: not-found message explains truncated scans and stale index entries', async () => {
  assert.ok(formatSearchSkillNotFound('x', 'o/r', true).includes('200'))
  assert.ok(formatSearchSkillNotFound('x', 'o/r', true).includes('粘贴'))
  assert.ok(formatSearchSkillNotFound('x', 'o/r').includes('改名'))
  await inEnglish(() => {
    assert.ok(!CJK.test(formatSearchSkillNotFound('x', 'o/r', true)))
    assert.ok(!CJK.test(formatSearchSkillNotFound('x', 'o/r')))
  })
})

// --- Copies the user edited (review finding 2) ---

const EDITED: Partial<Record<string, Partial<LinkInfo>>> = {
  '.agents/skills': { status: 'conflict', userModified: true, detail: 'mirror modified by user' }
}

function editedToggleResponse(agents: AgentId[]) {
  const base = makeSetAgentsResponse('alpha', agents)
  base.result.results[0]!.links = makeProjectLinks('/srv/w', 'alpha', agents, {
    '.agents/skills': { status: 'conflict', userModified: true, action: 'skipped_conflict' }
  })
  return {
    ...base,
    ok: false,
    error: { code: 'MIRROR_MODIFIED', message: 'edited' },
    result: { ...base.result, ok: false, errors: [{ code: 'MIRROR_MODIFIED', message: 'edited', name: 'alpha' }] }
  }
}

test('turning off a skill whose copy was edited asks first, and sends the chosen outcome', async () => {
  const sent: Record<string, unknown>[] = []
  const all: AgentId[] = ['claude', 'antigravity', 'codebuddy', 'codex']
  let settled = false
  const list = (): ListResult => {
    const value = makeList()
    value.skills[0] = settled
      ? makeSkillFixture('/srv/w', LIB, 'alpha', { agents: [] })
      : makeSkillFixture('/srv/w', LIB, 'alpha', { agents: all, links: makeProjectLinks('/srv/w', 'alpha', all, EDITED) })
    return value
  }
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list() }),
      'skills.setAgents': (input) => {
        sent.push(input as Record<string, unknown>)
        if (!(input as { modified?: string }).modified) return editedToggleResponse(all)
        settled = true
        const done = makeSetAgentsResponse('alpha', [])
        done.result.results[0]!.links['.agents/skills']!.action = 'trashed'
        return done
      }
    }
  }))
  panel.start()
  await flushMicrotasks()
  await panel.toggleAllSkillAgents('alpha')
  let html = renderPanelHtml(panel.getState(), TEST_ASSETS)
  assertCleanHtml(html)
  assert.match(html, /data-role="modified-choice"/)
  assert.ok(html.includes('移到回收站并停用'))
  assert.ok(html.includes('原地保留（插件不再管理）'))
  assert.equal(panel.getState().error, null, 'the card asks; no error box')
  assert.equal(panel.getState().list?.skills[0]?.agents?.length, 4, 'still shown as on: nothing was removed')
  assert.equal(sent.length, 1)
  assert.equal('modified' in sent[0]!, false)

  // Cancelling sends nothing
  panel.cancelModified()
  assert.ok(!renderPanelHtml(panel.getState(), TEST_ASSETS).includes('modified-choice'))
  assert.equal(sent.length, 1)

  await panel.toggleAllSkillAgents('alpha')
  await panel.settleModified('trash')
  assert.deepEqual(sent[2], { name: 'alpha', agents: [], modified: 'trash', workspaceId: remoteTarget.workspaceId })
  html = renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.ok(!html.includes('modified-choice'))
  assert.ok(html.includes('.agents/skills 里改过的副本已移到回收站'))
  assert.equal(panel.getState().pendingAction, null)
  panel.dispose()
})

test('an edited copy left behind by an off skill is never shown as a clean "off"', () => {
  const list = makeList()
  list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', { agents: [], links: makeProjectLinks('/srv/w', 'beta', [], EDITED) })
  const html = renderPanelHtml({ ...createInitialState(), list }, TEST_ASSETS)
  assert.ok(html.includes('Codex/Antigravity 里还留着你改过的副本'))
  assert.match(html, /data-action="ask-modified" data-scope="agents" data-skill="beta"/)
  // A folder kept as the project's own is not ours any more, but it is still there and still said so
  list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', {
    agents: [],
    links: makeProjectLinks('/srv/w', 'beta', [], { '.agents/skills': { status: 'conflict', detail: 'existing directory' } })
  })
  assert.ok(renderPanelHtml({ ...createInitialState(), list }, TEST_ASSETS).includes('Codex/Antigravity 有同名文件冲突（已保留原样）'))
})

test('edited global copies show on the card, also after the category stopped being global', async () => {
  const sent: unknown[] = []
  const list = makeList()
  list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', {
    agents: [],
    globalLinks: makeGlobalLinks('beta', false, { '~/.agents/skills': { status: 'conflict', userModified: true } })
  })
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
      'skills.resolveGlobal': (input) => {
        sent.push(input)
        return { ok: true, target: remoteTarget, result: { ok: true, settled: [], errors: [] } }
      }
    }
  }))
  panel.start()
  await flushMicrotasks()
  const html = renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.ok(html.includes('~/.agents/skills 的副本被你改过，不再随库更新'))
  assert.ok(!html.includes('~/.claude/skills 缺少全局链接'), 'a skill that is not global misses no global link')
  panel.askAboutModified('beta', 'global')
  assert.ok(renderPanelHtml(panel.getState(), TEST_ASSETS).includes('data-role="modified-choice"'))
  await panel.settleModified('keep')
  assert.deepEqual(sent, [{ name: 'beta', modified: 'keep', workspaceId: remoteTarget.workspaceId }])
  assert.equal(panel.getState().pendingModified, null)
  assert.equal(panel.getState().pendingAction, null)
  panel.dispose()
})

test('a skill in a global category still shows an edited copy left in this workspace', () => {
  const list = makeList()
  list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', { global: true, links: makeProjectLinks('/srv/w', 'beta', [], EDITED) })
  const state = { ...createInitialState(), list, collapsedSections: { global: false, enabled: false, disabled: false } }
  assert.match(renderPanelHtml(state, TEST_ASSETS), /data-action="ask-modified" data-scope="agents" data-skill="beta"/)
})

test('deleting a skill with edited copies in other workspaces lists them and sends the choice', async () => {
  const sent: Record<string, unknown>[] = []
  const blocked = {
    ok: false, command: 'remove', workspace: '/srv/w', library: LIB, name: 'alpha', dryRun: true, trashedTo: null,
    workspaces: [{ path: '/srv/other', present: true, action: 'error' }],
    modified: [
      { scope: 'workspace', workspace: '/srv/other', target: '.agents/skills', path: '/srv/other/.agents/skills/alpha' },
      { scope: 'global', workspace: null, target: '~/.agents/skills', path: '/home/u/.agents/skills/alpha' }
    ],
    errors: [{ code: 'REMOVE_BLOCKED', message: 'blocked' }]
  }
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'skills.remove': (input) => {
        sent.push(input as Record<string, unknown>)
        return (input as { modified?: string }).modified
          ? { ok: true, target: remoteTarget, result: { ...blocked, ok: true, dryRun: false, trashedTo: '/t', errors: [] } }
          : { ok: false, target: remoteTarget, result: blocked, error: { code: 'REMOVE_BLOCKED', message: 'blocked' } }
      }
    }
  }))
  panel.start()
  await flushMicrotasks()
  await panel.startDelete('alpha')
  const html = renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.equal(panel.getState().error, null)
  assert.ok(html.includes('other（.agents/skills）'))
  assert.ok(html.includes('全局（~/.agents/skills）'))
  assert.match(html, /data-action="confirm-delete" data-choice="trash" data-skill="alpha"/)
  assert.match(html, /data-action="confirm-delete" data-choice="keep" data-skill="alpha"/)
  assert.ok(!/data-action="confirm-delete" data-skill/.test(html), 'no delete without a choice')
  await panel.confirmDelete('alpha', 'keep')
  assert.equal(sent[1]!.modified, 'keep')
  assert.equal(panel.getState().pendingDelete, null)
  panel.dispose()
})

test('a leftover of a removed skill and the health check offer the same two choices', async () => {
  const sent: [string, Record<string, unknown>][] = []
  const links = makeProjectLinks('/srv/w', 'old', ['codex'], EDITED)
  const issue = { type: 'conflict', name: 'old', target: '.agents/skills', message: 'm', fixable: false, userModified: true }
  const panel = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true, target: remoteTarget,
        result: makeList({ missingFromLibrary: [{ name: 'old', enabled: true, agents: ['codex'], links }] })
      }),
      'skills.disable': (input) => {
        sent.push(['disable', input as Record<string, unknown>])
        const response = editedToggleResponse(['codex'])
        response.result.results[0]!.name = 'old'
        return response
      },
      'skills.doctor': (input) => {
        sent.push(['doctor', input as Record<string, unknown>])
        return { ok: true, target: remoteTarget, result: { ok: true, healthy: false, issues: [issue], fixed: [], errors: [] } }
      }
    }
  }))
  panel.start()
  await flushMicrotasks()
  await panel.disableMissing('old')
  let html = renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.match(html, /data-missing="old".*data-role="modified-choice"/s)
  await panel.settleModified('trash')
  assert.equal(sent[1]![1].modified, 'trash')
  await panel.runDoctor(false)
  html = renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.ok(html.includes('副本被你改过（要你来选）：old'))
  assert.match(html, /data-action="doctor-modified" data-choice="keep"/)
  assert.ok(!html.includes('data-action="doctor-fix"'), 'the wrench cannot fix it')
  await panel.runDoctor(true, 'keep')
  assert.equal(sent.at(-1)![1].modified, 'keep')
  panel.dispose()
})

test('edited-copy texts and new errors exist in English too', () => {
  setLang('en')
  try {
    const list = makeList()
    list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', { agents: [], links: makeProjectLinks('/srv/w', 'beta', [], EDITED) })
    list.trashCount = 3
    const html = renderPanelHtml(
      { ...createInitialState(), list, moreMenuOpen: true, pendingModified: { scope: 'agents', name: 'beta', agents: [] } },
      TEST_ASSETS
    )
    assert.ok(html.includes('Move to recycle bin and turn off'))
    assert.ok(html.includes('Keep here (unmanaged)'))
    assert.ok(html.includes('New conversations always pick up changes; open ones usually need to be reopened.'))
    // Fixture texts are Chinese; the panel's own words must not be
    for (const code of ['MIRROR_MODIFIED', 'LOCK_TIMEOUT', 'TRASH_NO_SKILL_MD', 'REF_NOT_FOUND']) {
      const text = formatSkillError({ code, message: 'm' })
      assert.ok(!/[\u4e00-\u9fff]/.test(text.title + text.message), code)
      assert.ok(!text.title.includes(code), `${code} has its own wording`)
    }
  } finally {
    setLang('zh')
  }
})

test('the recycle bin shows where an edited copy came from and offers no restore without SKILL.md', () => {
  const item = { id: 'a-1', name: 'alpha', trashedAt: '2026-12-24T00:00:00Z', reason: 'modified-mirror', existsInLibrary: true, from: '/srv/w/.agents/skills/alpha' }
  const state = { ...createInitialState(), list: makeList(), trash: { items: [item, { ...item, id: 'a-2', restorable: false }], error: null, confirm: null } }
  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.ok(html.includes('改过的副本'))
  assert.ok(html.includes('/srv/w/.agents/skills/alpha'))
  assert.match(html, /data-action="trash-restore" data-id="a-1"/)
  assert.ok(!/data-action="trash-restore" data-id="a-2"/.test(html))
  assert.match(html, /data-action="trash-delete" data-id="a-2"/)
})

// --- Suggestions a, b, c ---

test('the light theme warning colour is readable on white and on its own tint', () => {
  const light = PANEL_STYLES.slice(0, PANEL_STYLES.indexOf('html.dark'))
  const hex = /--ss-warning: (#[0-9a-f]{6});/.exec(light)![1]!
  const tint = /--ss-warning-bg: rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(light)!.slice(1).map(Number)
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const over = [0, 1, 2].map((i) => tint[i]! * tint[3]! + 255 * (1 - tint[3]!))
  const luminance = (c: number[]) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: number[], b: number[]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
  }
  assert.ok(contrast(rgb, [255, 255, 255]) >= 4.5)
  assert.ok(contrast(rgb, over) >= 4.5, 'small warning text sits on the tinted background')
  assert.ok(contrast([255, 255, 255], rgb) >= 4.5, 'text of the filled warning button')
})

test('the library filter matches name, display name and description, and says when nothing does', () => {
  const list = makeList()
  const names = (filterText: string, extra = {}) =>
    getVisibleSkills({ ...createInitialState(), list, filterText, ...extra }).map((s) => s.name).sort()
  assert.deepEqual(names(''), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(names('BET'), ['beta'])
  assert.deepEqual(names('助手'), ['alpha'])
  assert.deepEqual(names('失效链接'), ['gamma'])
  assert.deepEqual(names('  技能 关闭 '), ['beta'], 'every word must match')
  assert.deepEqual(names('mine', { skillSummaries: { beta: 'Mine' } }), ['beta'], 'the summary shown on the card')

  const html = renderPanelHtml({ ...createInitialState(), list, filterText: '<zzz>' }, TEST_ASSETS)
  assert.ok(html.includes('没有匹配「&lt;zzz&gt;」的 skill'))
  assert.ok(html.includes('data-action="clear-filter"'))
  assert.ok(!html.includes('没有匹配') || html.indexOf('data-action="filter-input"') < html.indexOf('没有匹配'))
  const inCategory = renderPanelHtml({ ...createInitialState(), list, filterText: 'zzz', selectedTag: 'x' }, TEST_ASSETS)
  assert.ok(inCategory.includes('在全部分类里找'))
})

test('a filter opens folded sections, without changing the remembered folding', () => {
  const list = makeList()
  list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', { global: true })
  list.skills[0] = {
    ...list.skills[0],
    globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }]
  }
  const panel = new PanelController(createMockBridge({ requests: {} }), { list })
  const html = () => renderPanelHtml(panel.getState(), TEST_ASSETS)
  assert.match(html(), /data-section="global" aria-expanded="false"/)
  assert.doesNotMatch(html(), /data-skill="(?:alpha|beta)"/)
  panel.updateFilter('beta')
  assert.ok(renderPanelHtml(panel.getState(), TEST_ASSETS).includes('data-skill="beta"'))
  panel.updateFilter('')
  assert.equal(panel.getState().collapsedSections.global, true)
  assert.ok(!renderPanelHtml(panel.getState(), TEST_ASSETS).includes('data-skill="beta"'))
  panel.dispose()
})

test('rare actions are named in the ⋯ menu; install and refresh stay in the header', () => {
  const list = makeList({ trashCount: 4, installedAgents: ['codex'] })
  const closed = renderPanelHtml({ ...createInitialState(), list }, TEST_ASSETS)
  for (const action of ['toggle-trash', 'doctor', 'show-all-agents']) assert.ok(!closed.includes(`data-action="${action}"`), action)
  for (const action of ['open-install', 'refresh', 'toggle-more']) assert.ok(closed.includes(`data-action="${action}"`), action)
  assert.ok(closed.includes('<span class="icon-btn-badge" aria-hidden="true">4</span>'), 'count visible without opening the menu')
  const open = renderPanelHtml({ ...createInitialState(), list, moreMenuOpen: true }, TEST_ASSETS)
  for (const label of ['回收站', '体检', '显示所有智能体']) assert.ok(open.includes(`<span>${label}</span>`), label)
})

test('an older sync tool that refuses a new flag asks for an update, like an unknown command', () => {
  try {
    for (const lang of ['zh', 'en'] as const) {
      setLang(lang)
      for (const location of ['local', 'remote'] as const) {
        const flag = formatSkillError({ code: 'UNKNOWN_FLAG', message: 'Unknown flag: --modified' }, location)
        const command = formatSkillError({ code: 'UNKNOWN_COMMAND', message: 'Unknown flag: --modified' }, location)
        assert.deepEqual(flag, command)
        assert.match(flag.title, lang === 'zh' ? /同步工具版本太旧/ : /sync tool is too old/)
        assert.match(flag.message, lang === 'zh' ? /更新/ : /[Uu]pdate/)
        assert.equal(flag.detailsText, 'Unknown flag: --modified')
      }
    }
  } finally {
    setLang('zh')
  }
})

test('a local project is never told about a server, and paths name the real library', () => {
  const library = '/data/my skills'
  const winLibrary = 'D:\\skills'
  const preview = (lib: string, affected: boolean): RemoveResult => ({
    ok: true,
    command: 'remove',
    workspace: '/home/user/proj',
    library: lib,
    name: 'alpha',
    dryRun: true,
    workspaces: affected ? [{ path: '/srv/proj-a', present: true, action: 'would_disable' }] : [],
    trashedTo: null,
    errors: []
  })
  const base = makeList({ library, globalCategories: [] })
  const list = {
    ...base,
    skills: base.skills.map((s) => ({ ...s, tags: ['Web'] })),
    missingFromLibrary: [{ name: 'lost', agents: ['claude'], links: {} }]
  } as unknown as ListResult
  const local = { ...createInitialState(), target: localTarget, list }
  const htmls = (): string[] => {
    const state = local
    return [
      renderPanelHtml(state, TEST_ASSETS),
      renderPanelHtml({ ...state, pendingGlobalConfirm: { category: 'Web', targetGlobal: true } }, TEST_ASSETS),
      renderPanelHtml({ ...state, pendingDelete: { name: 'alpha', preview: preview(library, true) } }, TEST_ASSETS),
      renderPanelHtml({ ...state, pendingDelete: { name: 'alpha', preview: preview(library, false) } }, TEST_ASSETS),
      ...['UNKNOWN_FLAG', 'server_cli_not_installed', 'DOWNLOAD_FAILED', 'REMOVE_BLOCKED', 'timeout'].map((code) =>
        renderPanelHtml({ ...state, error: { code, message: 'm' } }, TEST_ASSETS)
      )
    ]
  }
  try {
    for (const lang of ['zh', 'en'] as const) {
      setLang(lang)
      const server = lang === 'zh' ? /服务器/ : /\bserver/i
      for (const full of htmls()) {
        // The update command's script is called install-server.sh on every Linux machine.
        const html = full.replace(/<div class="command-box">[\s\S]*?<\/div>/g, '')
        const found = server.exec(html)
        assert.equal(found, null, found ? html.slice(Math.max(0, found.index - 60), found.index + 60) : '')
      }
      for (const affected of [true, false]) {
        for (const location of ['local', 'remote'] as const) {
          const text = formatRemoveConfirm('alpha', preview(library, affected), location)
          assert.ok(text.includes('/data/my skills/.trash/'), text)
          assert.ok(!text.includes('~/.orca-skill-library'), text)
          // A remote project still says where it happens.
          assert.equal(server.test(text), location === 'remote', text)
        }
        assert.ok(formatRemoveConfirm('alpha', preview(winLibrary, affected), 'local').includes('D:\\skills\\.trash\\'))
      }
      const noLibrary = { ...preview('', false), library: undefined } as unknown as RemoveResult
      assert.ok(formatRemoveConfirm('alpha', noLibrary, 'local').includes('~/.orca-skill-library/.trash/'))
      assert.ok(!server.test(formatInstallOverwrite(['alpha'], 'local')))
      const empty = { ...local, list: { ...list, skills: [], missingFromLibrary: [] } }
      const emptyHtml = renderPanelHtml(empty, TEST_ASSETS)
      assert.ok(emptyHtml.includes('/data/my skills/skills/'))
      assert.ok(!emptyHtml.includes('~/.orca-skill-library'))
    }
  } finally {
    setLang('zh')
  }
})

test('the "installed" note goes away with its skill or on another project, not before', async () => {
  let focused = remoteTarget
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: focused, result: makeList() }),
      'skills.target': () => ({ ok: true, target: focused }),
      'skills.installScan': () => ({
        ok: true,
        target: focused,
        result: {
          ok: true, command: 'install', phase: 'scan', workspace: '/srv/w', library: LIB, token: 'f'.repeat(24),
          source: { owner: 'acme', repo: 'pack', ref: null, commit: 'c'.repeat(40) },
          candidates: [{ name: 'alpha', path: 'skills/alpha', exists: false, problem: null, fileCount: 1 }],
          errors: []
        }
      }),
      'skills.install': () => ({
        ok: true,
        target: focused,
        result: {
          ok: true, command: 'install', phase: 'install', workspace: '/srv/w', library: LIB,
          installed: [{ name: 'alpha', path: 'skills/alpha', replaced: false, trashedPath: null, fileCount: 1 }],
          failed: [], errors: []
        }
      }),
      'skills.remove': (input) => {
        const { name } = input as { name: string }
        return { ok: true, target: focused, result: { ...removeResult({ ok: true }), name } }
      }
    }
  })
  const controller = new PanelController(bridge)
  // Every reply here is immediate, so one turn of the event loop finishes any load.
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  controller.start()
  await settled()
  const install = async (): Promise<void> => {
    controller.openInstall()
    controller.updateInstallUrl('https://github.com/acme/pack')
    await controller.scanInstall()
    await controller.installSelected()
    assert.match(controller.getState().installNotice ?? '', /已安装 alpha/)
  }

  await install()
  await controller.refreshList()
  await controller.confirmDelete('beta')
  assert.match(controller.getState().installNotice ?? '', /已安装 alpha/, 'another skill does not matter')
  await controller.confirmDelete('alpha')
  assert.equal(controller.getState().installNotice, null)

  // Told by Orca that another project is focused.
  await install()
  focused = localTarget
  await controller.checkWorkspace({ force: true })
  assert.equal(controller.getState().target?.workspaceId, localTarget.workspaceId)
  assert.equal(controller.getState().installNotice, null)
  await settled()

  // Found out only by a reload.
  await install()
  focused = remoteTarget
  await controller.refreshList()
  assert.equal(controller.getState().installNotice, null)
  controller.dispose()
})

test('an open file is named in the error box, also when it blocks a delete', () => {
  const file = 'D:\\my work\\.agents\\skills\\a\\SKILL.md'
  const cli = `Failed to remove managed entry D:\\my work\\.agents\\skills\\a: ${file} is open in another program (EPERM). Nothing in this folder was changed; close that program and try again`
  try {
    for (const lang of ['zh', 'en'] as const) {
      setLang(lang)
      const texts = [
        formatSkillError({ code: 'FILE_IN_USE', message: cli }),
        formatSkillError({ code: 'REMOVE_BLOCKED', message: `Cannot remove skill "a": cleanup blocked in workspace D:\\my work: ${cli}` })
      ]
      for (const text of texts) {
        assert.match(text.title, lang === 'zh' ? /占用/ : /open in another program/)
        assert.ok(text.message.includes(file), text.message)
        assert.equal(/[\u4e00-\u9fff]/.test(text.message), lang === 'zh')
      }
      const unknown = formatSkillError({ code: 'FILE_IN_USE', message: 'Failed: a file in D:\\x is open in another program, or a program uses it' })
      assert.ok(!unknown.message.includes('D:\\x') && unknown.message.length > 20)
      assert.match(formatSkillError({ code: 'REMOVE_BLOCKED', message: 'Cannot remove' }).title, /REMOVE_BLOCKED/)
    }
  } finally {
    setLang('zh')
  }
})

test('a switch that failed on an open file shows the agents that are really still on', async () => {
  const list = makeList()
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
      'skills.setAgents': () => ({
        ok: false,
        target: remoteTarget,
        result: {
          ok: false, command: 'disable', workspace: '/srv/w', library: LIB, record: list.record,
          results: [{ name: 'alpha', ok: false, enabled: true, agents: ['antigravity', 'codex'], links: makeProjectLinks('/srv/w', 'alpha', ['codex']) }],
          errors: [{ code: 'FILE_IN_USE', name: 'alpha', message: 'x: /srv/w/f is open in another program' }]
        },
        error: { code: 'FILE_IN_USE', message: 'x: /srv/w/f is open in another program' }
      })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  await controller.setSkillAgents('alpha', [])
  const state = controller.getState()
  assert.deepEqual(state.list?.skills.find((s) => s.name === 'alpha')?.agents, ['antigravity', 'codex'])
  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.ok(html.includes('/srv/w/f 正被其他程序打开'))
  assert.equal(state.skillNotices.alpha, undefined, 'said once, not again on the card')
  controller.dispose()
})

test('a folder that may be left over says what to do, on the card and in the health check', () => {
  const list = makeList()
  const links = makeProjectLinks('/srv/w', 'beta', [], { '.agents/skills': { status: 'conflict', possibleLeftover: true } })
  list.skills[1] = makeSkillFixture('/srv/w', LIB, 'beta', { agents: [], links })
  const doctor = {
    ok: false, command: 'doctor', workspace: '/srv/w', library: LIB, fix: false, healthy: false, record: list.record, fixed: [], errors: [],
    issues: [{ type: 'conflict', name: 'beta', target: '.agents/skills', path: '/srv/w/.agents/skills/beta', message: 'm', fixable: false, possibleLeftover: true }]
  } as DoctorResult
  const card = renderPanelHtml({ ...createInitialState(), list }, TEST_ASSETS)
  const check = renderPanelHtml({ ...createInitialState(), list: makeList(), doctor }, TEST_ASSETS)
  for (const html of [card, check]) assert.match(html, /\/srv\/w\/\.agents\/skills\/beta 里的文件和库里完全一样.*手动删掉这个文件夹/)
})

// Orca's bot folders: .claude/skills and .agents/skills are one physical folder. The CLI reports the
// second one as an alias of the first (`aliasOf`); the card must not call it a leftover.
test('a folder shared with another target is not reported as a leftover link', () => {
  const targets = makeList().targets
  const at = (dir: string) => `/srv/w/${dir}/alpha`
  const missing = (dir: string): LinkInfo => ({ status: 'missing', mode: 'mirror', path: at(dir) })
  const sharedLinks = (status: LinkInfo['status'], extra: Partial<LinkInfo> = {}): Record<string, LinkInfo> => ({
    '.claude/skills': { status, mode: 'mirror', path: at('.claude/skills'), ...extra },
    '.agents/skills': { status, mode: 'mirror', path: at('.agents/skills'), aliasOf: '.claude/skills', ...extra },
    '.agent/skills': missing('.agent/skills'),
    '.codebuddy/skills': missing('.codebuddy/skills')
  })
  // Only Claude on: the copy in the shared folder is wanted, whichever name shows it.
  assert.equal(summarizeSkillStatus(['claude'], sharedLinks('linked'), targets), null)
  // Only Codex (which brings Antigravity): `.agents/skills` is wanted, and so is the folder it is.
  assert.equal(summarizeSkillStatus(['antigravity', 'codex'], sharedLinks('linked'), targets), null)
  // A real leftover is still reported, once, under the folder that holds it.
  const left = summarizeSkillStatus(['antigravity'], sharedLinks('linked'), targets)
  assert.ok(left && left.tone === 'warning', JSON.stringify(left))
  assert.equal((left.text.match(/残留链接/g) ?? []).length, 1, left.text)
  // Named after everyone who reads that folder, once.
  assert.ok(left.text.includes('Claude/Codex/Antigravity 仍有残留链接'), left.text)
  // Other states are reported once as well, not once per name of the same folder.
  const broken = summarizeSkillStatus(['claude'], sharedLinks('broken'), targets)
  assert.ok(broken && broken.text.includes('链接已失效'), JSON.stringify(broken))
  assert.equal(broken.text.split('Claude/Codex/Antigravity').length, 2, broken.text)
  const edited = summarizeSkillStatus(['claude'], sharedLinks('conflict', { userModified: true }), targets)
  assert.equal(edited!.text.split('Claude/Codex/Antigravity').length, 2, JSON.stringify(edited))
  // Folders that are not shared behave as before: a link of an agent that is off is a leftover.
  const plain = sharedLinks('linked')
  delete plain['.agents/skills'].aliasOf
  const plainLeft = summarizeSkillStatus(['claude'], plain, targets)
  assert.ok(plainLeft && plainLeft.text.includes('仍有残留链接'), JSON.stringify(plainLeft))
})

// Regression (2026-12-26): deleting a skill that is on globally said "no workspace has it on",
// although the delete removes it from every project.
test('the delete question says when the skill is on globally', () => {
  const preview = (affected: boolean): RemoveResult => ({
    ok: true,
    command: 'remove',
    workspace: '/srv/w',
    library: LIB,
    name: 'alpha',
    dryRun: true,
    workspaces: affected ? [{ path: '/srv/proj-a', present: true, action: 'would_disable' }] : [],
    trashedTo: null,
    errors: []
  })
  const html = (skill: Partial<ListResult['skills'][number]>, affected: boolean): string => {
    const base = makeList()
    const list = { ...base, skills: base.skills.map((s) => (s.name === 'alpha' ? { ...s, ...skill } : s)) }
    return renderPanelHtml(
      {
        ...createInitialState(),
        target: remoteTarget,
        list,
        // The global section starts folded, which would hide the card.
        collapsedSections: { global: false, enabled: false, disabled: false },
        pendingDelete: { name: 'alpha', preview: preview(affected) }
      },
      TEST_ASSETS
    )
  }
  const byCategory = { global: true }
  // Imported on its own, without a global category.
  const byLink = { global: false, globalTargets: [{ id: 'claude', agents: ['Claude Code'], explicit: true }] }
  try {
    for (const skill of [byCategory, byLink] as Partial<ListResult['skills'][number]>[]) {
      setLang('zh')
      assert.ok(html(skill, false).includes('删除 alpha？它正在全局启用，删除后所有 Bot 和项目都不能再用'))
      assert.ok(!html(skill, false).includes('当前没有 Bot 或项目启用它'))
      assert.ok(html(skill, true).includes('它正在全局启用，还在 1 个 Bot / 项目中单独启用（proj-a）'))
      setLang('en')
      assert.ok(html(skill, false).includes('It is on globally, so every Bot and project loses it.'))
      assert.ok(html(skill, true).includes('It is on globally and also in 1 Bot or project (proj-a).'))
    }
    setLang('zh')
    assert.ok(html({ global: false }, false).includes('当前没有 Bot 或项目启用它'))
  } finally {
    setLang('zh')
  }
})

// ---- 1.3.4 fixes ----

const projectB: TargetInfo = { ...remoteTarget, workspaceId: 'r::/srv/b', name: 'project-b', path: '/srv/b' }

/** Orca's bot folders: `.agents/skills` is the same physical folder as `.claude/skills`. */
function botLinks(name: string, extra: Partial<LinkInfo> = {}, agentDir: Partial<LinkInfo> = {}): Record<string, LinkInfo> {
  const at = (dir: string) => `/bot/${dir}/${name}`
  return {
    '.claude/skills': { status: 'linked', mode: 'symlink', path: at('.claude/skills'), ...extra },
    '.agents/skills': { status: 'linked', mode: 'mirror', path: at('.agents/skills'), aliasOf: '.claude/skills', ...extra },
    '.agent/skills': { status: 'missing', mode: 'mirror', path: at('.agent/skills'), ...agentDir },
    '.codebuddy/skills': { status: 'missing', mode: 'symlink', path: at('.codebuddy/skills') }
  }
}

const BOT_TARGETS = [
  { id: 'claude', dir: '.claude/skills', agents: ['Claude'] },
  { id: 'agents', dir: '.agents/skills', agents: ['Codex', 'Antigravity'] },
  { id: 'agent', dir: '.agent/skills', agents: ['Antigravity'] },
  { id: 'codebuddy', dir: '.codebuddy/skills', agents: ['CodeBuddy'] }
]

test('1.3.4 #2: a bot with Codex off and Antigravity on reports no missing Antigravity folder', () => {
  assert.equal(summarizeSkillStatus(['claude', 'antigravity'], botLinks('x'), BOT_TARGETS), null)
  // An ordinary project still needs its own .agent/skills copy.
  const plain = botLinks('x')
  delete plain['.agents/skills'].aliasOf
  plain['.agents/skills'].status = 'missing'
  assert.ok(summarizeSkillStatus(['claude', 'antigravity'], plain, BOT_TARGETS)?.text.includes('Antigravity 缺少链接'))
})

test('1.3.4 #3: a write failure leaves the switch off, with the reason on the card', async () => {
  const list = makeListResultFixture('/srv/w', LIB, [makeSkillFixture('/srv/w', LIB, 'beta', { agents: [] })])
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list }),
      'skills.setAgents': () => ({
        ok: false,
        target: remoteTarget,
        error: { code: 'IO_ERROR', message: 'EACCES: permission denied' },
        result: {
          ok: false, command: 'enable', workspace: '/srv/w', library: LIB,
          record: { path: '/srv/w/.orca-skills.json', exists: false, version: 2, enabled: {} },
          results: [{ name: 'beta', ok: false, enabled: false, agents: [], links: makeProjectLinks('/srv/w', 'beta', []) }],
          errors: [{ code: 'IO_ERROR', name: 'beta', message: 'EACCES: permission denied' }]
        }
      })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  await controller.toggleSkillAgent('beta', 'claude')
  const state = controller.getState()
  assert.deepEqual(state.list?.skills[0].agents, [])
  assert.equal(state.list?.skills[0].enabled, false)
  assert.ok(renderPanelHtml(state, TEST_ASSETS).includes('EACCES'))
  controller.dispose()
})

test('1.3.4 #4: a switch between list and discover loads the new target once', async () => {
  let focused = remoteTarget
  let switchAfterList = true
  const listed: string[] = []
  const bridge = createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: focused }),
      'skills.list': () => {
        const at = focused
        listed.push(at.workspaceId)
        const result = { ...makeListResultFixture(at.path, LIB, [makeSkillFixture(at.path, LIB, at.name.replace(/\s/g, '-'), { agents: [] })]), canDiscover: true }
        if (switchAfterList) {
          switchAfterList = false
          focused = projectB
        }
        return { ok: true, target: at, result }
      },
      'skills.discover': (input) =>
        (input as { workspaceId?: string }).workspaceId === focused.workspaceId
          ? { ok: true, target: focused, result: { skills: [] } }
          : { ok: false, target: focused, error: { code: 'WORKSPACE_CHANGED', message: 'changed' } }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  const state = controller.getState()
  assert.equal(state.target?.workspaceId, projectB.workspaceId)
  assert.equal(state.list?.skills[0].name, 'project-b')
  assert.equal(state.error, null)
  assert.deepEqual(listed, [remoteTarget.workspaceId, projectB.workspaceId])
  controller.dispose()
})

test('1.3.4 #4: a successful discover keeps the resync and list errors', async () => {
  const skills = [makeSkillFixture('/srv/w', LIB, 'alpha', { agents: [] })]
  const list = { ...makeListResultFixture('/srv/w', LIB, skills), canDiscover: true }
  let stale = true
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: { ...list, staleMirrors: stale ? ['alpha'] : [] } }),
      'skills.resync': () => {
        stale = false
        return { ok: false, target: remoteTarget, error: { code: 'IO_ERROR', message: 'disk full' } }
      },
      'skills.discover': () => ({ ok: true, target: remoteTarget, result: { skills: [] } })
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  assert.equal(controller.getState().error?.code, 'IO_ERROR')
  controller.dispose()

  const failing = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: false, target: remoteTarget, result: list, error: { code: 'BAD_RECORD', message: 'bad record' } }),
      'skills.discover': () => ({ ok: true, target: remoteTarget, result: { skills: [] } })
    }
  }))
  failing.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  assert.equal(failing.getState().error?.code, 'BAD_RECORD')
  failing.dispose()
})

for (const how of ['a refused change', 'a focus switch'] as const) {
  test(`1.3.4 #5: ${how} drops every box that belongs to the old target`, async () => {
    let focused = remoteTarget
    const edited = makeProjectLinks('/srv/w', 'alpha', ['claude'], { '.claude/skills': { status: 'conflict', userModified: true } })
    const bridge = createMockBridge({
      requests: {
        'skills.target': () => ({ ok: true, target: focused }),
        'skills.list': () => ({
          ok: true,
          target: focused,
          result: makeListResultFixture(focused.path, LIB, [makeSkillFixture(focused.path, LIB, 'alpha', { agents: ['claude'], links: edited })])
        }),
        'skills.setAgents': () => ({ ok: false, target: focused, error: { code: 'WORKSPACE_CHANGED', message: 'changed' } })
      }
    })
    const controller = new PanelController(bridge)
    controller.start()
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
    controller.openInstall()
    controller.askAboutModified('alpha', 'agents')
    controller.openTagEditor('alpha')
    controller.askAboutModified('alpha', 'agents')
    assert.ok(controller.getState().pendingModified)
    assert.ok(controller.getState().install)
    focused = projectB
    if (how === 'a refused change') await controller.settleModified('trash')
    else await controller.checkWorkspace({ force: true })
    await flushMicrotasks()
    const state = controller.getState()
    assert.equal(state.target?.workspaceId, projectB.workspaceId)
    assert.equal(state.pendingModified, null)
    assert.equal(state.editingTags, null)
    assert.equal(state.install, null)
    assert.equal(state.localOpen, false)
    controller.dispose()
  })
}

test('1.3.4 #5: a category rename cut off by a switch says it was partly done', async () => {
  let focused = remoteTarget
  let writes = 0
  const bridge = createMockBridge({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: focused,
        result: makeListResultFixture(focused.path, LIB, [
          makeSkillFixture(focused.path, LIB, 'alpha', { tags: ['Tools'], agents: [] }),
          makeSkillFixture(focused.path, LIB, 'beta', { tags: ['Tools'], agents: [] })
        ])
      }),
      'skills.setTags': () => {
        writes += 1
        if (writes === 1) return { ok: true, target: remoteTarget }
        focused = projectB
        return { ok: false, target: projectB, error: { code: 'WORKSPACE_CHANGED', message: 'changed' } }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  await flushMicrotasks()
  controller.startCategoryRename('Tools')
  controller.updateCategoryRenameInput('Kit')
  await controller.saveCategoryRename()
  const state = controller.getState()
  assert.equal(state.target?.workspaceId, projectB.workspaceId)
  assert.equal(state.renamingCategory, null)
  const html = renderPanelHtml(state, TEST_ASSETS)
  assert.ok(html.includes('只改了一部分'))
  assert.ok(!html.includes('没有执行'))
  controller.dispose()
})

test('1.3.4 #6: resolving an imported global skill offers the library version and keeping it global', async () => {
  const solo = makeSkillFixture('/srv/w', LIB, 'solo', {
    agents: [],
    globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }],
    globalLinks: { '~/.agents/skills': { status: 'conflict', userModified: true, path: '/home/u/.agents/skills/solo' } }
  })
  const controller = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeListResultFixture('/srv/w', LIB, [solo]) })
    }
  }), { collapsedSections: { global: false, enabled: false, disabled: false } })
  controller.start()
  await flushMicrotasks()
  controller.askAboutModified('solo', 'global')
  let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
  assert.ok(html.includes('移到回收站，换回库里的版本'))
  assert.ok(html.includes('保留在全局目录（插件不再管理）'))
  assert.ok(!html.includes('移到回收站并停用'))
  await inEnglish(() => {
    html = renderPanelHtml(controller.getState(), TEST_ASSETS)
    assert.ok(html.includes('Move to recycle bin, use the library version'))
    assert.ok(html.includes('Keep in global folder (unmanaged)'))
  })
  controller.dispose()
})

test('1.3.4 #7: a shared folder is named after every agent that reads it', () => {
  const edited = botLinks('x', { status: 'conflict', userModified: true })
  assert.ok(summarizeSkillStatus(['codex', 'antigravity'], edited, BOT_TARGETS)?.text.includes('Claude/Codex/Antigravity'))
  const note = formatToggleConflict(
    { name: 'x', ok: false, enabled: false, links: botLinks('x', { status: 'conflict' }) }, BOT_TARGETS, []
  )
  assert.ok(note?.includes('Claude/Codex/Antigravity'))
  const issue = formatDoctorIssue(
    { type: 'conflict', name: 'x', target: '.claude/skills', message: 'm', fixable: false },
    BOT_TARGETS,
    botLinks('x', { status: 'conflict' })
  )
  assert.ok(issue.includes('[Claude/Codex/Antigravity]'))
})

test('1.3.4: a name conflict shows the folder that is in the way and how to clear it', async () => {
  const links = botLinks('x', { status: 'conflict' })
  const status = summarizeSkillStatus(['claude'], links, BOT_TARGETS)!
  assert.ok(status.text.includes('/bot/.claude/skills/x'))
  assert.ok(status.text.includes('移走或改名'))
  const note = formatToggleConflict({ name: 'x', ok: false, enabled: false, links }, BOT_TARGETS, [])!
  assert.ok(note.includes('/bot/.claude/skills/x'))
  assert.ok(note.includes('移走或改名'))
  await inEnglish(() => {
    const text = summarizeSkillStatus(['claude'], links, BOT_TARGETS)!.text
    assert.ok(text.includes('/bot/.claude/skills/x'))
    assert.ok(text.includes('Move or rename'))
  })
})

for (const action of ['switch agents', 'disable missing', 'global category'] as const) {
  test(`1.3.4 #9: ${action} timing out shows what the server really did`, async () => {
    let done = false
    const bridge = createMockBridge({
      requests: {
        'skills.list': () => ({
          ok: true,
          target: remoteTarget,
          result: makeListResultFixture(
            '/srv/w', LIB,
            [makeSkillFixture('/srv/w', LIB, 'beta', { tags: ['Tools'], agents: done ? ['claude'] : [] })],
            {
              globalCategories: done && action === 'global category' ? ['Tools'] : [],
              missingFromLibrary: done ? [] : [{ name: 'gone', enabled: true, links: {} }]
            }
          )
        }),
        'skills.setAgents': () => ((done = true), { ok: false, target: remoteTarget, error: { code: 'timeout', message: 'timed out' } }),
        'skills.disable': () => ((done = true), { ok: false, target: remoteTarget, error: { code: 'timeout', message: 'timed out' } }),
        'skills.setGlobalCategory': () => ((done = true), { ok: false, target: remoteTarget, error: { code: 'timeout', message: 'timed out' } })
      }
    })
    const controller = new PanelController(bridge)
    controller.start()
    await flushMicrotasks()
    if (action === 'switch agents') await controller.toggleSkillAgent('beta', 'claude')
    else if (action === 'disable missing') await controller.disableMissing('gone')
    else await controller.confirmGlobalCategory('Tools', true)
    const state = controller.getState()
    assert.deepEqual(state.list?.skills[0].agents, ['claude'])
    assert.equal(state.list?.missingFromLibrary.length, 0)
    assert.equal(state.error?.code, 'timeout')
    assert.equal(state.pendingAction, null)
    controller.dispose()
  })
}

test('1.3.4 #11: closing the local-skill banner is remembered per target', async () => {
  let focused = remoteTarget
  const row = {
    name: 'pdf', revision: '1', differs: false, ignored: false,
    sources: [{ path: '/srv/w/.claude/skills/pdf', scope: 'workspace', agents: ['Claude'], folder: '.claude/skills', description: 'PDF' }]
  }
  const bridge = createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: focused }),
      'skills.list': () => ({ ok: true, target: focused, result: { ...makeList(), canDiscover: true } }),
      'skills.discover': () => ({ ok: true, target: focused, result: { skills: [row] } })
    }
  })
  const controller = new PanelController(bridge)
  const banner = () => renderPanelHtml(controller.getState(), TEST_ASSETS).includes('class="local-banner')
  const go = async (to: TargetInfo) => {
    focused = to
    await controller.checkWorkspace({ force: true })
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  }
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  assert.ok(banner())
  controller.localView('local-dismiss', '', 0)
  assert.ok(!banner())
  await go(projectB)
  assert.ok(banner(), 'closing it in one target must not close it in another')
  await go(remoteTarget)
  assert.ok(!banner(), 'it stays closed where it was closed')
  controller.dispose()
})

const UPDATE_COMMAND = 'cd ~/skill-loadout && git pull && bash scripts/install-server.sh'

for (const [label, cliVersion, shown] of [
  ['an older tool', '1.3.2', true],
  ['a tool that reports no version', undefined, true],
  ['the same version', '1.3.4', false],
  ['a newer tool', '1.4.0', false]
] as const) {
  test(`1.3.4: update notice for ${label}`, async () => {
    const controller = new PanelController(createMockBridge({
      requests: {
        'plugin.info': () => ({ selfUpdate: false, version: '1.3.4' }),
        'skills.list': () => ({ ok: true, target: remoteTarget, result: { ...makeList(), cliVersion } })
      }
    }))
    controller.start()
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
    let html = renderPanelHtml(controller.getState(), TEST_ASSETS)
    assert.equal(html.includes('class="cli-notice'), shown)
    if (shown) {
      assert.ok(html.includes(UPDATE_COMMAND.replace(/&/g, '&amp;')))
      assert.ok(html.includes('服务器 my-server'))
      assert.ok(html.includes('data-action="copy-command"'))
      await inEnglish(() => {
        assert.ok(renderPanelHtml(controller.getState(), TEST_ASSETS).includes('server my-server'))
      })
      controller.dismissCliNotice()
      html = renderPanelHtml(controller.getState(), TEST_ASSETS)
      assert.ok(!html.includes('class="cli-notice'))
      await controller.refreshList()
      assert.ok(!renderPanelHtml(controller.getState(), TEST_ASSETS).includes('class="cli-notice'))
    }
    controller.dispose()
  })
}

test('1.3.4: a cached list from before the update raises no notice before the fresh one arrives', async () => {
  const bridge = createMockBridge({
    requests: {
      'plugin.info': () => ({ selfUpdate: false, version: '1.3.4' }),
      'skills.target': () => ({ ok: true, target: remoteTarget }),
      'skills.list': () => new Promise(() => {})
    },
    storage: { [LIST_CACHE_STORAGE_KEY]: { entries: [[remoteTarget.workspaceId, makeList()]] } }
  })
  const controller = new PanelController(bridge)
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  assert.ok(controller.getState().list)
  assert.ok(!renderPanelHtml(controller.getState(), TEST_ASSETS).includes('class="cli-notice'))
  controller.dispose()
})

test('1.3.4: an unsupported command shows the update command', async () => {
  for (const code of ['UNKNOWN_COMMAND', 'UNKNOWN_FLAG']) {
    const controller = new PanelController(createMockBridge({
      requests: {
        'skills.list': () => ({ ok: false, target: remoteTarget, error: { code, message: 'unknown' } })
      }
    }))
    controller.start()
    await flushMicrotasks()
    const html = renderPanelHtml(controller.getState(), TEST_ASSETS)
    assert.ok(html.includes(UPDATE_COMMAND.replace(/&/g, '&amp;')))
    assert.ok(html.includes('服务器 my-server'))
    controller.dispose()
  }
})

test('1.3.4: panel wording fits bots and projects', async () => {
  const controller = new PanelController(createMockBridge({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() })
    }
  }))
  controller.start()
  await flushMicrotasks()
  const html = () => renderPanelHtml(controller.getState(), TEST_ASSETS)
  const visible = () => html().replace(/data-[a-z-]+="[^"]*"/g, '')
  assert.ok(!visible().includes('Workspace'))
  assert.ok(visible().includes('当前 Bot / 项目'))
  assert.ok(html().includes('skills.sh'))
  await inEnglish(() => {
    assert.ok(!/[Ww]orkspace/.test(visible()))
    assert.ok(visible().includes('This Bot / project'))
    assert.ok(html().includes('Search skills.sh or install from GitHub'))
    for (const code of ['WORKSPACE_CHANGED', 'no_focused_workspace', 'workspace_path_unknown', 'MIRROR_MODIFIED', 'SKILL_IS_GLOBAL']) {
      const shown = formatSkillError({ code, message: '' }, 'remote')
      assert.ok(!/workspace/i.test(shown.title + shown.message), code)
    }
  })
  for (const code of ['WORKSPACE_CHANGED', 'no_focused_workspace', 'workspace_path_unknown', 'MIRROR_MODIFIED']) {
    const shown = formatSkillError({ code, message: '' }, 'remote')
    assert.ok(!/Workspace|项目私有/.test(shown.title + shown.message), code)
  }
  await inEnglish(() => {
    const row = {
      name: 'pdf', revision: '1', differs: true, ignored: false,
      sources: [{ path: '/srv/w/.claude/skills/pdf', scope: 'workspace' as const, agents: ['Claude'], folder: '.claude/skills', description: 'PDF' }]
    }
    const local = renderPanelHtml({ ...controller.getState(), localOpen: true, localSkills: [row] }, TEST_ASSETS)
    assert.ok(local.includes('go to the recycle bin'))
    assert.ok(!/to the trash/.test(local))
  })
  controller.dispose()
})

// ---- 1.3.4: one skill of a global category turned off on its own ----

const CATEGORY = '通用'
const GLOBAL_COVERAGE = [
  { id: 'claude', agents: ['Claude Code'], explicit: false },
  { id: 'codebuddy', agents: ['CodeBuddy'], explicit: false },
  { id: 'agents', agents: ['Codex', 'Antigravity'], explicit: false }
]

/** A library with one global category; `off` names the skills turned off on their own. */
function offList(path: string, off: string[], extra: Partial<ListResult> = {}): ListResult {
  const skills = ['alpha', 'beta', 'gamma'].map((name) =>
    off.includes(name)
      ? makeSkillFixture(path, LIB, name, { tags: [CATEGORY], agents: [], globalOff: true, globalTargets: [] })
      : makeSkillFixture(path, LIB, name, { tags: [CATEGORY], global: true, globalTargets: GLOBAL_COVERAGE })
  )
  return makeListResultFixture(path, LIB, skills, { globalCategories: [CATEGORY], canGlobalOff: true, ...extra })
}

/** A panel over a fake CLI that remembers which skills are off. `answer` overrides one request. */
async function offPanel(
  options: {
    off?: string[]
    list?: Partial<ListResult>
    answer?: (input: { name: string; on: boolean; modified?: string }) => unknown
  } = {}
) {
  const off = new Set(options.off ?? [])
  const calls: { name: string; on: boolean; modified?: string; workspaceId?: string }[] = []
  let focused = remoteTarget
  const bridge = createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: focused }),
      'skills.list': () => ({ ok: true, target: focused, result: offList(focused.path, [...off], options.list) }),
      'skills.globalSkill': (input) => {
        const request = input as (typeof calls)[number]
        calls.push(request)
        const special = options.answer?.(request)
        if (special !== undefined) return special
        if (request.on) off.delete(request.name)
        else off.add(request.name)
        return { ok: true, target: focused, result: { ok: true, command: 'global', action: 'skill', off: !request.on, errors: [] } }
      }
    }
  })
  const controller = new PanelController(bridge)
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  const html = () => renderPanelHtml(controller.getState(), TEST_ASSETS)
  /** The HTML of one skill's card, or '' when it is not shown. */
  const card = (name: string) => html().split('<div class="skill-group">').find((part) => part.includes(`class="skill-card`) && part.includes(`data-skill="${name}"`)) ?? ''
  return { controller, calls, card, html, off, focus: (target: TargetInfo) => { focused = target } }
}

test('global off: a healthy global card offers to turn off only that skill, in words', async () => {
  const panel = await offPanel()
  panel.controller.selectCategory(CATEGORY)
  assert.ok(panel.card('beta').includes('data-action="global-off"'))
  assert.ok(panel.card('beta').includes('只关闭这一个（分类里其他的不变）'))
  await inEnglish(() => {
    assert.ok(panel.card('beta').includes('Turn off only this one (the rest of the category stays)'))
  })
  panel.controller.dispose()
})

test('global off: an older CLI, a plain skill and an imported link get no such button', async () => {
  const older = await offPanel({ list: { canGlobalOff: undefined } })
  older.controller.selectCategory(CATEGORY)
  assert.ok(older.card('beta') !== '' && !older.html().includes('data-action="global-off"'))
  await older.controller.setSkillGlobal('beta', false)
  assert.equal(older.calls.length, 0)
  older.controller.dispose()

  const solo = makeSkillFixture('/srv/w', LIB, 'solo', {
    agents: [], tags: ['其他'], globalTargets: [{ id: 'codex', agents: ['Codex'], explicit: true }]
  })
  const plain = makeSkillFixture('/srv/w', LIB, 'plain', { agents: [], tags: ['其他'] })
  const imported = await offPanel({ list: { skills: [solo, plain], globalCategories: [CATEGORY] } })
  imported.controller.selectCategory('其他')
  assert.ok(!imported.html().includes('data-action="global-off"'))
  assert.ok(imported.html().includes('data-action="clear-global"'))
  imported.controller.dispose()
})

test('global off: one click turns it off; the card says so, keeps agent switches and stays in 全部', async () => {
  const panel = await offPanel()
  panel.controller.selectCategory(CATEGORY)
  await panel.controller.setSkillGlobal('beta', false)
  assert.deepEqual(panel.calls, [{ name: 'beta', on: false, workspaceId: remoteTarget.workspaceId }])
  const beta = panel.card('beta')
  assert.ok(beta.includes('已从全局单独关闭'))
  assert.ok(beta.includes('data-action="global-on"') && beta.includes('恢复全局'))
  assert.ok(beta.includes('data-action="toggle-agent"'))
  assert.ok(!beta.includes('data-action="global-off"'))
  // The others stay as they were.
  assert.ok(panel.card('alpha').includes('data-action="global-off"'))

  panel.controller.selectCategory(null)
  assert.ok(panel.card('beta').includes('已从全局单独关闭'), '全部 still shows it')
  assert.equal(panel.card('alpha'), '', 'healthy global skills stay out of 全部, as before')
  assert.ok(getSkillSections(panel.controller.getState()).disabled.some((s) => s.name === 'beta'))
  await inEnglish(() => {
    const card = panel.card('beta')
    assert.ok(card.includes('Turned off globally'))
    assert.ok(card.includes('Restore global'))
    assert.ok(!CJK.test(card.replaceAll(CATEGORY, '')), card)
  })
  panel.controller.dispose()
})

test('global off: restoring sends on and keeps the skill listed, with a notice', async () => {
  const panel = await offPanel({ off: ['beta'] })
  await panel.controller.setSkillGlobal('beta', true)
  assert.deepEqual(panel.calls, [{ name: 'beta', on: true, workspaceId: remoteTarget.workspaceId }])
  // In 全部 it moves to the 全局 section (folded by default) instead of vanishing.
  assert.deepEqual(getSkillSections(panel.controller.getState()).global.map((s) => s.name), ['beta'])
  panel.controller.selectCategory(CATEGORY)
  assert.ok(panel.card('beta').includes('class="skill-notice skill-notice--neutral">已恢复全局'))
  assert.ok(panel.card('beta').includes('data-action="global-off"'))
  panel.controller.dispose()
})

test('global restore: with a folder still in the way the notice keeps the warning colour', async () => {
  const globalLinks = { '~/.agents/skills': { path: '/home/u/.agents/skills/beta', mode: 'mirror' as const, status: 'conflict' as const } as LinkInfo }
  const skills = [makeSkillFixture('/srv/w', LIB, 'beta', { tags: [CATEGORY], global: true, globalTargets: GLOBAL_COVERAGE, globalLinks })]
  const panel = await offPanel({ list: { skills } })
  panel.controller.selectCategory(CATEGORY)
  await panel.controller.setSkillGlobal('beta', true)
  assert.ok(panel.card('beta').includes('class="skill-notice">已恢复全局'))
  panel.controller.dispose()
})

test('global off: restore is offered only while the category is global', async () => {
  const panel = await offPanel({ off: ['beta'], list: { globalCategories: [] } })
  assert.ok(panel.card('beta') !== '')
  assert.ok(!panel.html().includes('data-action="global-on"'))
  assert.ok(!panel.card('beta').includes('已从全局单独关闭'))
  panel.controller.dispose()
})

test('global off: a failure shows on the card, with the state read back from disk', async () => {
  const panel = await offPanel({
    answer: () => ({
      ok: false, target: remoteTarget,
      error: { code: 'IO_ERROR', message: 'EACCES: permission denied' },
      result: { ok: false, off: false, errors: [{ code: 'IO_ERROR', message: 'EACCES: permission denied' }] }
    })
  })
  panel.controller.selectCategory(CATEGORY)
  await panel.controller.setSkillGlobal('beta', false)
  assert.equal(panel.controller.getState().error?.skill, 'beta')
  assert.ok(panel.html().includes('EACCES'))
  assert.ok(panel.card('beta').includes('data-action="global-off"'), 'still global')
  assert.equal(isPanelBusy(panel.controller.getState()), false)
  panel.controller.dispose()
})

test('global off: an edited global copy asks first, then repeats with the choice', async () => {
  const panel = await offPanel({
    answer: (input) => input.modified ? undefined : {
      ok: false, target: remoteTarget,
      error: { code: 'MIRROR_MODIFIED', name: 'beta', message: 'edited' },
      result: { ok: false, off: false, errors: [{ code: 'MIRROR_MODIFIED', name: 'beta', message: 'edited' }] }
    }
  })
  panel.controller.selectCategory(CATEGORY)
  await panel.controller.setSkillGlobal('beta', false)
  assert.equal(panel.controller.getState().error, null)
  const asked = panel.card('beta')
  assert.ok(asked.includes('data-role="modified-choice"'))
  assert.ok(asked.includes('保留在全局目录'))
  await panel.controller.settleModified('keep')
  assert.deepEqual(panel.calls.map((c) => [c.on, c.modified]), [[false, undefined], [false, 'keep']])
  assert.ok(panel.card('beta').includes('已从全局单独关闭'))
  assert.equal(panel.controller.getState().pendingModified, null)
  panel.controller.dispose()
})

test('global off: buttons are disabled and a second click ignored while it runs', async () => {
  let release = (_value: unknown) => {}
  const panel = await offPanel({ answer: () => new Promise((resolve) => { release = resolve }) })
  panel.controller.selectCategory(CATEGORY)
  const running = panel.controller.setSkillGlobal('beta', false)
  await flushMicrotasks()
  assert.equal(isPanelBusy(panel.controller.getState()), true)
  for (const name of ['alpha', 'beta']) {
    assert.match(panel.card(name), /data-action="global-off"[^>]*disabled/)
  }
  await panel.controller.setSkillGlobal('alpha', false)
  assert.equal(panel.calls.length, 1)
  release({ ok: true, target: remoteTarget, result: { ok: true, off: true, errors: [] } })
  await running
  assert.equal(isPanelBusy(panel.controller.getState()), false)
  panel.controller.dispose()
})

test('global off: an answer arriving after the workspace changed leaves nothing on the new one', async () => {
  for (const answer of [
    { ok: false, target: projectB, error: { code: 'MIRROR_MODIFIED', message: 'edited' } },
    { ok: true, target: remoteTarget, result: { ok: true, off: true, errors: [] } }
  ]) {
    let release = (_value: unknown) => {}
    const panel = await offPanel({ answer: () => new Promise((resolve) => { release = resolve }) })
    panel.controller.selectCategory(CATEGORY)
    const running = panel.controller.setSkillGlobal('beta', false)
    await flushMicrotasks()
    panel.focus(projectB)
    release(answer.target === projectB ? answer : { ...answer, target: projectB })
    await running
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
    const state = panel.controller.getState()
    assert.equal(state.target?.workspaceId, projectB.workspaceId)
    assert.equal(state.pendingModified, null)
    assert.equal(state.pendingAction, null)
    assert.equal(state.error, null)
    assert.deepEqual(state.skillNotices, {})
    panel.controller.dispose()
  }
})

test('global off: the category tooltip and confirmation count the skills that stay off', async () => {
  const on = await offPanel({ off: ['beta'] })
  assert.ok(on.html().includes('「通用」已设为全局（其中 1 个已单独关闭），点击取消全局'))
  await inEnglish(() => {
    assert.ok(on.html().includes('&quot;通用&quot; is global (1 turned off on its own), click to undo'))
  })
  on.controller.dispose()

  const off = await offPanel({ off: ['beta'], list: { globalCategories: [] } })
  assert.ok(off.html().includes('1 个单独关闭的会保持关闭'))
  off.controller.toggleGlobalCategoryConfirm(CATEGORY)
  assert.ok(off.html().includes('「通用」里的 2 个 skill 会安装到'))
  assert.ok(off.html().includes('另有 1 个单独关闭过的保持关闭'))
  await inEnglish(() => {
    const html = off.html()
    assert.ok(html.includes('The 2 skills in &quot;通用&quot; will be installed'))
    assert.ok(html.includes('1 turned off on its own stays off'))
  })
  off.controller.dispose()
})

// ---- 1.3.4 rework ----

const offSource = { scope: 'global' as const, folder: '~/.agents/skills', path: '/home/u/.agents/skills/pdf', description: 'PDF', agents: ['Codex'], blocked: 'global-off' as const }
const projectSource = { scope: 'workspace' as const, folder: '.claude/skills', path: '/srv/w/.claude/skills/pdf', description: 'PDF', agents: ['Claude'] }

test('1.3.4 rework #1: a turned-off skill found only in global folders cannot be picked, with the reason', async () => {
  const row = { name: 'pdf', revision: '1', differs: false, ignored: false, blocked: 'global-off' as const, sources: [offSource] }
  const state = { ...createInitialState(), list: makeList(), localSkills: [row] }
  assert.ok(!renderPanelHtml(state, TEST_ASSETS).includes('local-banner'))
  const view = () => renderPanelHtml({ ...state, localOpen: true }, TEST_ASSETS)
  assert.match(view(), /已从全局单独关闭，先恢复全局再导入/)
  assert.match(view(), /data-action="local-pick"[^>]*disabled/)
  assert.ok(!view().includes('目录或管理标记异常'))
  await inEnglish(() => {
    assert.ok(view().includes('Turned off globally. Restore global before importing it.'))
  })
})

test('1.3.4 rework #1: with a project copy too, only that copy is offered and imported', async () => {
  const row = { name: 'pdf', revision: '1', differs: false, ignored: false, sources: [offSource, projectSource] }
  const state = { ...createInitialState(), list: makeList(), localSkills: [row], localOpen: true }
  const view = renderPanelHtml(state, TEST_ASSETS)
  assert.match(view, /<h4>当前 Bot \/ 项目<\/h4>/)
  assert.match(view, /data-index="0" disabled/)
  assert.match(view, /~\/\.agents\/skills<\/span>（不导入）/)
  assert.ok(!view.includes('.claude/skills</span>（不导入）'))
  assert.match(view, /全局目录里的那份不会导入，也不会移动/)
  assert.ok(!view.includes('内容不同'))
  await inEnglish(() => {
    assert.ok(renderPanelHtml(state, TEST_ASSETS).includes('The copy in the global folder is not imported or moved'))
  })
})

const conflictAnswer = (...codes: string[]) => () => {
  const errors = codes.map((code) => ({ code, name: 'beta', message: `${code} at /home/u/.claude/skills/beta`, path: '/home/u/.claude/skills/beta' }))
  return { ok: false, target: remoteTarget, error: { ...errors[0] }, result: { ok: false, off: false, errors, conflicts: [{ name: 'beta' }] } }
}

test('1.3.4 rework #2: a same-name folder met on restore shows on the card, not as a failed operation', async () => {
  const panel = await offPanel({ off: ['beta'], answer: conflictAnswer('LINK_CONFLICT') })
  panel.controller.selectCategory(CATEGORY)
  await panel.controller.setSkillGlobal('beta', true)
  assert.equal(panel.controller.getState().error, null)
  assert.ok(!panel.html().includes('操作失败'))
  assert.equal(panel.controller.getState().skillNotices.beta, '已恢复全局')
  panel.controller.dispose()

  const failed = await offPanel({ off: ['beta'], answer: conflictAnswer('LINK_CONFLICT', 'IO_ERROR') })
  await failed.controller.setSkillGlobal('beta', true)
  assert.equal(failed.controller.getState().error?.skill, 'beta', 'a real failure is still reported')
  failed.controller.dispose()
})

test('1.3.4 rework: a switch while the list is reloading leaves no question or notice on the new target', async () => {
  for (const on of [true, false]) {
    let focused = remoteTarget
    let switchDuringList = false
    const bridge = createMockBridge({
      requests: {
        'skills.target': () => ({ ok: true, target: focused }),
        'skills.list': () => {
          if (switchDuringList) focused = projectB
          return { ok: true, target: focused, result: offList(focused.path, on ? ['beta'] : []) }
        },
        'skills.globalSkill': () => {
          switchDuringList = true
          return on
            ? { ok: true, target: remoteTarget, result: { ok: true, off: false, errors: [] } }
            : { ok: false, target: remoteTarget, error: { code: 'MIRROR_MODIFIED', message: 'edited' } }
        }
      }
    })
    const controller = new PanelController(bridge)
    controller.start()
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
    await controller.setSkillGlobal('beta', on)
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
    const state = controller.getState()
    assert.equal(state.target?.workspaceId, projectB.workspaceId)
    assert.equal(state.pendingModified, null)
    assert.deepEqual(state.skillNotices, {})
    assert.equal(state.pendingAction, null)
    controller.dispose()
  }
})

test('1.3.4 rework: restoring from 全部 shows the success outside the folded group', async () => {
  const panel = await offPanel({ off: ['beta'] })
  await panel.controller.setSkillGlobal('beta', true)
  assert.equal(panel.controller.getState().collapsedSections.global, true, 'the folding stays as it was')
  assert.equal(panel.card('beta'), '')
  assert.match(panel.html(), /class="restore-toast"[\s\S]*「beta」已恢复全局，在“全局”分组里/)
  await inEnglish(async () => {
    // The language is fixed for a panel's life, so the restore itself happens in English.
    const english = await offPanel({ off: ['beta'] })
    await english.controller.setSkillGlobal('beta', true)
    assert.ok(english.html().includes('&quot;beta&quot; is global again. It is in the Global group.'))
    english.controller.dispose()
  })
  panel.controller.dismissSkillNotice('beta')
  assert.ok(!panel.html().includes('restore-toast'))
  panel.controller.dispose()

  // Where the card can be seen, the notice on it is enough.
  const seen = await offPanel({ off: ['beta'] })
  seen.controller.selectCategory(CATEGORY)
  await seen.controller.setSkillGlobal('beta', true)
  assert.ok(seen.card('beta').includes('已恢复全局'))
  assert.ok(!seen.html().includes('restore-toast'))
  seen.controller.dispose()
})

test('1.3.4 rework: the update advice for local Windows names no setting that does not exist', async () => {
  const local = { location: 'local' as const, path: 'C:\\Users\\a\\p' }
  assert.ok(!cliUpdateAdvice(local).text.includes('Local CLI'))
  assert.ok(cliUpdateAdvice(local).text.includes('更新 Skill Loadout 插件'))
  assert.equal(cliUpdateAdvice(local).command, null)
  await inEnglish(() => {
    assert.ok(cliUpdateAdvice(local).text.includes('Update the Skill Loadout plugin'))
  })
})

test('1.3.4 rework: the empty-library button says what the hint above it says', () => {
  const list = { ...makeList(), skills: [] }
  const html = renderPanelHtml({ ...createInitialState(), list, target: remoteTarget }, TEST_ASSETS)
  assert.match(html, /class="dialog-btn dialog-btn--primary empty-state-btn"[^>]*>(<svg.*?<\/svg>)?搜索 skills\.sh 或从 GitHub 安装<\/button>/)
})

// ---- 1.3.5: one-click restore of an edited copy; a Bot's own skills do not prompt ----

const EDITED_COPY: Partial<LinkInfo> = { status: 'conflict', userModified: true, detail: 'mirror modified by user' }
const restoreButton = 'data-action="restore-copy"'

/** alpha: copy in use edited. beta: off, edited copy left. gamma: both. */
function restoreList(path = '/srv/w', extra: Partial<ListResult> = {}, fixed: string[] = []): ListResult {
  const card = (name: string, agents: AgentId[], edited: string[]) =>
    makeSkillFixture(path, LIB, name, {
      agents,
      links: makeProjectLinks(path, name, agents, Object.fromEntries(edited.map((dir) => [dir, fixed.includes(name) && dir === '.agents/skills' ? {} : EDITED_COPY])))
    })
  return makeListResultFixture(path, LIB, [
    card('alpha', ['claude', 'antigravity', 'codex'], ['.agents/skills']),
    card('beta', [], ['.agents/skills']),
    card('gamma', ['claude', 'antigravity', 'codex'], ['.agents/skills', '.agent/skills'])
  ], { canRestore: true, ...extra })
}

async function restorePanel(options: { list?: Partial<ListResult>; answer?: () => unknown } = {}) {
  const fixed: string[] = []
  const calls: [string, unknown][] = []
  let focused = remoteTarget
  const answer = (method: string, input: unknown) => {
    calls.push([method, input])
    const special = options.answer?.()
    if (special !== undefined) return special
    const name = (input as { name?: string; names?: string[] }).names?.[0] ?? (input as { name: string }).name
    fixed.push(name)
    return { ok: true, target: focused, result: { ok: true, settled: [{ action: 'trashed', path: '/x' }], results: [{ name }], errors: [] } }
  }
  const controller = new PanelController(createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: focused }),
      'skills.list': () => ({ ok: true, target: focused, result: restoreList(focused.path, options.list, fixed) }),
      'skills.enable': (input) => answer('skills.enable', input),
      'skills.resolveGlobal': (input) => answer('skills.resolveGlobal', input)
    }
  }))
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  const html = () => renderPanelHtml(controller.getState(), TEST_ASSETS)
  const card = (name: string) => html().split('<div class="skill-group">').find((part) => part.includes(`class="skill-card`) && part.includes(`data-skill="${name}"`)) ?? ''
  return { controller, calls, card, html, focus: (target: TargetInfo) => { focused = target } }
}

test('restore: a copy in use gets the button, a left one keeps Resolve, and both can be on one card', async () => {
  const panel = await restorePanel()
  assert.ok(panel.card('alpha').includes(restoreButton) && panel.card('alpha').includes('>恢复成库里的版本</button>'))
  assert.ok(!panel.card('alpha').includes('data-action="ask-modified"'))
  assert.ok(!panel.card('beta').includes(restoreButton) && panel.card('beta').includes('data-action="ask-modified"'))
  assert.ok(panel.card('gamma').includes(restoreButton) && panel.card('gamma').includes('data-action="ask-modified"'))
  await inEnglish(() => {
    assert.ok(panel.card('alpha').includes('>Restore library version</button>'))
  })
  panel.controller.dispose()

  const older = await restorePanel({ list: { canRestore: undefined } })
  assert.ok(!older.html().includes(restoreButton))
  await older.controller.restoreLibraryCopy('alpha', 'agents')
  assert.equal(older.calls.length, 0)
  older.controller.dispose()
})

test('restore: one click sends enable with restore, shows the disk again and says where the edited copy went', async () => {
  const panel = await restorePanel()
  await panel.controller.restoreLibraryCopy('alpha', 'agents')
  assert.deepEqual(panel.calls, [['skills.enable', { names: ['alpha'], modified: 'restore', workspaceId: remoteTarget.workspaceId }]])
  const state = panel.controller.getState()
  assert.equal(state.pendingAction, null)
  assert.equal(state.pendingModified, null)
  assert.ok(!panel.card('alpha').includes(restoreButton))
  assert.ok(panel.card('alpha').includes('class="skill-notice skill-notice--neutral">已恢复成库里的版本。改过的那份在回收站；从回收站还原会用它替换库里的版本。'))
  assert.deepEqual(state.list?.skills[0]!.agents, ['claude', 'antigravity', 'codex'])
  panel.controller.dispose()
  await inEnglish(async () => {
    const english = await restorePanel()
    await english.controller.restoreLibraryCopy('alpha', 'agents')
    assert.ok(english.card('alpha').includes('Library version restored. Your edited copy is in the recycle bin; restoring it from there replaces the library version with it.'))
    english.controller.dispose()
  })
})

test('restore: a failure never says restored, and the card shows what is on disk', async () => {
  const error = { code: 'IO_ERROR', message: 'EACCES: cannot write' }
  for (const settled of [[], [{ action: 'trashed', path: '/x' }]]) {
    const panel = await restorePanel({ answer: () => ({ ok: false, target: remoteTarget, result: { ok: false, settled, results: [{ name: 'alpha' }], errors: [error] }, error }) })
    await panel.controller.restoreLibraryCopy('alpha', 'agents')
    const card = panel.card('alpha')
    assert.ok(panel.html().includes('cannot write'))
    assert.ok(!panel.html().includes('已恢复成库里的版本。'))
    assert.ok(card.includes(restoreButton), 'the list still reports the edited copy')
    assert.equal(card.includes('class="skill-notice">改过的那份已移到回收站；从回收站还原会用它替换库里的版本。'), settled.length > 0)
    assert.ok(!card.includes('skill-notice--neutral'))
    assert.equal(panel.controller.getState().pendingAction, null)
    panel.controller.dispose()
  }
  const lost = await restorePanel({ answer: () => Promise.reject(new Error('timed out')) })
  await lost.controller.restoreLibraryCopy('alpha', 'agents')
  assert.ok(lost.html().includes('timed out') && !lost.html().includes('已恢复成库里的版本'))
  assert.deepEqual(lost.controller.getState().skillNotices, {})
  lost.controller.dispose()
})

test('restore: buttons are disabled and a second click ignored while it runs', async () => {
  let release = (_value: unknown) => {}
  const panel = await restorePanel({ answer: () => new Promise((resolve) => { release = resolve }) })
  const running = panel.controller.restoreLibraryCopy('alpha', 'agents')
  await flushMicrotasks()
  assert.ok(isPanelBusy(panel.controller.getState()))
  assert.match(panel.card('alpha'), /data-action="restore-copy"[^>]* disabled/)
  assert.match(panel.card('gamma'), /data-action="restore-copy"[^>]* disabled/)
  await panel.controller.restoreLibraryCopy('gamma', 'agents')
  assert.equal(panel.calls.length, 1)
  release({ ok: true, target: remoteTarget, result: { ok: true, settled: [], results: [{ name: 'alpha' }], errors: [] } })
  await running
  assert.equal(isPanelBusy(panel.controller.getState()), false)
  assert.deepEqual(panel.controller.getState().skillNotices, {}, 'nothing was moved, so nothing is claimed')
  panel.controller.dispose()
})

test('restore: an answer arriving after the Bot or project changed leaves nothing on the new one', async () => {
  for (const target of [projectB, remoteTarget]) {
    let release = (_value: unknown) => {}
    const panel = await restorePanel({ answer: () => new Promise((resolve) => { release = resolve }) })
    const running = panel.controller.restoreLibraryCopy('alpha', 'agents')
    await flushMicrotasks()
    panel.focus(projectB)
    release({ ok: true, target, result: { ok: true, settled: [{ action: 'trashed', path: '/x' }], results: [{ name: 'alpha' }], errors: [] } })
    await running
    for (let i = 0; i < 4; i += 1) await flushMicrotasks()
    const state = panel.controller.getState()
    assert.equal(state.target?.workspaceId, projectB.workspaceId)
    assert.equal(state.pendingAction, null)
    assert.equal(state.error, null)
    assert.deepEqual(state.skillNotices, {})
    panel.controller.dispose()
  }
})

test('restore: an edited global copy gets the button next to Resolve, only where the library version comes back', async () => {
  const globalLinks = { '~/.agents/skills': { path: '/home/u/.agents/skills/x', mode: 'mirror' as const, ...EDITED_COPY } as LinkInfo }
  const skills = [
    makeSkillFixture('/srv/w', LIB, 'covered', { agents: [], tags: ['通用'], global: true, globalTargets: GLOBAL_COVERAGE, globalLinks }),
    makeSkillFixture('/srv/w', LIB, 'loose', { agents: [], globalTargets: [], globalLinks })
  ]
  const panel = await restorePanel({ list: { skills, globalCategories: ['通用'] } })
  panel.controller.toggleSection('global')
  const covered = panel.card('covered')
  assert.match(covered, /data-action="restore-copy" data-scope="global"/)
  assert.match(covered, /data-action="ask-modified" data-scope="global"/)
  panel.controller.askAboutModified('covered', 'global')
  assert.ok(panel.card('covered').includes('保留在全局目录（插件不再管理）'))
  assert.ok(!panel.card('covered').includes(restoreButton), 'the open question offers the same')
  panel.controller.cancelModified()
  assert.ok(panel.card('loose').includes('data-action="ask-modified"') && !panel.card('loose').includes(restoreButton))
  await panel.controller.restoreLibraryCopy('covered', 'global')
  assert.deepEqual(panel.calls, [['skills.resolveGlobal', { name: 'covered', modified: 'restore', workspaceId: remoteTarget.workspaceId }]])
  assert.ok(panel.card('covered').includes('已恢复成库里的版本'))
  panel.controller.dispose()
})

const ownSource = { scope: 'workspace' as const, folder: '.claude/skills', path: '/bot/skills/note', description: 'Bot note', agents: ['Claude', 'Codex'], botOwn: true }
const otherSource = { scope: 'global' as const, folder: '~/.codex/skills', path: '/home/u/.codex/skills/both', description: 'Global', agents: ['Antigravity'] }
const discovered = (name: string, sources: object[]) => ({ name, revision: name, sources, differs: false, ignored: false })

async function botPanel(rows: object[]) {
  const sent: unknown[] = []
  const controller = new PanelController(createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: remoteTarget }),
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList({ canDiscover: true }) }),
      'skills.discover': () => ({ ok: true, target: remoteTarget, result: { skills: rows } }),
      'skills.local': (input) => {
        sent.push(input)
        return { ok: true, target: remoteTarget, result: { results: [] } }
      }
    }
  }))
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  return { controller, sent, html: () => renderPanelHtml(controller.getState(), TEST_ASSETS) }
}

test("a Bot's own skills raise no banner but are offered under ＋, marked and unticked", async () => {
  const panel = await botPanel([discovered('note', [ownSource])])
  assert.ok(!panel.html().includes('class="local-banner'))
  panel.controller.openInstall()
  assert.ok(panel.html().includes('data-action="local-open"'))
  panel.controller.localView('local-open', '', 0)
  const view = panel.html()
  assert.ok(view.includes('这个 Bot 自己的 skill。导入后由插件管理，Bot 再改它会变成“改过的副本”。'))
  assert.match(view, /data-action="local-pick" data-skill="note" aria-label="note">/)
  assert.ok(!view.includes('data-action="local-ignore" data-skill="note"'))
  assert.match(view, /data-action="local-ignore" disabled/)
  await panel.controller.updateLocal('ignore-local')
  assert.deepEqual(panel.sent, [])
  await inEnglish(() => {
    assert.ok(panel.html().includes('This Bot\'s own skill. Once imported, Skill Loadout manages it: if the Bot edits it again, it becomes an edited copy.'))
  })
  panel.controller.localView('local-pick', 'note', 0)
  await panel.controller.updateLocal('import-local')
  assert.equal(panel.sent.length, 1)
  panel.controller.dispose()
})

test("the banner is decided by the sources that are not the Bot's own", async () => {
  const panel = await botPanel([discovered('note', [ownSource]), discovered('both', [ownSource, otherSource])])
  const banner = panel.html().split('<aside class="local-banner')[1]!.split('</aside>')[0]!
  assert.ok(banner.includes('发现 1 个不在库里的 skill') && banner.includes('<small>Antigravity</small>'), banner)
  await panel.controller.updateLocal('ignore-local')
  assert.deepEqual((panel.sent[0] as { choices: { name: string }[] }).choices.map((c) => c.name), ['both'])
  panel.controller.localView('local-open', '', 0)
  assert.ok(panel.html().includes('其中一份是这个 Bot 自己的 skill。'))
  assert.ok(panel.html().includes('data-action="local-ignore" data-skill="both"'))
  panel.controller.dispose()

  const ignored = await botPanel([discovered('both', [ownSource, { ...otherSource, ignored: true }])])
  assert.ok(!ignored.html().includes('class="local-banner'))
  ignored.controller.dispose()
  // An older CLI sends no mark: every such skill prompts, as before.
  const older = await botPanel([discovered('note', [{ ...ownSource, botOwn: undefined }])])
  assert.ok(older.html().includes('class="local-banner'))
  older.controller.dispose()
})

test("a source that cannot be imported does not raise the banner for a Bot's own skill", async () => {
  // Turned off globally, with a global original left, and the Bot has its own copy of the same name.
  const panel = await botPanel([discovered('pdf', [ownSource, offSource])])
  assert.ok(!panel.html().includes('class="local-banner'))
  await panel.controller.updateLocal('ignore-local')
  assert.deepEqual(panel.sent, [])
  panel.controller.dispose()
})

// ---- 1.3.5: agents reading one shared folder are switched together ----

const THREE: AgentId[] = ['claude', 'antigravity', 'codex']

/** What `list` reports for these agents. `bot`: `.agents/skills` is the folder `.claude/skills` is. */
function diskLinks(agents: readonly AgentId[], bot: boolean, editedCopy = false): Record<string, LinkInfo> {
  const links = makeProjectLinks('/srv/w', 'alpha', agents)
  if (bot) {
    const shared = agents.includes('claude') || agents.includes('codex')
    links['.claude/skills']!.status = shared ? 'linked' : 'missing'
    links['.agents/skills'] = { ...links['.claude/skills']!, mode: 'mirror', path: '/srv/w/.agents/skills/alpha', aliasOf: '.claude/skills' }
    links['.agent/skills']!.status = !shared && agents.includes('antigravity') ? 'linked' : 'missing'
  }
  if (editedCopy) Object.assign(links['.agent/skills']!, EDITED_COPY)
  return links
}

/** A panel on one skill over a fake CLI that keeps the record. `answer` overrides one setAgents. */
async function switchPanel(
  recorded: AgentId[],
  options: { bot?: boolean; installed?: AgentId[]; answer?: (agents: AgentId[]) => unknown; editedCopy?: boolean } = {}
) {
  const bot = options.bot ?? true
  let record = recorded
  const sent: AgentId[][] = []
  const list = () => makeListResultFixture('/srv/w', LIB, [
    makeSkillFixture('/srv/w', LIB, 'alpha', { agents: record, links: diskLinks(record, bot, options.editedCopy) })
  ], { installedAgents: options.installed ?? ['claude', 'antigravity', 'codebuddy', 'codex'] })
  const controller = new PanelController(createMockBridge({
    requests: {
      'skills.target': () => ({ ok: true, target: remoteTarget }),
      'skills.list': () => ({ ok: true, target: remoteTarget, result: list() }),
      'skills.setAgents': (input) => {
        const { agents } = input as { agents: AgentId[] }
        sent.push(agents)
        const special = options.answer?.(agents)
        if (special !== undefined) return special
        record = agents
        const links = diskLinks(agents, bot, options.editedCopy)
        return {
          ok: true,
          target: remoteTarget,
          result: { ok: true, results: [{ name: 'alpha', ok: true, enabled: agents.length > 0, agents, links }], record: list().record, errors: [] }
        }
      }
    }
  }))
  controller.start()
  for (let i = 0; i < 4; i += 1) await flushMicrotasks()
  const html = () => renderPanelHtml(controller.getState(), TEST_ASSETS)
  const button = (agent: AgentId) => html().match(new RegExp(`<button[^>]*data-action="toggle-agent"[^>]*data-agent="${agent}"[^>]*>`))?.[0] ?? ''
  const all = () => html().match(/<button[^>]*data-action="toggle-all-agents"[^>]*>/)![0]
  return {
    controller,
    sent,
    html,
    button,
    all,
    /** The agents shown lit. */
    lit: () => AGENT_IDS.filter((id) => button(id).includes('aria-pressed="true"')),
    shown: () => AGENT_IDS.filter((id) => button(id) !== ''),
    click: (agent: AgentId) => controller.toggleSkillAgent('alpha', agent)
  }
}

test('shared folder: groups follow aliasOf, whichever folders are one', () => {
  const ordinary = makeProjectLinks('/w', 'x', [])
  for (const id of AGENT_IDS) assert.deepEqual(sharedAgentGroup(id, ordinary), [id])

  const bot = diskLinks([], true)
  for (const id of THREE) assert.deepEqual(sharedAgentGroup(id, bot), THREE)
  assert.deepEqual(sharedAgentGroup('codebuddy', bot), ['codebuddy'])

  // .codebuddy/skills is that folder too.
  const four = { ...bot, '.codebuddy/skills': { ...bot['.codebuddy/skills']!, aliasOf: '.claude/skills' } }
  for (const id of AGENT_IDS) assert.deepEqual(sharedAgentGroup(id, four), [...AGENT_IDS])

  // Only some folders are one (Windows, or a hand-made link): just their readers.
  const two = { ...ordinary, '.codebuddy/skills': { ...ordinary['.codebuddy/skills']!, aliasOf: '.claude/skills' } }
  assert.deepEqual(sharedAgentGroup('claude', two), ['claude', 'codebuddy'])
  assert.deepEqual(sharedAgentGroup('codex', two), ['codex'])
  assert.deepEqual(sharedAgentGroup('antigravity', two), ['antigravity'])
})

test('shared folder: any of the three switches all of them, CodeBuddy stays on its own', async () => {
  for (const clicked of THREE) {
    const panel = await switchPanel([])
    await panel.click(clicked)
    assert.deepEqual(panel.sent, [THREE], `on by ${clicked}`)
    assert.deepEqual(panel.lit(), THREE)
    await panel.click(clicked)
    assert.deepEqual(panel.sent[1], [], `off by ${clicked}`)
    assert.deepEqual(panel.lit(), [])
    panel.controller.dispose()
  }
  const panel = await switchPanel(['codebuddy'])
  await panel.click('claude')
  assert.deepEqual(panel.lit(), [...AGENT_IDS])
  await panel.click('codex')
  assert.deepEqual(panel.sent[1], ['codebuddy'])
  await panel.click('claude')
  await panel.click('codebuddy')
  assert.deepEqual(panel.sent[3], THREE)
  assert.deepEqual(panel.lit(), THREE)
  panel.controller.dispose()
})

test('shared folder: an old claude-only or codex-only record shows all three, without rewriting it', async () => {
  for (const recorded of [['claude'], ['antigravity', 'codex']] as AgentId[][]) {
    const panel = await switchPanel(recorded)
    assert.deepEqual(panel.lit(), THREE, recorded.join())
    assert.deepEqual(panel.sent, [])
    await panel.click('antigravity')
    assert.deepEqual(panel.sent, [[]])
    panel.controller.dispose()
  }
})

test('shared folder: an Antigravity-only record lights only Antigravity and half-lights "all"', async () => {
  const panel = await switchPanel(['antigravity'])
  assert.deepEqual(panel.lit(), ['antigravity'])
  assert.ok(panel.all().includes('aria-pressed="mixed"'))
  await panel.click('antigravity')
  assert.deepEqual(panel.sent, [[]])
  panel.controller.dispose()

  for (const clicked of ['claude', 'codex'] as AgentId[]) {
    const other = await switchPanel(['antigravity'])
    await other.click(clicked)
    assert.deepEqual(other.sent, [THREE])
    assert.deepEqual(other.lit(), THREE)
    other.controller.dispose()
  }
})

test('shared folder: an undetected agent gets no button, and switching off takes hidden ones along', async () => {
  const noCodex = await switchPanel([], { installed: ['claude', 'antigravity'] })
  await noCodex.click('claude')
  assert.deepEqual(noCodex.sent, [['claude', 'antigravity']])
  assert.deepEqual(noCodex.shown(), ['claude', 'antigravity'])
  assert.ok(noCodex.all().includes('aria-pressed="true"'))
  noCodex.controller.dispose()

  const claudeOnly = await switchPanel(['claude'], { installed: ['claude'] })
  assert.deepEqual(claudeOnly.shown(), ['claude'])
  assert.ok(claudeOnly.button('claude').includes('title="Claude：已安装，点击移除"'))
  claudeOnly.controller.dispose()

  // Recorded but undetected: the button stays so it can be switched off, and all of them go.
  const hidden = await switchPanel(['antigravity', 'codex'], { installed: ['claude'] })
  assert.deepEqual(hidden.shown(), ['claude', 'codex'])
  await hidden.click('claude')
  assert.deepEqual(hidden.sent, [[]])
  assert.deepEqual(hidden.shown(), ['claude'])
  hidden.controller.dispose()
})

test('shared folder: the "all" button follows the groups', async () => {
  const panel = await switchPanel([])
  assert.ok(panel.all().includes('aria-pressed="false"'))
  await panel.click('claude')
  assert.ok(panel.all().includes('aria-pressed="mixed"'))
  await panel.controller.toggleAllSkillAgents('alpha')
  assert.ok(panel.all().includes('aria-pressed="true"'))
  await panel.controller.toggleAllSkillAgents('alpha')
  assert.deepEqual(panel.sent.at(-1), [])
  panel.controller.dispose()
})

test('shared folder: the three wait together, and a failure puts them back', async () => {
  let fail = (_value: unknown) => {}
  const panel = await switchPanel(['antigravity'], { answer: () => new Promise((resolve) => { fail = resolve }) })
  const running = panel.click('claude')
  await flushMicrotasks()
  for (const id of THREE) assert.ok(panel.button(id).includes('agent-btn--pending'), id)
  assert.ok(!panel.button('codebuddy').includes('agent-btn--pending'))
  assert.deepEqual(panel.lit(), THREE)
  fail({ ok: false, target: remoteTarget, error: { code: 'IO_ERROR', message: 'EACCES' } })
  await running
  assert.deepEqual(panel.lit(), ['antigravity'])
  assert.ok(!panel.html().includes('agent-btn--pending'))
  panel.controller.dispose()
})

test('shared folder: tooltips say the three go together, and the two-agent hint is not shown', async () => {
  const panel = await switchPanel([])
  assert.match(panel.button('claude'), /title="Claude：点击和 Antigravity、Codex 一起安装" aria-label="Claude：点击和 Antigravity、Codex 一起安装"/)
  assert.ok(panel.button('codebuddy').includes('title="CodeBuddy：点击安装"'))
  await panel.click('codex')
  assert.ok(panel.button('codex').includes('title="Codex：已安装，点击和 Claude、Antigravity 一起移除"'))
  assert.ok(!panel.html().includes('coupled-hint'))
  await inEnglish(() => {
    assert.ok(panel.button('claude').includes('aria-label="Claude: on, click to remove with Antigravity, Codex"'))
  })
  panel.controller.dispose()

  // Only Antigravity on: each tooltip names the ones that would change with it.
  const lone = await switchPanel(['antigravity'])
  assert.ok(lone.button('antigravity').includes('title="Antigravity：已安装，点击移除"'))
  assert.ok(lone.button('claude').includes('title="Claude：点击和 Codex 一起安装"'))
  await inEnglish(() => {
    assert.ok(lone.button('claude').includes('title="Claude: click to install with Codex"'))
  })
  lone.controller.dispose()
})

test('shared folder: an ordinary project behaves as before', async () => {
  const panel = await switchPanel([], { bot: false })
  await panel.click('claude')
  assert.deepEqual(panel.lit(), ['claude'])
  await panel.click('antigravity')
  assert.deepEqual(panel.sent[1], ['claude', 'antigravity'])
  assert.ok(!panel.html().includes('coupled-hint'))
  await panel.click('antigravity')
  await panel.click('codex')
  assert.deepEqual(panel.sent[3], THREE)
  assert.ok(panel.html().includes('Codex 和 Antigravity 共用一个目录'))
  assert.ok(panel.button('codex').includes('title="Codex：已安装，点击移除"'))
  await panel.click('codex')
  assert.deepEqual(panel.sent[4], ['claude', 'antigravity'])
  await panel.click('codex')
  await panel.click('antigravity')
  assert.deepEqual(panel.sent[6], ['claude'])
  panel.controller.dispose()
})

test('shared folder: an edited second copy is asked about on the card, as keeping the skill on', async () => {
  const refuse = (agents: AgentId[]) => {
    const links = diskLinks(agents, true, true)
    const error = { code: 'MIRROR_MODIFIED', message: 'edited', name: 'alpha' }
    return { ok: false, target: remoteTarget, error, result: { ok: false, results: [{ name: 'alpha', ok: false, enabled: true, agents, links }], record: { enabled: {} }, errors: [error] } }
  }
  const panel = await switchPanel(['antigravity'], { editedCopy: true, answer: refuse })
  await panel.click('claude')
  assert.ok(panel.html().includes('移到回收站，换回库里的版本'))
  assert.ok(!panel.html().includes('移到回收站并停用'))
  await panel.controller.settleModified('trash')
  assert.deepEqual(panel.sent, [THREE, THREE])
  panel.controller.dispose()

  // Switching the group off with that copy still asks to turn off.
  const off = await switchPanel(['antigravity'], { editedCopy: true, answer: () => refuse(['antigravity']) })
  await off.click('antigravity')
  assert.ok(off.html().includes('移到回收站并停用'))
  off.controller.dispose()
})

test('edited copies: the recycle bin note says what restoring does', async () => {
  for (const kind of ['turn-off', 'relink'] as const) {
    assert.ok(modifiedChoiceTexts(kind).explain.startsWith('从回收站还原改过的副本，会用它替换库里的版本。保留的话'))
  }
  assert.ok(modifiedChoiceTexts('delete').explain.startsWith('从回收站还原改过的副本，它会作为这个 skill 放回库里。保留的话'))
  await inEnglish(() => {
    assert.ok(modifiedChoiceTexts('turn-off').explain.startsWith('Restoring an edited copy from the recycle bin replaces the library version with it. If you keep it'))
    assert.ok(modifiedChoiceTexts('delete').explain.startsWith('Restoring an edited copy from the recycle bin puts it back into the library as this skill. If you keep it'))
  })
})
