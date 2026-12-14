// Scenarios for `orca plugin check`. Requests are stubbed so no `orca` process is started.
import { defineCheck } from 'orca/testing'
import type { ListResult, TargetInfo } from './protocol'

const target: TargetInfo = {
  workspaceId: 'r::/home/klaycuwy/orca/projects/orca skill',
  name: 'orca skill',
  path: '/home/klaycuwy/orca/projects/orca skill',
  location: 'remote',
  environment: '07275649-590d-4845-b861-a9623e026425',
  environmentName: '100.119.10.86'
}

const targets = [
  { id: 'claude', dir: '.claude/skills', agents: ['Claude Code'] },
  { id: 'agents', dir: '.agents/skills', agents: ['Codex', 'Antigravity'] },
  { id: 'codebuddy', dir: '.codebuddy/skills', agents: ['CodeBuddy'] }
]

const readyList: ListResult = {
  ok: true,
  command: 'list',
  workspace: target.path,
  library: '/home/klaycuwy/.orca-skill-library',
  targets,
  record: {
    path: `${target.path}/.orca-skills.json`,
    exists: true,
    version: 1,
    enabled: ['code-review', 'orca-sync']
  },
  skills: [
    {
      name: 'code-review',
      displayName: '代码审查助手',
      description: '在提交前自动检查代码质量、边界条件与潜在安全问题。',
      path: '/home/klaycuwy/.orca-skill-library/skills/code-review',
      enabled: true,
      tags: ['代码审查', '常用'],
      fileCount: 4,
      links: {
        '.claude/skills': { status: 'linked', path: `${target.path}/.claude/skills/code-review` },
        '.agents/skills': { status: 'linked', path: `${target.path}/.agents/skills/code-review` },
        '.codebuddy/skills': { status: 'linked', path: `${target.path}/.codebuddy/skills/code-review` }
      }
    },
    {
      name: 'api-docs',
      displayName: 'API 文档生成',
      description: '根据路由和类型定义生成简洁的接口文档。',
      path: '/home/klaycuwy/.orca-skill-library/skills/api-docs',
      enabled: false,
      tags: ['文档', '常用'],
      fileCount: 2,
      links: {
        '.claude/skills': { status: 'missing', path: `${target.path}/.claude/skills/api-docs` },
        '.agents/skills': { status: 'missing', path: `${target.path}/.agents/skills/api-docs` },
        '.codebuddy/skills': { status: 'missing', path: `${target.path}/.codebuddy/skills/api-docs` }
      }
    },
    {
      name: 'orca-sync',
      displayName: '同步冲突示例',
      description: '演示目录存在同名文件夹时的冲突提示。',
      path: '/home/klaycuwy/.orca-skill-library/skills/orca-sync',
      enabled: true,
      links: {
        '.claude/skills': { status: 'linked', path: `${target.path}/.claude/skills/orca-sync` },
        '.agents/skills': { status: 'broken', path: `${target.path}/.agents/skills/orca-sync` },
        '.codebuddy/skills': { status: 'conflict', path: `${target.path}/.codebuddy/skills/orca-sync` }
      }
    }
  ],
  missingFromLibrary: [],
  errors: []
}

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
  emptyLibrary: {
    requests: {
      'skills.list': () => ({
        ok: true,
        target,
        result: { ...readyList, skills: [], missingFromLibrary: [] }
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
            library: '/home/klaycuwy/.orca-skill-library',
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
