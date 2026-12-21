/*
  The sun where the live star does not run: a frame of the same star, and in
  the hero and the set-up demo a film of it. A phone, whose browser the star's shaders keep busy for
  seconds on a first visit; a browser without WebGPU; a GPU too slow for the
  star (stage.ts decides).

  The page never waits for the film. The picture is drawn first, through the
  whole opening, and the film fades in over it whenever it is ready: its first
  frame is that picture. On a slow network, with data saving on, or where a
  muted film may not start by itself (an iPhone in Low Power Mode), the picture
  stays, and nothing looks missing.

  Both are drawn into the sun's own canvas, at the manners of the other suns
  (sun-loop.ts), so the lens and the seek preview take them as they take the star.

  The film repeats every `period` seconds, and its file runs on past that: its
  last frames show the same moments as its first. Starting the file again would
  show: the first frame of a file is crisper than its last. So a second copy
  starts from the beginning as the first comes to the period's end, fades in over
  it on the same movement, and the two change roles. How the film and the
  pictures were made is in the README ("The sun as a film").
*/
import phoneAV1 from '../../assets/sun/film-av1.mp4?url'
import phoneH264 from '../../assets/sun/film-h264.mp4?url'
import wideAV1 from '../../assets/sun/film-wide-av1.mp4?url'
import wideH264 from '../../assets/sun/film-wide-h264.mp4?url'
import setupAV1 from '../../assets/sun/setup-film-av1.mp4?url'
import setupH264 from '../../assets/sun/setup-film-h264.mp4?url'
import setupWide from '../../assets/sun/setup-film-wide.mp4?url'
import type { Sun, SunOptions } from './sun.ts'
import { animateSun } from './sun-loop.ts'
import { hasGPU } from './software.ts'

export interface Film { h264: string; width: number; height: number; period: number; av1?: { url: string; codec: string; bitrate: number } }
/** The hero's, for a phone's screen and for the others: as many pixels as the live star draws there. */
export const PHONE_FILM: Film = { h264: phoneH264, width: 768, height: 432, period: 4, av1: { url: phoneAV1, codec: 'av01.0.04M.10', bitrate: 280_000 } }
export const WIDE_FILM: Film = { h264: wideH264, width: 1280, height: 720, period: 6, av1: { url: wideAV1, codec: 'av01.0.05M.10', bitrate: 620_000 } }
/** The set-up demo's, for an upright window and for a wide one. The wide one is
    H.264 for everybody: at a size that keeps the fine net of the surface, AV1
    came out larger. */
export const SETUP_FILM: Film = { h264: setupH264, width: 540, height: 976, period: 6, av1: { url: setupAV1, codec: 'av01.0.04M.10', bitrate: 490_000 } }
export const SETUP_WIDE_FILM: Film = { h264: setupWide, width: 1280, height: 720, period: 6 }

/** Seconds: the film over the picture, and one copy over the other. The file's tail is 0.6 s. */
const ARRIVE = 0.8, SWAP = 0.45
const GIVE_UP = 10_000

interface Connection { saveData?: boolean; effectiveType?: string }

/** The film whole, or null where it is not worth or not possible to have. All of
    it before the first frame: a film that stops to load is worse than none. */
async function fetchFilm(film: Film, signal: AbortSignal) {
  const net = (navigator as Navigator & { connection?: Connection }).connection
  if (net?.saveData || net?.effectiveType?.includes('2g')) return null
  /* Here, after the page has loaded: the answer takes a WebGL context. */
  if (!hasGPU()) return null
  /* AV1 only where it is decoded in hardware: the other is as large and a
     little softer. */
  const { av1 } = film
  const info = av1 && await navigator.mediaCapabilities?.decodingInfo({
    type: 'file',
    video: { contentType: `video/mp4; codecs="${av1.codec}"`, width: film.width, height: film.height, bitrate: av1.bitrate, framerate: 30 },
  }).catch(() => null)
  const response = await fetch(av1 && info?.supported && info.powerEfficient ? av1.url : film.h264, { signal, priority: 'low' })
  if (!response.ok) return null
  return new Blob([await response.arrayBuffer()], { type: 'video/mp4' })
}

interface PictureOptions extends SunOptions {
  /** The frame of the star, which may still be loading. */
  image: HTMLImageElement
  /** The film that follows it. */
  film?: Film
  onUnavailable: (canvas: HTMLCanvasElement) => void
}

export function mountPicture(canvas: HTMLCanvasElement, opts: PictureOptions): Sun | null {
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) { opts.onUnavailable(canvas); return null }
  const { image } = opts, period = opts.film?.period ?? 0
  const born = performance.now(), quit = new AbortController()
  let dead = false, shown = false, painted = ''

  /* ── the film: two copies of it, `a` showing and `b` next ── */
  let a: HTMLVideoElement | undefined, b: HTMLVideoElement | undefined
  let url = ''
  let arrived = 0, swapping = 0, steady = 0, stuck = 0
  /* How long a copy takes to start, as last seen. */
  let lead = 0.06
  let idle = 0

  function drop() {
    for (const v of [a, b]) { v?.pause(); v?.removeAttribute('src') }
    if (url) URL.revokeObjectURL(url)
    a = b = undefined
    url = ''
    arrived = swapping = stuck = 0
    painted = ''
  }
  async function ask() {
    if (dead) return
    const timer = setTimeout(() => quit.abort(), GIVE_UP)
    const blob = await fetchFilm(opts.film!, quit.signal).catch(() => null)
    clearTimeout(timer)
    if (!blob || dead) return
    url = URL.createObjectURL(blob)
    const copy = () => {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.setAttribute('muted', '')
      v.setAttribute('playsinline', '')
      v.preload = 'auto'
      v.src = url
      v.load()
      return v
    }
    ;[a, b] = [copy(), copy()]
    for (const v of [a, b]) v.addEventListener('error', drop, { once: true })
  }
  /* Asked for a little before the sun is in view (on many phones the hero's
     screen is below the first one), and not before the page has what it needs
     to be read. */
  const near = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return
    near.disconnect()
    if (document.readyState === 'complete') void ask()
    else addEventListener('load', () => void ask(), { once: true })
  }, { rootMargin: '50% 0px' })
  if (opts.film && !matchMedia('(prefers-reduced-motion: reduce)').matches) near.observe(canvas)
  function run(v: HTMLVideoElement) {
    /* A `pause()` that overtakes a `play()` is ours; any other refusal is the browser's. */
    if (v.paused && !v.ended) v.play().catch((e: DOMException) => { if (e.name !== 'AbortError') drop() })
  }
  /** Moves the film on; the share of the second copy in the picture. */
  function advance(now: number) {
    if (!a || !b) return 0
    /* Nobody draws while the sun is off screen or the tab is hidden, and nothing plays then. */
    clearTimeout(idle)
    idle = window.setTimeout(() => { a?.pause(); b?.pause() }, 300)
    run(a)
    if (!arrived && a.currentTime > 0 && a.readyState >= 2) arrived = now
    if (a.currentTime < period - lead) return 0
    run(b)
    if (!b) return 0
    if (!(b.currentTime > 0) || b.readyState < 2) {
      /* The first has run out and the second will not start: back to the picture. */
      if (!a.ended) stuck = 0
      else if (now - (stuck ||= now) > 1000) drop()
      return 0
    }
    stuck = 0
    if (!swapping) {
      swapping = now
      lead = Math.min(0.3, Math.max(0, lead + 0.7 * (a.currentTime - period - b.currentTime)))
    }
    const k = (now - swapping) / 1000 / SWAP
    if (k < 1) return k
    a.pause()
    a.currentTime = 0
    ;[a, b] = [b, a]
    swapping = 0
    return 0
  }

  /** The picture with the star where `center` says, at the canvas's height, as
      the star is framed; where the canvas is wider than the picture, across it. */
  function place(source: CanvasImageSource, iw: number, ih: number, alpha: number) {
    const { width: w, height: h } = canvas
    const k = Math.max(h / ih, w / iw), dw = iw * k, dh = ih * k
    ctx!.globalAlpha = alpha
    /* Of a star below the frame, the edge is what keeps its height. */
    const hold = opts.center[1] < 0 ? 1 - opts.center[1] - (opts.radius ?? 0) : 0.5
    ctx!.drawImage(source, opts.center[0] * (w - dw), (h - dh) * hold, dw, dh)
  }

  function paint(light: number, film: number, next: number) {
    const layers = (share: number) => {
      if (film < 1) place(image, image.naturalWidth, image.naturalHeight, share)
      if (a && film > 0) place(a, a.videoWidth, a.videoHeight, share * film)
      if (b && next > 0) place(b, b.videoWidth, b.videoHeight, share * next)
    }
    ctx!.globalAlpha = 1
    ctx!.fillStyle = '#000'
    ctx!.fillRect(0, 0, canvas.width, canvas.height)
    layers(Math.min(1, light))
    // The flare of the opening: past full, the same light once more.
    if (light > 1.005) {
      ctx!.globalCompositeOperation = 'lighter'
      place(image, image.naturalWidth, image.naturalHeight, Math.min(1, light - 1))
      ctx!.globalCompositeOperation = 'source-over'
    }
  }

  const failed = () => {
    if (shown || dead) return
    /* Without the picture nothing is drawn here, the film included. */
    near.disconnect()
    quit.abort()
    drop()
    opts.onUnavailable(canvas)
  }
  if (image.complete && image.currentSrc && !image.naturalWidth) queueMicrotask(failed)
  else image.addEventListener('error', failed, { once: true })
  return animateSun(canvas, opts, {
    scale: () => 1,
    onSlow() {},
    frame(w, h, still) {
      if (!image.complete || !image.naturalWidth) return false
      const now = performance.now()
      const light = opts.ignite ? opts.ignite() : 1
      if (opts.film && !still) {
        // Not before the opening is over.
        steady = Math.abs(light - 1) < 0.01 ? steady || now : 0
      }
      const next = steady && now - steady > 400 ? advance(now) : 0
      const film = arrived ? Math.min(1, (now - arrived) / 1000 / ARRIVE) : 0
      // The picture has every pixel of the screen; the film over it has no more than its own.
      if (opts.film && film === 1) {
        const over = Math.max(1, w / opts.film.width, h / opts.film.height)
        w = Math.round(w / over)
        h = Math.round(h / over)
      }
      const key = `${w} ${h} ${light.toFixed(2)} ${film.toFixed(2)} ${next.toFixed(2)} ${a?.currentTime ?? 0}`
      const fresh = key !== painted
      if (fresh) {
        painted = key
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
        paint(light, film, next)
      }
      canvas.dataset.kind = film ? 'film' : 'picture'
      if (!shown) { shown = true; opts.onReady?.() }
      opts.onFrame?.((now - born) / 1000, canvas, fresh)
      return true
    },
    destroy() {
      dead = true
      near.disconnect()
      quit.abort()
      clearTimeout(idle)
      drop()
    },
  })
}
