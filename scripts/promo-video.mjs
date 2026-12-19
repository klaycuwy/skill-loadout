// v1.2: the install scene shows the skills.sh search (preview-search) instead of the GitHub scan.
// Builds the ~30 s promo video of Skill Loadout, in English and Chinese:
//
//   node plugin/scripts/preview.mjs && node plugin/scripts/preview.mjs --theme light
//   node plugin/scripts/preview.mjs --lang en && node plugin/scripts/preview.mjs --lang en --theme light
//   node scripts/promo-video.mjs [--lang en|zh-CN] [--fps 30]
//   node scripts/promo-video.mjs --remux     # only rebuild the soundtrack of the existing videos
//
// Writes docs/media/promo.<lang>.mp4 (1920×1080, H.264). The video is an HTML stage whose every
// element is placed by a pure function of time, `renderAt(t)`, so each frame is deterministic.
// Headless Chrome (CHROME_BIN overrides) is driven over the DevTools protocol: set t, capture a
// PNG, pipe it to ffmpeg. The panel pictures are the real panel previews from plugin/.preview.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeSoundtrack } from './promo-audio.mjs'
import { castCss, castHtml, castScript, castSoundEvents } from './promo-cast.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const PREVIEW = path.join(ROOT, 'plugin', '.preview')
const AGENTS_DIR = path.join(ROOT, 'plugin', 'assets', 'agents')
const OUT_DIR = path.join(ROOT, 'docs', 'media')
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome'
const W = 1920
const H = 1080

const arg = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const FPS = Number(arg('--fps', '30')) || 30
const LANGS = process.argv.includes('--lang') ? [arg('--lang', 'en')] : ['en', 'zh-CN']

const url = (file) => pathToFileURL(file).href
const logo = (id) => url(path.join(AGENTS_DIR, fs.existsSync(path.join(AGENTS_DIR, `${id}.png`)) ? `${id}.png` : `${id}.svg`))
const shot = (lang, name) => {
  const file = path.join(lang === 'en' ? path.join(PREVIEW, 'en') : PREVIEW, `${name}.png`)
  if (!fs.existsSync(file)) throw new Error(`${file} is missing: run plugin/scripts/preview.mjs first (see the top of this file)`)
  return url(file)
}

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
    togglePoints: ['Tap a logo: one agent', 'Tap the stack: all four', 'Only this workspace changes'],
    installTitle: 'Search skills.sh,<br>install in one click',
    installPoints: ['Results sorted by installs', 'Or paste any GitHub link', 'Same name? It asks first'],
    globalTitle: 'Categories,<br>global in one click',
    globalPoints: ['A global category: every project, every agent', 'Problems flagged right on the card'],
    whereTitle: 'Works where you work',
    wherePoints: ['Remote Linux servers', 'Local Windows workspaces', 'Dark & light · English & 中文'],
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
    togglePoints: ['点图标：单个智能体', '点叠层按钮：四个一起', '只影响当前工作区'],
    installTitle: '搜索 skills.sh<br>一键安装',
    installPoints: ['结果按安装量排好序', '也能直接贴 GitHub 链接', '同名会先问，旧版本进回收站'],
    globalTitle: '按分类管理<br>整类设为全局',
    globalPoints: ['全局分类：所有项目、所有智能体', '冲突和失效链接直接在卡片上提示'],
    whereTitle: '在哪都能用',
    wherePoints: ['远程 Linux 服务器', 'Windows 本机工作区', '深色、浅色 · 中文、English'],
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
  toggle: [9.2, 16.2],
  install: [16.0, 20.8],
  global: [20.6, 25.2],
  where: [25.0, 28.4],
  outro: [28.2, 32.5]
}
const DURATION = 32.5
/** Loudness target for the soundtrack: -16 LUFS is the usual level for web video. */
const LOUDNORM = 'loudnorm=I=-16:TP=-1.5:LRA=11'
// Panel screenshot → stage: the 960-wide screenshot is shown at 0.625 inside a frame at (1080, 70).
const toStage = (x, y) => [Math.round(1080 + x * 0.625), Math.round(70 + y * 0.625)]
// Button boxes in the screenshot (image pixels, measured): agent buttons left to right, the
// "all agents" stack button, and the top of each card's button row.
const BTN = { claude: 587, antigravity: 645, codebuddy: 703, codex: 761, stack: 843 }
const ROW = { codeReview: 530, apiDocs: 703, uiPolish: 876, sync: 1049 }
// The on/off demo: each step copies the look of a lit button from another card onto the target
// button (a CSS crop of the same screenshot), or removes it again for "off".
const TOGGLES = [
  { t: 10.4, on: true, toast: 0, stickers: [{ src: [BTN.antigravity, ROW.apiDocs], dst: [BTN.antigravity, ROW.uiPolish], until: 14.2 }] },
  { t: 11.5, on: true, toast: 1, stickers: [{ src: [BTN.codebuddy, ROW.codeReview], dst: [BTN.codebuddy, ROW.uiPolish] }] },
  { t: 12.7, on: true, toast: 2, stack: true, stickers: [
    { src: [BTN.claude, ROW.codeReview], dst: [BTN.claude, ROW.sync], delay: 0.05 },
    { src: [BTN.codebuddy, ROW.codeReview], dst: [BTN.codebuddy, ROW.sync], delay: 0.15 },
    { src: [BTN.stack, ROW.codeReview], dst: [BTN.stack, ROW.sync], w: 54, delay: 0 }
  ] },
  { t: 14.2, on: false, toast: 3, stickers: [] }
]
// Where each toggle click lands (centre of the target button), in stage pixels.
const toggleTarget = (step) => {
  if (step.stack) return toStage(BTN.stack + 27, ROW.sync + 31)
  const [x, y] = step.on ? step.stickers[0].dst : [BTN.antigravity, ROW.uiPolish]
  return toStage(x + 30, y + 31)
}
// Cursor clicks: [t, x, y] in stage pixels (the toggles, the + button, the globe of a category).
const CLICKS = [...TOGGLES.map((s) => [s.t, ...toggleTarget(s)]), [17.5, 1527, 103], [22.1, 1632, 280]]

// The mascots (Clawd, GPT, Gemini, the CodeBuddy headphone buddy) live in promo-cast.mjs.

/** Sound effect times, taken from the same timeline as the animation so sound and picture agree. */
function soundEvents() {
  const starts = Object.entries(S).filter(([id]) => id !== 'intro').map(([, [tin]]) => tin)
  return {
    impact: [0.05],
    whoosh: starts,
    // The four agent logos pop in on the intro and on the solution scene (delays match data-d).
    pop: [0, 1, 2, 3].map((i) => S.intro[0] + 1.0 + i * 0.15).concat([0, 1, 2, 3].map((i) => S.solution[0] + 1.0 + i * 0.12)),
    click: CLICKS.map(([t]) => t),
    chirpUp: TOGGLES.filter((s) => s.on).map((s) => s.t + 0.05),
    chirpDown: TOGGLES.filter((s) => !s.on).map((s) => s.t + 0.05),
    shimmer: [17.8, 22.1], // the highlight rings
    ...castSoundEvents(), // boing, thud, tap, tune, blip
    chime: [S.outro[0] + 0.25],
    beatFrom: S.toggle[0],
    beatTo: S.where[1]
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

/** A feature scene: text on the left, a real panel screenshot on the right (in image pixels, 960 wide). */
const featureScene = (id, title, points, img, extra = '') => `
  <div class="scene" id="${id}">
    <div class="feat-text">
      <div class="brand a" data-a="up" data-d="0"><span class="tile">${BRAND_SVG(26)}</span>Skill Loadout</div>
      <h2 class="a" data-a="up" data-d="0.1">${title}</h2>
      <ul>${points.map((p, i) => `<li class="a" data-a="up" data-d="${0.35 + i * 0.25}">${p}</li>`).join('')}</ul>
    </div>
    <div class="panel-frame a" data-a="right" data-d="0.05">
      <div class="panel-zoom" id="${id}-zoom"><img src="${img}" alt="">${extra}</div>
    </div>
  </div>`

const html = (lang) => {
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
  .agent { width: 64px; height: 64px; border-radius: 16px; background: #fff; padding: 8px; }
  /* Intro */
  #intro { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; }
  #intro .tile { width: 132px; height: 132px; }
  #intro h1 { font-size: 104px; font-weight: 800; letter-spacing: -2px; }
  #intro .tag { font-size: 40px; color: #c9c9d1; }
  #intro .agents { display: flex; gap: 22px; margin-top: 8px; }
  #intro .names { font-size: 24px; color: #8b8b97; }
  /* Problem / solution */
  .caption { position: absolute; left: 0; right: 0; text-align: center; }
  .caption h2 { font-size: 58px; font-weight: 800; }
  .caption p { font-size: 28px; color: #a1a1aa; margin-top: 14px; }
  .folders { position: absolute; top: 430px; left: 0; right: 0; display: flex; justify-content: center; gap: 36px; }
  .folder { width: 380px; padding: 24px; border-radius: 20px; background: rgba(255,255,255,.04); border: 1px solid #34343c; }
  .folder .hd { display: flex; align-items: center; gap: 14px; font-size: 24px; font-weight: 700; }
  .folder .hd img { width: 44px; height: 44px; border-radius: 11px; background: #fff; padding: 5px; }
  .folder .dir { font-size: 20px; color: #c4b5fd; margin: 12px 0 10px; }
  .chip { font-size: 19px; padding: 8px 14px; border-radius: 10px; background: #1d1d25; border: 1px solid #2e2e38; margin-top: 8px; }
  .chip.dup { border-style: dashed; color: #a1a1aa; }
  .library { position: absolute; left: 50%; top: 400px; width: 560px; margin-left: -280px; padding: 28px 32px; border-radius: 24px;
    background: rgba(167,139,250,.10); border: 2px solid #8b7be0; }
  .library h3 { font-size: 30px; font-weight: 800; }
  .library .dir { font-size: 20px; color: #c4b5fd; margin: 8px 0 6px; }
  .fan { position: absolute; top: 790px; left: 0; right: 0; display: flex; justify-content: center; gap: 120px; }
  .fan div { display: flex; flex-direction: column; align-items: center; gap: 10px; font-size: 22px; color: #d4d4d8; }
  svg.links { position: absolute; inset: 0; }
  /* Feature scenes */
  .feat-text { position: absolute; left: 150px; top: 0; bottom: 0; width: 760px; display: flex; flex-direction: column; justify-content: center; gap: 36px; }
  .brand { display: flex; align-items: center; gap: 16px; font-size: 30px; font-weight: 700; color: #c4b5fd; }
  .brand .tile { width: 56px; height: 56px; }
  h2 { font-size: 84px; font-weight: 800; line-height: 1.12; letter-spacing: -1px; }
  ul { list-style: none; display: grid; gap: 22px; font-size: 36px; color: #d4d4dc; }
  li { position: relative; padding-left: 36px; }
  li::before { content: ""; position: absolute; left: 0; top: .55em; width: 14px; height: 14px; border-radius: 50%; background: #a78bfa; }
  .panel-frame { position: absolute; left: 1080px; top: 70px; width: 600px; height: 940px; border-radius: 22px; overflow: hidden;
    border: 1px solid #34343c; background: #0a0a0a; box-shadow: 0 40px 100px rgba(0,0,0,.6), 0 0 0 8px rgba(255,255,255,.03); }
  .panel-frame::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 110px; background: linear-gradient(transparent, #0a0a0a); }
  .panel-zoom { position: absolute; left: 0; top: 0; width: 960px; transform-origin: 0 0; }
  .panel-zoom img { display: block; width: 960px; }
  .ring { position: absolute; border: 4px solid #a78bfa; border-radius: 18px; box-shadow: 0 0 0 6px rgba(167,139,250,.25), 0 0 40px rgba(167,139,250,.5); }
  /* Where */
  #where .duo { position: absolute; left: 1000px; top: 90px; display: flex; gap: 36px; }
  #where .duo .panel-frame { position: relative; left: 0; top: 0; width: 400px; height: 900px; }
  #where .duo .panel-frame.light { background: #fff; border-color: #d4d4d8; }
  #where .duo .panel-frame.light::after { background: linear-gradient(transparent, #fff); }
  #where .duo img { width: 400px; display: block; }
  /* Outro */
  #outro { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 34px; }
  #outro .tile { width: 110px; height: 110px; }
  #outro h1 { font-size: 88px; font-weight: 800; }
  #outro .cmd { font-size: 38px; padding: 22px 40px; border-radius: 16px; background: #15151c; border: 1px solid #3f3f4a; color: #e4e4e7; }
  #outro .cmd b { color: #a78bfa; font-weight: 400; }
  #outro p { font-size: 28px; color: #a1a1aa; }
  #outro .gh { font-size: 30px; color: #c4b5fd; }
  /* On/off demo: a lit button copied from another card of the same screenshot ("sticker"). */
  .sticker { position: absolute; height: 62px; background-repeat: no-repeat; background-size: 960px auto; border-radius: 12px; }
  .toast { position: absolute; z-index: 11; padding: 10px 20px; border-radius: 999px; font-size: 24px; font-weight: 700; white-space: nowrap;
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

${featureScene('toggle', t.toggleTitle, t.togglePoints, shot(lang, 'preview-normal'), TOGGLES.flatMap((step) => step.stickers.map((st) => `<div class="sticker" data-on="${step.t + (st.delay ?? 0)}" data-off="${st.until ?? 99}" style="left:${st.dst[0]}px;top:${st.dst[1]}px;width:${st.w ?? 61}px;background-image:url('${shot(lang, 'preview-normal')}');background-position:${-st.src[0]}px ${-st.src[1]}px"></div>`)).join(''))}
${featureScene('install', t.installTitle, t.installPoints, shot(lang, 'preview-search'), '<div class="ring" id="install-ring" style="left:22px;top:176px;width:896px;height:800px"></div>')}
${featureScene('global', t.globalTitle, t.globalPoints, shot(lang, 'preview-confirm'), '<div class="ring" id="global-ring" style="left:22px;top:374px;width:896px;height:188px"></div>')}

<div class="scene" id="where">
  <div class="feat-text">
    <div class="brand a" data-a="up" data-d="0"><span class="tile">${BRAND_SVG(26)}</span>Skill Loadout</div>
    <h2 class="a" data-a="up" data-d="0.1">${t.whereTitle}</h2>
    <ul>${t.wherePoints.map((p, i) => `<li class="a" data-a="up" data-d="${0.35 + i * 0.25}">${p}</li>`).join('')}</ul>
  </div>
  <div class="duo">
    <div class="panel-frame a" data-a="right" data-d="0.1"><img src="${shot(lang, 'preview-normal')}" alt=""></div>
    <div class="panel-frame light a" data-a="right" data-d="0.3"><img src="${shot(lang, 'preview-light')}" alt=""></div>
  </div>
</div>

<div class="scene" id="outro">
  <span class="tile a" data-a="scale" data-d="0">${BRAND_SVG(60)}</span>
  <h1 class="a" data-a="up" data-d="0.2">${t.outroTitle}</h1>
  <div class="cmd mono a" data-a="up" data-d="0.5"><b>$</b> ${t.outroCmd}</div>
  <p class="a" data-a="up" data-d="0.8">${t.outroSub}</p>
  <div class="gh mono a" data-a="up" data-d="1.1">github.com/klaycuwy/skill-loadout</div>
</div>

${TOGGLES.map((step, i) => `<div class="toast ${step.on ? 'on' : 'off'}" id="toast-${i}">${step.on ? '● ' : '○ '}${t.toasts[step.toast]}</div>`).join('')}
${castHtml()}
<svg id="cursor" viewBox="0 0 24 24"><path d="M4 2 L4 20 L9 15 L12.5 22 L15.5 20.6 L12 13.8 L19 13.8 Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>
<div id="click"></div>

<script>
const SCENES = ${JSON.stringify(S)};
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

// Panel zoom per feature scene: [t, scale, x, y] in image pixels of the 960-wide screenshot.
// The frame is 600 px wide, so scale 0.625 shows the whole width. Zooming in cut off the card text,
// so every scene currently shows the full width; the rings and the cursor point at the details.
const ZOOM = {
  toggle: [[9.2, 0.625, 0, 0]],
  install: [[16.0, 0.625, 0, 0]],
  global: [[20.6, 0.625, 0, 0]]
};
// Cursor path in stage pixels: [t, x, y, opacity]; clicks at the listed times.
const CURSOR = [
  [9.8, 1440, 1100, 0], [10.0, 1440, 960, 1], [10.3, 1502, 637, 1], [11.15, 1502, 637, 1], [11.4, 1538, 637, 1], [12.3, 1538, 637, 1],
  [12.6, 1624, 745, 1], [13.75, 1624, 745, 1], [14.1, 1502, 637, 1], [15.0, 1502, 637, 1], [15.4, 1560, 800, 0],
  [16.3, 1650, 700, 0], [16.6, 1650, 600, 1], [17.2, 1527, 103, 1], [17.8, 1527, 103, 1], [18.4, 1350, 320, 1], [19.0, 1350, 320, 0],
  [20.9, 1650, 800, 0], [21.2, 1650, 700, 1], [21.9, 1632, 280, 1], [22.4, 1632, 280, 1], [22.8, 1500, 420, 1], [23.2, 1500, 420, 0]
];
const CLICKS = ${JSON.stringify(CLICKS)};
const TOGGLES = ${JSON.stringify(TOGGLES.map((step) => ({ t: step.t, at: toggleTarget(step) })))};
${castScript}

const animated = [...document.querySelectorAll('.a')].map((el) => ({
  el, kind: el.dataset.a, delay: Number(el.dataset.d || 0), scene: el.closest('.scene').id
}));

window.renderAt = (t) => {
  for (const [id, [tin, tout]] of Object.entries(SCENES)) {
    const scene = document.getElementById(id);
    const visible = t >= tin - 0.01 && t <= tout + 0.01;
    scene.style.display = visible ? '' : 'none';
    // Whole scene fades out over its last 0.45 s (the next scene overlaps it).
    scene.style.opacity = String(clamp((tout - t) / 0.45));
  }
  for (const a of animated) {
    const start = SCENES[a.scene][0] + a.delay;
    const v = ease((t - start) / 0.7);
    let tf = '';
    if (a.kind === 'up') tf = 'translateY(' + lerp(40, 0, v) + 'px)';
    else if (a.kind === 'right') tf = 'translateX(' + lerp(120, 0, v) + 'px)';
    else if (a.kind === 'scale') tf = 'scale(' + lerp(0.8, 1, v) + ')';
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
  for (const [id, keys] of Object.entries(ZOOM)) {
    const [s, x, y] = track(keys, t);
    document.getElementById(id + '-zoom').style.transform = 'scale(' + s + ') translate(' + (-x) + 'px,' + (-y) + 'px)';
  }
  // Highlight rings pulse while their part is being shown.
  const ring = (id, from, to) => {
    const el = document.getElementById(id);
    const on = clamp((t - from) / 0.3) * clamp((to - t) / 0.3);
    el.style.opacity = String(on * (0.75 + 0.25 * Math.sin(t * 6)));
  };
  ring('install-ring', 17.8, 20.4);
  ring('global-ring', 22.1, 24.8);
  const [cx, cy, co] = track(CURSOR, t);
  const cur = document.getElementById('cursor');
  cur.style.transform = 'translate(' + cx + 'px,' + cy + 'px)';
  cur.style.opacity = String(co);
  const click = document.getElementById('click');
  const hit = CLICKS.find(([ct]) => t >= ct && t < ct + 0.5);
  if (hit) {
    const v = (t - hit[0]) / 0.5;
    click.style.left = hit[1] + 6 + 'px'; click.style.top = hit[2] + 6 + 'px';
    click.style.opacity = String(1 - v); click.style.transform = 'scale(' + lerp(0.3, 1.4, v) + ')';
  } else click.style.opacity = '0';
  // On/off stickers pop in when clicked on, and shrink away when clicked off.
  document.querySelectorAll('.sticker').forEach((el) => {
    const on = Number(el.dataset.on), off = Number(el.dataset.off);
    const vin = ease((t - on) / 0.18), vout = 1 - ease((t - off) / 0.18);
    const v = Math.min(vin, vout);
    el.style.opacity = String(v);
    el.style.transform = 'scale(' + (t < off ? lerp(0.6, 1, vin) + 0.08 * Math.sin(Math.PI * clamp((t - on) / 0.3)) : lerp(0.6, 1, vout)) + ')';
  });
  TOGGLES.forEach((step, i) => {
    const el = document.getElementById('toast-' + i);
    const a = t - step.t;
    const v = a < 0 || a > 1.25 ? 0 : Math.min(ease(a / 0.18), clamp((1.25 - a) / 0.2));
    el.style.opacity = String(v);
    el.style.left = step.at[0] + 'px'; el.style.top = step.at[1] - 86 + 'px';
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

// ---- Chrome over the DevTools protocol ------------------------------------------------------------
async function openChrome() {
  const port = 9300 + Math.floor(Math.random() * 600)
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-chrome-'))
  const chrome = spawn(CHROME_BIN, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars',
    '--allow-file-access-from-files', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    `--window-size=${W},${H}`, 'about:blank'
  ], { stdio: 'ignore' })
  let target
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise((r) => setTimeout(r, 100))
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      target = list.find((x) => x.type === 'page')
    } catch {}
  }
  if (!target) throw new Error('Chrome did not start')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id
    pending.set(n, { resolve, reject })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  // Wait for Chrome to exit before removing its profile: it keeps writing there while shutting down.
  const close = async () => {
    ws.close()
    const exited = new Promise((r) => chrome.once('exit', r))
    chrome.kill()
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))])
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      // A leftover temp folder is harmless; never fail a finished video over it.
    }
  }
  return { send, close }
}

async function render(lang) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'))
  const page = path.join(tmp, 'promo.html')
  fs.writeFileSync(page, html(lang))
  const out = path.join(OUT_DIR, `promo.${lang}.mp4`)
  const { send, close } = await openChrome()
  try {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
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
  console.log(`wrote ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB, ${DURATION}s @ ${FPS} fps)`)
}

fs.mkdirSync(OUT_DIR, { recursive: true })
// --frame <t> writes one still (docs/media/frame-<t>.png) instead of a video, to check a layout quickly.
if (process.argv.includes('--frame')) {
  const lang = LANGS[0]
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'))
  fs.writeFileSync(path.join(tmp, 'p.html'), html(lang))
  const { send, close } = await openChrome()
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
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
  for (const lang of LANGS) await render(lang)
}
