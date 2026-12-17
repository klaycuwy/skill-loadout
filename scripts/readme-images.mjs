// Builds the "how it works" diagrams used by README.md / README.zh-CN.md:
//
//   node scripts/readme-images.mjs      # writes docs/images/how-it-works.{en,zh-CN}.png
//
// The diagram is drawn as an HTML page and captured with headless Chrome (same approach as
// plugin/scripts/store-images.mjs, CHROME_BIN overrides the browser path), so it uses the same dark
// palette and agent logos as the plugin-page images. Re-run it whenever the layout or wording changes.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const ROOT = path.resolve(import.meta.dirname, '..')
const OUT_DIR = path.join(ROOT, 'docs', 'images')
const AGENTS_DIR = path.join(ROOT, 'plugin', 'assets', 'agents')
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome'

const url = (file) => pathToFileURL(file).href
const logo = (id) => {
  const file = fs.existsSync(path.join(AGENTS_DIR, `${id}.png`)) ? `${id}.png` : `${id}.svg`
  return `<img class="logo" src="${url(path.join(AGENTS_DIR, file))}" alt="">`
}

// All visible wording lives here so the two languages share one layout.
const TEXT = {
  en: {
    lang: 'en',
    title: 'How Skill Loadout works',
    library: 'Shared skill library',
    libraryNote: 'One folder per skill, each with a SKILL.md',
    more: '…and any skill you install from GitHub',
    panel: 'Skill Loadout panel',
    panelNote: 'In the Orca sidebar: tap an agent logo to turn a skill on or off',
    cli: 'orca-skill CLI',
    cliNote: 'Links or mirrors skills into the workspace and records the switches in .orca-skills.json',
    wsA: 'Workspace A (focused)',
    wsB: 'Workspace B',
    wsBNote: 'Has its own switches. Untouched.',
    record: '.orca-skills.json',
    recordNote: 'Each workspace keeps its own on/off record',
    global: 'Global categories',
    globalNote: 'A whole category for every project',
    symlink: 'symlink',
    mirror: 'mirror'
  },
  'zh-CN': {
    lang: 'zh-CN',
    title: 'Skill Loadout 工作原理',
    library: '共享 skill 库',
    libraryNote: '每个 skill 一个文件夹，里面有 SKILL.md',
    more: '……以及从 GitHub 一键装进来的 skill',
    panel: 'Skill Loadout 面板',
    panelNote: '在 Orca 侧边栏里点智能体图标，开关某个 skill',
    cli: 'orca-skill 命令行',
    cliNote: '在工作区里建链接或镜像，并把开关记录写进 .orca-skills.json',
    wsA: '工作区 A（当前聚焦）',
    wsB: '工作区 B',
    wsBNote: '有自己的开关记录，不受影响',
    record: '.orca-skills.json',
    recordNote: '每个工作区各自记录开了哪些 skill',
    global: '全局分类',
    globalNote: '整个分类对所有项目生效',
    symlink: '软链接',
    mirror: '镜像'
  }
}

const SKILLS = ['code-review', 'frontend-design', 'pdf', 'api-docs', 'weekly-notes']

const html = (t) => `<!doctype html><html lang="${t.lang}"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; }
  body {
    font-family: "Noto Sans CJK SC", "Noto Sans CJK TC", "Microsoft YaHei", "PingFang SC", sans-serif;
    color: #f4f4f5;
    background: radial-gradient(120% 90% at 85% 10%, #2a2540 0%, #15151c 45%, #0c0c10 100%);
    padding: 44px 56px;
  }
  code, .mono { font-family: "JetBrains Mono", "DejaVu Sans Mono", Consolas, monospace; }
  h1 { font-size: 30px; font-weight: 700; margin-bottom: 30px; text-align: center; }
  h1 span { color: #c4b5fd; }
  .grid { position: relative; display: grid; grid-template-columns: 330px 330px 430px; gap: 84px; align-items: stretch; justify-content: center; }
  /* Library fills the full height with its chips centered, so its arrow leaves from the middle. */
  .lib { display: flex; flex-direction: column; justify-content: center; }
  /* Middle and right columns: three rows whose outer two are the same height, so the centre box sits
     exactly on the horizontal midline. */
  .col { display: grid; grid-template-rows: 1fr auto 1fr; gap: 22px; }
  .col > .box { display: flex; flex-direction: column; justify-content: center; }
  /* In the middle column the panel and the record hug the CLI instead of filling their rows. */
  .col:nth-child(2) > .box:first-child { align-self: end; }
  .col:nth-child(2) > .box:last-child { align-self: start; }
  .box { background: rgba(255,255,255,.035); border: 1px solid #34343c; border-radius: 16px; padding: 18px 20px; }
  .box h3 { font-size: 19px; font-weight: 700; margin-bottom: 4px; }
  .note { font-size: 14px; color: #a1a1aa; line-height: 1.5; }
  .path { font-size: 13px; color: #c4b5fd; margin: 8px 0 12px; }
  .chip { display: flex; align-items: center; gap: 10px; font-size: 15px; padding: 9px 12px; border-radius: 10px;
    background: #1d1d25; border: 1px solid #2e2e38; margin-top: 8px; }
  .chip::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--c, #a78bfa); }
  .accent { border-color: #7c6bd6; background: rgba(167,139,250,.08); }
  .row { display: grid; grid-template-columns: 150px 1fr; align-items: center; gap: 10px; padding: 8px 0;
    border-top: 1px dashed #2e2e38; font-size: 14px; }
  .row:first-of-type { border-top: 0; }
  .row code { font-size: 13px; color: #e4e4e7; }
  .row small { display: block; font-size: 11px; color: #71717a; }
  .agents { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: #d4d4d8; }
  .logo { width: 24px; height: 24px; border-radius: 7px; background: #fff; padding: 3px; }
  .muted-box { opacity: .75; }
  svg.arrows { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
</style></head><body>
  <h1><span>●</span> ${t.title}</h1>
  <div class="grid">
    <div class="box lib">
      <h3>${t.library}</h3>
      <div class="note">${t.libraryNote}</div>
      <div class="path mono">~/.orca-skill-library/skills/</div>
      ${SKILLS.map((s, i) => `<div class="chip mono" style="--c:${['#2dd4bf', '#a78bfa', '#fb923c', '#f472b6', '#60a5fa'][i]}">${s}/</div>`).join('')}
      <div class="note" style="margin-top:12px">${t.more}</div>
    </div>

    <div class="col">
      <div class="box accent" id="panel">
        <h3>${t.panel}</h3>
        <div class="note">${t.panelNote}</div>
        <div class="agents" style="margin-top:12px">${['claude', 'codex', 'antigravity', 'codebuddy'].map(logo).join('')}</div>
      </div>
      <div class="box" id="cli">
        <h3 class="mono">${t.cli}</h3>
        <div class="note">${t.cliNote}</div>
      </div>
      <div class="box" id="record">
        <h3 class="mono">${t.record}</h3>
        <div class="note">${t.recordNote}</div>
      </div>
    </div>

    <div class="col">
      <div class="box">
        <h3>${t.global}</h3>
        <div class="note">${t.globalNote}</div>
        <div class="path mono" style="margin-bottom:0">~/.claude/skills · ~/.agents/skills · ~/.codebuddy/skills</div>
      </div>
      <div class="box accent">
        <h3>${t.wsA}</h3>
        <div style="margin-top:8px">
          <div class="row"><div><code>.claude/skills</code><small>${t.symlink}</small></div><div class="agents">${logo('claude')} Claude Code</div></div>
          <div class="row"><div><code>.agents/skills</code><small>${t.mirror}</small></div><div class="agents">${logo('codex')} Codex ${logo('antigravity')} Antigravity</div></div>
          <div class="row"><div><code>.agent/skills</code><small>${t.mirror}</small></div><div class="agents">${logo('antigravity')} Antigravity</div></div>
          <div class="row"><div><code>.codebuddy/skills</code><small>${t.symlink}</small></div><div class="agents">${logo('codebuddy')} CodeBuddy</div></div>
        </div>
      </div>
      <div class="box muted-box">
        <h3>${t.wsB}</h3>
        <div class="note">${t.wsBNote}</div>
      </div>
    </div>

    <!-- Arrows are drawn after layout (see script below) so they follow the boxes. -->
    <svg class="arrows" id="arrows"><defs><marker id="m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#a78bfa"/></marker></defs></svg>
  </div>
<script>
  // Connect the boxes with curved arrows, measured from the real layout.
  const grid = document.querySelector('.grid').getBoundingClientRect()
  const svg = document.getElementById('arrows')
  const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left - grid.left, r: b.right - grid.left, t: b.top - grid.top, b: b.bottom - grid.top, cx: (b.left + b.right) / 2 - grid.left, cy: (b.top + b.bottom) / 2 - grid.top } }
  const [lib] = document.querySelectorAll('.grid > .box')
  const panel = r(document.getElementById('panel')), cli = r(document.getElementById('cli')), rec = r(document.getElementById('record')), L = r(lib)
  const right = [...document.querySelectorAll('.grid > .col:last-of-type > .box')].map(r)
  const line = (d, dashed) => svg.insertAdjacentHTML('beforeend', '<path d="' + d + '" fill="none" stroke="#a78bfa" stroke-width="2"' + (dashed ? ' stroke-dasharray="6 6" opacity=".55"' : '') + ' marker-end="url(#m)"/>')
  line('M' + panel.cx + ' ' + panel.b + ' L' + panel.cx + ' ' + (cli.t - 2))
  line('M' + cli.cx + ' ' + cli.b + ' L' + cli.cx + ' ' + (rec.t - 2))
  // Library → CLI: straight across the midline.
  line('M' + L.r + ' ' + cli.cy + ' L' + (cli.l - 2) + ' ' + cli.cy)
  right.forEach((box, i) => {
    const x1 = cli.r, y1 = cli.cy, x2 = box.l - 2, y2 = box.cy
    // Order is global, workspace A, workspace B; B is dashed because nothing changes there.
    line('M' + x1 + ' ' + y1 + ' C' + (x1 + 50) + ' ' + y1 + ' ' + (x2 - 50) + ' ' + y2 + ' ' + x2 + ' ' + y2, i === 2)
  })
</script>
</body></html>`

fs.mkdirSync(OUT_DIR, { recursive: true })
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-images-'))
for (const [suffix, t] of Object.entries(TEXT)) {
  const htmlPath = path.join(tmp, `how-it-works.${suffix}.html`)
  const outPath = path.join(OUT_DIR, `how-it-works.${suffix}.png`)
  fs.writeFileSync(htmlPath, html(t))
  await execFileAsync(
    CHROME_BIN,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      '--force-device-scale-factor=1.5',
      '--window-size=1400,750',
      '--virtual-time-budget=2000',
      `--screenshot=${outPath}`,
      url(htmlPath)
    ],
    { timeout: 30_000 }
  )
  console.log(`wrote ${path.relative(ROOT, outPath)} (${Math.round(fs.statSync(outPath).size / 1024)} KB)`)
}
fs.rmSync(tmp, { recursive: true, force: true })
