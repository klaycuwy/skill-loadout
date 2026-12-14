import {
  afterEach,
  assert,
  hostError,
  mockHost,
  mount,
  test,
  type TestPanel,
  type TreeSnapshot
} from 'orca/testing'
import {
  makeGlobalLinks,
  makeGlobalResultFixture,
  makeListResultFixture,
  makeProjectLinks,
  makeSkillFixture
} from './fakeOrca'
import * as panel from './panel'
import { AGENT_IDS, type AgentId, type DoctorResult, type ListResult, type TargetInfo, type ToggleResult } from './protocol'

function collectVisibleStrings(node: TreeSnapshot | string | null): string[] {
  if (node == null) return []
  if (typeof node === 'string') return [node]
  const out: string[] = []
  const label = node.props?.label
  if (typeof label === 'string') out.push(label)
  const title = node.props?.title
  if (typeof title === 'string') out.push(title)
  for (const child of node.children ?? []) {
    out.push(...collectVisibleStrings(child))
  }
  return out
}

function assertCleanCopy(view: TestPanel): void {
  const strings = collectVisibleStrings(view.tree())
  for (const s of strings) {
    assert.ok(!s.startsWith('开关 '), `unexpected "开关 " prefix in: ${s}`)
    assert.ok(!s.includes('个文件'), `unexpected "个文件" in: ${s}`)
    assert.ok(!s.includes('未开启'), `unexpected "未开启" in: ${s}`)
    assert.ok(!/共\s*\d+\s*个/.test(s), `unexpected "共 N 个" in: ${s}`)
    assert.ok(!/已同步\s*\d+\s*个目录/.test(s), `unexpected "已同步 N 个目录" in: ${s}`)
  }
}

let view: TestPanel | undefined
afterEach(async () => {
  await view?.unmount()
  view = undefined
})

const remoteTarget: TargetInfo = {
  workspaceId: 'r::/srv/w',
  name: 'orca skill',
  path: '/srv/w',
  location: 'remote',
  environment: 'env-1',
  environmentName: '100.119.10.86'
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

test('renders header, remote target, per-agent chips, all button, warnings, and footer hint', async () => {
  const host = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() })
    }
  })
  view = await mount(panel, { host })

  assert.ok(view.find({ type: 'Heading', text: 'Skill 同步' }))
  assert.ok(view.find({ type: 'IconButton', label: '刷新' }))
  assert.ok(view.find({ type: 'IconButton', label: '体检' }))
  assert.equal(view.find({ type: 'Button', text: '刷新' }), null)
  assert.equal(view.find({ type: 'Button', text: '体检' }), null)
  assert.ok(view.find({ text: 'orca skill' }))
  assert.ok(view.find({ text: /服务器 100\.119\.10\.86/ }))
  assert.ok(view.find({ type: 'Text', text: 'Alpha 助手' }))
  assert.ok(view.find({ type: 'Text', text: 'beta' }))
  assert.equal(view.findAll({ type: 'Button', text: '全部' }).length, 3)
  assert.equal(view.findAll({ type: 'Button', text: 'Claude' }).length, 3)
  assert.equal(view.findAll({ type: 'Button', text: 'Antigravity' }).length, 3)
  assert.equal(view.findAll({ type: 'Button', text: 'CodeBuddy' }).length, 3)
  assert.equal(view.findAll({ type: 'Button', text: 'Codex' }).length, 3)
  assert.equal(view.findAll({ type: 'IconButton', label: '改分类' }).length, 3)
  assert.equal(view.findAll({ type: 'IconButton', label: '删除' }).length, 3)
  assert.equal(view.find({ type: 'Button', text: '改分类' }), null)
  assert.ok(view.find({ text: /CodeBuddy 有同名文件冲突/ }))
  assert.ok(view.find({ text: /Codex\/Antigravity 链接已失效/ }))
  assert.ok(view.find({ text: '开关后，新开的对话才会生效。' }))
  assert.ok(view.find({ type: 'IconButton', label: '更新插件' }))
  assert.equal(view.find({ type: 'Button', text: '更新插件' }), null)
  assertCleanCopy(view)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('renders local target badge as 本机', async () => {
  const host = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: localTarget, result: makeList() })
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: '本机' }))
  assert.deepEqual(view.errors, [])
})

test('agent chip toggle sends skills.setAgents, disables while pending, and updates chip state', async () => {
  const received: unknown[] = []
  let resolveReq!: (value: unknown) => void
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const reqPromise = new Promise((resolve) => {
    resolveReq = resolve
  })

  const host = mockHost({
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
        markStarted()
        return reqPromise
      }
    }
  })
  view = await mount(panel, { host })

  const beforeBtn = view.find({ type: 'Button', text: 'Claude' })
  assert.equal(beforeBtn?.props.variant, 'ghost')
  assert.equal(beforeBtn?.props.tooltip, '安装到 Claude')

  const pressDone = view.press({ type: 'Button', text: 'Claude' })
  await started
  await new Promise((resolve) => setTimeout(resolve, 15))

  assert.equal(view.find({ type: 'Button', text: 'Claude' })?.props.disabled, true)
  const spinner = view.find({ type: 'Spinner' })
  assert.equal(spinner?.props.labelHidden, true)

  resolveReq(makeSetAgentsResponse('beta', ['claude']))
  await pressDone

  assert.deepEqual(received, [{ name: 'beta', agents: ['claude'] }])
  const afterBtn = view.find({ type: 'Button', text: 'Claude' })
  assert.equal(afterBtn?.props.variant, 'solid')
  assert.equal(afterBtn?.props.tone, 'accent')
  assert.equal(afterBtn?.props.tooltip, '从 Claude 移除')
  assertCleanCopy(view)
  assert.deepEqual(view.errors, [])
})

test('codex and antigravity coupling toggles together and shows muted hint once', async () => {
  const received: unknown[] = []
  const host = mockHost({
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
  view = await mount(panel, { host })

  // Turning Codex ON also turns Antigravity ON and shows the one-time muted hint
  await view.press({ type: 'Button', text: 'Codex' })
  assert.deepEqual(received[0], { name: 'beta', agents: ['antigravity', 'codex'] })
  assert.equal(view.find({ type: 'Button', text: 'Codex' })?.props.variant, 'solid')
  assert.equal(view.find({ type: 'Button', text: 'Antigravity' })?.props.variant, 'solid')
  const hint = view.find({ type: 'Text', text: 'Codex 和 Antigravity 共用一个目录，所以会一起开关。' })
  assert.ok(hint)
  assert.equal(hint?.props.muted, true)

  // Turning Antigravity OFF while Codex is ON also turns Codex OFF; hint is one-time so not shown again
  await view.press({ type: 'Button', text: 'Antigravity' })
  assert.deepEqual(received[1], { name: 'beta', agents: [] })
  assert.equal(view.find({ type: 'Button', text: 'Codex' })?.props.variant, 'ghost')
  assert.equal(view.find({ type: 'Button', text: 'Antigravity' })?.props.variant, 'ghost')
  assert.equal(
    view.find({ type: 'Text', text: 'Codex 和 Antigravity 共用一个目录，所以会一起开关。' }),
    null
  )

  // Turning Codex ON again, then turning Codex OFF keeps Antigravity ON
  await view.press({ type: 'Button', text: 'Codex' })
  assert.deepEqual(received[2], { name: 'beta', agents: ['antigravity', 'codex'] })
  await view.press({ type: 'Button', text: 'Codex' })
  assert.deepEqual(received[3], { name: 'beta', agents: ['antigravity'] })
  assert.equal(view.find({ type: 'Button', text: 'Codex' })?.props.variant, 'ghost')
  assert.equal(view.find({ type: 'Button', text: 'Antigravity' })?.props.variant, 'solid')
})

test('全部 button turns all 4 agents on when partial/off and clears all when all 4 on', async () => {
  const received: unknown[] = []
  const host = mockHost({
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
  view = await mount(panel, { host })

  const allBefore = view.find({ type: 'Button', text: '全部' })
  assert.equal(allBefore?.props.variant, 'ghost')
  assert.equal(allBefore?.props.tooltip, '给所有 Agent 安装')

  // Partial -> all four
  await view.press({ type: 'Button', text: '全部' })
  assert.deepEqual(received[0], { name: 'beta', agents: [...AGENT_IDS] })
  const allOn = view.find({ type: 'Button', text: '全部' })
  assert.equal(allOn?.props.variant, 'solid')
  assert.equal(allOn?.props.tone, 'accent')
  assert.equal(allOn?.props.tooltip, '全部取消')

  // All four -> empty
  await view.press({ type: 'Button', text: '全部' })
  assert.deepEqual(received[1], { name: 'beta', agents: [] })
  const allOff = view.find({ type: 'Button', text: '全部' })
  assert.equal(allOff?.props.variant, 'ghost')
  assert.equal(allOff?.props.tooltip, '给所有 Agent 安装')
})

test('shows conflict notice when setAgents encounters a real folder in the way', async () => {
  const host = mockHost({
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
          record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: { beta: ['codebuddy'] } },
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
  view = await mount(panel, { host })
  await view.press({ type: 'Button', text: 'CodeBuddy' })

  assert.ok(view.find({ text: /已存在同名文件或文件夹，已保留原样未覆盖/ }))
  assert.deepEqual(view.errors, [])
})

test('renders global skill card with 全局 badge, muted install text, global conflict warning, and edit/delete', async () => {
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
  const host = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: listWithGlobals })
    }
  })
  view = await mount(panel, { host })

  assert.equal(view.findAll({ type: 'Badge', text: '全局' }).length, 2)
  assert.equal(view.findAll({ type: 'Text', text: '已安装到服务器所有项目、所有 Agent' }).length, 2)
  assert.ok(view.find({ type: 'Text', text: '~/.claude/skills 里已有同名 skill，未覆盖' }))
  // No agent chips or per-card 全部 button (only the category filter 全部 button exists)
  assert.equal(view.find({ type: 'Button', text: 'Claude' }), null)
  assert.equal(view.find({ type: 'Button', text: 'Codex' }), null)
  assert.equal(view.findAll({ type: 'Button', text: '全部' }).length, 1)
  // Global category chip uses globe icon
  const globalChip = view.find({ type: 'Button', text: '00 通用辅助 (2)' })
  assert.equal(globalChip?.props.icon, 'globe')
  // Edit and delete buttons stay
  assert.equal(view.findAll({ type: 'IconButton', label: '改分类' }).length, 2)
  assert.equal(view.findAll({ type: 'IconButton', label: '删除' }).length, 2)
  assertCleanCopy(view)
})

test('global category switch shows confirm callout for ON and OFF, calls setGlobalCategory, and refreshes', async () => {
  const globalCalls: unknown[] = []
  let isGlobalNow = false
  let listCalls = 0
  const host = mockHost({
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
  view = await mount(panel, { host })
  assert.equal(listCalls, 1)
  // No global switch when 全部 is selected
  assert.equal(view.find({ type: 'Switch', label: '设为全局（服务器上所有项目都安装）' }), null)

  // Select category -> shows global switch unchecked
  await view.press({ type: 'Button', text: '00 通用辅助 (2)' })
  const sw = view.find({ type: 'Switch', label: '设为全局（服务器上所有项目都安装）' })
  assert.ok(sw)
  assert.equal(sw?.props.checked, false)

  // Turn ON -> shows warning confirm first, does not send yet
  await view.toggle({ label: '设为全局（服务器上所有项目都安装）' })
  assert.equal(globalCalls.length, 0)
  assert.ok(
    view.find({
      type: 'Callout',
      text: /「00 通用辅助」里的 2 个 skill 会安装到服务器上所有项目、所有 Agent，并从各项目里的单独设置中移除。/
    })
  )

  // Cancel dismisses confirm without sending
  await view.press({ type: 'Button', text: '取消' })
  assert.equal(globalCalls.length, 0)
  assert.equal(view.find({ type: 'Callout', text: /确认设为全局/ }), null)

  // Turn ON again and confirm -> sends setGlobalCategory(true) and refreshes
  await view.toggle({ label: '设为全局（服务器上所有项目都安装）' })
  await view.press({ type: 'Button', text: '确认设为全局' })
  assert.deepEqual(globalCalls, [{ category: '00 通用辅助', global: true }])
  assert.equal(listCalls, 2)
  assert.equal(
    view.find({ type: 'Switch', label: '设为全局（服务器上所有项目都安装）' })?.props.checked,
    true
  )
  assert.equal(view.find({ type: 'Button', text: '00 通用辅助 (2)' })?.props.icon, 'globe')
  assert.equal(view.findAll({ type: 'Badge', text: '全局' }).length, 2)

  // Turn OFF -> shows warning confirm for disable
  await view.toggle({ label: '设为全局（服务器上所有项目都安装）' })
  assert.equal(globalCalls.length, 1)
  assert.ok(
    view.find({
      type: 'Callout',
      text: /取消全局后，这些 skill 会从所有项目中移除，需要时再在项目里单独开启。/
    })
  )

  // Confirm OFF -> sends setGlobalCategory(false) and refreshes
  await view.press({ type: 'Button', text: '确认取消全局' })
  assert.deepEqual(globalCalls, [
    { category: '00 通用辅助', global: true },
    { category: '00 通用辅助', global: false }
  ])
  assert.equal(listCalls, 3)
  assert.equal(
    view.find({ type: 'Switch', label: '设为全局（服务器上所有项目都安装）' })?.props.checked,
    false
  )
  assert.equal(view.find({ type: 'Badge', text: '全局' }), null)
})

test('missingFromLibrary section allows disabling leftover links', async () => {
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
  const host = mockHost({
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
            record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: { alpha: [...AGENT_IDS] } },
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
  view = await mount(panel, { host })

  assert.ok(view.find({ type: 'Heading', text: '仓库里已不存在' }))
  assert.ok(view.find({ text: 'old-skill' }))

  await view.press({ text: '停用' })
  assert.deepEqual(disabledNames, [{ names: ['old-skill'] }])
  assert.equal(view.find({ text: 'old-skill' }), null)
  assert.equal(view.find({ type: 'Heading', text: '仓库里已不存在' }), null)
})

test('doctor and fix flow shows issues, runs fix, and refreshes list', async () => {
  const doctorInputs: unknown[] = []
  let listCalls = 0
  const host = mockHost({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: remoteTarget, result: makeList() }
      },
      'skills.doctor': (input) => {
        doctorInputs.push(input)
        if ((input as { fix?: boolean } | undefined)?.fix) {
          const fixedResult: DoctorResult = {
            ok: true,
            command: 'doctor',
            workspace: '/srv/w',
            library: LIB,
            fix: true,
            healthy: true,
            record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: { alpha: [...AGENT_IDS] } },
            issues: [],
            fixed: [
              {
                action: 'created_link',
                name: 'alpha',
                target: '.claude/skills',
                path: '/srv/w/.claude/skills/alpha'
              }
            ],
            errors: []
          }
          return { ok: true, target: remoteTarget, result: fixedResult }
        }
        const issueResult: DoctorResult = {
          ok: false,
          command: 'doctor',
          workspace: '/srv/w',
          library: LIB,
          fix: false,
          healthy: false,
          record: { path: '/srv/w/.orca-skills.json', exists: true, version: 2, enabled: { alpha: [...AGENT_IDS] } },
          issues: [
            {
              type: 'missing_link',
              name: 'alpha',
              target: '.claude/skills',
              path: '/srv/w/.claude/skills/alpha',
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

  view = await mount(panel, { host })
  assert.equal(listCalls, 1)

  await view.press({ type: 'IconButton', label: '体检' })
  assert.ok(view.find({ type: 'Callout', text: /缺少链接：alpha \[Claude\]/ }))
  assert.ok(view.find({ type: 'Button', text: '修复' }))

  await view.press({ text: '修复' })
  assert.deepEqual(doctorInputs, [undefined, { fix: true }])
  assert.equal(listCalls, 2)
  assert.ok(view.find({ type: 'Callout', text: /已自动修复 1 项问题/ }))
})

test('renders Chinese empty state when skill library is empty', async () => {
  const host = mockHost({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeList({ skills: [], missingFromLibrary: [] })
      })
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ type: 'EmptyState', text: /~\/\.orca-skill-library\/skills\// }))
  assert.ok(view.find({ type: 'EmptyState', text: /orca-skill import/ }))
})

test('renders Chinese hints for each known error code and expandable details for terminal errors', async () => {
  const cases: {
    code: string
    message: string
    output?: string
    expected: RegExp
    expectDetails?: boolean
  }[] = [
    {
      code: 'no_focused_workspace',
      message: 'No workspace is focused.',
      expected: /请先在 Orca 中打开或选中一个工作区/
    },
    {
      code: 'server_cli_not_installed',
      message: 'orca-skill missing',
      expected: /docs\/INSTALL\.md/
    },
    {
      code: 'environment_ambiguous',
      message: 'Several Orca servers are saved (srv-a, srv-b).',
      expected: /srv-a, srv-b.*Server environment/
    },
    {
      code: 'environment_not_found',
      message: 'No saved environment.',
      expected: /Server environment/
    },
    {
      code: 'orca_cli_not_found',
      message: 'orca not found',
      expected: /Orca CLI path/
    },
    {
      code: 'SKILL_IS_GLOBAL',
      message: 'Skill is managed globally.',
      expected: /全局分类里的 Skill 已自动安装到所有项目/
    },
    {
      code: 'unsupported_workspace',
      message: 'Windows folder not supported',
      output: 'win32 detail line',
      expected: /unsupported_workspace/,
      expectDetails: true
    },
    {
      code: 'timeout',
      message: 'Timed out after 45s',
      output: 'last terminal line',
      expected: /timeout/,
      expectDetails: true
    },
    {
      code: 'output_truncated',
      message: 'Frame truncated',
      output: 'truncated tail',
      expected: /output_truncated/,
      expectDetails: true
    }
  ]

  for (const c of cases) {
    const host = mockHost({
      requests: {
        'skills.list': () => ({
          ok: false,
          target: null,
          error: { code: c.code, message: c.message, ...(c.output ? { output: c.output } : {}) }
        })
      }
    })
    view = await mount(panel, { host })
    assert.ok(view.find({ type: 'Callout', text: c.expected }), `missing hint for ${c.code}`)
    if (c.expectDetails) {
      assert.ok(
        view.find({ type: 'Collapsible', title: '详细信息' }) ||
          view.find({ type: 'Collapsible', text: /详细信息/ }),
        `missing details for ${c.code}`
      )
      await view.toggle({ type: 'Collapsible' })
      const codeView = view.find({ type: 'CodeView' })
      assert.ok(codeView, `missing CodeView for ${c.code}`)
      assert.equal(codeView.props.code, c.output)
    }
    await view.unmount()
    view = undefined
  }
})

test('workspace.changed refreshes only when workspaceId actually changes', async () => {
  let listCalls = 0
  const host = mockHost({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return { ok: true, target: remoteTarget, result: makeList() }
      }
    }
  })
  view = await mount(panel, { host })
  assert.equal(listCalls, 1)

  // Terminal opened in the same workspace -> should not refresh
  await view.emit('workspace.changed', {
    context: {
      workspaceId: remoteTarget.workspaceId,
      branch: 'main',
      displayName: 'orca skill',
      terminals: [{ id: 't1', title: 'bash' }]
    }
  })
  assert.equal(listCalls, 1)

  // Switched to another workspace -> should refresh
  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'r::/srv/other',
      branch: 'main',
      displayName: 'other',
      terminals: []
    }
  })
  assert.equal(listCalls, 2)
})

test('renders category badges without fileCount/count text, hides active filter badge, and survives refresh', async () => {
  const listWithTags = makeList({
    skills: [
      { ...makeList().skills[0], tags: ['00 通用辅助', '04 网页与界面'], fileCount: 4 },
      { ...makeList().skills[1], tags: ['00 通用辅助'], fileCount: 12 },
      makeSkillFixture('/srv/w', LIB, 'gamma', {
        displayName: 'Gamma 工具',
        agents: [],
        tags: [],
        links: makeProjectLinks('/srv/w', 'gamma', [], {
          '.agents/skills': { status: 'broken' }
        })
      })
    ]
  })
  const host = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: listWithTags })
    }
  })
  view = await mount(panel, { host })

  assertCleanCopy(view)
  assert.equal(view.findAll({ type: 'Badge', text: '00 通用辅助' }).length, 2)
  assert.equal(view.findAll({ type: 'Badge', text: '04 网页与界面' }).length, 1)
  assert.ok(view.find({ text: /Codex\/Antigravity 存在失效链接/ }))

  // Selecting a category narrows cards and hides the matching badge (keeps non-matching badges)
  await view.press({ type: 'Button', text: '00 通用辅助 (2)' })
  assert.ok(view.find({ type: 'Text', text: 'Alpha 助手' }))
  assert.ok(view.find({ type: 'Text', text: 'beta' }))
  assert.equal(view.find({ type: 'Text', text: 'Gamma 工具' }), null)
  assert.equal(view.find({ type: 'Badge', text: '00 通用辅助' }), null)
  assert.ok(view.find({ type: 'Badge', text: '04 网页与界面' }))
  assertCleanCopy(view)

  // Selecting a single-match category hides its badge and narrows to 1 skill
  await view.press({ type: 'Button', text: '04 网页与界面 (1)' })
  assert.ok(view.find({ type: 'Text', text: 'Alpha 助手' }))
  assert.equal(view.find({ type: 'Text', text: 'beta' }), null)
  assert.equal(view.find({ type: 'Badge', text: '04 网页与界面' }), null)
  assert.ok(view.find({ type: 'Badge', text: '00 通用辅助' }))

  // Survives refresh via IconButton
  await view.press({ type: 'IconButton', label: '刷新' })
  assert.ok(view.find({ type: 'Text', text: 'Alpha 助手' }))
  assert.equal(view.find({ type: 'Text', text: 'beta' }), null)
  assert.equal(view.find({ type: 'Badge', text: '04 网页与界面' }), null)

  // Clicking active tag again clears filter and restores all badges
  await view.press({ type: 'Button', text: '04 网页与界面 (1)' })
  assert.ok(view.find({ type: 'Text', text: 'beta' }))
  assert.ok(view.find({ type: 'Text', text: 'Gamma 工具' }))
  assert.equal(view.findAll({ type: 'Badge', text: '00 通用辅助' }).length, 2)
  assert.equal(view.findAll({ type: 'Badge', text: '04 网页与界面' }).length, 1)
  assertCleanCopy(view)
})

test('edit tags normalises Chinese/English commas and spaces, validates rules, and saves', async () => {
  const sent: unknown[] = []
  let listCalls = 0
  const host = mockHost({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return {
          ok: true,
          target: remoteTarget,
          result: makeList({
            skills: [{ ...makeList().skills[0], tags: ['旧标签'] }]
          })
        }
      },
      'skills.setTags': (input) => {
        sent.push(input)
        return {
          ok: true,
          target: remoteTarget,
          result: {
            ok: true,
            command: 'tags',
            workspace: '/srv/w',
            library: LIB,
            name: 'alpha',
            tags: ['前端', '后端', '工具'],
            errors: []
          }
        }
      }
    }
  })
  view = await mount(panel, { host })
  assert.equal(listCalls, 1)

  await view.press({ type: 'IconButton', label: '改分类' })
  // Invalid tag (>32 chars) shows rule and sends nothing
  await view.type({ label: '修改 Alpha 助手 的分类' }, 'a'.repeat(33), { replace: true })
  await view.press({ type: 'Button', text: '保存' })
  assert.ok(view.find({ text: /分类规则：每个分类 1–32 个字符/ }))
  assert.equal(sent.length, 0)

  // Categories separated by Chinese/English commas; spaces stay inside a category name
  await view.type(
    { label: '修改 Alpha 助手 的分类' },
    '00 通用辅助，04 网页与界面, 00 通用辅助',
    { replace: true }
  )
  await view.press({ type: 'Button', text: '保存' })

  assert.deepEqual(sent, [{ name: 'alpha', tags: ['00 通用辅助', '04 网页与界面'] }])
  assert.equal(listCalls, 2)
})

test('delete flow runs dry-run, shows confirmation, cancels cleanly, or confirms and refreshes', async () => {
  const removeCalls: unknown[] = []
  let listCalls = 0
  const host = mockHost({
    requests: {
      'skills.list': () => {
        listCalls += 1
        return {
          ok: true,
          target: remoteTarget,
          result: makeList({
            skills: [makeList().skills[0]]
          })
        }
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
              { path: '/srv/proj-b', present: true, action: dryRun ? 'would_disable' : 'disabled' },
              { path: '/srv/proj-c', present: false, action: 'not_present' }
            ],
            trashedTo: dryRun ? null : `${LIB}/.trash/alpha-1`,
            errors: []
          }
        }
      }
    }
  })
  view = await mount(panel, { host })
  assert.equal(listCalls, 1)

  await view.press({ type: 'IconButton', label: '删除' })
  assert.deepEqual(removeCalls, [{ name: 'alpha', dryRun: true }])
  assert.ok(view.find({ type: 'Callout', text: /删除 alpha？它会从 2 个工作区中移除（proj-a、proj-b）/ }))

  // Cancel does not call remove again
  await view.press({ type: 'Button', text: '取消' })
  assert.equal(removeCalls.length, 1)
  assert.equal(view.find({ type: 'Callout', text: /确认删除/ }), null)

  // Confirm calls real remove and refreshes
  await view.press({ type: 'IconButton', label: '删除' })
  await view.press({ type: 'Button', text: '确认删除' })
  assert.deepEqual(removeCalls, [
    { name: 'alpha', dryRun: true },
    { name: 'alpha', dryRun: true },
    { name: 'alpha' }
  ])
  assert.equal(listCalls, 2)
})

test('shows REMOVE_BLOCKED error in Chinese with details', async () => {
  const host = mockHost({
    requests: {
      'skills.list': () => ({
        ok: true,
        target: remoteTarget,
        result: makeList({ skills: [makeList().skills[0]] })
      }),
      'skills.remove': () => ({
        ok: false,
        target: remoteTarget,
        error: {
          code: 'REMOVE_BLOCKED',
          message: 'Workspace proj-a has a conflict.',
          output: 'conflict at /srv/proj-a/.claude/skills/alpha'
        }
      })
    }
  })
  view = await mount(panel, { host })
  await view.press({ type: 'IconButton', label: '删除' })
  assert.ok(view.find({ type: 'Callout', text: /无法删除 Skill \(REMOVE_BLOCKED\)/ }))
  assert.ok(view.find({ type: 'Collapsible', title: '详细信息' }))
})

test('plugin.checkUpdate on open respects the 6-hour throttle', async () => {
  let checkCalls = 0
  const checkResult = {
    root: '/repo',
    branch: 'main',
    head: 'abc1234',
    upstream: 'origin/main',
    behind: 2,
    ahead: 0,
    dirty: false
  }

  // Fresh open -> calls plugin.checkUpdate
  const host1 = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.checkUpdate': () => {
        checkCalls += 1
        return { ok: true, result: checkResult }
      }
    }
  })
  view = await mount(panel, { host: host1 })
  assert.equal(checkCalls, 1)
  assert.ok(view.find({ type: 'Code', text: 'abc1234' }))
  assert.ok(view.find({ type: 'Badge', text: '有新版本（2 个更新）' }))
  assert.equal(view.find({ type: 'IconButton', label: '更新插件' })?.props.tone, 'accent')
  await view.unmount()
  view = undefined

  // Checked 1 hour ago -> throttled, does not call plugin.checkUpdate
  const host2 = mockHost({
    storage: {
      'skill-sync.updateCheck': {
        checkedAt: Date.now() - 60 * 60 * 1000,
        result: { ...checkResult, behind: 0 }
      }
    },
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.checkUpdate': () => {
        checkCalls += 1
        return { ok: true, result: checkResult }
      }
    }
  })
  view = await mount(panel, { host: host2 })
  assert.equal(checkCalls, 1)
  assert.ok(view.find({ type: 'Badge', text: '已是最新' }))
})

test('更新插件 shows updated commits, dirty files error, and reload-in-flight message', async () => {
  const host1 = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.update': () => ({
        ok: true,
        result: {
          updated: true,
          from: 'abc1234',
          to: 'def5678',
          commits: [{ hash: 'def5678', subject: 'feat: add self-update' }]
        }
      })
    }
  })
  view = await mount(panel, { host: host1 })
  await view.press({ type: 'IconButton', label: '更新插件' })
  assert.ok(view.find({ type: 'Callout', text: /已更新：abc1234 → def5678/ }))
  assert.ok(view.find({ text: /feat: add self-update/ }))
  assert.ok(view.find({ text: /插件会自动重新加载/ }))
  await view.unmount()
  view = undefined

  // Dirty error lists changed files
  const host2 = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.update': () => ({
        ok: false,
        error: {
          code: 'plugin_repo_dirty',
          message: 'Local changes exist.',
          output: 'plugin/src/panel.tsx\nREADME.md'
        }
      })
    }
  })
  view = await mount(panel, { host: host2 })
  await view.press({ type: 'IconButton', label: '更新插件' })
  assert.ok(view.find({ type: 'Callout', text: /本地插件仓库有未提交的改动/ }))
  const codeView = view.find({ type: 'CodeView' })
  assert.ok(codeView)
  assert.match(String(codeView.props.code), /plugin\/src\/panel\.tsx/)
  await view.unmount()
  view = undefined

  // Reload in flight (unavailable/timeout rejection)
  const host3 = mockHost({
    requests: {
      'skills.list': () => ({ ok: true, target: remoteTarget, result: makeList() }),
      'plugin.update': () => {
        throw hostError('unavailable', 'Worker reloading')
      }
    }
  })
  view = await mount(panel, { host: host3 })
  await view.press({ type: 'IconButton', label: '更新插件' })
  assert.ok(view.find({ type: 'Callout', text: /插件正在重新加载，请稍候再打开面板查看/ }))
})
