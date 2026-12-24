// Checks panel behaviour that needs a real browser: input methods (Chinese pinyin), keyboard focus
// across repaints, and that nothing overflows in a narrow sidebar. Runs the real panel in headless
// Chrome with a mocked `window.orca`; input goes through Chrome's own input pipeline (DevTools
// protocol), so composition and key events are the ones a real input method produces.
//
//   node plugin/scripts/ui-check.mjs [--plugin-dir <other checkout>/plugin] [--only <text>]
//
// Exits 1 when a check fails. Chrome is taken from CHROME_BIN or /usr/bin/google-chrome.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ORCA_THEME_CSS, startPanelServer } from './panelServer.mjs'

const arg = (flag) => {
  const at = process.argv.indexOf(flag)
  return at === -1 ? undefined : process.argv[at + 1]
}
const PLUGIN_DIR = path.resolve(arg('--plugin-dir') ?? path.join(import.meta.dirname, '..'))
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome'
const { makeListResultFixture, makeProjectLinks, makeSkillFixture } = await import('../src/fakeOrca.ts')

const WS = '/home/alice/demo'
const LIB = '/home/alice/.orca-skill-library'
const ALL = ['claude', 'antigravity', 'codebuddy', 'codex']
const EDITED = { '.agents/skills': { status: 'conflict', userModified: true, detail: 'mirror modified by user' } }
const LIST = {
  ...makeListResultFixture(WS, LIB, [
    makeSkillFixture(WS, LIB, 'code-review', { displayName: '代码审查', description: '检查代码', tags: ['开发'], agents: ALL }),
    makeSkillFixture(WS, LIB, 'edited', { displayName: '改过的副本 Edited copy with a long name', description: 'demo', tags: ['文档'], agents: ALL, links: makeProjectLinks(WS, 'edited', ALL, EDITED) }),
    makeSkillFixture(WS, LIB, 'leftover', { description: '残留', tags: ['文档'], agents: [], links: makeProjectLinks(WS, 'leftover', [], EDITED) })
  ]),
  trashCount: 123,
  installedAgents: ['claude', 'codex']
}
const TARGET = { workspaceId: 'r::demo', name: 'demo', path: WS, location: 'remote', environment: 'e', environmentName: 'my-server' }

/** The page keeps every request in `calls`; `hold(name)` keeps the next answers back until `release()`. */
const page = (lang) => `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>${ORCA_THEME_CSS}</style><script>
  const LIST = ${JSON.stringify(LIST)}, TARGET = ${JSON.stringify(TARGET)};
  const calls = [], held = [], holding = new Set(['skills.list']);
  const hold = (name) => holding.add(name);
  const release = () => { holding.clear(); for (const go of held.splice(0)) go(); };
  const link = (extra) => ({ ...LIST.skills[1], ...extra });
  const blocked = { ok: false, command: 'remove', name: 'edited', dryRun: true, trashedTo: null, errors: [],
    workspaces: [{ path: '/srv/another-project', present: true, action: 'error' }],
    modified: [{ scope: 'workspace', workspace: '/srv/another-project-with-a-long-name', target: '.agents/skills', path: '/srv/x' }, { scope: 'global', workspace: null, target: '~/.agents/skills', path: '/h/x' }] };
  const answers = {
    'skills.target': () => ({ ok: true, target: TARGET }),
    'skills.list': () => ({ ok: true, target: TARGET, result: LIST }),
    'plugin.info': () => ({ selfUpdate: false, version: '1.0.0' }),
    'skills.setTags': () => ({ ok: true, target: TARGET, result: { ok: true, errors: [] } }),
    'skills.search': () => ({ ok: true, target: null, result: { query: '', results: [] } }),
    'skills.trashList': () => ({ ok: true, target: TARGET, result: { ok: true, items: [], errors: [] } }),
    'skills.remove': () => ({ ok: false, target: TARGET, result: blocked, error: { code: 'REMOVE_BLOCKED', message: 'blocked' } }),
    'skills.doctor': () => ({ ok: true, target: TARGET, result: { ok: true, healthy: true, issues: [], fixed: [], errors: [] } }),
    'skills.setAgents': ({ name, agents }) => {
      const skill = LIST.skills.find((s) => s.name === name);
      if (name === 'edited') return { ok: false, target: TARGET, error: { code: 'MIRROR_MODIFIED', message: 'edited' },
        result: { ok: false, record: LIST.record, results: [{ name, ok: false, enabled: true, agents: skill.agents, links: skill.links }], errors: [{ code: 'MIRROR_MODIFIED', name, message: 'edited' }] } };
      return { ok: true, target: TARGET, result: { ok: true, record: LIST.record, results: [{ name, ok: true, enabled: agents.length > 0, agents, links: {} }], errors: [] } };
    }
  };
  // The cached list shows at once and is reloaded in the background, as in Orca.
  const storage = new Map([['skill-sync.listCache', { entries: [[TARGET.workspaceId, LIST]] }]]);
  window.orca = {
    locale: ${JSON.stringify(lang)},
    on: () => ({ dispose() {} }),
    storage: { get: async (k) => storage.get(k) ?? null, set: async (k, v) => { storage.set(k, v) } },
    plugin: { async request(name, input) {
      calls.push({ name, input });
      if (holding.has(name)) await new Promise((go) => held.push(go));
      return structuredClone(answers[name]?.(input) ?? { ok: true, target: TARGET });
    } }
  };
  const $ = (selector) => document.querySelector(selector);
  const called = (name) => calls.filter((c) => c.name === name);
</script></head><body><div id="app"></div><script type="module" src="/src/panel.ts"></script></body></html>`

const { server, baseUrl } = await startPanelServer(PLUGIN_DIR, (name) => page(name === 'en' ? 'en-US' : 'zh-CN'))

// --- A very small DevTools protocol client ---
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-loadout-ui-'))
const chrome = spawn(CHROME_BIN, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const port = await new Promise((resolve, reject) => {
  let text = ''
  chrome.stderr.on('data', (chunk) => {
    text += chunk
    const match = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text)
    if (match) resolve(match[1])
  })
  chrome.on('exit', () => reject(new Error(`Chrome did not start:\n${text}`)))
})

async function openTab(lang, width) {
  const info = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(info.webSocketDebuggerUrl)
  await new Promise((resolve) => { ws.onopen = resolve })
  let id = 0
  const waiting = new Map()
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (!waiting.has(message.id)) return
    const { resolve, reject } = waiting.get(message.id)
    waiting.delete(message.id)
    if (message.error) reject(new Error(message.error.message))
    else resolve(message.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    return result.value
  }
  const until = async (expression) => {
    for (let i = 0; i < 150; i += 1) {
      if (await run(expression)) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`never became true: ${expression}`)
  }
  const key = async (name, keyCode) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: keyCode })
    if (keyCode === 13) await send('Input.dispatchKeyEvent', { type: 'char', text: '\r', key: name, windowsVirtualKeyCode: 13 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: keyCode })
  }
  const settle = () => run('new Promise((r) => setTimeout(r, 60))')
  await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await send('Page.navigate', { url: `${baseUrl}/preview/${lang}` })
  await until(`document.readyState === 'complete' && !!document.querySelector('.skill-card')`)
  return {
    send, run, until, settle,
    key,
    /** The Enter/Escape that a browser reports while the input method handles it. */
    imeKey: (name) => key(name, 229),
    compose: (text) => send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }),
    commit: (text) => send('Input.insertText', { text }),
    close: async () => { ws.close(); await fetch(`http://127.0.0.1:${port}/json/close/${info.id}`) }
  }
}

const checks = []
const check = (name, fn, { lang = 'zh', width = 320 } = {}) => checks.push({ name, fn, lang, width })

// --- Input methods ---
const IME_INPUTS = [
  { label: 'category', action: 'tag-input', open: `$('[data-action="edit-tags"][data-skill="code-review"]').click()`, sent: 'skills.setTags',
    after: async (t) => assert.deepEqual(await t.run(`called('skills.setTags')[0].input.tags`), ['开发', '中文']), type: ', ' },
  { label: 'summary', action: 'summary-input', open: `$('[data-action="edit-tags"][data-skill="code-review"]').click()`, sent: 'skills.setTags',
    after: async (t) => assert.equal(await t.run(`$('.skill-card[data-skill="code-review"] .skill-summary').textContent`), '中文') },
  { label: 'category rename', action: 'rename-category-input',
    open: `$('[data-category-chip="开发"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); $('[data-action="start-rename-category"]').click()`, sent: 'skills.setTags',
    after: async (t) => assert.match(await t.run(`called('skills.setTags')[0].input.tags.join()`), /中文/) },
  { label: 'install search', action: 'install-url', open: `$('[data-action="open-install"]').click()`, sent: 'skills.search',
    after: async (t) => assert.equal(await t.run(`called('skills.search').at(-1).input.query`), '中文') },
  { label: 'library filter', action: 'filter-input', open: '', sent: null, commit: '代码',
    after: async (t) => assert.deepEqual(await t.run(`[...document.querySelectorAll('.skill-card')].map((c) => c.dataset.skill)`), ['code-review']) }
]
for (const { label, action, open, sent, after, type, commit = '中文' } of IME_INPUTS) {
  check(`input method: ${label}`, async (t) => {
    const input = `$('input[data-action="${action}"]')`
    await t.run(open)
    await t.run(`${input}.focus(); ${input}.setSelectionRange(99, 99); window.before = ${input}`)
    if (type) await t.commit(type)
    const text = await t.run(`${input}.value`)
    await t.compose('zhong')
    // A background reload answers right in the middle of the word
    await t.run(`LIST.trashCount = 55; release()`)
    await t.settle()
    assert.equal(await t.run(`window.before === document.activeElement && window.before.isConnected`), true, 'the input must not be rebuilt')
    assert.equal(await t.run(`${input}.value`), `${text}zhong`)
    await t.imeKey('Enter')
    await t.imeKey('Escape')
    await t.compose('zhongwen')
    await new Promise((r) => setTimeout(r, sent === 'skills.search' ? 450 : 60))
    assert.equal(await t.run(`!!${input} && window.before.isConnected`), true, 'Enter/Escape belong to the input method')
    if (sent) assert.equal(await t.run(`called('${sent}').length`), 0, 'nothing is saved or searched from raw pinyin')
    assert.equal(await t.run(`document.querySelectorAll('.skill-card').length`), 3, 'raw pinyin filters nothing')
    await t.commit(commit)
    await t.until(`$('.icon-btn-badge').textContent === '55'`) // the reload shows once the word is done
    assert.equal(await t.run(`${input}.value`), `${text}${commit}`)
    assert.equal(await t.run(`document.activeElement.dataset.action`), action, 'still typing in the same box')
    if (action === 'summary-input') {
      await t.run(`${input}.select()`)
      await t.commit(commit)
    }
    if (action !== 'filter-input') await t.key('Enter', 13)
    if (sent && action !== 'summary-input') await t.until(`called('${sent}').length > 0`)
    await t.settle()
    await after(t)
  })
}
check('input method: Escape and Enter work normally once the word is finished', async (t) => {
  await t.run(`release(); $('[data-action="edit-tags"][data-skill="code-review"]').click()`)
  await t.compose('zhong')
  await t.commit('中')
  await t.key('Escape', 27)
  await t.settle()
  assert.equal(await t.run(`!!$('[data-action="tag-input"]')`), false)
})

// --- Keyboard focus ---
check('focus stays on an agent button while and after it is switched', async (t) => {
  await t.run(`release()`)
  await t.settle()
  await t.run(`hold('skills.setAgents'); $('[data-action="toggle-agent"][data-skill="code-review"][data-agent="claude"]').focus()`)
  await t.key('Enter', 13)
  await t.until(`called('skills.setAgents').length === 1`)
  await t.run(`release()`)
  await t.until(`!$('[data-action="refresh"]').disabled`)
  assert.deepEqual(await t.run(`({ ...document.activeElement.dataset })`), { action: 'toggle-agent', skill: 'code-review', agent: 'claude' })
})
check('focus is not pulled back when the user has clicked elsewhere meanwhile', async (t) => {
  await t.run(`release()`)
  await t.settle()
  await t.run(`hold('skills.setAgents'); $('[data-action="toggle-agent"][data-skill="code-review"][data-agent="claude"]').focus()`)
  await t.key('Enter', 13)
  await t.until(`called('skills.setAgents').length === 1`)
  for (const type of ['mousePressed', 'mouseReleased']) await t.send('Input.dispatchMouseEvent', { type, x: 160, y: 8, button: 'left', clickCount: 1 })
  await t.run(`release()`)
  await t.until(`!$('[data-action="refresh"]').disabled`)
  assert.equal(await t.run(`document.activeElement.tagName`), 'BODY')
})
check('focus returns to the edit button when the editor closes', async (t) => {
  await t.run(`release()`)
  await t.settle()
  await t.run(`$('[data-action="edit-tags"][data-skill="code-review"]').focus()`)
  await t.key('Enter', 13)
  await t.settle()
  assert.equal(await t.run(`document.activeElement.dataset.action`), 'tag-input')
  await t.key('Escape', 27)
  await t.settle()
  assert.equal(await t.run(`document.activeElement.dataset.action`), 'edit-tags')
})
check('the ⋯ menu works from the keyboard and gives focus back', async (t) => {
  await t.run(`release()`)
  await t.settle()
  await t.run(`$('[data-action="toggle-more"]').focus()`)
  await t.key('Enter', 13)
  await t.settle()
  assert.equal(await t.run(`document.activeElement.dataset.action`), 'toggle-trash')
  await t.key('ArrowDown', 40)
  assert.equal(await t.run(`document.activeElement.dataset.action`), 'doctor')
  await t.key('Escape', 27)
  await t.settle()
  assert.equal(await t.run(`!!$('.more-menu')`), false)
  assert.equal(await t.run(`document.activeElement.dataset.action`), 'toggle-more')
  await t.key('Enter', 13)
  await t.settle()
  await t.run(`$('.panel-title').click()`)
  await t.settle()
  assert.equal(await t.run(`!!$('.more-menu')`), false, 'a click elsewhere closes it')
})

// --- Narrow sidebar ---
for (const lang of ['zh', 'en']) {
  for (const width of [250, 320, 480]) {
    check(`nothing overflows at ${width}px (${lang})`, async (t) => {
      const overflow = `(() => {
        const bad = [...document.querySelectorAll('.panel *')].filter((el) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && !el.closest('.card-actions') && (box.right > innerWidth + 0.5 || box.left < -0.5);
        }).map((el) => el.className || el.tagName);
        return document.documentElement.scrollWidth > innerWidth ? ['page scrolls sideways', ...bad] : bad;
      })()`
      await t.run(`release()`)
      await t.settle()
      assert.deepEqual(await t.run(overflow), [], 'plain list')
      await t.run(`$('[data-action="toggle-more"]').click()`)
      assert.equal(await t.run(`document.querySelectorAll('.more-menu .cat-menu-item').length`), 3)
      assert.deepEqual(await t.run(overflow), [], '⋯ menu')
      await t.run(`$('[data-action="toggle-more"]').click(); $('[data-action="toggle-all-agents"][data-skill="edited"]').click()`)
      await t.until(`!!$('[data-role="modified-choice"]')`)
      assert.deepEqual(await t.run(overflow), [], 'edited copy: choices')
      await t.run(`$('[data-action="start-delete"][data-skill="edited"]').click()`)
      await t.until(`!!$('[data-role="delete-confirm"]')`)
      assert.deepEqual(await t.run(overflow), [], 'edited copy: delete')
    }, { lang, width })
  }
}

// --- The workspace line at the top ---
for (const lang of ['zh', 'en']) {
  for (const width of [250, 320, 480]) {
    check(`workspace line: long names at ${width}px (${lang})`, async (t) => {
      const LONG = 'fix-a-really-long-worktree-name-that-never-fits-in-the-sidebar-of-anyone'
      const show = async (target) => {
        await t.run(`Object.assign(TARGET, ${JSON.stringify(target)}); release(); $('[data-action="refresh"]').click()`)
        await t.until(`$('.target-name').title === ${JSON.stringify(target.name)} && !!$('.location-chip--${target.location}')`)
        await t.settle()
        // `cut`: the end of the text is hidden behind "…"
        return t.run(`(() => {
          const read = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width, cut: el.scrollWidth > el.clientWidth } };
          return { label: read($('.target-label')), name: read($('.target-name')), chip: read($('.location-chip')), place: read($('.location-text')), row: read($('.target-row')), sideways: document.documentElement.scrollWidth > innerWidth };
        })()`)
      }
      const inOrder = (at) => {
        assert.equal(at.sideways, false, 'the page must not scroll sideways')
        assert.ok(at.label.right <= at.name.left + 0.5 && at.name.right <= at.chip.left + 0.5 && at.chip.right <= at.row.right + 0.5, `overlap: ${JSON.stringify(at)}`)
      }
      const local = await show({ location: 'local', name: LONG })
      inOrder(local)
      assert.equal(local.place.cut, false, 'the "this computer" label must be complete')
      assert.ok(local.name.width >= 30, `the worktree name is squeezed to ${local.name.width}px`)
      const remote = await show({ location: 'remote', name: LONG, environmentName: 'a-server-with-a-really-long-name.example.internal' })
      inOrder(remote)
      assert.ok(remote.name.width >= 30, `the worktree name is squeezed to ${remote.name.width}px`)
      assert.ok(remote.place.width >= 30, `the server name is squeezed to ${remote.place.width}px`)
      const short = await show({ location: 'remote', name: 'demo', environmentName: 'a-server-with-a-really-long-name.example.internal' })
      inOrder(short)
      assert.equal(short.name.cut, false, 'a short worktree name is not cut because the server name is long')
    }, { lang, width })
  }
}

const only = arg('--only')
let failed = 0
try {
  // Every check has its own tab, so a few can run side by side.
  const queue = checks.filter(({ name }) => !only || name.includes(only))
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { name, fn, lang, width } = next
      const tab = await openTab(lang, width)
      try {
        await fn(tab)
        console.log(`✔ ${name}`)
      } catch (err) {
        failed += 1
        console.log(`✖ ${name}\n    ${String(err.message).split('\n').slice(0, 6).join('\n    ')}`)
      } finally {
        await tab.close()
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
} finally {
  server.close()
  const gone = new Promise((resolve) => chrome.once('exit', resolve))
  chrome.kill()
  await gone
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
