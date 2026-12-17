// The mascot cast of the promo video: pixel-art fan versions of the DeepSeek whale, GPT, Claude (Clawd)
// and Gemini, one for each agent the plugin serves (Codex = GPT, Antigravity = Gemini, CodeBuddy = DeepSeek).
// They never talk: everything is told with jumps, squashes, eye expressions and small pixel emotes.
//
// Exports static CSS and HTML for the stage, the per-frame runtime injected into the page (pure function
// of t, so any frame can be rendered on its own), and the sound effect times that go with the actions.

const CELL = 7 // stage pixels per sprite pixel

// ---- Sprites ----------------------------------------------------------------------------------------
// Each grid row is a string; every character is looked up in `legend` → [colour, group]. Groups are
// animated separately (legs walk, arms wave, tails wag, the whale's spout puffs). Eyes are not in the
// grid: they are drawn per frame from `eyes` boxes, so they can blink and change expression.
// `natural` is the way the drawing faces (-1 left, 1 right); the runtime mirrors it when needed.
const SPRITES = {
  clawd: {
    natural: 1,
    rows: [
      'LL............RR',
      'LLccccccccccccRR',
      'L.cccccccccccc.R',
      '..cccccccccccc..',
      '..cccccccccccc..',
      '..cccccccccccc..',
      '..cccccccccccc..',
      '..cccccccccccc..',
      '..cccccccccccc..',
      '..cccccccccccc..',
      '...A.B....A.B...',
      '...A.B....A.B...'
    ],
    legend: { c: ['#D97757', 'body'], L: ['#D97757', 'armL'], R: ['#D97757', 'armR'], A: ['#D97757', 'legsA'], B: ['#D97757', 'legsB'] },
    eyes: [[3, 5, 2, 1], [11, 5, 2, 1]],
    eyeColor: '#141413'
  },
  gpt: {
    natural: -1,
    rows: [
      '....a..........a....',
      '....aggggggggggga...',
      '..L.gggggggggggg.R..',
      '..LLggggggggggggRR..',
      '...LggggggggggggR...',
      '....gggggggggggg....',
      '....gggllllllggg....',
      '....gghhhhhhhhgg.TT.',
      '....ggggggggggggTT..',
      '.....AA......BB.....',
      '.....AA......BB.....'
    ],
    legend: {
      g: ['#d7dfef', 'body'], a: ['#a3a5d6', 'body'], l: ['#bfbde6', 'body'], h: ['#edf1fc', 'body'],
      L: ['#818ab2', 'armL'], R: ['#818ab2', 'armR'], T: ['#d7dfef', 'tail'], A: ['#c3cbe0', 'legsA'], B: ['#c3cbe0', 'legsB']
    },
    eyes: [[5, 5, 2, 1], [13, 5, 2, 1]],
    eyeColor: '#1e1936'
  },
  gemini: {
    natural: -1,
    rows: [
      'p..........p....',
      'pppppppppppp....',
      'pppppppppppp....',
      'pppppppppppp..T.',
      'ppppppppppppTTT.',
      'pppppppppppp....',
      'pppppppppppp....',
      'pppppppppppp....',
      'pNNNNNNNNNNp....',
      'pNccccccccNp....',
      '.A.B....A.B.....',
      '.A.B....A.B.....'
    ],
    legend: {
      p: ['#947fd6', 'body'], T: ['#947fd6', 'tail'], N: ['#2f7a52', 'prop'], c: ['#efe6c8', 'prop'],
      A: ['#947fd6', 'legsA'], B: ['#947fd6', 'legsB']
    },
    eyes: [[1, 5, 2, 1], [8, 5, 2, 1]],
    eyeColor: '#141413'
  },
  deepseek: {
    natural: -1,
    rows: [
      '......t....t.......',
      '.....t.s..s.t......',
      '.......st.ts.......',
      '........ss.........',
      '........ts.........',
      '........ss......X..',
      '................XXX',
      '................XXX',
      '....dddddddddd.XXX.',
      '.ddbbbbbbbbbbbbdd..',
      '..dbbbbbbbbbbbbdd..',
      '..bbbbbbbbbbbbbb...',
      '..bbwwwwwwwwwwbb...',
      '...bwwwwwwwwwwb....',
      '....pppppppppp.....'
    ],
    legend: {
      b: ['#4e6fff', 'body'], d: ['#3450cf', 'body'], w: ['#e5f0ff', 'body'], p: ['#a8cbff', 'body'],
      s: ['#3d8bff', 'spout'], t: ['#5b8fb9', 'spout'], X: ['#4e6fff', 'tail']
    },
    // The whale's resting eyes are little "^" carets (as in the drawing), so "normal" looks happy.
    eyes: [[4, 8, 3, 2], [11, 8, 3, 2]],
    caretEyes: true,
    eyeColor: '#141413'
  }
}

// Pivot of each animated group (CSS transform-origin within the group's own box).
const ORIGIN = {
  clawd: { armL: '100% 100%', armR: '0% 100%' },
  gpt: { armL: '100% 50%', armR: '0% 50%', tail: '0% 100%' },
  gemini: { tail: '0% 100%' },
  deepseek: { tail: '0% 100%', spout: '50% 100%' }
}

// ---- Emotes: tiny pixel signs that pop up above a head ------------------------------------------------
const EMOTES = {
  q: ['#ffffff', ['.###.', '#...#', '...#.', '..#..', '.....', '..#..']],
  heart: ['#f472b6', ['.#.#.', '#####', '#####', '.###.', '..#..']],
  sweat: ['#7dd3fc', ['..#..', '.###.', '#####', '#####', '.###.']],
  star: ['#fde047', ['..#..', '..#..', '#####', '.###.', '.#.#.']],
  note: ['#c4b5fd', ['..##.', '..#.#', '..#..', '###..', '##...']],
  excl: ['#fde047', ['.#.', '.#.', '.#.', '...', '.#.']],
  hum: ['#9c958c', ['.#...', '#.#.#', '...#.']], // the little squiggle of the original drawing
  dots: ['#d4d4d8', ['#.#.#']]
}
const EMOTE_CELL = 6

// ---- The performance (stage pixels; positions are the feet, centred) ---------------------------------
// path: [t, x, y, mode] — mode is how the key is reached: 'walk', 'drop' (falls), 'glide' (eased, under a hop).
// hops: travel jumps [start, end, height]; jumps: jumps on the spot [t, height, duration];
// squash: extra squashes [t, amount] (landings are added automatically); moods: eye expressions
// [start, end, mood] (last match wins); emotes: [start, end, kind]; look: facing overrides [start, end, dir].
const ALL = ['clawd', 'gpt', 'gemini', 'deepseek']
const shared = (i) => ({
  moods: [
    [1.3 + i * 0.25, 2.9, 'happy'], [4.0, 5.0, 'wide'], [5.0, 6.25, 'sad'], [7.4, 9.0, 'happy'],
    [12.75, 14.1, 'happy'], [19.85, 21.0, 'happy'], [22.15, 24.4, 'happy'], [25.3, 27.4, 'happy'], [30.4, 32.5, 'happy']
  ],
  emotes: [
    [4.0 + i * 0.1, 4.95, 'q'], [5.1 + i * 0.06, 6.2, 'sweat'], [19.9 + i * 0.08, 20.9, 'heart'],
    [22.2 + i * 0.05, 23.9, 'star'], [25.5 + i * 0.2, 27.3, 'note'], [30.45 + i * 0.2, 32.4, 'heart']
  ],
  shake: [[5.2, 6.1]]
})

const CAST = {
  clawd: {
    path: [
      [0, 690, -160, 'glide'], [0.75, 690, -160, 'glide'], [1.25, 690, 960, 'drop'], // falls in first
      [2.9, 690, 960, 'glide'], [3.5, 336, 900, 'glide'], // under the Claude Code folder
      [6.3, 336, 900, 'glide'], [7.1, 1150, 402, 'glide'], // big jump onto the shared library
      [9.0, 1150, 402, 'glide'], [9.8, 985, 1062, 'glide'], // beside the panel
      [25.4, 985, 1062, 'glide'], [27.2, 1780, 1062, 'walk'], // leads the parade
      [27.8, 1780, 1062, 'glide'], [28.5, 1440, 577, 'glide'], // onto the install command
      [32.5, 1440, 577, 'glide']
    ],
    hops: [[2.9, 3.5, 140], [6.3, 7.1, 320], [9.0, 9.8, 160], [27.8, 28.5, 260]],
    jumps: [[7.6, 40, 0.36], [8.3, 40, 0.36], [10.45, 40, 0.34], [11.55, 40, 0.34], [12.75, 100, 0.5], [19.85, 70, 0.42], [22.15, 130, 0.6], [31.0, 70, 0.42]],
    squash: [[14.25, 0.25]],
    moods: [[10.45, 11.2, 'happy'], [11.55, 12.3, 'happy'], [14.25, 14.9, 'closed'], [16.5, 19.2, 'n']],
    emotes: [[12.75, 13.9, 'star'], [14.3, 15.4, 'dots'], [16.7, 19.1, 'note']],
    waves: [[1.4, 2.8], [30.4, 32.4]], // right arm waves
    typing: [[28.8, 30.2]], // types the install command
    box: [16.5, 19.2] // carries a box on its head, throws it into the install list at the end
  },
  gpt: {
    path: [
      [0, 870, -160, 'glide'], [1.0, 870, -160, 'glide'], [1.5, 870, 960, 'drop'],
      [2.95, 870, 960, 'glide'], [3.55, 752, 900, 'glide'], // under the Codex folder
      [6.35, 752, 900, 'glide'], [7.05, 850, 1060, 'glide'], // under the Codex logo
      [9.05, 850, 1060, 'glide'], [9.8, 260, 1062, 'glide'], // the audience, bottom left
      [25.2, 260, 1062, 'glide'], [27.35, 1230, 1062, 'walk'],
      [27.85, 1230, 1062, 'glide'], [28.5, 760, 1040, 'glide'],
      [32.5, 760, 1040, 'glide']
    ],
    hops: [[2.95, 3.55, 120], [6.35, 7.05, 200], [9.05, 9.8, 220], [27.85, 28.5, 220]],
    jumps: [[2.2, 30, 0.3], [7.45, 35, 0.34], [12.8, 90, 0.5], [19.95, 60, 0.4], [22.2, 120, 0.58], [30.45, 35, 0.34], [31.45, 35, 0.34]],
    moods: [[14.3, 15.4, 'wide']],
    emotes: [[1.8, 2.8, 'hum'], [7.5, 8.8, 'heart'], [12.8, 13.9, 'heart'], [14.3, 15.3, 'excl'], [16.8, 18.9, 'hum']],
    look: [[9.8, 25.2, 1]]
  },
  gemini: {
    path: [
      [0, 1050, -160, 'glide'], [1.25, 1050, -160, 'glide'], [1.75, 1050, 960, 'drop'],
      [3.0, 1050, 960, 'glide'], [3.6, 1168, 900, 'glide'], // under the Antigravity folder
      [6.4, 1168, 900, 'glide'], [7.1, 1056, 1060, 'glide'],
      [9.1, 1056, 1060, 'glide'], [9.8, 470, 1062, 'glide'],
      [25.25, 470, 1062, 'glide'], [27.35, 1410, 1062, 'walk'],
      [27.9, 1410, 1062, 'glide'], [28.5, 960, 1040, 'glide'],
      [32.5, 960, 1040, 'glide']
    ],
    hops: [[3.0, 3.6, 120], [6.4, 7.1, 200], [9.1, 9.8, 220], [27.9, 28.5, 200]],
    jumps: [[2.35, 30, 0.3], [7.6, 35, 0.34], [10.45, 110, 0.5], [12.85, 90, 0.5], [20.05, 60, 0.4], [22.25, 120, 0.58], [30.65, 35, 0.34], [31.65, 35, 0.34]],
    squash: [[14.25, 0.45]],
    // Antigravity switched on: overjoyed. Switched off again: droops, sad, a sweat drop.
    moods: [[10.45, 11.4, 'happy'], [14.25, 16.0, 'sad']],
    emotes: [[1.8, 2.8, 'hum'], [7.65, 8.8, 'heart'], [10.45, 11.3, 'excl'], [12.85, 13.9, 'heart'], [14.3, 15.9, 'sweat'], [16.8, 18.9, 'hum']],
    look: [[9.8, 25.2, 1]]
  },
  deepseek: {
    path: [
      [0, 1250, -160, 'glide'], [1.5, 1250, -160, 'glide'], [2.0, 1250, 960, 'drop'],
      [3.05, 1250, 960, 'glide'], [3.65, 1584, 900, 'glide'], // under the CodeBuddy folder
      [6.45, 1584, 900, 'glide'], [7.1, 1292, 1060, 'glide'],
      [9.15, 1292, 1060, 'glide'], [9.8, 690, 1062, 'glide'],
      [25.3, 690, 1062, 'glide'], [27.3, 1590, 1062, 'walk'],
      [27.95, 1590, 1062, 'glide'], [28.5, 1160, 1040, 'glide'],
      [32.5, 1160, 1040, 'glide']
    ],
    hops: [[3.05, 3.65, 120], [6.45, 7.1, 200], [9.15, 9.8, 220], [27.95, 28.5, 220]],
    jumps: [[2.5, 30, 0.3], [7.75, 35, 0.34], [11.55, 110, 0.5], [12.9, 90, 0.5], [20.15, 60, 0.4], [22.3, 120, 0.58], [30.85, 35, 0.34], [31.85, 35, 0.34]],
    moods: [[14.3, 15.4, 'wide']],
    emotes: [[1.8, 2.8, 'hum'], [7.8, 8.8, 'heart'], [11.55, 12.4, 'excl'], [12.9, 13.9, 'heart'], [14.35, 15.3, 'excl'], [16.8, 18.9, 'hum']],
    look: [[9.8, 14.3, 1], [14.3, 15.4, -1], [15.4, 25.2, 1]], // turns to look at the sad Gemini
    spout: [[2.05, 2.7], [7.8, 8.5], [11.6, 12.5], [12.95, 13.6], [22.35, 23.0], [30.9, 31.6]] // water spout puffs up
  }
}
// Merge the shared beats (same moments for everyone) into each character; per-character entries come last
// so they win when they overlap.
ALL.forEach((id, i) => {
  const c = CAST[id]
  const s = shared(i)
  c.moods = s.moods.concat(c.moods ?? [])
  c.emotes = s.emotes.concat(c.emotes ?? [])
  c.shake = s.shake
  c.squash = c.squash ?? []
})

// Pixel sparkles bursting around a point: [t, x, y].
const SPARKS = [[7.6, 1150, 340], [8.3, 1150, 340], [10.45, 470, 990], [11.55, 690, 990], [12.75, 985, 990], [19.8, 1360, 420], [22.15, 985, 980], [22.3, 470, 990], [31.0, 1440, 515]]

// ---- Static parts ----------------------------------------------------------------------------------------
const spriteSize = (id) => [SPRITES[id].rows[0].length, SPRITES[id].rows.length]

/** One SVG per character: rects grouped by animated part; eyes get filled in per frame. */
function spriteSvg(id) {
  const sp = SPRITES[id]
  const [w, h] = spriteSize(id)
  const groups = {}
  sp.rows.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === '.') return
    const [color, group] = sp.legend[ch]
    ;(groups[group] ??= []).push(`<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${color}"/>`)
  }))
  // Draw order: tail and legs behind the body, arms and props in front.
  const order = ['tail', 'legsA', 'legsB', 'body', 'spout', 'prop', 'armL', 'armR']
  const parts = order.filter((g) => groups[g]).map((g) => {
    const origin = ORIGIN[id]?.[g] ?? '50% 50%'
    return `<g id="${id}-${g}" style="transform-origin:${origin}">${groups[g].join('')}</g>`
  })
  return `<svg viewBox="0 0 ${w} ${h}" width="${w * CELL}" height="${h * CELL}" shape-rendering="crispEdges">${parts.join('')}<g id="${id}-eyes" fill="${sp.eyeColor}"></g></svg>`
}

export const castCss = `
  .mascot { position: absolute; left: 0; top: 0; z-index: 8; }
  .mascot svg { display: block; overflow: visible; transform-origin: 50% 100%; }
  .mascot svg g { transform-box: fill-box; }
  .emote { position: absolute; left: 0; top: 0; z-index: 9; transform-origin: 50% 100%; }
  .emote svg { display: block; }
  #box { position: absolute; left: 0; top: 0; width: 54px; height: 48px; z-index: 8; background: #b7793e; border: 4px solid #7c4a1e; border-radius: 4px; }
  #box::before { content: ""; position: absolute; left: 50%; top: -4px; bottom: -4px; width: 10px; margin-left: -5px; background: #e8c48a; }
  .spark { position: absolute; width: 12px; height: 12px; z-index: 8; }
`

export function castHtml() {
  return [
    '<div id="box"></div>',
    SPARKS.map((_, i) => Array.from({ length: 8 }, (_, k) => `<div class="spark" data-burst="${i}" data-k="${k}" style="background:${['#f59e0b', '#D97757', '#fde68a', '#a78bfa'][k % 4]}"></div>`).join('')).join(''),
    ...ALL.map((id) => `<div class="mascot" id="m-${id}">${spriteSvg(id)}</div><div class="emote" id="e-${id}"></div>`)
  ].join('\n')
}

// ---- Per-frame runtime (runs inside the page) ------------------------------------------------------------
// Written as a normal function so it can be read and linted here; its source is injected into the page.
function castRuntime(DATA) {
  const { CAST, SPRITES, EMOTES, SPARKS, CELL, EMOTE_CELL, ALL } = DATA
  const clamp = (v) => Math.max(0, Math.min(1, v))
  const ease = (v) => { v = clamp(v); return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2 }
  const lerp = (a, b, v) => a + (b - a) * v
  const within = (t, r) => t >= r[0] && t <= r[1]
  const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}"${fill ? ` fill="${fill}"` : ''}/>`

  // Emote SVGs are built once.
  const emoteSvg = {}
  for (const [kind, [color, rows]] of Object.entries(EMOTES)) {
    const w = rows[0].length, h = rows.length
    let r = ''
    rows.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === '#') r += rect(x, y, 1.02, 1.02) }))
    // A dark outline keeps light emotes readable on both dark and light backgrounds.
    emoteSvg[kind] = `<svg viewBox="-0.5 -0.5 ${w + 1} ${h + 1}" width="${(w + 1) * EMOTE_CELL}" height="${(h + 1) * EMOTE_CELL}" shape-rendering="crispEdges"><g fill="${color}" style="filter:drop-shadow(0 0 1px #111) drop-shadow(0 0 1px #111)">${r}</g></svg>`
  }

  /** Eye shapes per mood, from an eye box [x, y, w, h] in sprite pixels. */
  function eyeRects(sp, mood, blink) {
    let out = ''
    for (const [x, y, w, h] of sp.eyes) {
      if (sp.caretEyes && (mood === 'n' || mood === 'happy')) {
        // Whale: "^" carets; a blink flattens them.
        out += blink ? rect(x, y + 1, w, 0.6) : rect(x + 1, y, 1, 1) + rect(x, y + 1, 1, 1) + rect(x + 2, y + 1, 1, 1)
        continue
      }
      if (mood === 'happy') out += rect(x, y, w, 0.5) + rect(x - 0.5, y + 0.5, 0.5, 0.5) + rect(x + w, y + 0.5, 0.5, 0.5)
      else if (mood === 'closed' || blink) out += rect(x - 0.2, y + h - 0.45, w + 0.4, 0.45)
      else if (mood === 'wide') out += rect(x, y - 0.6, w, h + 0.8) + rect(x + w - 0.55, y - 0.45, 0.45, 0.45, '#ffffff')
      else if (mood === 'sad') out += rect(x, y + h - 0.5, w, 0.5) + rect(x + (x < 8 ? w - 0.5 : 0), y, 0.5, 0.5)
      else out += rect(x, y, w, h)
    }
    return out
  }

  /** Feet position and body state of one character at time t (pure: no state kept between frames). */
  function stateAt(c, t) {
    const P = c.path
    let x = P[P.length - 1][1], y = P[P.length - 1][2], walking = false, facing = 0
    for (let i = 1; i < P.length; i++) {
      const [t0, x0, y0] = P[i - 1], [t1, x1, y1, mode] = P[i]
      // Facing follows the latest horizontal move that has started.
      if (t > t0 && Math.abs(x1 - x0) > 1) facing = x1 > x0 ? 1 : -1
      if (t <= t1 && t >= t0) {
        let p = clamp((t - t0) / (t1 - t0))
        p = mode === 'walk' ? p : mode === 'drop' ? p * p : ease(p)
        x = lerp(x0, x1, p); y = lerp(y0, y1, p)
        walking = mode === 'walk' && Math.abs(x1 - x0) > 1 && t > t0 && t < t1
        break
      }
    }
    for (const [a, b, dir] of c.look ?? []) if (t >= a && t < b) facing = dir
    let stretch = 0, air = false
    for (const [a, b, h] of c.hops) if (t > a && t < b) { y -= h * Math.sin(Math.PI * (t - a) / (b - a)); stretch = 0.12; air = true }
    for (const [a, h, d] of c.jumps) if (t > a && t < a + d) { y -= h * Math.sin(Math.PI * (t - a) / d); stretch = 0.1; air = true }
    if (walking) y -= Math.abs(Math.sin(t * Math.PI * 4.5)) * 5 // bouncy steps
    // Landings: after drops, hops and jumps, plus the scripted squashes.
    const drops = c.path.filter((k) => k[3] === 'drop').map((k) => [k[0], 0.5])
    const lands = c.squash.concat(drops, c.hops.map((h) => [h[1], 0.35]), c.jumps.map((j) => [j[0] + j[2], 0.22]))
    let squash = 0
    for (const [a, amt] of lands) if (t >= a && t < a + 0.32) squash = Math.max(squash, amt * Math.sin(Math.PI * (t - a) / 0.32))
    // A sad droop lingers as a small permanent squash.
    let mood = 'n'
    for (const [a, b, m] of c.moods) if (t >= a && t < b) mood = m
    if (mood === 'sad') squash = Math.max(squash, 0.12)
    for (const r of c.shake) if (within(t, r)) x += Math.sin(t * 60) * 4
    return { x, y, walking, facing, squash, stretch, air, mood }
  }

  const els = {}
  for (const id of ALL) {
    els[id] = { m: document.getElementById('m-' + id), svg: document.querySelector('#m-' + id + ' svg'), e: document.getElementById('e-' + id), emote: null, eyes: null }
  }
  const part = (id, g) => document.getElementById(id + '-' + g)

  return function drawCast(t) {
    ALL.forEach((id, i) => {
      const c = CAST[id], sp = SPRITES[id], el = els[id]
      const s = stateAt(c, t)
      const w = sp.rows[0].length * CELL, h = sp.rows.length * CELL
      el.m.style.transform = 'translate(' + (s.x - w / 2) + 'px,' + (s.y - h) + 'px)'
      const flip = s.facing === 0 || s.facing === sp.natural ? 1 : -1
      const breathe = 0.025 * Math.sin(t * 3.2 + i * 1.3)
      const sx = (1 + s.squash * 0.6 - s.stretch * 0.4) * flip, sy = 1 - s.squash + s.stretch + breathe
      el.svg.style.transform = 'scale(' + sx + ',' + sy + ')'

      // Eyes: mood plus a blink every ~2.7 s (each character on its own phase, now and then a double blink).
      const ph = (t + i * 0.9) % 2.7
      const blink = ph < 0.12 || (Math.floor((t + i * 0.9) / 2.7) % 3 === 1 && ph > 0.25 && ph < 0.37)
      const eyes = eyeRects(sp, s.mood, blink && (s.mood === 'n' || s.mood === 'wide'))
      if (eyes !== el.eyes) { part(id, 'eyes').innerHTML = eyes; el.eyes = eyes }

      // Legs: alternate while walking, tap while typing.
      const typing = (c.typing ?? []).some((r) => within(t, r))
      const step = Math.floor(t * 9 + i) % 2, tap = Math.floor(t * 8.3) % 2
      const legsA = part(id, 'legsA'), legsB = part(id, 'legsB')
      if (legsA) legsA.style.transform = 'translateY(' + ((s.walking && step) || (typing && tap) ? -0.6 : 0) + 'px)'
      if (legsB) legsB.style.transform = 'translateY(' + ((s.walking && !step) || (typing && !tap) ? -0.6 : 0) + 'px)'

      // Arms (Clawd's raised arms, GPT's gills): wave, type, fling out in the air, otherwise a slow sway.
      const armL = part(id, 'armL'), armR = part(id, 'armR')
      if (armL && armR) {
        let l = 6 * Math.sin(t * (id === 'gpt' ? 6 : 2.2)), r = -l
        if ((c.waves ?? []).some((w) => within(t, w))) r = 25 + 30 * Math.sin(t * 14)
        if (typing) { l = tap ? -25 : 5; r = tap ? -5 : 25 }
        if (s.air) { l = -25; r = 25 }
        if (s.mood === 'sad') { l = -35; r = 35 }
        armL.style.transform = 'rotate(' + l + 'deg)'
        armR.style.transform = 'rotate(' + r + 'deg)'
      }
      const tail = part(id, 'tail')
      if (tail) tail.style.transform = 'rotate(' + (s.mood === 'sad' ? 18 : 12 * Math.sin(t * (s.mood === 'happy' ? 12 : 4) + i)) + 'deg)'
      // Gemini reads its book: the book lifts a little when happy.
      const prop = part(id, 'prop')
      if (prop) prop.style.transform = 'translateY(' + (s.mood === 'happy' ? -0.5 * Math.abs(Math.sin(t * 8)) : 0) + 'px)'
      // The whale's spout puffs up on cue and gently bobs otherwise.
      const spout = part(id, 'spout')
      if (spout) {
        const puff = (c.spout ?? []).find((r) => within(t, r))
        const v = puff ? Math.sin(Math.PI * clamp((t - puff[0]) / (puff[1] - puff[0]))) : 0
        spout.style.transform = 'scale(' + (1 + 0.35 * v) + ',' + (1 + 0.1 * Math.sin(t * 5) + 0.9 * v) + ')'
      }

      // Emote above the head.
      const em = c.emotes.filter(([a, b]) => t >= a && t <= b).pop()
      if (em) {
        if (el.emote !== em[2]) { el.e.innerHTML = emoteSvg[em[2]]; el.emote = em[2] }
        const v = Math.min(ease((t - em[0]) / 0.16), clamp((em[1] - t) / 0.16))
        const ew = el.e.firstChild.getAttribute('width') * 1, eh = el.e.firstChild.getAttribute('height') * 1
        const bob = 4 * Math.sin((t - em[0]) * 7)
        el.e.style.opacity = String(v)
        el.e.style.transform = 'translate(' + (s.x - ew / 2 + 10) + 'px,' + (s.y - h * (1 - s.squash + s.stretch) - eh - 14 + bob) + 'px) scale(' + lerp(0.3, 1, v) + ')'
      } else el.e.style.opacity = '0'
    })

    // Clawd's box: rides on its head between the raised arms, then is thrown into the install list.
    const clawd = CAST.clawd, box = document.getElementById('box')
    if (clawd.box) {
      const s = stateAt(clawd, t), h = SPRITES.clawd.rows.length * CELL
      const [b0, b1] = clawd.box
      if (t >= b0 && t < b1) {
        const v = ease((t - b0) / 0.25)
        box.style.opacity = String(v)
        box.style.transform = 'translate(' + (s.x - 27) + 'px,' + (s.y - (h - 2 * CELL) * (1 - s.squash + s.stretch) - 48) + 'px) scale(' + lerp(0.4, 1, v) + ')'
      } else if (t >= b1 && t < b1 + 0.6) {
        const p = (t - b1) / 0.6
        const x = lerp(s.x - 27, 1333, p), y = lerp(s.y - h - 40, 400, p) - 260 * Math.sin(Math.PI * p)
        box.style.opacity = String(1 - p * p)
        box.style.transform = 'translate(' + x + 'px,' + y + 'px) rotate(' + p * 360 + 'deg) scale(' + lerp(1, 0.5, p) + ')'
      } else box.style.opacity = '0'
    }

    // Pixel sparkles.
    document.querySelectorAll('.spark').forEach((el) => {
      const [t0, x0, y0] = SPARKS[Number(el.dataset.burst)]
      const k = Number(el.dataset.k), a = t - t0
      if (a < 0 || a > 0.7) { el.style.opacity = '0'; return }
      const ang = (k / 8) * Math.PI * 2 + 0.3, r = 30 + 110 * ease(a / 0.7)
      el.style.opacity = String(1 - a / 0.7)
      el.style.transform = 'translate(' + (x0 + Math.cos(ang) * r - 6) + 'px,' + (y0 + Math.sin(ang) * r * 0.8 - 6) + 'px) rotate(45deg) scale(' + lerp(1.4, 0.5, a / 0.7) + ')'
    })
  }
}

/** Page script that defines `drawCast(t)`. */
export const castScript = `const drawCast = (${castRuntime.toString()})(${JSON.stringify({ CAST, SPRITES, EMOTES, SPARKS, CELL, EMOTE_CELL, ALL })});`

/** Times that merge within `gap` seconds collapse into one, so four simultaneous jumps make one sound. */
const dedupe = (times, gap = 0.08) => times.sort((a, b) => a - b).filter((t, i, a) => i === 0 || t - a[i - 1] > gap)

/** Sound effects that belong to the cast's actions. */
export function castSoundEvents() {
  const all = ALL.map((id) => CAST[id])
  return {
    boing: dedupe(all.flatMap((c) => c.jumps.map(([t]) => t).concat(c.hops.map(([t0]) => t0)))),
    thud: dedupe(all.flatMap((c) => c.path.filter((k) => k[3] === 'drop').map((k) => k[0]).concat(c.hops.map(([, t1]) => t1)))),
    tap: CAST.clawd.typing.flatMap(([a, b]) => Array.from({ length: Math.floor((b - a) / 0.12) }, (_, i) => a + i * 0.12)),
    splash: CAST.deepseek.spout.map(([t]) => t),
    blip: dedupe(all.flatMap((c) => c.emotes.filter(([, , k]) => k === 'heart' || k === 'excl' || k === 'q').map(([t]) => t)), 0.15)
  }
}
