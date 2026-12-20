/*
  The star's animation, quality settings and passes; star-webgpu.ts submits
  them. The shaders are src/shaders/star.slang.

    corona and eruption fronts   into a quarter-size target
    loops and ejections          instanced strips, added into their own target
    the disc                     photosphere, chromosphere, the two above composed in
    bloom                        a pyramid: extract, reduce, spread
    display                      exposure, film curve, the palette, the kindling

  It is loaded on its own (star-mount.ts imports it lazily) and keeps the
  manners of every sun here (sun-loop.ts): below the CSS size and under a pixel
  cap, 30 frames a second, nothing while off screen or in a hidden tab, one
  frame under `prefers-reduced-motion`.

  What makes it affordable beside the collection's own player:
  - only the regions and eruptions that can reach the picture are drawn (`see`);
    measured on stills, the picture is the same to the pixel;
  - a strand has a segment per 5 px of the disc's radius, not per 2.55;
  - three spicule sheets for seven, the corona at a quarter size and 12 samples
    for 20 — step 1 of `LADDER`; step 0 is the collection's own numbers.

  Timing a normal frame keeps the cost of measuring independent of the
  size of the sun. Each canvas has its own resolution and quality.
*/
import { offsets, uniformBytes } from './generated/star-layout.ts'
import type { SunOptions } from './sun.ts'
import { animateSun } from './sun-loop.ts'

/** What a step of the ladder sets. */
interface Quality {
  /** Loop strands per region. An eruption uses twice as many. */
  strands: number
  /** Pixels of the disc's radius to one segment of a strand. */
  segPx: number
  /** Spicule sheets either side of the limb. */
  spicHalf: number
  /** The corona's target: a divisor of the canvas's size; and its samples along the line of sight. */
  airDiv: number
  march: number
  /** Sample every point or every other point along a magnetic field line. */
  fibrilStep: number
  /** Linear resolution relative to the canvas's normal pixel budget. */
  scale: number
}

/* Spend less on the atmosphere and strands first. Retain the surface's
   fine noise and never shrink the picture below 72% of its target size. */
const LADDER: Quality[] = [
  { scale: 1,    strands: 96, segPx: 2.55, spicHalf: 3, airDiv: 2, march: 20, fibrilStep: 1 },
  { scale: 1,    strands: 96, segPx: 5,    spicHalf: 1, airDiv: 4, march: 12, fibrilStep: 1 },
  { scale: 1,    strands: 64, segPx: 7,    spicHalf: 1, airDiv: 5, march: 10, fibrilStep: 1 },
  { scale: 0.85, strands: 48, segPx: 9,    spicHalf: 0, airDiv: 6, march: 8,  fibrilStep: 2 },
  { scale: 0.72, strands: 32, segPx: 12,   spicHalf: 0, airDiv: 6, march: 6,  fibrilStep: 2 },
]

/* The star's own parameters: the collection's "Sun · G2", with what the
   player's set-up changed (the framing aside, which is each canvas's own):
   eruptions at 0.8 reaching 0.45, the surface's clock twelve times the
   star's, the palette 0.7 of the way to red. */
const PARAMS = {
  dz: 0, kelvin: 5772, darkening: 0.68, granules: 1, activity: 1, corona: 1, loops: 1, lift: 1, wind: 1,
  exposure: 1, grade: 0.94, tilt: 22, longitude: 10, bloom: 1, detail: 1, rain: 1, spicules: 1,
  ejections: 0.8, reach: 0.45, cmePhase: 0.8, flow: 12, red: 0.7,
}

/* ── what can be seen ─────────────────────────────────────────────────────
   Each active region has the same position, orientation and power for
   every vertex and pixel of a frame. Compute them here once for culling
   and for the shader. `hash3` is the collection's pcg3d. */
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
function regionAt(id: number, seconds: number, spin: number, f: Float32Array) {
  const rnd = hash3(id + 9.43)
  const lat = (0.12 + 0.46 * rnd[0]) * (id % 2 === 0 ? -1 : 1)
  const sl = Math.sin(lat), cl = Math.cos(lat), y2 = sl * sl
  const initial = id * 2.39996323 - 0.48
  const lon = initial + spin * (0.18 * y2 + 0.11 * y2 * y2)
  const x = Math.sin(lon), z = Math.cos(lon)
  const twist = id === 10 ? 1.32 : rnd[2] * 2.7 - 1.35
  const c = Math.cos(twist), s = Math.sin(twist)
  let span = 0.047 + 0.097 * rnd[1]
  let power = (0.41 + 0.59 * rnd[2]) * (0.78 + 0.22 * Math.sin(seconds * 0.41 + initial * 7))
  if (id === 10) { span = 0.17; power += 0.36 }
  if (id === 1) { span = 0.115; power += 0.12 }
  if (id === 3) { span = 0.112; power += 0.28 }
  if (id === 0 || id === 8) { span = 0.14; power += 0.37 }
  const clock = seconds / 18 + PARAMS.cmePhase - (id === 10 ? 0 : id === 1 ? 0.45 : id === 8 ? 0.67 : 0.87)
  const age = EVENTS.includes(id) ? frac(clock) * (id === 10 ? 1 : 2.22) : 1
  const flash = sstep(0.045, 0.15, age) * (1 - sstep(0.16, 0.34, age))
  const cooling = sstep(0.18, 0.34, age) * (1 - sstep(0.34, 0.66, age))
  power *= 1 + PARAMS.ejections * (id === 10 ? 1 : 0.4) * (0.39 * flash - 0.21 * cooling)

  const n = [x * cl, sl, z * cl]
  f.set([...n, span], offsets.normalSpan + 4 * id)
  f.set([z * c - sl * x * s, cl * s, -x * c - sl * z * s, power], offsets.eastPower + 4 * id)
  f.set([-z * s - sl * x * c, cl * c, x * s - sl * z * c, age], offsets.northAge + 4 * id)
  return { n, span, clock, age }
}
function eruptionAt(id: number, reg: ReturnType<typeof regionAt>) {
  const { age, clock } = reg
  const seed = hash3(410 + id + Math.floor(clock) * 13)
  const rise = Math.max(0, age - 0.045)
  const distance = PARAMS.reach * (rise - (1 - Math.exp(-rise * 6.8)) / 6.8) * (2.85 + 1.05 * seed[0]) * (reg.span / 0.17)
  const width = reg.span * 1.18 + distance * (0.38 + 0.14 * seed[1])
  const live = sstep(0.015, 0.17, age) * (1 - sstep(0.46, 0.73, age)) > 0
  const k = 1 + 0.65 * reg.span + distance
  return { live, reg, centre: reg.n.map((v) => v * k), width, distance }
}

export const PROGRAMS = {
  disc: ['discVertex', 'disc'], wind: ['screen', 'corona'], front: ['frontVertex', 'front'],
  plasma: ['strandVertex', 'prominence'], rope: ['ropeVertex', 'prominence'],
  extract: ['screen', 'highlights'], reduce: ['screen', 'reduceLight'], spread: ['screen', 'spread'],
  display: ['screen', 'display'],
} as const
export type Program = keyof typeof PROGRAMS
export type Instances = { front: number, plasma: number, rope: number }
export const strip = (p: Program): p is keyof Instances => p === 'front' || p === 'plasma' || p === 'rope'

export interface Size { w: number, h: number, aw: number, ah: number }
export interface Pass<T, B> { output: T | null, inputs: B, programs: Program[] }

/** Build the HDR targets and their input bindings only when the size changes.
    A null output is the canvas. The corona may reuse the first bloom target
    since the disc has already sampled it by the time bloom starts. */
export function buildPasses<T, B>(
  { w, h, aw, ah }: Size,
  target: (w: number, h: number) => T,
  bind: (image: T, glow: T, atmosphere: boolean) => B,
): Pass<T, B>[] {
  const scene = target(w, h), strands = target(w, h)
  const levels: T[] = []
  let lw = w, lh = h
  do {
    lw = Math.max(1, lw >> 1); lh = Math.max(1, lh >> 1)
    levels.push(target(lw, lh))
  } while (Math.min(lw, lh) >= 16 && levels.length < 7)
  const air = aw === (w >> 1) && ah === (h >> 1) ? levels[0] : target(aw, ah)
  const passes: Pass<T, B>[] = []
  function pass(output: T | null, image: T, glow: T, ...programs: Program[]) {
    passes.push({ output, inputs: bind(image, glow, programs[0] === 'wind'), programs })
  }
  pass(air, scene, scene, 'wind', 'front')
  pass(strands, scene, scene, 'plasma', 'rope')
  pass(scene, air, strands, 'disc')
  pass(levels[0], scene, scene, 'extract')
  for (let i = 1; i < levels.length; i++) pass(levels[i], levels[i - 1], levels[i - 1], 'reduce')
  for (let i = levels.length - 1; i > 0; i--) pass(levels[i - 1], levels[i], levels[i], 'spread')
  pass(null, scene, levels[0], 'display')
  return passes
}

export interface StarOptions extends SunOptions {
  onError: (error: unknown) => void
  /** The GPU has just had to leave full resolution: it has nothing to spare for
      the bigger suns further down. */
  onModest?: () => void
  /** Still over the budget, seconds after the last thing there was to give up. */
  onTooSlow?: () => void
}

interface Frame {
  atmosphere: ArrayBuffer
  surface: ArrayBuffer
  instances: Instances
}

export interface Renderer {
  canTime: boolean
  ready?: () => boolean
  resize: (size: Size) => void
  render: (frame: Frame, timed?: (ms: number) => void) => void
  /** The first frames left the GPU well under its budget: it can afford more. */
  onSpare?: () => void
  /** Quality has just fallen to the reduced resolutions: drop what else costs. */
  onStrained?: () => void
  destroy: () => void
}

/* The Slang block is std140 on both targets. Use the compiler's offsets in
   32-bit words. The corona and the full-size passes need different sizes. */
function uniforms() {
  const data = new ArrayBuffer(uniformBytes)
  const f = new Float32Array(data), u = new Uint32Array(data)
  for (const key of Object.keys(PARAMS) as (keyof typeof PARAMS)[]) f[offsets[key]] = PARAMS[key]
  return { data, f, u }
}

export function mountStar(canvas: HTMLCanvasElement, renderer: Renderer, opts: StarOptions) {
  const atmosphere = uniforms(), surface = uniforms()
  const budget = 10
  /* A browser that cannot time the GPU learns only from late frames, fifteen
     at a time. */
  let level = opts.startLight && renderer.canTime ? 3 : 1
  let quality = LADDER[level]
  let size: Size | undefined
  let frames = 0, firstFrame = 0, drawn = 0, misses = 0, lastDown = -Infinity, dead = false
  let samples: number[] = []
  canvas.dataset.level = String(level)

  function setLevel(n: number) {
    if (level === n) return
    if (n > level) {
      lastDown = performance.now()
      if (LADDER[n].scale < 1) { renderer.onStrained?.(); opts.onModest?.() }
    }
    level = n
    quality = LADDER[n]
    canvas.dataset.level = String(n)
    samples = []
    drawn = 0
    misses = 0
  }
  /* At the bottom of the ladder, about once a second: a few of them may be the
     page's own start. */
  function miss() { if (++misses === 5) opts.onTooSlow?.() }

  // Three GPU samples after warm-up, then one per second. Leave headroom for
  // compositing and require sustained spare capacity before stepping up.
  function record(ms: number) {
    if (dead || document.hidden || !Number.isFinite(ms) || ms <= 0) return
    samples.push(ms)
    if (samples.length < 3) return
    if (samples.length > 3) samples.shift()
    const median = [...samples].sort((a, b) => a - b)[1]
    canvas.dataset.probe = median.toFixed(1)
    // Only in the first three seconds, while the sun is still coming up: a
    // change of brightness later would be seen.
    if (median <= budget / 2 && quality.scale === 1 && frames <= 90) renderer.onSpare?.()
    if (median > budget && level === LADDER.length - 1) miss()
    else if (median <= budget && renderer.canTime) misses = 0
    if (median > budget) {
      setLevel(Math.min(LADDER.length - 1, level + (median > 3 * budget ? 2 : 1)))
    } else if (median < budget * 0.3 && level > 0 && performance.now() - lastDown > 15_000) {
      setLevel(level >= 3 && median < budget * 0.15 ? level - 2 : level - 1)
    }
  }

  function resize(w: number, h: number) {
    const airSize = (n: number) => Math.max(1, quality.airDiv === 2 ? n >> 1 : Math.round(n / quality.airDiv))
    const aw = airSize(w), ah = airSize(h)
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    if (!size || size.w !== w || size.h !== h || size.aw !== aw || size.ah !== ah) {
      size = { w, h, aw, ah }
      samples = []
      drawn = 0
      renderer.resize(size)
    }
    return size
  }

  function upload({ f, u }: ReturnType<typeof uniforms>, w: number, h: number, seconds: number, spin: number, ignite: number) {
    const R = opts.radius * h
    f[offsets.size] = w; f[offsets.size + 1] = h
    f[offsets.seconds] = seconds; f[offsets.spin] = spin
    f[offsets.zoom] = (2 * R) / Math.min(w, h)
    f[offsets.offsetX] = (opts.center[0] - 0.5) * w / R
    f[offsets.offsetY] = (0.5 - opts.center[1]) * h / R
    f[offsets.ignite] = ignite; f[offsets.halo] = opts.halo ?? 0
    const segments = Math.min(160, Math.max(24, Math.ceil(R / quality.segPx)))
    u[offsets.segments] = segments; u[offsets.regionCount] = REGIONS; u[offsets.eventCount] = EVENTS.length
    u[offsets.spicHalf] = quality.spicHalf; u[offsets.fibrilStep] = quality.fibrilStep; u[offsets.marchSteps] = quality.march
    f[offsets.strandWeight] = LADDER[0].strands / quality.strands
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
    const active = []
    for (let id = 0; id < REGIONS; id++) {
      const g = regionAt(id, seconds, spin, surface.f)
      active.push(g)
      if (inView(g.n.map((v) => v * (1 + g.span)), g.span * 3.2)) regions.push(id)
    }
    for (let s = 0; s < EVENTS.length; s++) {
      const id = EVENTS[s]
      const e = eruptionAt(id, active[id])
      if (!e.live) continue
      const mid = e.centre.map((v, i) => (v + e.reg.n[i]) / 2)
      if (inView(mid, Math.hypot(...e.centre.map((v, i) => v - e.reg.n[i])) / 2 + 2.6 * e.width + 0.3 * e.distance)) events.push(s)
    }
    return { regions, events }
  }

  function render(w: number, h: number, seconds: number, spin: number, ignite: number, still: boolean) {
    const { aw, ah } = resize(w, h)
    const segments = upload(surface, w, h, seconds, spin, ignite)
    const seen = see(seconds, spin, w, h)
    atmosphere.u.set(surface.u)
    upload(atmosphere, aw, ah, seconds, spin, ignite)
    let lo = 0, hi = 0, em = 0
    seen.regions.forEach((id, i) => { if (i < 8) lo = (lo | (id << (4 * i))) >>> 0; else hi = (hi | (id << (4 * (i - 8)))) >>> 0 })
    seen.events.forEach((s, i) => { em |= s << (2 * i) })
    const { u } = surface
    u[offsets.liveRegions] = Math.max(1, seen.regions.length); u[offsets.mapLo] = lo; u[offsets.mapHi] = hi
    u[offsets.liveEvents] = Math.max(1, seen.events.length); u[offsets.eventMap] = em
    drawn++
    frames++
    firstFrame ||= performance.now()
    // A still costs one frame. Without a GPU timer the evidence is fifteen frames
    // delivered in their half a second, a fifth over at most.
    const onTime = !renderer.canTime && frames === 16 && drawn === 16 && performance.now() - firstFrame < 600
    if (still || onTime) renderer.onSpare?.()
    const warmingUp = drawn >= 3 && drawn <= 12 && samples.length < 3
    const measure = renderer.canTime && !still && (warmingUp || drawn % 30 === 0)
    const current = samples
    renderer.render({
      atmosphere: atmosphere.data,
      surface: surface.data,
      instances: {
        front: EVENTS.length,
        plasma: seen.regions.length * quality.strands * segments,
        rope: seen.events.length * (2 * quality.strands) * segments,
      },
    }, measure ? ms => { if (samples === current) record(ms) } : undefined)
  }

  const seed = opts.center[1] < 0 ? 40 : 0
  const born = performance.now()
  const pace = opts.pace ?? 1
  let spin = opts.turn ?? 0, shown = false
  let lastAnimatedTime: number | undefined
  return animateSun(canvas, opts, {
    scale: () => quality.scale,
    onSlow() {
      if (drawn < 15) return
      // Late frames hold quality down even at the bottom of the ladder: a fast
      // GPU median alone must not step back up while delivery is still slow.
      if (level < LADDER.length - 1) setLevel(level + 1)
      else { lastDown = performance.now(); miss() }
    },
    // With GPU timings it is they that say so (`record`): frames can come on
    // time from a GPU that is over its budget.
    onSteady() { if (!renderer.canTime) misses = 0 },
    frame(w, h, still) {
      const real = (performance.now() - born) / 1000
      const t = still ? undefined : real * pace + seed
      try {
        if (renderer.ready && !renderer.ready()) return false
        // Only consecutive animated frames advance rotation. The still
        // image's fixed shader time is unrelated to the animation clock.
        if (t !== undefined && lastAnimatedTime !== undefined) {
          spin += (opts.spin ?? 0.012) * Math.min(t - lastAnimatedTime, 0.1)
        }
        render(w, h, t ?? 25, spin, opts.ignite ? opts.ignite() : 1, still)
        lastAnimatedTime = t
      } catch (error) { opts.onError(error); return false }
      if (!shown) { shown = true; opts.onReady?.() }
      opts.onFrame?.(still ? 25 : real + seed, canvas)
      return true
    },
    destroy() {
      dead = true
      renderer.destroy()
    },
  })
}
