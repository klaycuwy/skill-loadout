// Films the panel for the promo video (scripts/promo-video.mjs): runs the real panel source in
// headless Chrome with demo data, clicks through a short story, and keeps one picture per step together
// with the place of every control the cursor visits. So the video always shows the current interface
// and nothing has to be measured by hand after a design change.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ORCA_THEME_CSS, startPanelServer } from '../plugin/scripts/panelServer.mjs'

const PLUGIN_DIR = path.resolve(import.meta.dirname, '..', 'plugin')
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome'
/** Panel width in CSS pixels, and how many video pixels one of them gets. */
export const PANEL_WIDTH = 380
export const PANEL_SCALE = 2.2

/** Headless Chrome driven over the DevTools protocol, one tab. */
export async function openChrome(width, height) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-chrome-'))
  const chrome = spawn(CHROME_BIN, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--no-first-run',
    '--allow-file-access-from-files', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  const port = await new Promise((resolve, reject) => {
    let text = ''
    chrome.stderr.on('data', (chunk) => {
      text += chunk
      const match = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text)
      if (match) resolve(match[1])
    })
    chrome.on('exit', () => reject(new Error(`Chrome did not start:\n${text}`)))
  })
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const ws = new WebSocket(list.find((x) => x.type === 'page').webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (!pending.has(msg.id)) return
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    return result.value
  }
  const until = async (expression) => {
    for (let i = 0; i < 150; i++) {
      if (await run(expression)) return
      await new Promise((r) => setTimeout(r, 30))
    }
    throw new Error(`never became true: ${expression}`)
  }
  const close = async () => {
    ws.close()
    const exited = new Promise((r) => chrome.once('exit', r))
    chrome.kill()
    await exited
    // A leftover temp folder is harmless; never fail a finished video over it.
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch {}
  }
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  return { send, run, until, close }
}

/** The page: the real panel, and a make-believe library that remembers what was clicked. All names are invented. */
const page = (lang) => {
  const T = (zh, en) => (lang === 'en' ? en : zh)
  const demo = {
    dev: T('01 开发', '01 Dev'), docs: T('02 写作', '02 Writing'),
    skills: [
      ['code-review', T('代码审查', 'Code review'), T('提交前检查代码质量和安全问题', 'Checks quality and security before you commit'), 'dev', ['claude', 'antigravity', 'codebuddy', 'codex']],
      ['ui-polish', T('界面打磨', 'UI polish'), T('调整间距、配色和对比度', 'Tunes spacing, color and contrast'), 'dev', ['claude']],
      ['api-docs', T('接口文档', 'API docs'), T('根据类型定义生成接口文档', 'Writes API docs from your types'), 'docs', ['antigravity', 'codex']],
      ['weekly-report', T('周报整理', 'Weekly report'), T('把零散记录整理成周报', 'Turns loose notes into a weekly report'), 'docs', []],
      ['release-notes', T('发版说明', 'Release notes'), T('从提交记录写更新说明', 'Drafts release notes from commits'), 'docs', []]
    ]
  }
  return `<!doctype html><html class="dark" lang="${T('zh-CN', 'en')}"><head><meta charset="utf-8"><style>${ORCA_THEME_CSS}
    ${T('', 'html.dark { --orca-font-sans: "Noto Sans", sans-serif; }') /* CJK fonts draw ’ as wide as a letter */}
    *, *::before, *::after { transition: none !important; animation: none !important; }</style></head>
  <body><div id="app"></div><script type="module">
    import { makeListResultFixture, makeProjectLinks, makeSkillFixture } from '/src/fakeOrca.ts'
    const D = ${JSON.stringify(demo)}
    const WS = '/home/alice/my-project', LIB = '/home/alice/.orca-skill-library'
    const TARGET = { workspaceId: 'demo', name: 'my-project', path: WS, location: 'local' }
    const EDITED = { '.agents/skills': { status: 'conflict', userModified: true, detail: 'mirror modified by user' } }
    const rows = D.skills.map(([name, displayName, description, tag, agents]) => ({ name, displayName, description, tag, agents, edited: false }))
    let globals = [], trashCount = 0
    const list = () => makeListResultFixture(WS, LIB, rows.map((r) => {
      const global = globals.includes(D[r.tag])
      return makeSkillFixture(WS, LIB, r.name, { displayName: r.displayName, description: r.description, tags: [D[r.tag]],
        ...(global ? { global } : { agents: r.agents, links: makeProjectLinks(WS, r.name, r.agents, r.edited ? EDITED : {}) }) })
    }), { globalCategories: globals, trashCount })
    window.markEdited = (name) => { rows.find((r) => r.name === name).edited = true }
    const ok = (result) => ({ ok: true, target: TARGET, result })
    const answers = {
      'skills.target': () => ok(),
      'skills.list': () => ok(list()),
      'skills.setAgents': ({ name, agents, modified }) => {
        const row = rows.find((r) => r.name === name)
        const blocked = row.edited && !modified
        if (!blocked) { if (row.edited) trashCount += 1; row.agents = agents; row.edited = false }
        const { links } = list().skills.find((s) => s.name === name)
        const error = { code: 'MIRROR_MODIFIED', message: 'edited', name }
        const result = { ok: !blocked, record: list().record, errors: blocked ? [error] : [], results: [{ name, ok: !blocked, enabled: row.agents.length > 0, agents: row.agents, links }] }
        return blocked ? { ok: false, target: TARGET, error, result } : ok(result)
      },
      'skills.setGlobalCategory': ({ category, global }) => { globals = global ? [category] : []; return ok({ ok: true, errors: [], globalCategories: globals }) },
      'skills.search': () => ok({ query: 'pdf', results: [
        ['pdf', 'anthropics/skills', 98400], ['pdf-forms', 'example-org/skills', 21300], ['pdf-to-slides', 'example-org/skills', 8700]
      ].map(([name, source, installs]) => ({ name, source, skillId: name, installs })) }),
      'skills.installScan': () => ok({ ok: true, token: 'a'.repeat(24), truncated: false, errors: [], source: { owner: 'anthropics', repo: 'skills', ref: 'main', path: '', url: '', commit: 'c'.repeat(40) },
        candidates: [{ name: 'pdf', displayName: 'pdf', description: '', path: 'skills/pdf', fileCount: 3, totalBytes: 100, exists: false, problem: null }] }),
      'skills.install': () => {
        rows.push({ name: 'pdf', displayName: 'PDF', description: ${JSON.stringify(T('读取、合并和填写 PDF', 'Reads, merges and fills in PDFs'))}, tag: 'docs', agents: [], edited: false })
        return ok({ ok: true, installed: [{ name: 'pdf' }], errors: [] })
      },
      'plugin.info': () => ({ selfUpdate: false, version: '1.3.1' })
    }
    window.orca = {
      locale: ${JSON.stringify(T('zh-CN', 'en-US'))},
      on: () => ({ dispose() {} }),
      storage: { get: async () => null, set: async () => {} },
      plugin: { request: async (name, input) => structuredClone(answers[name]?.(input) ?? { ok: true, target: TARGET }) }
    }
    await import('/src/panel.ts')
  </script></body></html>`
}

/**
 * Plays the story once. Returns { shots: { name: file }, spots: { name: { x, y, w, h } } }, with the spots in
 * picture pixels.
 */
export async function filmPanel(lang, outDir) {
  const { server, baseUrl } = await startPanelServer(PLUGIN_DIR, (name) => page(name))
  const { send, run, until, close } = await openChrome(PANEL_WIDTH, 900)
  const shots = {}
  const spots = {}
  const settle = () => new Promise((r) => setTimeout(r, 250))
  const click = async (selector) => { await run(`document.querySelector(${JSON.stringify(selector)}).click()`); await settle() }
  /** A new input value per letter, as if typed. */
  const type = async (action, text) => {
    await run(`(() => { const i = document.querySelector('input[data-action="${action}"]'); i.focus(); i.value = ${JSON.stringify(text)}; i.setSelectionRange(99, 99); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  }
  const spot = async (name, selector) => {
    spots[name] = await run(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.x * ${PANEL_SCALE}, y: b.y * ${PANEL_SCALE}, w: b.width * ${PANEL_SCALE}, h: b.height * ${PANEL_SCALE} } })()`)
  }
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    shots[name] = path.join(outDir, `${lang}-${name}.png`)
    fs.writeFileSync(shots[name], Buffer.from(data, 'base64'))
  }
  const agent = (skill, id) => `[data-action="toggle-agent"][data-skill="${skill}"][data-agent="${id}"]`
  const stack = (skill) => `[data-action="toggle-all-agents"][data-skill="${skill}"]`
  /** Every scene starts from the same fresh library. */
  const fresh = async () => {
    await send('Page.navigate', { url: `${baseUrl}/preview/${lang === 'en' ? 'en' : 'zh'}` })
    await until(`document.readyState === 'complete' && document.querySelectorAll('.skill-card').length > 0`)
    await settle()
  }
  try {
    await send('Emulation.setDeviceMetricsOverride', { width: PANEL_WIDTH, height: 900, deviceScaleFactor: PANEL_SCALE, mobile: false })
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })

    // Switches, one agent at a time, then all four
    await fresh()
    await shot('toggle-0')
    await spot('toggle-1', agent('ui-polish', 'antigravity'))
    await click(agent('ui-polish', 'antigravity'))
    await shot('toggle-1')
    await spot('toggle-2', agent('ui-polish', 'codebuddy'))
    await click(agent('ui-polish', 'codebuddy'))
    await shot('toggle-2')
    await spot('toggle-3', stack('api-docs'))
    await click(stack('api-docs'))
    await shot('toggle-3')
    await spot('toggle-4', agent('ui-polish', 'antigravity'))
    await click(agent('ui-polish', 'antigravity'))
    await shot('toggle-4')

    // The search box over the library
    await fresh()
    await spot('filter', '.filter-row, [data-action="filter-input"]')
    const word = lang === 'en' ? 'report' : '周报'
    for (let i = 0; i <= word.length; i++) {
      await type('filter-input', word.slice(0, i))
      await settle()
      await shot(`filter-${i}`)
    }

    // Install from skills.sh
    await fresh()
    await spot('install-open', '[data-action="open-install"]')
    await click('[data-action="open-install"]')
    await shot('install-0')
    await type('install-url', 'pdf')
    await until(`!!document.querySelector('[data-action="install-search-pick"]')`)
    await settle()
    await shot('install-1')
    await spot('install-pick', '[data-action="install-search-pick"]')
    await click('[data-action="install-search-pick"]')
    await until(`!!document.querySelector('.callout--success')`)
    await settle()
    await shot('install-2')
    await spot('install-done', '.callout--success')

    // A whole category for every project
    await fresh()
    await spot('global-open', '[data-action="toggle-global"]')
    await click('[data-action="toggle-global"]')
    await shot('global-1')
    await spot('global-confirm', '[data-action="confirm-global"]')
    await click('[data-action="confirm-global"]')
    await shot('global-2')

    // A copy the user edited
    await fresh()
    await run(`markEdited('code-review')`)
    await click('[data-action="refresh"]')
    await shot('edited-0')
    await spot('edited-off', stack('code-review'))
    await click(stack('code-review'))
    await shot('edited-1')
    await spot('edited-choice', '[data-role="modified-choice"]')
    await spot('edited-trash', '[data-action="settle-modified"][data-choice="trash"]')
    await click('[data-action="settle-modified"][data-choice="trash"]')
    await shot('edited-2')
  } finally {
    await close()
    server.close()
  }
  return { shots, spots }
}
