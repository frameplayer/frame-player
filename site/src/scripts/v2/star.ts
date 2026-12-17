/*
  The star of the version 2 page, in WebGL 2: the one the player's set-up
  shows, drawn live. Its shaders are the Skathi shader collection's
  `star.slang` (MIT, Copyright (c) 2026 Argon Inc.), translated by
  tools/star-shaders.ts into star-glsl.ts; this file is the passes around them:

    corona and eruption fronts   into a quarter-size target
    loops and ejections          instanced strips, added into their own target
    the disc                     photosphere, chromosphere, the two above composed in
    bloom                        a pyramid: extract, reduce, spread
    display                      exposure, film curve, the palette, the kindling

  It is loaded on its own (star-mount.ts imports it lazily) and keeps the
  manners of the sun it replaced (sun.ts): below the CSS size and under a pixel
  cap, 30 frames a second, nothing while off screen or in a hidden tab, one
  frame under `prefers-reduced-motion`.

  What makes it affordable beside the collection's own player:
  - only the regions and eruptions that can reach the picture are drawn (`see`);
    measured on stills, the picture is the same to the pixel;
  - a strand has a segment per 5 px of the disc's radius, not per 2.55;
  - three spicule sheets for seven, the corona at a quarter size and 12 samples
    for 20 — step 1 of `LADDER`; step 0 is the collection's own numbers.

  And it measures itself and walks `LADDER`: see "the ladder" below. Past the
  last step it hands the canvas back (`onGiveUp`), and star-mount.ts draws the
  earlier sun in it.
*/
import { GLSL } from './star-glsl.ts'
import type { SunOptions, Sun } from './sun.ts'

/** What a step of the ladder sets. */
interface Quality {
  /** Loop strands per active region, ejection strands per eruption. */
  strands: number
  ropes: number
  /** Pixels of the disc's radius to one segment of a strand. */
  segPx: number
  /** Spicule sheets either side of the limb. */
  spicHalf: number
  /** The corona's target: a divisor of the canvas's size; and its samples along the line of sight. */
  airDiv: number
  march: number
  /** Surface layers left out, a bit each: 4 is the finest noise. */
  skip: number
  /** Eruptions: the ejected strands and their fronts. */
  ejections: boolean
}
/* Dearest first. The first is the collection's own settings; the second is
   where a star starts; the last keeps the loops and drops the eruptions. */
const LADDER: Quality[] = [
  { strands: 96, ropes: 192, segPx: 2.55, spicHalf: 3, airDiv: 2, march: 20, skip: 0, ejections: true },
  { strands: 96, ropes: 192, segPx: 5, spicHalf: 1, airDiv: 4, march: 12, skip: 0, ejections: true },
  { strands: 64, ropes: 128, segPx: 5, spicHalf: 1, airDiv: 4, march: 12, skip: 4, ejections: true },
  { strands: 64, ropes: 128, segPx: 5, spicHalf: 1, airDiv: 4, march: 12, skip: 4, ejections: false },
]
/** Above this, in milliseconds a frame as a probe on the page reads them, a star steps down. Measured
    on the page, a probe reads a little under twice what the same frames cost drawn without pause
    on an idle stand (the GPU's clock drops between frames, and the page draws other things), so
    this is about 4 ms of GPU. */
const BUDGET = 7.5
const FPS = 30
/* The step the page's stars are on, shared: the next one mounted starts there. */
let pageLevel = 1
/** How many budgets a reading on the last step has to be for the star to give up. */
const HOPELESS = 2
/** Whether a star on this page has been read within the budget. */
let held = false

/* The star's own parameters: the collection's "Sun · G2", with what the
   player's set-up changed (the framing aside, which is each canvas's own):
   eruptions at 0.8 reaching 0.45, the surface's clock twelve times the
   star's, the palette 0.7 of the way to red. */
const PARAMS: Record<string, number> = {
  dz: 0, kelvin: 5772, darkening: 0.68, granules: 1, activity: 1, corona: 1, loops: 1, lift: 1, wind: 1,
  exposure: 1, grade: 0.94, tilt: 22, longitude: 10, bloom: 1, detail: 1, stars: 0, rain: 1, spicules: 1,
  ejections: 0.8, reach: 0.45, cmePhase: 0.8, flow: 12, red: 0.7,
}

/* ── what can be seen ─────────────────────────────────────────────────────
   The shader's own arithmetic for where an active region and an eruption are
   (`activeRegion`, `launch` in star.slang), enough of it to tell whether
   their strands can reach the picture. `hash3` is the collection's pcg3d. */
function hash3(p: number): [number, number, number] {
  const m = Math.imul, f = Math.floor(p) | 0
  const sx = (m(f, 1664525) + 1013904223) >>> 0, sy = 1013904223, sz = 1013904223
  const x = (sx + m(sy, sz)) >>> 0
  let y = (sy + m(sz, x)) >>> 0, z = (sz + m(x, y)) >>> 0
  y = (y ^ (y >>> 16)) >>> 0; z = (z ^ (z >>> 16)) >>> 0
  const x2 = ((x ^ (x >>> 16)) + m(y, z)) >>> 0, y2 = (y + m(z, x2)) >>> 0, z2 = (z + m(x2, y2)) >>> 0
  return [(x2 >>> 8) / 16777216, (y2 >>> 8) / 16777216, (z2 >>> 8) / 16777216]
}
const frac = (x: number) => x - Math.floor(x)
const sstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const REGIONS = 12
const EVENTS = [10, 1, 8, 0]
function regionAt(id: number, spin: number) {
  const rnd = hash3(id + 9.43)
  const lat = (0.12 + 0.46 * rnd[0]) * (id % 2 === 0 ? -1 : 1)
  const y2 = Math.sin(lat) ** 2
  const lon = id * 2.39996323 - 0.48 + spin * (0.18 * y2 + 0.11 * y2 * y2)
  let span = 0.047 + 0.097 * rnd[1]
  if (id === 10) span = 0.17
  if (id === 1) span = 0.115
  if (id === 3) span = 0.112
  if (id === 0 || id === 8) span = 0.14
  return { n: [Math.sin(lon) * Math.cos(lat), Math.sin(lat), Math.cos(lon) * Math.cos(lat)], span }
}
function eruptionAt(slot: number, seconds: number, spin: number) {
  const id = EVENTS[slot]
  const clock = seconds / 18 + PARAMS.cmePhase - (id === 10 ? 0 : id === 1 ? 0.45 : id === 8 ? 0.67 : 0.87)
  const age = frac(clock) * (id === 10 ? 1 : 2.22)
  const seed = hash3(410 + id + Math.floor(clock) * 13)
  const reg = regionAt(id, spin)
  const rise = Math.max(0, age - 0.045)
  const distance = PARAMS.reach * (rise - (1 - Math.exp(-rise * 6.8)) / 6.8) * (2.85 + 1.05 * seed[0]) * (reg.span / 0.17)
  const width = reg.span * 1.18 + distance * (0.38 + 0.14 * seed[1])
  const live = sstep(0.015, 0.17, age) * (1 - sstep(0.46, 0.73, age)) > 0
  const k = 1 + 0.65 * reg.span + distance
  return { live, reg, centre: reg.n.map((v) => v * k), width, distance }
}

const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/* Program → its vertex and fragment shaders in star-glsl.ts. */
const PAIRS: Record<string, [string, string]> = {
  disc: ['discVertex', 'disc'], wind: ['screen', 'corona'], front: ['frontVertex', 'front'],
  plasma: ['strandVertex', 'prominence'], rope: ['ropeVertex', 'prominence'],
  extract: ['screen', 'highlights'], reduce: ['screen', 'reduceLight'], spread: ['screen', 'spread'],
  display: ['screenUp', 'display'],
}
const FLOATS = ['dz', 'kelvin', 'darkening', 'granules', 'activity', 'corona', 'loops', 'lift', 'wind', 'exposure',
  'grade', 'tilt', 'longitude', 'bloom', 'stars', 'rain', 'spicules', 'ejections', 'reach', 'cmePhase', 'flow', 'red']

type Target = { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number }

export interface StarOptions extends SunOptions {
  /** The last step did not fit, or the shaders did not build: the canvas is the caller's again. */
  onGiveUp: () => void
}

/** Draws the star in `canvas` with the WebGL 2 context the caller made for it (one that can render
    to float targets). `destroy` frees what it made and leaves the context usable. */
export function mountStar(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, opts: StarOptions): Sun {
  const parallel = gl.getExtension('KHR_parallel_shader_compile')

  /* ── programs ──────────────────────────────────────────────────────────
     Compiled without waiting where the browser can say when they are done:
     the first build takes a D3D driver about two seconds, and the page should
     not stand still for them. Every shader reads one uniform block; where a
     field lies in it is asked of the driver, once. */
  let prog: Record<string, WebGLProgram> = {}
  let shaders: WebGLShader[] = []
  let ubo: WebGLBuffer | null = null
  let ready = false, failed = false
  const offsets: Record<string, number> = {}
  let data = new ArrayBuffer(0), f32 = new Float32Array(0), u32 = new Uint32Array(0)
  function compile() {
    const made: Record<string, WebGLShader> = {}
    const sh = (type: number, name: string) => {
      if (made[name]) return made[name]
      const s = gl.createShader(type)!
      gl.shaderSource(s, GLSL[name])
      gl.compileShader(s)
      shaders.push(s)
      return (made[name] = s)
    }
    for (const [k, [v, f]] of Object.entries(PAIRS)) {
      const p = gl.createProgram()!
      gl.attachShader(p, sh(gl.VERTEX_SHADER, v))
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f))
      gl.linkProgram(p)
      prog[k] = p
    }
    ubo = gl.createBuffer()
    ready = false
  }
  /** True once every program has linked and the uniform block is laid out; false while the
      driver is still compiling. A shader that does not build gives the canvas up. */
  function finish(): boolean {
    if (ready) return true
    if (failed || gl.isContextLost()) return false
    if (parallel) for (const p of Object.values(prog)) if (!gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR)) return false
    let size = 0
    for (const [k, p] of Object.entries(prog)) {
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        console.warn('star shader:', k, gl.getProgramInfoLog(p))
        failed = true
        opts.onGiveUp()
        return false
      }
      gl.useProgram(p)
      const blocks = gl.getProgramParameter(p, gl.ACTIVE_UNIFORM_BLOCKS)
      for (let i = 0; i < blocks; i++) {
        gl.uniformBlockBinding(p, i, 0)
        size = Math.max(size, gl.getActiveUniformBlockParameter(p, i, gl.UNIFORM_BLOCK_DATA_SIZE))
      }
      const idx = [...Array(gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)).keys()]
      const offs = gl.getActiveUniforms(p, idx, gl.UNIFORM_OFFSET) as number[]
      for (const i of idx) {
        const name = gl.getActiveUniform(p, i)!.name
        if (offs[i] < 0) {
          /* Not in the block: the two samplers and the translator's instance base. */
          const loc = gl.getUniformLocation(p, name)
          if (name.includes('binding_1')) gl.uniform1i(loc, 0)
          else if (name.includes('binding_2')) gl.uniform1i(loc, 1)
          else if (name.includes('first_instance')) gl.uniform1ui(loc, 0)
        } else offsets[name.split('.').pop()!.replace(/_\d+_$/, '')] = offs[i]
      }
    }
    data = new ArrayBuffer(size); f32 = new Float32Array(data); u32 = new Uint32Array(data)
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo)
    gl.bufferData(gl.UNIFORM_BUFFER, size, gl.DYNAMIC_DRAW)
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo)
    ready = true
    return true
  }
  const setF = (k: string, v: number) => { if (k in offsets) f32[offsets[k] >> 2] = v }
  const setU = (k: string, v: number) => { if (k in offsets) u32[offsets[k] >> 2] = v }
  const set2 = (k: string, a: number, b: number) => { if (k in offsets) { f32[offsets[k] >> 2] = a; f32[(offsets[k] >> 2) + 1] = b } }
  const flush = () => gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data)

  /* ── targets ───────────────────────────────────────────────────────────
     Half-float, as the collection's player has them: the light is added up
     before the film curve, well past 1. */
  let owned: Target[] = []
  function target(w: number, h: number): Target {
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const fb = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    const t = { tex, fb, w, h }
    owned.push(t)
    return t
  }
  const freeTargets = () => {
    for (const t of owned) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb) }
    owned = []
  }
  let quality = LADDER[pageLevel]
  let scene: Target, air: Target, strands: Target, levels: Target[] = []
  let key = ''
  function build() {
    freeTargets()
    const w = canvas.width, h = canvas.height
    scene = target(w, h)
    strands = target(w, h)
    levels = []
    let lw = w, lh = h
    do {
      lw = Math.max(1, lw >> 1); lh = Math.max(1, lh >> 1)
      levels.push(target(lw, lh))
    } while (Math.min(lw, lh) >= 16 && levels.length < 7)
    /* The collection draws the corona into the first bloom level, which the
       bloom then overwrites; at a quarter size it has a target of its own. */
    air = quality.airDiv === 2 ? levels[0] : target(Math.max(1, Math.round(w / quality.airDiv)), Math.max(1, Math.round(h / quality.airDiv)))
  }

  /* The canvas's size: the rule of sun.ts. */
  const scale = opts.scale ?? 0.8
  function resize() {
    const maxPixels = opts.maxPixels ?? 1_000_000
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let w = canvas.clientWidth * dpr * scale
    let h = canvas.clientHeight * dpr * scale
    const k = Math.min(1, Math.sqrt(maxPixels / Math.max(1, w * h)))
    w = Math.max(1, Math.round(w * k))
    h = Math.max(1, Math.round(h * k))
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const now = `${w}x${h}|${quality.airDiv}`
    if (now !== key) { key = now; build() }
  }

  /* ── a frame ───────────────────────────────────────────────────────────
     The shaders place everything in the pixels of the target they draw to,
     so the block is written against each target's size in turn. The page's
     framing (centre as fractions of the canvas, radius in its heights) becomes
     the star's (zoom and an offset in radii). */
  function upload(w: number, h: number, seconds: number, spin: number, ignite: number) {
    const R = opts.radius * h
    set2('size', w, h)
    for (const k of FLOATS) setF(k, PARAMS[k])
    setF('seconds', seconds); setF('spin', spin)
    setF('zoom', (2 * R) / Math.min(w, h))
    setF('offsetX', (opts.center[0] - 0.5) * w / R); setF('offsetY', (0.5 - opts.center[1]) * h / R)
    setF('ignite', ignite); setF('halo', opts.halo ?? 0); setF('detail', PARAMS.detail)
    if (!quality.ejections) setF('ejections', 0)
    const segments = Math.min(160, Math.max(24, Math.ceil(R / quality.segPx)))
    setU('segments', segments); setU('regionCount', REGIONS); setU('eventCount', EVENTS.length)
    setU('spicHalf', quality.spicHalf); setU('skip', quality.skip); setU('marchSteps', quality.march)
    return segments
  }
  /** The regions and eruptions whose strands can reach the picture: not wholly behind the disc,
      and inside the canvas. Each is taken as a ball round what it can throw up, generously. */
  function see(seconds: number, spin: number, w: number, h: number) {
    const R = opts.radius * h, cx = opts.center[0] * w, cy = (1 - opts.center[1]) * h
    const a = -((PARAMS.longitude * Math.PI) / 180 + spin), ca = Math.cos(a), sa = Math.sin(a)
    const tilt = (PARAMS.tilt * Math.PI) / 180, ct = Math.cos(tilt), st = Math.sin(tilt)
    const inView = (p: number[], rad: number) => {
      const x = ca * p[0] - sa * p[2], z = sa * p[0] + ca * p[2], y = p[1]
      if (z + rad < 0 && Math.hypot(x, y) + rad < 1) return false
      const sx = cx + (ct * x - st * y) * R, sy = cy + (st * x + ct * y) * R, m = rad * R + 4
      return sx + m > 0 && sx - m < w && sy + m > 0 && sy - m < h
    }
    const regions: number[] = [], events: number[] = []
    for (let id = 0; id < REGIONS; id++) {
      const g = regionAt(id, spin)
      if (inView(g.n.map((v) => v * (1 + g.span)), g.span * 3.2)) regions.push(id)
    }
    if (quality.ejections) for (let s = 0; s < EVENTS.length; s++) {
      const e = eruptionAt(s, seconds, spin)
      if (!e.live) continue
      const mid = e.centre.map((v, i) => (v + e.reg.n[i]) / 2)
      if (inView(mid, Math.hypot(...e.centre.map((v, i) => v - e.reg.n[i])) / 2 + 2.6 * e.width + 0.3 * e.distance)) events.push(s)
    }
    return { regions, events }
  }
  const to = (t: Target | null, clear = false) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null)
    gl.viewport(0, 0, t ? t.w : canvas.width, t ? t.h : canvas.height)
    if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) }
  }
  const bind = (image: Target, glow: Target = image) => {
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, image.tex)
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, glow.tex)
  }
  /* No vertex buffers anywhere: a shader makes its triangle or its strip
     from the vertex's and the instance's number. */
  const full = (p: string) => { gl.useProgram(prog[p]); gl.drawArrays(gl.TRIANGLES, 0, 3) }
  const strips = (p: string, n: number) => { if (n > 0) { gl.useProgram(prog[p]); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n) } }
  const adding = (on: boolean) => { if (on) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE) } else gl.disable(gl.BLEND) }

  function render(seconds: number, spin: number, ignite: number) {
    resize()
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo)
    adding(false)
    /* Corona, and the eruptions' fronts over it. */
    upload(air.w, air.h, seconds, spin, ignite)
    flush()
    to(air, true); bind(scene); full('wind')
    if (quality.ejections) { adding(true); strips('front', EVENTS.length); adding(false) }
    /* Loops and ejections: only those in view, each strand keeping the number
       it has in the whole set, so nothing changes shape as a region comes in. */
    const segments = upload(strands.w, strands.h, seconds, spin, ignite)
    const seen = see(seconds, spin, strands.w, strands.h)
    let lo = 0, hi = 0, em = 0
    seen.regions.forEach((id, i) => { if (i < 8) lo = (lo | (id << (4 * i))) >>> 0; else hi = (hi | (id << (4 * (i - 8)))) >>> 0 })
    seen.events.forEach((s, i) => { em |= s << (2 * i) })
    setU('liveRegions', Math.max(1, seen.regions.length)); setU('mapLo', lo); setU('mapHi', hi)
    setU('liveEvents', Math.max(1, seen.events.length)); setU('eventMap', em)
    flush()
    to(strands, true); bind(scene); adding(true)
    strips('plasma', seen.regions.length * quality.strands * segments)
    strips('rope', seen.events.length * quality.ropes * segments)
    adding(false)
    /* The disc, with the two layers above composed in. */
    upload(scene.w, scene.h, seconds, spin, ignite)
    flush()
    to(scene); bind(air, strands); full('disc')
    /* Bloom. */
    to(levels[0]); bind(scene); full('extract')
    for (let i = 1; i < levels.length; i++) { to(levels[i]); bind(levels[i - 1]); full('reduce') }
    adding(true)
    for (let i = levels.length - 1; i > 0; i--) { to(levels[i - 1]); bind(levels[i]); full('spread') }
    adding(false)
    to(null); bind(scene, levels[0]); full('display')
  }

  /* ── the loop, as sun.ts runs it ───────────────────────────────────────── */
  /* A seed offset, so the suns on the page are not the same picture. */
  const seed = opts.center[1] < 0 ? 40 : 0
  const born = performance.now()
  const pace = opts.pace ?? 1
  let spin = opts.turn ?? 0, lastT = 0, shown = false
  /** One frame now; false while the shaders are not built yet. */
  function frame(): boolean {
    if (!finish()) return false
    const real = (performance.now() - born) / 1000
    const t = reduce() ? 25 : real * pace + seed
    spin += (opts.spin ?? 0.012) * (lastT ? Math.min(t - lastT, 0.1) : 0)
    lastT = t
    render(t, spin, opts.ignite ? opts.ignite() : 1)
    if (!shown) { shown = true; opts.onReady?.() }
    opts.onFrame?.(reduce() ? 25 : real + seed)
    return true
  }

  /* ── the ladder ────────────────────────────────────────────────────────
     A probe is four frames drawn back to back and waited for by reading one
     pixel. What it reads is this machine now — the rest of the page and other
     programs' use of the GPU included — and on one machine it scatters by a
     millisecond or two, more than neighbouring steps differ by. So a step
     decides on the median of its last five readings, never on one:
     - three readings in, a median over the budget steps down;
     - a median under 45 % of the budget steps up (the step above costs at
       most twice this one); after a step down, only after a wait that doubles
       with each step down — a machine that was busy for a while comes back,
       one that is too slow stops trying after three;
     - giving the canvas up cannot be undone, and waits for all five.
     Probes come at the 6th frame of a step and every second after it for the
     first five, then every three seconds, then, the step having held for ten
     readings, every half minute. */
  let level = pageLevel, drawn = 0, downs = 0, sinceDown = 0, gaveUp = false
  let reads: number[] = [], taken = 0
  function setLevel(n: number) {
    level = pageLevel = n
    quality = LADDER[n]
    drawn = taken = 0
    reads = []
    canvas.dataset.level = String(n)
  }
  setLevel(level)
  const px = new Uint8Array(4)
  function probe() {
    const a = performance.now()
    for (let k = 0; k < 4; k++) render(lastT, spin, opts.ignite ? opts.ignite() : 1)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    reads.push((performance.now() - a) / 4)
    if (reads.length > 5) reads.shift()
    taken++
    const ms = [...reads].sort((x, y) => x - y)[reads.length >> 1]
    canvas.dataset.probe = ms.toFixed(1)
    if (reads.length < 3) return
    if (ms <= BUDGET) held = true
    if (ms > BUDGET) {
      if (level < LADDER.length - 1) { downs++; sinceDown = 0; setLevel(level + 1) }
      /* The earlier sun is for good, so it is for a machine far past the
         budget that has never drawn a star within it. Any other may only be
         busy with something else, and stays on the last step. */
      else if (reads.length === 5 && !held && ms > BUDGET * HOPELESS) { gaveUp = true; opts.onGiveUp() }
    } else if (ms < BUDGET * 0.45 && level > 0 && (downs === 0 || (downs <= 3 && sinceDown > 300 * 2 ** downs))) {
      setLevel(level - 1)
    }
  }
  const due = () => (taken < 5 ? drawn % 30 === 6 : taken < 10 ? drawn % 90 === 0 : drawn % 900 === 0)

  let visible = false, raf = 0, last = 0
  function loop(now: number) {
    raf = 0
    if (!visible || document.hidden || gaveUp) return
    if (now - last >= 1000 / FPS - 2) {
      last = now
      /* Another star on the page settled on a lower step: start from there. */
      if (level < pageLevel && downs === 0) setLevel(pageLevel)
      if (frame()) {
        sinceDown++
        drawn++
        if (due()) probe()
      }
    }
    /* Under reduced motion one frame, but not before the shaders are built. */
    if (!reduce() || !shown) raf = requestAnimationFrame(loop)
  }
  const start = () => { if (!raf && !gaveUp) raf = requestAnimationFrame(loop) }
  const io = new IntersectionObserver((entries) => {
    visible = entries.some((e) => e.isIntersecting)
    if (visible) start()
  }, { rootMargin: '100px' })
  io.observe(canvas)
  const ro = new ResizeObserver(() => { if (visible && shown && !gaveUp) frame() })
  ro.observe(canvas)
  const onVis = () => { if (!document.hidden && visible) start() }
  document.addEventListener('visibilitychange', onVis)

  /* A lost context takes every program and target with it; when the browser
     gives it back, all of it is made again. */
  const onLost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(raf); raf = 0; ready = false }
  const onRestored = () => { prog = {}; shaders = []; owned = []; key = ''; compile(); if (visible) start() }
  canvas.addEventListener('webglcontextlost', onLost)
  canvas.addEventListener('webglcontextrestored', onRestored)

  compile()

  return {
    draw() { if (!gaveUp) frame() },
    destroy() {
      gaveUp = true
      cancelAnimationFrame(raf)
      io.disconnect()
      ro.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      if (gl.isContextLost()) return
      /* The context goes on: whoever draws in it next finds it as a new one. */
      freeTargets()
      for (const p of Object.values(prog)) gl.deleteProgram(p)
      for (const s of shaders) gl.deleteShader(s)
      gl.deleteBuffer(ubo)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.disable(gl.BLEND)
      gl.activeTexture(gl.TEXTURE0)
      delete canvas.dataset.level
      delete canvas.dataset.probe
    },
  }
}
