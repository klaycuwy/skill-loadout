// Builds/serves the HTML panel and renders dark-theme 480px PNG previews in headless Chrome
// with a mocked `window.orca` backed by fixtures from src/fakeOrca.ts.
//
//   node plugin/scripts/preview.mjs [--theme dark|light] [--width 480] [--lang zh|en]
//
// --lang en renders the panel in English (the mocked Orca locale is en-US) with English demo skills
// and writes to .preview/en/; the default is Chinese into .preview/.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ORCA_THEME_CSS, startPanelServer } from './panelServer.mjs'

const execFileAsync = promisify(execFile)

const {
  makeGlobalLinks,
  makeListResultFixture,
  makeProjectLinks,
  makeSkillFixture
} = await import('../src/fakeOrca.ts')

const PLUGIN_DIR = path.resolve(import.meta.dirname, '..')
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome'

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback
}

const THEME = parseArg('--theme', 'dark') === 'light' ? 'light' : 'dark'
const WIDTH = Number(parseArg('--width', '480')) || 480
const LANG = parseArg('--lang', 'zh') === 'en' ? 'en' : 'zh'
const OUT_DIR = path.join(PLUGIN_DIR, '.preview', ...(LANG === 'en' ? ['en'] : []))
/** Demo data in the preview language: T('中文', 'English'). */
const T = (zh, en) => (LANG === 'en' ? en : zh)
// Category names used by the fixtures and by the scenario scripts that click them.
const CAT = {
  general: T('00 通用辅助', '00 General'),
  dev: T('01 开发协作', '01 Dev'),
  docs: T('02 文档与写作', '02 Docs'),
  web: T('04 网页与界面', '04 Web & UI')
}

const TARGET = {
  workspaceId: 'r::/home/alice/projects/demo',
  name: 'demo',
  path: '/home/alice/projects/demo',
  location: 'remote',
  environment: '00000000-0000-4000-8000-000000000000',
  environmentName: 'my-server'
}

const LIB = '/home/alice/.orca-skill-library'

function buildFixtureList() {
  return makeListResultFixture(
    TARGET.path,
    LIB,
    [
      makeSkillFixture(TARGET.path, LIB, 'code-review', {
        displayName: T('代码审查助手', 'Code reviewer'),
        description: T('在提交前自动检查代码质量、边界条件与潜在安全问题。', 'Checks code quality, edge cases and security issues before you commit.'),
        tags: [CAT.dev, CAT.web],
        agents: ['claude', 'antigravity', 'codebuddy', 'codex']
      }),
      makeSkillFixture(TARGET.path, LIB, 'api-docs', {
        displayName: T('API 文档生成', 'API docs'),
        description: T('根据路由和类型定义生成简洁的接口文档，自动同步参数与返回值示例。', 'Writes concise API docs from routes and types, with parameter and response examples.'),
        tags: [CAT.docs],
        agents: ['claude', 'antigravity']
      }),
      makeSkillFixture(TARGET.path, LIB, 'ui-polish', {
        displayName: T('界面视觉打磨', 'UI polish'),
        description: T('优化组件间距、配色对比度与窄侧边栏布局平衡。', 'Tunes spacing, color contrast and narrow sidebar layouts.'),
        tags: [CAT.web],
        agents: ['claude']
      }),
      makeSkillFixture(TARGET.path, LIB, 'orca-sync', {
        displayName: T('同步冲突示例', 'Sync conflict demo'),
        description: T('演示目录存在同名文件夹或失效链接时的警告提示。', 'Shows the warning when a folder has a same-name copy or a broken link.'),
        tags: [CAT.dev],
        agents: ['antigravity', 'codex'],
        links: makeProjectLinks(TARGET.path, 'orca-sync', ['antigravity', 'codex'], {
          '.agents/skills': { status: 'broken' },
          '.codebuddy/skills': { status: 'conflict' }
        })
      }),
      makeSkillFixture(TARGET.path, LIB, 'draft-helper', {
        displayName: T('周报与纪要整理', 'Meeting notes'),
        description: T('从零散记录中快速提炼要点、结论与待办清单。', 'Turns scattered notes into key points, decisions and to-dos.'),
        tags: [CAT.docs],
        agents: []
      }),
      makeSkillFixture(TARGET.path, LIB, 'architecture-diagram', {
        description: 'Create validated architecture, workflow, and sequence diagrams for complex systems.',
        tags: [CAT.web],
        agents: []
      }),
      makeSkillFixture(TARGET.path, LIB, 'agent-reach', {
        description: T('只读读取各平台内容：搜索、读帖、看评论、取字幕、查行情和职位。', 'Read-only access to many platforms: search, posts, comments, subtitles, quotes and jobs.'),
        tags: [CAT.dev],
        agents: []
      }),
      makeSkillFixture(TARGET.path, LIB, 'writing-helper', {
        displayName: T('写作润色助手', 'Writing helper'),
        description: T('全局分类中的通用辅助技能，自动安装到服务器上所有项目。', 'A general helper in a global category, installed in every project on the server.'),
        tags: [CAT.general],
        global: true
      }),
      makeSkillFixture(TARGET.path, LIB, 'prompt-craft', {
        displayName: T('提示词优化', 'Prompt craft'),
        description: T('演示全局安装遇到同名目录冲突时的提示。', 'Shows the warning when a global install meets a same-name folder.'),
        tags: [CAT.general],
        global: true,
        globalLinks: makeGlobalLinks('prompt-craft', true, {
          '~/.claude/skills': { status: 'conflict', detail: 'existing directory' }
        })
      })
    ],
    { globalCategories: [CAT.general] }
  )
}

/**
 * The store picture about Bots: the same library seen from a Bot and from a project, each with its own
 * switches. Demo names only; both are local so the two panels differ in nothing but the workspace.
 */
const BOT_TARGET = {
  workspaceId: 'folder:demo-bot',
  name: T('调研 Bot', 'Research Bot'),
  path: '/home/alice/.orca/bots/research',
  location: 'local',
  environment: null,
  environmentName: null
}
const PROJECT_TARGET = {
  workspaceId: 'r::/home/alice/projects/website',
  name: 'website',
  path: '/home/alice/projects/website',
  location: 'local',
  environment: null,
  environmentName: null
}

function buildSwitchesFixture(target, on) {
  const all = [
    ['web-research', T('网页调研', 'Web research'), T('查资料、对比来源，给出带出处的结论。', 'Researches a question and answers with sources.'), CAT.web],
    ['daily-digest', T('每日简报', 'Daily digest'), T('把当天的消息和进展汇成一页。', 'Rounds up the day\'s news and progress on one page.'), CAT.docs],
    ['meeting-notes', T('周报与纪要整理', 'Meeting notes'), T('从零散记录中快速提炼要点、结论与待办清单。', 'Turns scattered notes into key points, decisions and to-dos.'), CAT.docs],
    ['code-review', T('代码审查助手', 'Code reviewer'), T('在提交前自动检查代码质量、边界条件与潜在安全问题。', 'Checks code quality, edge cases and security issues before you commit.'), CAT.dev],
    ['api-docs', T('API 文档生成', 'API docs'), T('根据路由和类型定义生成简洁的接口文档。', 'Writes concise API docs from routes and types.'), CAT.dev],
    ['ui-polish', T('界面视觉打磨', 'UI polish'), T('优化组件间距、配色对比度与窄侧边栏布局平衡。', 'Tunes spacing, color contrast and narrow sidebar layouts.'), CAT.web]
  ]
  return makeListResultFixture(
    target.path,
    LIB,
    all.map(([name, displayName, description, tag]) =>
      makeSkillFixture(target.path, LIB, name, {
        displayName,
        description,
        tags: [tag],
        agents: on.includes(name) ? ['claude', 'antigravity', 'codebuddy', 'codex'] : []
      })
    )
  )
}

/** For the scenarios about copies the user edited: one still in use, one left behind by an off skill. */
function withEditedCopies(list) {
  const edited = { '.agents/skills': { status: 'conflict', userModified: true, detail: 'mirror modified by user' } }
  return {
    ...list,
    trashCount: 3,
    installedAgents: ['claude', 'codex', 'codebuddy'], // puts "show all agents" in the ⋯ menu
    skills: list.skills.map((skill) =>
      skill.name === 'code-review' || skill.name === 'draft-helper'
        ? { ...skill, links: makeProjectLinks(TARGET.path, skill.name, skill.agents, edited) }
        : skill
    )
  }
}

const SCENARIOS = [
  {
    name: 'preview-bot',
    theme: 'dark',
    height: 1200,
    behind: 0,
    target: BOT_TARGET,
    list: buildSwitchesFixture(BOT_TARGET, ['web-research', 'daily-digest', 'meeting-notes']),
    afterLoadScript: ''
  },
  {
    name: 'preview-bot-project',
    theme: 'dark',
    height: 1200,
    behind: 0,
    target: PROJECT_TARGET,
    list: buildSwitchesFixture(PROJECT_TARGET, ['code-review', 'api-docs', 'ui-polish']),
    afterLoadScript: ''
  },
  {
    name: 'preview-normal',
    theme: 'dark',
    height: 1560,
    behind: 0,
    afterLoadScript: ''
  },
  {
    name: 'preview-category',
    theme: 'dark',
    height: 520,
    behind: 0,
    afterLoadScript: `
      const chip = document.querySelector('button[data-action="select-tag"][data-tag="${CAT.general}"]');
      if (chip) chip.click();
    `
  },
  {
    name: 'preview-confirm',
    theme: 'dark',
    height: 1020,
    behind: 0,
    afterLoadScript: `
      const globe = document.querySelector('button[data-action="toggle-global"][data-tag="${CAT.web}"]');
      if (globe) globe.click();
    `
  },
  {
    name: 'preview-install',
    theme: 'dark',
    height: 760,
    behind: 0,
    afterLoadScript: `
      document.querySelector('button[data-action="open-install"]')?.click();
      await new Promise((r) => setTimeout(r, 30));
      const input = document.querySelector('input[data-action="install-url"]');
      input.value = 'https://github.com/anthropics/skills/tree/main/skills';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('button[data-action="install-scan"]')?.click();
      await new Promise((r) => setTimeout(r, 60));
      document.querySelector('input[data-action="install-pick"][data-name="code-review"]')?.click();
    `
  },
  // skills.sh search in the install box: typing a non-link query lists catalog results
  // (snapshot of the live skills.sh answer for "code-review", 2026-12-19). The library already
  // holds a code-review without a recorded source, so that row shows the "same name" badge.
  ...['dark', 'light'].map((theme) => ({
    name: theme === 'dark' ? 'preview-search' : 'preview-search-light',
    theme,
    height: 760,
    behind: 0,
    afterLoadScript: `
      document.querySelector('button[data-action="open-install"]')?.click();
      await new Promise((r) => setTimeout(r, 30));
      const input = document.querySelector('input[data-action="install-url"]');
      input.value = 'code-review';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 500));
    `
  })),
  {
    name: 'preview-update',
    theme: 'dark',
    height: 940,
    behind: 3,
    afterLoadScript: ''
  },
  {
    name: 'preview-light',
    theme: 'light',
    height: 1560,
    behind: 0,
    afterLoadScript: ''
  },
  {
    name: 'preview-medium',
    theme: 'dark',
    width: 375,
    height: 1700,
    behind: 0,
    afterLoadScript: `
      const hovered = document.querySelector('.skill-card[data-skill="architecture-diagram"]');
      if (hovered) hovered.classList.add('skill-card--open');
    `
  },
  {
    name: 'preview-narrow',
    theme: 'dark',
    width: 320,
    height: 1700,
    behind: 0,
    afterLoadScript: ''
  },
  {
    name: 'preview-compact',
    theme: 'dark',
    width: 250,
    height: 1700,
    behind: 0,
    afterLoadScript: `
      const firstCard = document.querySelector('.skill-card[data-skill="agent-reach"]');
      if (firstCard) firstCard.classList.add('skill-card--open');
    `
  },
  // Copies the user edited: the choice on the card, the leftover warning, the ⋯ menu and the delete
  // question, in both themes and at every supported width.
  ...['dark', 'light'].flatMap((theme) =>
    [250, 320, 480].flatMap((width) => [
      {
        name: `preview-edited-${theme}-${width}`,
        theme,
        width,
        height: 1000,
        behind: 0,
        edited: true,
        afterLoadScript: `
          document.querySelector('[data-action="toggle-all-agents"][data-skill="code-review"]')?.click();
          await new Promise((r) => setTimeout(r, 60));
          const box = document.querySelector('input[data-action="filter-input"]');
          box.value = 'r'; box.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-action="toggle-more"]')?.click();
        `
      },
      {
        name: `preview-delete-edited-${theme}-${width}`,
        theme,
        width,
        height: 1000,
        behind: 0,
        edited: true,
        afterLoadScript: `
          document.querySelector('[data-action="start-delete"][data-skill="code-review"]')?.click();
          await new Promise((r) => setTimeout(r, 60));
        `
      }
    ])
  ),
  {
    name: 'preview-filter-empty',
    theme: 'light',
    width: 320,
    height: 520,
    behind: 0,
    afterLoadScript: `
      const box = document.querySelector('input[data-action="filter-input"]');
      box.value = 'zzz'; box.dispatchEvent(new Event('input', { bubbles: true }));
    `
  },
  {
    name: 'preview-compact-light',
    theme: 'light',
    width: 250,
    height: 1700,
    behind: 0,
    afterLoadScript: `
      const firstCard = document.querySelector('.skill-card[data-skill="agent-reach"]');
      if (firstCard) firstCard.classList.add('skill-card--open');
    `
  }
]

function buildScenarioHtml(scenario) {
  const listFixture = scenario.list ?? (scenario.edited ? withEditedCopies(buildFixtureList()) : buildFixtureList())
  const checkUpdateFixture = {
    root: '/repo',
    branch: 'main',
    head: '8d4c91f',
    upstream: 'origin/main',
    behind: scenario.behind,
    ahead: 0,
    dirty: false
  }
  const mockPayload = JSON.stringify({
    target: scenario.target ?? TARGET,
    list: listFixture,
    checkUpdate: checkUpdateFixture
  })

  const scenarioTheme = scenario.theme || THEME

  return `<!doctype html>
<html class="${scenarioTheme}" lang="${T('zh-CN', 'en')}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Skill Loadout Preview — ${scenario.name}</title>
    <style>${ORCA_THEME_CSS}</style>
    <script>
      const FIXTURE = ${mockPayload};
      const storageMap = new Map();
      const listeners = new Map();
      window.orca = {
        api: { major: 1, minor: 10 },
        locale: ${JSON.stringify(T('zh-CN', 'en-US'))},
        host: {
          has: () => true,
          call: async () => null
        },
        on(event, handler) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(handler);
          return { dispose() { listeners.get(event)?.delete(handler); } };
        },
        storage: {
          async get(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
          async set(key, value) { storageMap.set(key, value); },
          async delete(key) { storageMap.delete(key); },
          async keys() { return [...storageMap.keys()]; },
          onDidChange() { return { dispose() {} }; }
        },
        settings: {
          async get() { return {}; },
          async set() {},
          onDidChange() { return { dispose() {} }; }
        },
        secrets: {
          async get() { return null; },
          async set() {},
          async delete() {}
        },
        plugin: {
          async request(name, input) {
            if (name === 'skills.setAgents') {
              const skill = FIXTURE.list.skills.find((s) => s.name === input.name);
              return { ok: false, target: FIXTURE.target, error: { code: 'MIRROR_MODIFIED', message: 'edited' }, result: {
                ok: false, record: FIXTURE.list.record, errors: [{ code: 'MIRROR_MODIFIED', message: 'edited', name: input.name }],
                results: [{ name: input.name, ok: false, enabled: true, agents: skill.agents, links: skill.links }]
              } };
            }
            if (name === 'skills.remove') {
              return { ok: false, target: FIXTURE.target, error: { code: 'REMOVE_BLOCKED', message: 'blocked' }, result: {
                ok: false, name: input.name, dryRun: true, trashedTo: null, errors: [],
                workspaces: [{ path: FIXTURE.target.path, present: true, action: 'error' }, { path: '/home/alice/projects/website', present: true, action: 'error' }],
                modified: [
                  { scope: 'workspace', workspace: FIXTURE.target.path, target: '.agents/skills', path: FIXTURE.target.path + '/.agents/skills/' + input.name },
                  { scope: 'workspace', workspace: '/home/alice/projects/website', target: '.agents/skills', path: '/home/alice/projects/website/.agents/skills/' + input.name }
                ]
              } };
            }
            if (name === 'skills.list') {
              return { ok: true, target: FIXTURE.target, result: FIXTURE.list };
            }
            if (name === 'skills.installScan') {
              const c = (name, description, extra) => ({ name, displayName: name, description, path: 'skills/' + name, fileCount: 3, totalBytes: 100, exists: false, problem: null, ...extra });
              return { ok: true, target: FIXTURE.target, result: {
                ok: true, command: 'install', phase: 'scan', workspace: FIXTURE.target.path, library: '', token: 'a'.repeat(24), truncated: false, errors: [],
                source: { owner: 'anthropics', repo: 'skills', ref: 'main', path: 'skills', url: 'https://github.com/anthropics/skills/tree/main/skills', commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0' },
                candidates: [
                  c('pdf', 'Comprehensive PDF manipulation toolkit for extracting text and tables, creating new PDFs, merging and splitting documents.'),
                  c('code-review', ${JSON.stringify(T('在提交前自动检查代码质量、边界条件与潜在安全问题。', 'Checks code quality, edge cases and security issues before you commit.'))}, { exists: true }),
                  c('frontend-design', 'Create distinctive, production-grade frontend interfaces with high design quality.'),
                  c('canvas-design', 'Create beautiful visual art in .png and .pdf documents using design philosophy.', { problem: { code: 'IMPORT_TOO_LARGE', message: 'too large' } })
                ]
              } };
            }
            if (name === 'skills.search') {
              const e = (name, source, installs) => ({ name, source, skillId: name, installs });
              return { ok: true, target: null, result: { query: 'code-review', results: [
                e('code-review', 'mattpocock/skills', 1027888),
                e('requesting-code-review', 'obra/superpowers', 317390),
                e('receiving-code-review', 'obra/superpowers', 274128),
                e('code-review-and-quality', 'addyosmani/agent-skills', 109431),
                e('convex-reviewer', 'convex/agent-skills', 56240),
                e('bmad-code-review', 'bmad-code-org/bmad-method', 36107),
                e('code-review-excellence', 'wshobson/agents', 32345)
              ] } };
            }
            if (name === 'plugin.checkUpdate') {
              return { ok: true, result: FIXTURE.checkUpdate };
            }
            return { ok: true, target: FIXTURE.target };
          },
          on() { return { dispose() {} }; }
        }
      };
    </script>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/panel.ts"></script>
    <script type="module">
      const waitForCards = async () => {
        for (let i = 0; i < 60; i++) {
          if (document.querySelector('.skill-card') && document.querySelector('.version-hash')) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        ${scenario.afterLoadScript}
      };
      void waitForCards();
    </script>
  </body>
</html>`
}

const { server, baseUrl } = await startPanelServer(PLUGIN_DIR, (name) => {
  const scenario = SCENARIOS.find((s) => s.name === name)
  return scenario ? buildScenarioHtml(scenario) : null
})

fs.mkdirSync(OUT_DIR, { recursive: true })

try {
  const queue = [...SCENARIOS]
  const render = async () => {
    for (let scenario = queue.shift(); scenario; scenario = queue.shift()) {
      const outPath = path.join(OUT_DIR, `${scenario.name}.png`)
      const pageUrl = `${baseUrl}/preview/${scenario.name}`
      await execFileAsync(
        CHROME_BIN,
        [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--hide-scrollbars',
          '--force-device-scale-factor=2',
          `--window-size=${scenario.width ?? WIDTH},${scenario.height}`,
          '--virtual-time-budget=2500',
          `--screenshot=${outPath}`,
          pageUrl
        ],
        { timeout: 30_000 }
      )
      console.log(`wrote ${outPath} (${scenario.width ?? WIDTH}x${scenario.height}, ${scenario.theme || THEME})`)
    }
  }
  // Each screenshot is its own Chrome, so a few can run side by side.
  await Promise.all(Array.from({ length: 4 }, render))
} finally {
  server.close()
}
