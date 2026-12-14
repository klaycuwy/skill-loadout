// Scenarios for `orca plugin check`. Requests are stubbed so no `orca` process is started.
import { defineCheck } from 'orca/testing'
import {
  makeGlobalLinks,
  makeListResultFixture,
  makeProjectLinks,
  makeSkillFixture
} from './fakeOrca'
import type { ListResult, TargetInfo } from './protocol'

const target: TargetInfo = {
  workspaceId: 'r::/home/klaycuwy/orca/projects/orca skill',
  name: 'orca skill',
  path: '/home/klaycuwy/orca/projects/orca skill',
  location: 'remote',
  environment: '07275649-590d-4845-b861-a9623e026425',
  environmentName: '100.119.10.86'
}

const LIB = '/home/klaycuwy/.orca-skill-library'

const readyList: ListResult = makeListResultFixture(
  target.path,
  LIB,
  [
    makeSkillFixture(target.path, LIB, 'code-review', {
      displayName: '代码审查助手',
      description: '在提交前自动检查代码质量、边界条件与潜在安全问题。',
      tags: ['代码审查', '常用'],
      fileCount: 4,
      agents: ['claude', 'antigravity', 'codebuddy', 'codex']
    }),
    makeSkillFixture(target.path, LIB, 'api-docs', {
      displayName: 'API 文档生成',
      description: '根据路由和类型定义生成简洁的接口文档。',
      tags: ['文档', '常用'],
      fileCount: 2,
      agents: ['claude', 'antigravity']
    }),
    makeSkillFixture(target.path, LIB, 'orca-sync', {
      displayName: '同步冲突示例',
      description: '演示目录存在同名文件夹时的冲突提示。',
      tags: ['文档'],
      agents: ['claude', 'antigravity', 'codebuddy', 'codex'],
      links: makeProjectLinks(target.path, 'orca-sync', ['claude', 'antigravity', 'codebuddy', 'codex'], {
        '.agents/skills': { status: 'broken' },
        '.codebuddy/skills': { status: 'conflict' }
      })
    }),
    makeSkillFixture(target.path, LIB, 'writing-helper', {
      displayName: '写作润色助手',
      description: '全局分类中的通用辅助技能，自动安装到所有项目。',
      tags: ['00 通用辅助'],
      global: true
    }),
    makeSkillFixture(target.path, LIB, 'prompt-craft', {
      displayName: '提示词优化',
      description: '演示全局安装遇到同名目录冲突时的提示。',
      tags: ['00 通用辅助'],
      global: true,
      globalLinks: makeGlobalLinks('prompt-craft', true, {
        '~/.claude/skills': { status: 'conflict', detail: 'existing directory' }
      })
    })
  ],
  { globalCategories: ['00 通用辅助'] }
)

const perAgentList: ListResult = makeListResultFixture(target.path, LIB, [
  makeSkillFixture(target.path, LIB, 'claude-only', {
    displayName: '仅 Claude 启用',
    description: '只安装到 .claude/skills。',
    agents: ['claude']
  }),
  makeSkillFixture(target.path, LIB, 'antigravity-only', {
    displayName: '仅 Antigravity 启用',
    description: '只安装到 .agent/skills。',
    agents: ['antigravity']
  }),
  makeSkillFixture(target.path, LIB, 'codex-coupled', {
    displayName: 'Codex 与 Antigravity 联动',
    description: '同时启用 Codex 和 Antigravity（共用 .agents/skills）。',
    agents: ['antigravity', 'codex']
  }),
  makeSkillFixture(target.path, LIB, 'not-enabled', {
    displayName: '未安装任何 Agent',
    description: '所有 Agent 按钮均为关闭态。',
    agents: []
  })
])

export default defineCheck({
  ready: {
    requests: {
      'skills.list': () => ({ ok: true, target, result: readyList }),
      'plugin.checkUpdate': () => ({
        ok: true,
        result: {
          root: '/repo',
          branch: 'main',
          head: 'fc2d419',
          upstream: 'origin/main',
          behind: 1,
          ahead: 0,
          dirty: false
        }
      })
    }
  },
  perAgent: {
    requests: {
      'skills.list': () => ({ ok: true, target, result: perAgentList })
    }
  },
  globalCategory: {
    persisted: {
      plugin: {
        previewSelectedTag: '00 通用辅助'
      }
    },
    requests: {
      'skills.list': () => ({ ok: true, target, result: readyList })
    }
  },
  globalConfirm: {
    persisted: {
      plugin: {
        previewSelectedTag: '文档',
        previewGlobalConfirm: { category: '文档', targetGlobal: true }
      }
    },
    requests: {
      'skills.list': () => ({ ok: true, target, result: readyList })
    }
  },
  emptyLibrary: {
    requests: {
      'skills.list': () => ({
        ok: true,
        target,
        result: makeListResultFixture(target.path, LIB, [])
      })
    }
  },
  cliNotInstalled: {
    requests: {
      'skills.list': () => ({
        ok: false,
        target,
        error: {
          code: 'server_cli_not_installed',
          message: 'orca-skill is not installed on the server.'
        }
      })
    }
  },
  ambiguous: {
    requests: {
      'skills.list': () => ({
        ok: false,
        target: { ...target, environment: null, environmentName: null },
        error: {
          code: 'environment_ambiguous',
          message: 'Several Orca servers are saved (100.119.10.86, office-linux).'
        }
      })
    }
  },
  busy: {
    persisted: { plugin: { previewBusy: true } },
    requests: {
      'skills.list': () => ({ ok: true, target, result: readyList })
    }
  },
  pendingDelete: {
    persisted: {
      plugin: {
        previewPendingDelete: {
          name: 'code-review',
          preview: {
            ok: true,
            command: 'remove',
            workspace: target.path,
            library: LIB,
            name: 'code-review',
            dryRun: true,
            workspaces: [
              { path: '/home/klaycuwy/orca/projects/orca skill', present: true, action: 'would_disable' },
              { path: '/home/klaycuwy/orca/projects/web-app', present: true, action: 'would_disable' }
            ],
            trashedTo: null,
            errors: []
          }
        }
      }
    },
    requests: {
      'skills.list': () => ({ ok: true, target, result: readyList })
    }
  }
})
