// Builds/serves the HTML panel and renders dark-theme 480px PNG previews in headless Chrome
// with a mocked `window.orca` backed by fixtures from src/fakeOrca.ts.
//
//   node plugin/scripts/preview.mjs [--theme dark|light] [--width 480] [--lang zh|en]
//
// --lang en renders the panel in English (the mocked Orca locale is en-US) with English demo skills
// and writes to .preview/en/; the default is Chinese into .preview/.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !path.extname(specifier)) {
      return next(`${specifier}.ts`, context)
    }
    return next(specifier, context)
  }
})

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

const SCENARIOS = [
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

// Token values copied from Orca 1.4.308's own stylesheet (neutral, shadcn-style), so previews match the app.
const ORCA_THEME_CSS = `
html.dark {
  color-scheme: dark;
  --orca-background: #0a0a0a;
  --orca-foreground: #f0f0f0;
  --orca-card: #171717;
  --orca-card-foreground: #f0f0f0;
  --orca-popover: #171717;
  --orca-popover-foreground: #f0f0f0;
  --orca-primary: #e5e5e5;
  --orca-primary-foreground: #171717;
  --orca-secondary: #262626;
  --orca-secondary-foreground: #f0f0f0;
  --orca-muted: #262626;
  --orca-muted-foreground: #acacac;
  --orca-accent: #404040;
  --orca-accent-foreground: #f0f0f0;
  --orca-destructive: #ef4444;
  --orca-destructive-foreground: #ffffff;
  --orca-border: #ffffff12;
  --orca-input: #ffffff1f;
  --orca-ring: #737373;
  --orca-radius: 8px;
  --orca-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  --orca-font-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace;
}
html.light {
  color-scheme: light;
  --orca-background: #ffffff;
  --orca-foreground: #0a0a0a;
  --orca-card: #ffffff;
  --orca-card-foreground: #0a0a0a;
  --orca-popover: #ffffff;
  --orca-popover-foreground: #0a0a0a;
  --orca-primary: #171717;
  --orca-primary-foreground: #fafafa;
  --orca-secondary: #f5f5f5;
  --orca-secondary-foreground: #171717;
  --orca-muted: #f5f5f5;
  --orca-muted-foreground: #696969;
  --orca-accent: #f5f5f5;
  --orca-accent-foreground: #171717;
  --orca-destructive: #dc2626;
  --orca-destructive-foreground: #ffffff;
  --orca-border: #e5e5e5;
  --orca-input: #e5e5e5;
  --orca-ring: #a1a1a1;
  --orca-radius: 8px;
  --orca-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  --orca-font-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace;
}
`

function transpileTsForBrowser(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  const stripped = stripTypeScriptTypes(raw, { mode: 'strip' })
  const dir = path.dirname(filePath)
  return stripped.replace(
    /((?:from|import)\s*['"])(\.\.?\/[^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      if (path.extname(spec)) return match
      const candidate = path.resolve(dir, `${spec}.ts`)
      if (fs.existsSync(candidate)) {
        return `${prefix}${spec}.ts${suffix}`
      }
      return match
    }
  )
}

function buildScenarioHtml(scenario) {
  const listFixture = buildFixtureList()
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
    target: TARGET,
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
          async request(name) {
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

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8'
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const pathname = decodeURIComponent(url.pathname)

  const scenarioMatch = /^\/preview\/([a-z0-9-]+)$/.exec(pathname)
  if (scenarioMatch) {
    const scenario = SCENARIOS.find((s) => s.name === scenarioMatch[1])
    if (!scenario) {
      res.writeHead(404)
      res.end('Unknown scenario')
      return
    }
    res.writeHead(200, { 'Content-Type': MIME['.html'] })
    res.end(buildScenarioHtml(scenario))
    return
  }

  const resolved = path.resolve(PLUGIN_DIR, `.${pathname}`)
  if (!resolved.startsWith(PLUGIN_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404)
    res.end('Not found')
    return
  }

  const ext = path.extname(resolved)
  if (ext === '.ts') {
    try {
      const code = transpileTsForBrowser(resolved)
      res.writeHead(200, { 'Content-Type': MIME['.ts'] })
      res.end(code)
    } catch (err) {
      console.error(`Failed to transpile ${resolved}:`, err)
      res.writeHead(500)
      res.end(String(err))
    }
    return
  }

  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
  fs.createReadStream(resolved).pipe(res)
})

fs.mkdirSync(OUT_DIR, { recursive: true })

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const addr = server.address()
const baseUrl = `http://127.0.0.1:${addr.port}`

try {
  for (const scenario of SCENARIOS) {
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
} finally {
  server.close()
}
