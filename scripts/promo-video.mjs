// Builds the ~30 s promo video of Skill Loadout, in English and Chinese:
//
//   node scripts/promo-video.mjs [--lang en|zh-CN] [--fps 30]
//   node scripts/promo-video.mjs --remux     # only rebuild the soundtrack of the existing videos
//
// Writes docs/media/promo.<lang>.mp4 (1920×1080, H.264). The video is an HTML stage whose every
// element is placed by a pure function of time, `renderAt(t)`, so each frame is deterministic.
// Headless Chrome (CHROME_BIN overrides) is driven over the DevTools protocol: set t, capture a
// PNG, pipe it to ffmpeg. The panel pictures are the real panel, filmed by scripts/promo-panel.mjs.
//
// The README shows the video about 830 px wide and mostly muted, so nothing on the stage is smaller than
// 26 px and every step is told by text. The first frame is a finished picture: players use it as the cover.
// GitHub accepts attachments up to 10 MB on free accounts; the script fails above that.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeSoundtrack } from './promo-audio.mjs'
import { filmPanel, openChrome, PANEL_SCALE, PANEL_WIDTH } from './promo-panel.mjs'
import { castCss, castHtml, castScript, castSoundEvents } from './promo-cast.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const AGENTS_DIR = path.join(ROOT, 'plugin', 'assets', 'agents')
const OUT_DIR = path.join(ROOT, 'docs', 'media')
const W = 1920
const H = 1080
const MAX_BYTES = 10_000_000

const arg = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const FPS = Number(arg('--fps', '30')) || 30
const LANGS = process.argv.includes('--lang') ? [arg('--lang', 'en')] : ['en', 'zh-CN']

const url = (file) => pathToFileURL(file).href
const logo = (id) => url(path.join(AGENTS_DIR, fs.existsSync(path.join(AGENTS_DIR, `${id}.png`)) ? `${id}.png` : `${id}.svg`))
// ---- Wording -------------------------------------------------------------------------------
const TEXT = {
  en: {
    tagline: 'One skill library. Four coding agents.',
    agents: 'Claude Code · Codex · Antigravity · CodeBuddy',
    problemTitle: 'Every agent reads its own skill folder',
    problemSub: 'Four copies to keep in sync, in every project',
    solutionTitle: 'Skill Loadout keeps one shared library',
    solutionSub: 'and links it into each workspace for the agents you pick',
    library: 'Shared skill library',
    toggleTitle: 'Toggle skills<br>per workspace',
    togglePoints: ['Tap a logo: one agent', 'Tap the stack: all four'],
    filterTitle: 'Find it<br>as you type',
    filterPoints: ['New search box over your library'],
    installTitle: 'Search skills.sh,<br>install in a click',
    installPoints: ['Or paste any GitHub link'],
    globalTitle: 'One category,<br>every project',
    globalPoints: ['Tap the globe to make it global'],
    editedTitle: 'Edited a copy?<br>You decide',
    editedPoints: ['Recycle bin, or keep it', 'Your edits are never dropped silently'],
    outroTitle: 'Get Skill Loadout',
    outroCmd: 'orca plugin install klaycuwy.skill-loadout',
    outroSub: 'or search "Skill Loadout" in Orca → Settings → Plugins',
    toasts: ['Antigravity on', 'CodeBuddy on', 'All four agents on', 'Antigravity off']
  },
  'zh-CN': {
    tagline: '一套 skill 库，四个智能体同时生效',
    agents: 'Claude Code · Codex · Antigravity · CodeBuddy',
    problemTitle: '每个智能体都只看自己的 skill 目录',
    problemSub: '同一份 skill，每个项目里要维护四份',
    solutionTitle: 'Skill Loadout 只维护一份共享库',
    solutionSub: '按工作区，为你选中的智能体建立链接',
    library: '共享 skill 库',
    toggleTitle: '按工作区<br>开关 skill',
    togglePoints: ['点图标：单个智能体', '点叠层按钮：四个一起'],
    filterTitle: '边打字<br>边找 skill',
    filterPoints: ['新增查找框，直接搜库里的 skill'],
    installTitle: '搜索 skills.sh<br>一键安装',
    installPoints: ['也能直接贴 GitHub 链接'],
    globalTitle: '整类设为全局<br>所有项目都能用',
    globalPoints: ['点一下分类上的地球图标'],
    editedTitle: '改过的副本<br>去留由你定',
    editedPoints: ['移到回收站，或保留为项目私有', '不会悄悄丢掉你的修改'],
    outroTitle: '安装 Skill Loadout',
    outroCmd: 'orca plugin install klaycuwy.skill-loadout',
    outroSub: '或在 Orca → 设置 → 插件 里搜索「Skill Loadout」',
    toasts: ['已开启 Antigravity', '已开启 CodeBuddy', '四个智能体全部开启', '已关闭 Antigravity']
  }
}

// ---- Timeline (seconds) ----------------------------------------------------------------------
// Each scene: [in, out]. Elements fade/slide in at `in` and out at `out`.
const S = {
  intro: [0, 3.6],
  problem: [3.4, 6.4],
  solution: [6.2, 9.4],
  toggle: [9.2, 15.6],
  filter: [15.4, 18.6],
  install: [18.4, 21.8],
  global: [21.6, 24.6],
  edited: [24.4, 28.6],
  outro: [28.4, 32.5]
}
const DURATION = 32.5
/** Loudness target for the soundtrack: -16 LUFS is the usual level for web video. */
const LOUDNORM = 'loudnorm=I=-16:TP=-1.5:LRA=11'
// Where the panel stands on the stage, and how far each scene scrolls it: [t, scrolled pixels].
const FRAME = { x: 1000, y: 60, w: PANEL_WIDTH * PANEL_SCALE, h: 960 }
const SCROLL = {
  toggle: [[9.2, 0], [9.6, 0], [10.1, 330]],
  filter: [[15.4, 0]],
  install: [[18.4, 0]],
  global: [[21.6, 0]],
  edited: [[24.4, 0], [24.6, 0], [25.0, 330]]
}
// The cursor's story. spot: the control it clicks (named by promo-panel.mjs); shot: what the panel shows
// from then on (`later` seconds after the click for answers that take a moment).
const ACTIONS = [
  { scene: 'toggle', t: 10.4, spot: 'toggle-1', shot: 'toggle-1', toast: 0, on: true },
  { scene: 'toggle', t: 11.5, spot: 'toggle-2', shot: 'toggle-2', toast: 1, on: true },
  { scene: 'toggle', t: 12.7, spot: 'toggle-3', shot: 'toggle-3', toast: 2, on: true },
  { scene: 'toggle', t: 14.2, spot: 'toggle-4', shot: 'toggle-4', toast: 3, on: false },
  { scene: 'filter', t: 16.1, spot: 'filter', shot: 'filter-0' },
  { scene: 'install', t: 19.1, spot: 'install-open', shot: 'install-0' },
  { scene: 'install', t: 20.4, spot: 'install-pick', shot: 'install-2', later: 0.5 },
  { scene: 'global', t: 22.3, spot: 'global-open', shot: 'global-1' },
  { scene: 'global', t: 23.4, spot: 'global-confirm', shot: 'global-2' },
  { scene: 'edited', t: 25.4, spot: 'edited-off', shot: 'edited-1' },
  { scene: 'edited', t: 27.3, spot: 'edited-trash', shot: 'edited-2' }
]
const FIRST_SHOT = { toggle: 'toggle-0', filter: 'toggle-0', install: 'toggle-0', global: 'toggle-0', edited: 'edited-0' }
const scrollAt = (scene, t) => SCROLL[scene].filter(([at]) => at <= t).pop()[1]
const SHIMMERS = [20.95, 23.45, 25.55]

/** Everything the stage needs to know about the panel, from one filming. */
function stagePlan({ shots, spots }) {
  const typed = Object.keys(shots).filter((name) => /^filter-[1-9]/.test(name))
  const frames = Object.entries(FIRST_SHOT).map(([scene, name]) => ({ scene, t: 0, name }))
    .concat(ACTIONS.map((a) => ({ scene: a.scene, t: a.t + (a.later ?? 0.05), name: a.shot })))
    // Letters appear over 0.8 s whatever the length of the word.
    .concat(typed.map((name, i) => ({ scene: 'filter', t: 16.4 + (i * 0.8) / typed.length, name })))
    .concat([{ scene: 'install', t: 19.6, name: 'install-1' }])
    .sort((a, b) => a.t - b.t)
  const clicks = ACTIONS.map((a) => {
    const s = spots[a.spot]
    // In a wide control the cursor goes to its left part, where the text is.
    return { ...a, x: FRAME.x + s.x + Math.min(s.w / 2, 110), y: FRAME.y + s.y + s.h / 2 - scrollAt(a.scene, a.t) }
  })
  // Rest on each control around its click; fade in and out with the scene.
  const cursor = []
  for (const scene of Object.keys(SCROLL)) {
    const own = clicks.filter((c) => c.scene === scene)
    cursor.push([own[0].t - 0.75, own[0].x + 60, own[0].y + 260, 0])
    for (const [i, c] of own.entries()) {
      cursor.push([c.t - 0.12, c.x, c.y, 1], [Math.min(c.t + 0.55, (own[i + 1]?.t ?? 99) - 0.5), c.x, c.y, 1])
    }
    const last = own.at(-1)
    cursor.push([last.t + 0.9, last.x + 40, last.y + 90, 0])
  }
  return { frames, clicks, cursor }
}

// The mascots (Clawd, GPT, Gemini, the CodeBuddy headphone buddy) live in promo-cast.mjs.

/** Sound effect times, taken from the same timeline as the animation so sound and picture agree. */
function soundEvents() {
  const starts = Object.entries(S).filter(([id]) => id !== 'intro').map(([, [tin]]) => tin)
  return {
    impact: [0.05],
    whoosh: starts,
    // The four agent logos pop in on the intro and on the solution scene (delays match data-d).
    pop: [0, 1, 2, 3].map((i) => S.intro[0] + 1.0 + i * 0.15).concat([0, 1, 2, 3].map((i) => S.solution[0] + 1.0 + i * 0.12)),
    click: ACTIONS.map((a) => a.t),
    chirpUp: ACTIONS.filter((a) => a.on === true).map((a) => a.t + 0.05),
    chirpDown: ACTIONS.filter((a) => a.on === false).map((a) => a.t + 0.05),
    shimmer: SHIMMERS,
    ...castSoundEvents(), // boing, thud, tap, tune, blip
    chime: [S.outro[0] + 0.25],
    beatFrom: S.toggle[0],
    beatTo: S.edited[1]
  }
}

const BRAND_SVG = (size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 10h8"/><path d="M8 18h8"/><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>`

const FOLDERS = [
  { dir: '.claude/skills', agent: 'claude', name: 'Claude Code' },
  { dir: '.agents/skills', agent: 'codex', name: 'Codex' },
  { dir: '.agent/skills', agent: 'antigravity', name: 'Antigravity' },
  { dir: '.codebuddy/skills', agent: 'codebuddy', name: 'CodeBuddy' }
]
const SKILLS = ['code-review/', 'pdf/', 'api-docs/']

/** A feature scene: text on the left, the filmed panel on the right (one picture per step, stacked). */
const featureScene = (id, title, points, film, extra = '') => `
  <div class="scene" id="${id}">
    <div class="feat-text">
      <div class="brand a" data-a="up" data-d="0"><span class="tile">${BRAND_SVG(26)}</span>Skill Loadout</div>
      <h2 class="a" data-a="up" data-d="0.1">${title}</h2>
      <ul>${points.map((p, i) => `<li class="a" data-a="up" data-d="${0.35 + i * 0.25}">${p}</li>`).join('')}</ul>
    </div>
    <div class="panel-frame a" data-a="right" data-d="0.05">
      <div class="panel-zoom" id="${id}-zoom">${film.plan.frames.filter((f) => f.scene === id).map((f) => `<img class="step" data-t="${f.t}" src="${url(film.shots[f.name])}" alt="">`).join('')}${extra}</div>
    </div>
  </div>`

const html = (lang, film) => {
  const ring = (id, spot) => { const s = film.spots[spot]; return `<div class="ring" id="${id}" style="left:${s.x - 8}px;top:${s.y - 8}px;width:${s.w + 16}px;height:${s.h + 16}px"></div>` }
  const t = TEXT[lang]
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; }
  body { font-family: "Noto Sans CJK SC", "Noto Sans CJK TC", "Microsoft YaHei", sans-serif; color: #f4f4f5;
    background: #0c0c10; }
  .bg { position: absolute; inset: -10%; background: radial-gradient(60% 60% at 80% 15%, #2d2650 0%, transparent 60%),
    radial-gradient(50% 50% at 10% 90%, #1b2440 0%, transparent 60%), #0e0e14; }
  .mono { font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace; }
  .scene { position: absolute; inset: 0; }
  .tile { display: inline-flex; align-items: center; justify-content: center; border-radius: 22%;
    background: linear-gradient(160deg, #3a3a44, #1b1b21); border: 1px solid #4a4a55; }
  .agent { width: 76px; height: 76px; border-radius: 16px; background: #fff; padding: 8px; }
  /* Intro */
  #intro { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; }
  #intro .tile { width: 132px; height: 132px; }
  #intro h1 { font-size: 104px; font-weight: 800; letter-spacing: -2px; }
  #intro .tag { font-size: 48px; color: #c9c9d1; }
  #intro .agents { display: flex; gap: 22px; margin-top: 8px; }
  #intro .names { font-size: 32px; color: #8b8b97; }
  /* Problem / solution */
  .caption { position: absolute; left: 0; right: 0; text-align: center; }
  .caption h2 { font-size: 72px; font-weight: 800; }
  .caption p { font-size: 40px; color: #a1a1aa; margin-top: 14px; }
  .folders { position: absolute; top: 430px; left: 0; right: 0; display: flex; justify-content: center; gap: 24px; }
  .folder { width: 392px; padding: 24px; border-radius: 20px; background: rgba(255,255,255,.04); border: 1px solid #34343c; }
  .folder .hd { display: flex; align-items: center; gap: 14px; font-size: 32px; font-weight: 700; }
  .folder .hd img { width: 44px; height: 44px; border-radius: 11px; background: #fff; padding: 5px; }
  .folder .dir { font-size: 27px; color: #c4b5fd; margin: 12px 0 10px; }
  .chip { font-size: 26px; padding: 8px 14px; border-radius: 10px; background: #1d1d25; border: 1px solid #2e2e38; margin-top: 8px; }
  .chip.dup { border-style: dashed; color: #a1a1aa; }
  .library { position: absolute; left: 50%; top: 400px; width: 560px; margin-left: -280px; padding: 28px 32px; border-radius: 24px;
    background: rgba(167,139,250,.10); border: 2px solid #8b7be0; }
  .library h3 { font-size: 38px; font-weight: 800; }
  .library .dir { font-size: 27px; color: #c4b5fd; margin: 8px 0 6px; }
  .fan { position: absolute; top: 790px; left: 0; right: 0; display: flex; justify-content: center; }
  /* As wide as the arrows are apart. */
  .fan div { width: 184px; white-space: nowrap; display: flex; flex-direction: column; align-items: center; gap: 10px; font-size: 30px; color: #d4d4d8; }
  svg.links { position: absolute; inset: 0; }
  /* Feature scenes */
  .feat-text { position: absolute; left: 110px; top: 0; bottom: 90px; width: 850px; display: flex; flex-direction: column; justify-content: center; gap: 36px; }
  .brand { display: flex; align-items: center; gap: 16px; font-size: 30px; font-weight: 700; color: #c4b5fd; }
  .brand .tile { width: 56px; height: 56px; }
  h2 { font-size: 88px; font-weight: 800; line-height: 1.12; letter-spacing: -1px; }
  ul { list-style: none; display: grid; gap: 22px; font-size: 42px; color: #d4d4dc; }
  li { position: relative; padding-left: 36px; }
  li::before { content: ""; position: absolute; left: 0; top: .55em; width: 14px; height: 14px; border-radius: 50%; background: #a78bfa; }
  .panel-frame { position: absolute; left: ${FRAME.x}px; top: ${FRAME.y}px; width: ${FRAME.w}px; height: ${FRAME.h}px; border-radius: 22px; overflow: hidden;
    border: 1px solid #34343c; background: #0a0a0a; box-shadow: 0 40px 100px rgba(0,0,0,.6), 0 0 0 8px rgba(255,255,255,.03); }
  .panel-frame::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 70px; background: linear-gradient(transparent, #0a0a0a); }
  .panel-zoom { position: absolute; left: 0; top: 0; }
  .panel-zoom img { position: absolute; left: 0; top: 0; width: ${FRAME.w}px; }
  .ring { position: absolute; border: 4px solid #a78bfa; border-radius: 18px; box-shadow: 0 0 0 6px rgba(167,139,250,.25), 0 0 40px rgba(167,139,250,.5); }
  /* Outro */
  #outro { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 34px; }
  #outro .tile { width: 110px; height: 110px; }
  #outro h1 { font-size: 88px; font-weight: 800; }
  #outro .cmd { font-size: 44px; padding: 22px 40px; border-radius: 16px; background: #15151c; border: 1px solid #3f3f4a; color: #e4e4e7; }
  #outro .cmd b { color: #a78bfa; font-weight: 400; }
  #outro p { font-size: 36px; color: #a1a1aa; }
  #outro .gh { font-size: 36px; color: #c4b5fd; }
  /* What a switch just did, in words */
  .toast { position: absolute; z-index: 11; padding: 10px 20px; border-radius: 999px; font-size: 32px; font-weight: 700; white-space: nowrap;
    transform-origin: 50% 100%; box-shadow: 0 10px 30px rgba(0,0,0,.45); }
  .toast.on { background: #14532d; color: #dcfce7; border: 2px solid #22c55e; }
  .toast.off { background: #27272a; color: #e4e4e7; border: 2px solid #71717a; }
  /* Mascots */${castCss}  /* Cursor */
  #cursor { position: absolute; left: 0; top: 0; width: 44px; height: 44px; z-index: 10; filter: drop-shadow(0 4px 10px rgba(0,0,0,.6)); }
  #click { position: absolute; width: 70px; height: 70px; margin: -35px 0 0 -35px; border-radius: 50%; border: 4px solid #fff; z-index: 9; }
</style></head><body>
<div class="bg" id="bg"></div>

<div class="scene" id="intro">
  <span class="tile a" data-a="scale" data-d="0">${BRAND_SVG(72)}</span>
  <h1 class="a" data-a="up" data-d="0.3">Skill Loadout</h1>
  <div class="tag a" data-a="up" data-d="0.6">${t.tagline}</div>
  <div class="agents">${['claude', 'codex', 'antigravity', 'codebuddy'].map((id, i) => `<img class="agent a" data-a="pop" data-d="${1.0 + i * 0.15}" src="${logo(id)}" alt="">`).join('')}</div>
  <div class="names a" data-a="up" data-d="1.7">${t.agents}</div>
</div>

<div class="scene" id="problem">
  <div class="caption" style="top:180px"><h2 class="a" data-a="up" data-d="0">${t.problemTitle}</h2><p class="a" data-a="up" data-d="0.2">${t.problemSub}</p></div>
  <div class="folders">${FOLDERS.map((f, i) => `
    <div class="folder a" data-a="up" data-d="${0.3 + i * 0.15}">
      <div class="hd"><img src="${logo(f.agent)}" alt="">${f.name}</div>
      <div class="dir mono">${f.dir}</div>
      ${SKILLS.map((s) => `<div class="chip mono${i > 0 ? ' dup' : ''}">${s}</div>`).join('')}
    </div>`).join('')}
  </div>
</div>

<div class="scene" id="solution">
  <div class="caption" style="top:150px"><h2 class="a" data-a="up" data-d="0">${t.solutionTitle}</h2><p class="a" data-a="up" data-d="0.2">${t.solutionSub}</p></div>
  <div class="library a" data-a="scale" data-d="0.3">
    <h3>${t.library}</h3>
    <div class="dir mono">~/.orca-skill-library/skills/</div>
    ${SKILLS.map((s) => `<div class="chip mono">${s}</div>`).join('')}
  </div>
  <svg class="links a" data-a="fade" data-d="0.9" viewBox="0 0 ${W} ${H}">${[-1.5, -0.5, 0.5, 1.5].map((k) => `<path d="M960 720 C960 760 ${960 + k * 184} 760 ${960 + k * 184} 800" stroke="#a78bfa" stroke-width="3" fill="none" stroke-dasharray="8 8"/>`).join('')}</svg>
  <div class="fan">${FOLDERS.map((f, i) => `<div class="a" data-a="pop" data-d="${1.0 + i * 0.12}"><img class="agent" src="${logo(f.agent)}" alt=""><span>${f.name}</span></div>`).join('')}</div>
</div>

${featureScene('toggle', t.toggleTitle, t.togglePoints, film)}
${featureScene('filter', t.filterTitle, t.filterPoints, film)}
${featureScene('install', t.installTitle, t.installPoints, film, ring('install-ring', 'install-done'))}
${featureScene('global', t.globalTitle, t.globalPoints, film)}
${featureScene('edited', t.editedTitle, t.editedPoints, film, ring('edited-ring', 'edited-choice'))}

<div class="scene" id="outro">
  <span class="tile a" data-a="scale" data-d="0">${BRAND_SVG(60)}</span>
  <h1 class="a" data-a="up" data-d="0.2">${t.outroTitle}</h1>
  <div class="cmd mono a" data-a="up" data-d="0.5"><b>$</b> ${t.outroCmd}</div>
  <p class="a" data-a="up" data-d="0.8">${t.outroSub}</p>
  <div class="gh mono a" data-a="up" data-d="1.1">github.com/klaycuwy/skill-loadout</div>
</div>

${film.plan.clicks.filter((c) => c.toast !== undefined).map((step, i) => `<div class="toast ${step.on ? 'on' : 'off'}" id="toast-${i}">${step.on ? '● ' : '○ '}${t.toasts[step.toast]}</div>`).join('')}
${castHtml()}
<svg id="cursor" viewBox="0 0 24 24"><path d="M4 2 L4 20 L9 15 L12.5 22 L15.5 20.6 L12 13.8 L19 13.8 Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>
<div id="click"></div>

<script>
const SCENES = ${JSON.stringify(S)};
const SCROLL = ${JSON.stringify(SCROLL)};
const CURSOR = ${JSON.stringify(film.plan.cursor)};
const CLICKS = ${JSON.stringify(film.plan.clicks)};
const TOASTS = CLICKS.filter((c) => c.toast !== undefined);
const clamp = (v) => Math.max(0, Math.min(1, v));
const ease = (v) => { v = clamp(v); return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2; };
const lerp = (a, b, v) => a + (b - a) * v;
/** Piecewise interpolation through [[t, ...values]] keyframes with easing between them. */
function track(keys, t) {
  if (t <= keys[0][0]) return keys[0].slice(1);
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, ...a] = keys[i - 1], [t1, ...b] = keys[i];
      const v = ease((t - t0) / (t1 - t0));
      return a.map((x, j) => lerp(x, b[j], v));
    }
  }
  return keys[keys.length - 1].slice(1);
}

${castScript}

const animated = [...document.querySelectorAll('.a')].map((el) => ({
  el, kind: el.dataset.a, delay: Number(el.dataset.d || 0), scene: el.closest('.scene').id
}));

window.renderAt = (t) => {
  for (const [id, [tin, tout]] of Object.entries(SCENES)) {
    const scene = document.getElementById(id);
    const visible = t >= tin - 0.01 && t <= tout + 0.01;
    scene.style.display = visible ? '' : 'none';
    // Whole scene fades out over its last 0.45 s (the next scene overlaps it). The outro stays: a player
    // keeps showing the last frame.
    scene.style.opacity = id === 'outro' ? '1' : String(clamp((tout - t) / 0.45));
  }
  for (const a of animated) {
    const start = SCENES[a.scene][0] + a.delay;
    // The intro is complete from the first frame (the cover); its logos only bounce.
    const v = a.scene === 'intro' ? 1 : ease((t - start) / 0.7);
    let tf = '';
    if (a.kind === 'up') tf = 'translateY(' + lerp(40, 0, v) + 'px)';
    else if (a.kind === 'right') tf = 'translateX(' + lerp(120, 0, v) + 'px)';
    else if (a.kind === 'scale') tf = 'scale(' + lerp(0.8, 1, v) + ')';
    else if (a.scene === 'intro') tf = 'scale(' + (1 + 0.18 * Math.sin(Math.PI * clamp((t - start) / 0.35))) + ')';
    else if (a.kind === 'pop') tf = 'scale(' + lerp(0.4, 1, ease((t - start) / 0.45)) + ')';
    a.el.style.opacity = String(v);
    a.el.style.transform = tf;
  }
  // Problem → solution: the duplicate folders shrink toward the centre as the scene ends.
  const merge = ease((t - 5.4) / 1.0);
  document.querySelectorAll('#problem .folder').forEach((f, i) => {
    const dx = (1.5 - i) * 416 * merge;
    if (t > 5.4) { f.style.transform = 'translateX(' + dx + 'px) scale(' + lerp(1, 0.6, merge) + ')'; }
  });
  for (const [id, keys] of Object.entries(SCROLL)) {
    document.getElementById(id + '-zoom').style.transform = 'translateY(' + (-track(keys, t)[0]) + 'px)';
  }
  // The newest picture lies on top and fades in quickly.
  document.querySelectorAll('.step').forEach((el) => { el.style.opacity = String(clamp((t - Number(el.dataset.t)) / 0.12)); });
  // Highlight rings pulse while their part is being shown.
  const ring = (id, from, to) => {
    const el = document.getElementById(id);
    const on = clamp((t - from) / 0.3) * clamp((to - t) / 0.3);
    el.style.opacity = String(on * (0.75 + 0.25 * Math.sin(t * 6)));
  };
  ring('install-ring', 20.95, 21.7);
  ring('edited-ring', 25.55, 27.2);
  const [cx, cy, co] = track(CURSOR, t);
  const cur = document.getElementById('cursor');
  cur.style.transform = 'translate(' + cx + 'px,' + cy + 'px)';
  cur.style.opacity = String(co);
  const click = document.getElementById('click');
  const hit = CLICKS.find((c) => t >= c.t && t < c.t + 0.5);
  if (hit) {
    const v = (t - hit.t) / 0.5;
    click.style.left = hit.x + 6 + 'px'; click.style.top = hit.y + 6 + 'px';
    click.style.opacity = String(1 - v); click.style.transform = 'scale(' + lerp(0.3, 1.4, v) + ')';
  } else click.style.opacity = '0';
  TOASTS.forEach((step, i) => {
    const el = document.getElementById('toast-' + i);
    const a = t - step.t;
    const v = a < 0 || a > 1.25 ? 0 : Math.min(ease(a / 0.18), clamp((1.25 - a) / 0.2));
    el.style.opacity = String(v);
    el.style.left = Math.min(step.x, ${W - 40} - el.offsetWidth / 2) + 'px'; el.style.top = step.y - 108 + 'px';
    el.style.transform = 'translateX(-50%) translateY(' + lerp(12, 0, ease(a / 0.25)) + 'px) scale(' + lerp(0.8, 1, ease(a / 0.18)) + ')';
  });
  // The mascots.
  drawCast(t);
  // Slow drift of the background keeps still moments alive.
  document.getElementById('bg').style.transform = 'translate(' + Math.sin(t / 5) * 30 + 'px,' + Math.cos(t / 6) * 20 + 'px)';
};
window.renderAt(0);
</script></body></html>`
}

/** Films the panel into `dir` and works out the timeline from it. */
async function film(lang, dir) {
  const result = await filmPanel(lang, dir)
  return { ...result, plan: stagePlan(result) }
}

async function render(lang) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'))
  const page = path.join(tmp, 'promo.html')
  fs.writeFileSync(page, html(lang, await film(lang, tmp)))
  const out = path.join(OUT_DIR, `promo.${lang}.mp4`)
  const { send, close } = await openChrome(W, H)
  try {
    await send('Page.enable')
    await send('Page.navigate', { url: url(page) })
    // Wait until fonts and every screenshot have loaded, so no frame shows a half-drawn page.
    for (let i = 0; i < 100; i++) {
      const { result } = await send('Runtime.evaluate', {
        expression: `document.readyState === 'complete' && [...document.images].every((i) => i.complete && i.naturalWidth > 0) && document.fonts.status === 'loaded'`,
        returnByValue: true
      })
      if (result.value) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const wav = path.join(tmp, 'soundtrack.wav')
    writeSoundtrack(wav, { duration: DURATION, events: soundEvents() })
    const ffmpeg = spawn('ffmpeg', [
      '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', '-i', wav,
      '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow',
      '-af', LOUDNORM, '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out
    ], { stdio: ['pipe', 'inherit', 'inherit'] })
    const done = new Promise((r, j) => ffmpeg.on('close', (code) => (code === 0 ? r() : j(new Error(`ffmpeg exited ${code}`)))))
    const frames = Math.round(DURATION * FPS)
    for (let f = 0; f < frames; f++) {
      await send('Runtime.evaluate', { expression: `renderAt(${(f / FPS).toFixed(4)})` })
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      if (!ffmpeg.stdin.write(Buffer.from(data, 'base64'))) await new Promise((r) => ffmpeg.stdin.once('drain', r))
      if (f % (FPS * 5) === 0) process.stdout.write(`  ${lang}: ${Math.round((f / frames) * 100)}%\n`)
    }
    ffmpeg.stdin.end()
    await done
  } finally {
    await close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const { size } = fs.statSync(out)
  if (size >= MAX_BYTES) throw new Error(`${out} has ${size} bytes: GitHub refuses attachments over 10 MB on free accounts`)
  // The still for places without a player: the video's own first frame.
  const poster = path.join(OUT_DIR, `promo-poster.${lang}.jpg`)
  await new Promise((r, j) => spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', out, '-frames:v', '1', '-vf', 'scale=1280:-1', '-q:v', '3', poster], { stdio: 'inherit' })
    .on('close', (code) => (code === 0 ? r() : j(new Error(`ffmpeg exited ${code}`)))))
  console.log(`wrote ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB, ${DURATION}s @ ${FPS} fps)`)
}

fs.mkdirSync(OUT_DIR, { recursive: true })
// --frame <t> writes one still (docs/media/frame-<t>.png) instead of a video, to check a layout quickly.
if (process.argv.includes('--frame')) {
  const lang = LANGS[0]
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'))
  fs.writeFileSync(path.join(tmp, 'p.html'), html(lang, await film(lang, tmp)))
  const { send, close } = await openChrome(W, H)
  await send('Page.navigate', { url: url(path.join(tmp, 'p.html')) })
  await new Promise((r) => setTimeout(r, 1500))
  for (const ts of arg('--frame', '0').split(',')) {
    await send('Runtime.evaluate', { expression: `renderAt(${Number(ts)})` })
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const file = path.join(arg('--out-dir', os.tmpdir()), `frame-${lang}-${ts}.png`)
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
    console.log(file)
  }
  await close()
} else if (process.argv.includes('--remux')) {
  // Keep the picture, replace the soundtrack: seconds instead of minutes when only the audio changed.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'))
  const wav = path.join(tmp, 'soundtrack.wav')
  writeSoundtrack(wav, { duration: DURATION, events: soundEvents() })
  for (const lang of LANGS) {
    const out = path.join(OUT_DIR, `promo.${lang}.mp4`)
    const next = path.join(tmp, `promo.${lang}.mp4`)
    await new Promise((resolve, reject) => {
      spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', out, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
        '-af', LOUDNORM, '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', next], { stdio: 'inherit' })
        .on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))))
    })
    fs.copyFileSync(next, out)
    console.log(`remuxed ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`)
  }
  fs.rmSync(tmp, { recursive: true, force: true })
} else {
  await Promise.all(LANGS.map(render)) // two Chromes and two encoders: fine on four cores
}
