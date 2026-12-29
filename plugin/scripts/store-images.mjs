// Builds the plugin-page images for the Orca plugin catalog (cover, screenshots, icon) from the
// panel previews, so they can be regenerated whenever the panel changes:
//
//   node plugin/scripts/preview.mjs            # dark previews (normal, install, confirm …)
//   node plugin/scripts/preview.mjs --theme light   # adds preview-light.png
//   node plugin/scripts/preview.mjs --lang en (and --lang en --theme light)   # English previews
//   node plugin/scripts/store-images.mjs       # writes plugin/assets/store/*.png and docs/images/zh-CN/*.png
//
// Catalog limits (docs/reference/plugin-manifest.md in stablyai/orca): cover ≥800×500 and ≤1 MB,
// each screenshot ≥1280×800 and ≤1.5 MB, icon square ≥128×128 and ≤256 KB. The script checks the
// file sizes and fails if one is over. Uses headless Chrome like preview.mjs (CHROME_BIN overrides).

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const PLUGIN_DIR = path.resolve(import.meta.dirname, '..')
const PREVIEW_DIR = path.join(PLUGIN_DIR, '.preview')
const WORK_DIR = path.join(PREVIEW_DIR, 'store')
const OUT_DIR = path.join(PLUGIN_DIR, 'assets', 'store')
const AGENTS_DIR = path.join(PLUGIN_DIR, 'assets', 'agents')
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome'

const url = (file) => pathToFileURL(file).href
// The English images use the English panel previews (preview.mjs --lang en writes them to .preview/en).
// They are what the Orca catalog shows: the manifest has one description and no language variants.
let previewLang = 'zh-CN'
const preview = (name) => {
  const dir = previewLang === 'en' ? path.join(PREVIEW_DIR, 'en') : PREVIEW_DIR
  const file = path.join(dir, `${name}.png`)
  if (!fs.existsSync(file)) {
    const flag = previewLang === 'en' ? ' --lang en' : ''
    throw new Error(`${file} is missing: run plugin/scripts/preview.mjs${flag} (and --theme light) first`)
  }
  return url(file)
}

// Lucide "backpack", the same glyph as the panel's manifest icon (blocks clashed with Orca's own plugins icon).
const BRAND_SVG = (size, stroke) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 10h8"/><path d="M8 18h8"/><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>`

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; }
  body {
    font-family: "Noto Sans CJK SC", "Noto Sans CJK TC", "Microsoft YaHei", "PingFang SC", sans-serif;
    color: #f4f4f5;
    background: radial-gradient(120% 90% at 85% 10%, #2a2540 0%, #15151c 45%, #0c0c10 100%);
  }
  .logo-tile { display: inline-flex; align-items: center; justify-content: center; border-radius: 22%;
    background: linear-gradient(160deg, #3a3a44, #1b1b21); border: 1px solid #4a4a55; }
  .agents { display: flex; gap: 14px; }
  .agents img { width: 52px; height: 52px; border-radius: 14px; background: #fff; padding: 6px; }
  .frame { border-radius: 18px; overflow: hidden; border: 1px solid #34343c; background: #0c0c0e;
    box-shadow: 0 30px 80px rgba(0,0,0,.55), 0 0 0 6px rgba(255,255,255,.03); position: relative; }
  .frame img { display: block; width: 100%; }
  .frame.fade::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 90px;
    background: linear-gradient(transparent, var(--fade, #0c0c0e)); }
  .frame.light { --fade: #ffffff; background: #fff; border-color: #d4d4d8; }
  h1 { font-size: 64px; font-weight: 700; letter-spacing: -1px; }
  h2 { font-size: 44px; font-weight: 700; line-height: 1.25; }
  .lead { font-size: 26px; color: #c9c9d1; line-height: 1.55; }
  .muted { color: #9a9aa6; }
  ul.points { list-style: none; display: grid; gap: 16px; font-size: 22px; color: #d4d4dc; }
  /* Hanging indent: a wrapped line lines up with the text, not with the bullet. */
  ul.points li { position: relative; padding-left: 24px; }
  ul.points li::before { content: ""; position: absolute; left: 0; top: .62em; width: 10px; height: 10px;
    border-radius: 50%; background: #a78bfa; }
`

const agentRow = () =>
  `<div class="agents">${['claude', 'codex', 'antigravity', 'codebuddy']
    .map((id) => {
      const file = fs.existsSync(path.join(AGENTS_DIR, `${id}.png`)) ? `${id}.png` : `${id}.svg`
      return `<img src="${url(path.join(AGENTS_DIR, file))}" alt="">`
    })
    .join('')}</div>`

const page = (body, extraCss = '') =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${BASE_CSS}${extraCss}</style></head><body>${body}</body></html>`

/** A screenshot: text on the left, one or two cropped panel frames on the right. */
const featurePage = ({ title, points, panels }) => {
  const two = panels.length > 1
  return featurePageHtml({ title, points, panels, textWidth: two ? 400 : 470, panelWidth: two ? 300 : 340 })
}
const featurePageHtml = ({ title, points, panels, textWidth, panelWidth }) =>
  page(
    `<div class="wrap">
      <div class="text">
        <div class="brand"><span class="logo-tile" style="width:44px;height:44px">${BRAND_SVG(24, '#fff')}</span> Skill Loadout</div>
        <h2>${title}</h2>
        <ul class="points">${points.map((p) => `<li>${p}</li>`).join('')}</ul>
      </div>
      <div class="panels">${panels
        .map((p) => {
          const frame = `<div class="frame fade${p.light ? ' light' : ''}" style="height:${p.height}px"><img src="${p.src}" alt=""></div>`
          return p.label ? `<div class="labelled"><p class="label">${p.label}</p>${frame}</div>` : frame
        })
        .join('')}</div>
    </div>`,
    `.wrap { display: grid; grid-template-columns: ${textWidth}px 1fr; gap: 48px; height: 100%; padding: 64px 72px; align-items: center; }
     .text { display: grid; gap: 30px; align-content: center; }
     .brand { display: flex; align-items: center; gap: 14px; font-size: 22px; font-weight: 600; color: #c4b5fd; }
     .panels { display: flex; gap: 32px; justify-content: center; align-items: center; }
     .panels .frame { width: ${panelWidth}px; }
     .labelled { display: grid; gap: 14px; justify-items: center; }
     .label { font-size: 22px; font-weight: 600; color: #c4b5fd; }`
  )

// All wording of the images, per language. en is what the Orca catalog and the English README show
// (plugin/assets/store); zh-CN is written to docs/images/zh-CN for the Chinese README. The English images
// use the English panel previews (plugin/.preview/en), so text and panel speak the same language.
const TEXT = {
  'zh-CN': {
    lead: '一套 skill 库，四个智能体同时生效。<br>按 Bot、按项目开关，互不影响。',
    botTitle: '支持 Bot 对话<br>与项目对话',
    botPoints: ['在 Bot 里开关这个 Bot 的 skill', '在项目里开关这个项目的', '各有一套开关，互不影响', '共用同一套 skill 库'],
    botLabel: 'Bot',
    projectLabel: '项目',
    toggleTitle: '按 Bot、按项目<br>开关 skill',
    togglePoints: ['四个智能体一起生效', '只影响当前 Bot 或项目', '也可以只给某几个智能体启用', '远程服务器和 Windows 本机都支持', '深色、浅色主题都适配'],
    installTitle: '搜索 skills.sh，<br>或贴 GitHub 链接',
    installPoints: ['边打字边搜，按安装量排序', '点「＋」只装你要的那一个', '贴链接：列出仓库里所有 skill', '同名会先问，旧版本进回收站'],
    globalTitle: '按分类管理<br>整类设为全局',
    globalPoints: ['给 skill 分类，按分类筛选', '设为全局后，所有 Bot 和项目都能用', '同名冲突、失效链接直接在卡片上提示']
  },
  en: {
    lead: 'One skill library, four agents.<br>Switch skills per Bot or project.',
    botTitle: 'Bot chats and<br>project chats',
    botPoints: ['In a Bot, set that Bot\'s skills', 'In a project, set the project\'s', 'Separate switches for each', 'One shared library for all'],
    botLabel: 'In a Bot',
    projectLabel: 'In a project',
    toggleTitle: 'Toggle skills per<br>Bot or project',
    togglePoints: ['All four agents at once', 'Only this Bot or project changes', 'Or enable it for just some agents', 'Remote servers and local Windows', 'Dark and light themes'],
    installTitle: 'Search skills.sh,<br>or paste a GitHub link',
    installPoints: ['Search as you type, sorted by installs', 'Click + to install just that skill', 'A link lists every skill in the repo', 'Same name? It asks first'],
    globalTitle: 'Categories,<br>global in one click',
    globalPoints: ['Tag skills and filter by category', 'Global: every Bot and project', 'Problems flagged right on the card']
  }
}

const imagesFor = (T) => [
  {
    name: 'cover',
    width: 1600,
    height: 1000,
    limitKb: 1024,
    html: page(
      `<div class="wrap">
        <div class="text">
          <span class="logo-tile" style="width:96px;height:96px">${BRAND_SVG(52, '#fff')}</span>
          <h1>Skill Loadout</h1>
          <p class="lead">${T.lead}</p>
          ${agentRow()}
          <p class="muted" style="font-size:20px">Claude Code · Codex · Antigravity · CodeBuddy</p>
        </div>
        <div class="frame fade" style="height:860px"><img src="${preview('preview-normal')}" alt=""></div>
      </div>`,
      `.wrap { display: grid; grid-template-columns: 1fr 460px; gap: 80px; height: 100%; padding: 70px 110px; align-items: center; }
       .text { display: grid; gap: 30px; justify-items: start; }`
    )
  },
  {
    name: 'screenshot-bot',
    scale: 1.5,
    width: 1280,
    height: 800,
    limitKb: 1536,
    html: featurePage({
      title: T.botTitle,
      points: T.botPoints,
      panels: [
        { src: preview('preview-bot'), height: 515, label: T.botLabel },
        { src: preview('preview-bot-project'), height: 515, label: T.projectLabel }
      ]
    })
  },
  {
    name: 'screenshot-toggle',
    scale: 1.5,
    width: 1280,
    height: 800,
    limitKb: 1536,
    html: featurePage({
      title: T.toggleTitle,
      points: T.togglePoints,
      panels: [
        { src: preview('preview-normal'), height: 590 },
        { src: preview('preview-light'), height: 590, light: true }
      ]
    })
  },
  {
    name: 'screenshot-install',
    scale: 1.5,
    width: 1280,
    height: 800,
    limitKb: 1536,
    html: featurePage({
      title: T.installTitle,
      points: T.installPoints,
      panels: [
        { src: preview('preview-search'), height: 540 },
        { src: preview('preview-install'), height: 540 }
      ]
    })
  },
  {
    name: 'screenshot-global',
    scale: 1.5,
    width: 1280,
    height: 800,
    limitKb: 1536,
    html: featurePage({
      title: T.globalTitle,
      points: T.globalPoints,
      panels: [{ src: preview('preview-confirm'), height: 660 }]
    })
  },
  {
    name: 'icon',
    width: 256,
    height: 256,
    limitKb: 256,
    html: page(
      `<div class="logo-tile" style="width:256px;height:256px;border-radius:56px">${BRAND_SVG(140, '#fff')}</div>`,
      'body { background: transparent; }'
    ),
    transparent: true
  }
]

// en feeds the catalog (and the English README); zh-CN only feeds the Chinese README, which needs no icon.
const ZH_OUT_DIR = path.join(PLUGIN_DIR, '..', 'docs', 'images', 'zh-CN')
const JOBS = [
  // imagesFor reads previewLang while building the pages, so switch it before each set.
  ...((previewLang = 'en'), imagesFor(TEXT.en)).map((image) => ({ ...image, outDir: OUT_DIR, key: `${image.name}.en` })),
  ...((previewLang = 'zh-CN'), imagesFor(TEXT['zh-CN']))
    .filter((image) => image.name !== 'icon')
    .map((image) => ({ ...image, outDir: ZH_OUT_DIR, key: image.name }))
]

fs.mkdirSync(WORK_DIR, { recursive: true })
fs.mkdirSync(OUT_DIR, { recursive: true })
fs.mkdirSync(ZH_OUT_DIR, { recursive: true })

let failed = false
for (const image of JOBS) {
  const htmlPath = path.join(WORK_DIR, `${image.key}.html`)
  const outPath = path.join(image.outDir, `${image.name}.png`)
  fs.writeFileSync(htmlPath, image.html)
  await execFileAsync(
    CHROME_BIN,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      `--force-device-scale-factor=${image.scale ?? 1}`,
      ...(image.transparent ? ['--default-background-color=00000000'] : []),
      `--window-size=${image.width},${image.height}`,
      '--virtual-time-budget=2000',
      `--screenshot=${outPath}`,
      url(htmlPath)
    ],
    { timeout: 30_000 }
  )
  const kb = Math.round(fs.statSync(outPath).size / 1024)
  const ok = kb <= image.limitKb
  if (!ok) failed = true
  console.log(`${ok ? 'wrote' : 'TOO BIG'} ${path.relative(PLUGIN_DIR, outPath)} (${image.width * (image.scale ?? 1)}x${image.height * (image.scale ?? 1)}, ${kb} KB, limit ${image.limitKb} KB)`)
}
if (failed) process.exit(1)
