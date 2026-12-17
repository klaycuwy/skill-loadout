// Soundtrack for the promo video (scripts/promo-video.mjs): background music plus sound effects,
// all synthesized here from sine waves and noise. No samples or recordings are used, so the audio
// carries no third-party rights. Output: a 48 kHz stereo 16-bit WAV.
//
// Music: 96 BPM, a calm pad + plucked arpeggio + soft bass, with a light beat while the feature
// scenes play. Effects are placed from the video's own timeline (events passed in by the caller).

import fs from 'node:fs'

const SR = 48000
const BPM = 96
const BEAT = 60 / BPM // 0.625 s
const BAR = BEAT * 4 // 2.5 s

// Chord per bar (MIDI note numbers); the outro lands on C major.
const F = [53, 57, 60, 64] // Fmaj7
const G = [55, 59, 62, 67] // G
const Em = [52, 55, 59, 62] // Em7
const Am = [57, 60, 64, 67] // Am7
const C = [48, 55, 60, 64] // C (add the 9th in the arpeggio)
const BARS = [F, F, G, G, Em, Em, Am, Am, F, F, G, C, C, C]

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12)

/** Deterministic noise, so every render of the soundtrack is identical. */
function makeNoise(seed = 1) {
  let s = seed >>> 0
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return ((s >>> 0) / 4294967295) * 2 - 1
  }
}

export function buildSoundtrack({ duration, events }) {
  const n = Math.ceil(duration * SR)
  const L = new Float32Array(n)
  const R = new Float32Array(n)
  const sendL = new Float32Array(n) // reverb send
  const sendR = new Float32Array(n)
  const noise = makeNoise(7)

  /** Adds a mono voice at `t0` (seconds), panned -1..1, with an optional reverb send. */
  const add = (t0, len, fn, { gain = 1, pan = 0, send = 0 } = {}) => {
    const start = Math.max(0, Math.round(t0 * SR))
    const end = Math.min(n, start + Math.round(len * SR))
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4)
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4)
    for (let i = start; i < end; i++) {
      const v = fn((i - start) / SR)
      L[i] += v * gl
      R[i] += v * gr
      if (send) {
        sendL[i] += v * gl * send
        sendR[i] += v * gr * send
      }
    }
  }

  // ---- Music ---------------------------------------------------------------------------------
  const barCount = Math.ceil(duration / BAR)
  for (let b = 0; b < barCount; b++) {
    const chord = BARS[Math.min(b, BARS.length - 1)]
    const t0 = b * BAR
    // Pad: two slightly detuned voices per note, slow attack, overlapping the next bar a little.
    for (const note of chord) {
      const f = hz(note + 12)
      add(t0, BAR + 0.6, (t) => {
        const env = Math.min(1, t / 0.7) * Math.min(1, (BAR + 0.6 - t) / 0.6)
        const v = Math.sin(2 * Math.PI * f * 1.0015 * t) + Math.sin(2 * Math.PI * f * 0.9985 * t) + 0.25 * Math.sin(4 * Math.PI * f * t)
        return v * env
      }, { gain: 0.018, pan: (note % 2 ? 0.3 : -0.3), send: 0.6 })
    }
    // Bass on beats 1 and 3 (from the second bar).
    if (b >= 1) {
      for (const beat of [0, 2]) {
        const f = hz(chord[0] - 12)
        add(t0 + beat * BEAT, BEAT * 1.8, (t) => {
          const env = Math.min(1, t / 0.01) * Math.exp(-t * 2.2)
          return Math.tanh(1.6 * Math.sin(2 * Math.PI * f * t)) * env
        }, { gain: 0.07 })
      }
    }
    // Plucked arpeggio in eighth notes, ping-ponged left/right (from bar 1, quieter at first).
    if (b >= 1) {
      const tones = [...chord.map((x) => x + 24), chord[1] + 36]
      const pattern = [0, 1, 2, 3, 4, 3, 2, 1]
      pattern.forEach((k, j) => {
        const f = hz(tones[k % tones.length])
        add(t0 + j * (BEAT / 2), 0.5, (t) => {
          const env = Math.min(1, t / 0.004) * Math.exp(-t * 9)
          return (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t) * Math.exp(-t * 20)) * env
        }, { gain: b < 3 ? 0.022 : 0.032, pan: j % 2 ? 0.45 : -0.45, send: 0.35 })
      })
    }
  }

  // Beat while the feature scenes play: soft kick on every beat, closed hat on the off-beats.
  const beatFrom = events.beatFrom ?? 0
  const beatTo = events.beatTo ?? duration
  for (let t = Math.ceil(beatFrom / BEAT) * BEAT; t < beatTo; t += BEAT) {
    add(t, 0.35, (x) => {
      const f = 45 + 75 * Math.exp(-x * 30)
      return Math.sin(2 * Math.PI * f * x - 0) * Math.exp(-x * 9)
    }, { gain: 0.16 })
    let lp = 0
    add(t + BEAT / 2, 0.06, (x) => {
      const w = noise()
      lp += 0.6 * (w - lp)
      return (w - lp) * Math.exp(-x * 70) // high-passed noise
    }, { gain: 0.05, pan: 0.2 })
  }

  // ---- Sound effects ---------------------------------------------------------------------------
  // Whoosh: noise through a low-pass whose cutoff sweeps up then down.
  for (const t of events.whoosh ?? []) {
    let a1 = 0
    let a2 = 0
    let a3 = 0
    const len = 0.7
    add(t - 0.35, len, (x) => {
      const p = x / len
      // Three one-pole low-passes in a row (18 dB/octave) with a low cutoff, so the transition is
      // a soft air movement rather than a bright hiss.
      const cutoff = 0.02 + 0.14 * Math.sin(Math.PI * p) ** 2
      a1 += cutoff * (noise() - a1)
      a2 += cutoff * (a1 - a2)
      a3 += cutoff * (a2 - a3)
      return a3 * 3 * Math.sin(Math.PI * p) ** 1.5
    }, { gain: 0.42, pan: 0, send: 0.4 })
  }
  // Pop: a quick downward blip, for logos popping in.
  for (const [i, t] of (events.pop ?? []).entries()) {
    const f0 = 700 + (i % 4) * 90
    add(t, 0.16, (x) => Math.sin(2 * Math.PI * (f0 * x - 1400 * x * x)) * Math.exp(-x * 30), { gain: 0.13, pan: ((i % 4) - 1.5) * 0.3, send: 0.2 })
  }
  // Click: a short tick for the cursor pressing a button.
  for (const t of events.click ?? []) {
    add(t, 0.05, (x) => (0.6 * noise() + Math.sin(2 * Math.PI * 2400 * x)) * Math.exp(-x * 160), { gain: 0.22, pan: 0.35 })
    add(t + 0.035, 0.04, (x) => Math.sin(2 * Math.PI * 1700 * x) * Math.exp(-x * 180), { gain: 0.1, pan: 0.35 })
  }
  // Hover: a soft tick when the cursor settles.
  for (const t of events.hover ?? []) {
    add(t, 0.04, (x) => Math.sin(2 * Math.PI * 3000 * x) * Math.exp(-x * 200), { gain: 0.06, pan: 0.35 })
  }
  // Shimmer: two bright bell partials when a highlight ring appears.
  for (const t of events.shimmer ?? []) {
    for (const [f, d, g] of [[hz(88), 0, 1], [hz(95), 0.07, 0.8], [hz(100), 0.14, 0.6]]) {
      add(t + d, 1.4, (x) => Math.sin(2 * Math.PI * f * x) * Math.exp(-x * 3.5) * Math.min(1, x / 0.005), { gain: 0.035 * g, pan: 0.3, send: 0.8 })
    }
  }
  // Switch on: a rising two-note chirp (E6 → B6), bright and short.
  for (const t of events.chirpUp ?? []) {
    ;[[hz(88), 0], [hz(95), 0.07]].forEach(([f, d]) => {
      add(t + d, 0.18, (x) => Math.sin(2 * Math.PI * f * x) * Math.min(1, x / 0.003) * Math.exp(-x * 22), { gain: 0.09, pan: 0.3, send: 0.35 })
    })
  }
  // Switch off: the same two notes falling, a bit softer and lower.
  for (const t of events.chirpDown ?? []) {
    ;[[hz(83), 0], [hz(76), 0.08]].forEach(([f, d]) => {
      add(t + d, 0.2, (x) => Math.sin(2 * Math.PI * f * x) * Math.min(1, x / 0.003) * Math.exp(-x * 20), { gain: 0.08, pan: 0.3, send: 0.35 })
    })
  }
  // Boing: Clawd jumping. A sine whose pitch springs up with a little wobble.
  for (const [i, t] of (events.boing ?? []).entries()) {
    const base = 260 + (i % 3) * 40
    let phase = 0
    add(t, 0.28, (x) => {
      const f = base * (1 + 1.2 * (1 - Math.exp(-x * 14))) * (1 + 0.06 * Math.sin(2 * Math.PI * 22 * x))
      phase += (2 * Math.PI * f) / SR
      return Math.sin(phase) * Math.min(1, x / 0.004) * Math.exp(-x * 9)
    }, { gain: 0.07, pan: -0.2, send: 0.15 })
  }
  // Thud: Clawd landing. A short low sine drop plus a puff of dark noise.
  for (const t of events.thud ?? []) {
    let lp = 0
    add(t, 0.18, (x) => {
      lp += 0.05 * (noise() - lp)
      return Math.sin(2 * Math.PI * (90 + 80 * Math.exp(-x * 40)) * x) * Math.exp(-x * 26) + lp * 2 * Math.exp(-x * 30)
    }, { gain: 0.2, pan: -0.2 })
  }
  // Tap: Clawd typing the install command. Soft, slightly varied key ticks.
  for (const [i, t] of (events.tap ?? []).entries()) {
    const f = 1800 + ((i * 7) % 5) * 120
    add(t, 0.035, (x) => (0.5 * noise() + Math.sin(2 * Math.PI * f * x)) * Math.exp(-x * 180), { gain: 0.07, pan: 0.1 })
  }
  // Splash: the whale's spout. Band-limited noise that rises and falls, like a little fountain.
  for (const t of events.splash ?? []) {
    let lp1 = 0
    let lp2 = 0
    add(t, 0.55, (x) => {
      const p = x / 0.55
      lp1 += 0.35 * (noise() - lp1)
      lp2 += 0.08 * (lp1 - lp2)
      return (lp1 - lp2) * 2.2 * Math.sin(Math.PI * p) ** 0.7 * Math.exp(-x * 3)
    }, { gain: 0.16, pan: -0.25, send: 0.4 })
  }
  // Blip: an emote (heart, "!", "?") popping up above a head. A tiny high square-ish ping.
  for (const [i, t] of (events.blip ?? []).entries()) {
    const f = hz(91 + (i % 3) * 2)
    add(t, 0.09, (x) => Math.tanh(3 * Math.sin(2 * Math.PI * f * x)) * Math.exp(-x * 45), { gain: 0.035, pan: 0.15, send: 0.3 })
  }
  // Impact: the opening swell under the logo.
  for (const t of events.impact ?? []) {
    add(t, 2.2, (x) => {
      const f = 55 + 30 * Math.exp(-x * 6)
      return Math.sin(2 * Math.PI * f * x) * Math.exp(-x * 1.6) * Math.min(1, x / 0.02)
    }, { gain: 0.22, send: 0.3 })
  }
  // Chime: a C major bell chord for the outro.
  for (const t of events.chime ?? []) {
    ;[72, 76, 79, 84].forEach((m, k) => {
      const f = hz(m)
      add(t + k * 0.09, 3.0, (x) => {
        const env = Math.min(1, x / 0.004) * Math.exp(-x * 1.4)
        return (Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(2 * Math.PI * f * 2.76 * x) * Math.exp(-x * 4)) * env
      }, { gain: 0.05, pan: (k - 1.5) * 0.3, send: 0.9 })
    })
  }

  // ---- Reverb (Schroeder: parallel combs then series all-passes), per channel ------------------
  const reverb = (input, offset) => {
    const out = new Float32Array(n)
    for (const [ms, fb] of [[29.7, 0.82], [37.1, 0.8], [41.1, 0.79], [43.7, 0.78]]) {
      const d = Math.round(((ms + offset) / 1000) * SR)
      const buf = new Float32Array(d)
      let idx = 0
      let lp = 0
      for (let i = 0; i < n; i++) {
        const y = buf[idx]
        lp = 0.7 * y + 0.3 * lp // damping
        buf[idx] = input[i] + lp * fb
        out[i] += y * 0.25
        idx = (idx + 1) % d
      }
    }
    for (const ms of [5.0, 1.7]) {
      const d = Math.round(((ms + offset / 10) / 1000) * SR)
      const buf = new Float32Array(d)
      let idx = 0
      for (let i = 0; i < n; i++) {
        const b = buf[idx]
        const y = -0.6 * out[i] + b
        buf[idx] = out[i] + 0.6 * y
        out[i] = y
        idx = (idx + 1) % d
      }
    }
    return out
  }
  const wetL = reverb(sendL, 0)
  const wetR = reverb(sendR, 2.3)

  // ---- Master: fade in/out, gentle saturation as a limiter ----------------------------------------
  const pcm = Buffer.alloc(n * 4)
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const fade = Math.min(1, t / 1.2) * Math.min(1, (duration - t) / 2.5)
    const l = Math.tanh((L[i] + wetL[i] * 0.5) * 1.4) * fade
    const r = Math.tanh((R[i] + wetR[i] * 0.5) * 1.4) * fade
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l)) * 32000), i * 4)
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r)) * 32000), i * 4 + 2)
  }
  return pcm
}

/** Writes the soundtrack as a 16-bit stereo WAV file. */
export function writeSoundtrack(file, options) {
  const pcm = buildSoundtrack(options)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(2, 22) // stereo
  header.writeUInt32LE(SR, 24)
  header.writeUInt32LE(SR * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  fs.writeFileSync(file, Buffer.concat([header, pcm]))
}
