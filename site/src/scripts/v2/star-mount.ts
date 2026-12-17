/*
  What the version 2 page mounts where it wants a sun: the star (star.ts)
  where the browser can draw it, and the earlier sun (sun.ts) where it cannot
  or where the star proved too dear for the machine. The options and the
  handle are the sun's own, so a caller need not know which it got.

  - The star's code and shaders are a separate chunk, fetched here and not
    with the page's script: nothing on the first screen waits for them. Until
    it has drawn, the canvas is as dark as the page starts anyway, and
    `onReady` tells the caller when to begin what it times against the sun.
  - The star needs WebGL 2 with float render targets. Without them, or if
    its chunk does not arrive, the sun is mounted instead.
  - A star that steps off the end of its ladder gives the canvas up. A
    canvas keeps the kind of context it was first given, so the sun is then
    drawn in the same WebGL 2 context (its shader is valid there), and every
    sun mounted on the page afterwards starts as the sun.
*/
import { mountSun as mountPlainSun, type Sun, type SunOptions } from './sun.ts'

export type { Sun, SunOptions }

/* The page has fallen back once: a machine that could not carry one star is
   not asked to try the next. */
let plainOnly = false

export function mountSun(canvas: HTMLCanvasElement, opts: SunOptions): Sun | null {
  const gl = plainOnly ? null : canvas.getContext('webgl2', {
    antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'low-power', preserveDrawingBuffer: false,
  })
  const plain = () => {
    const sun = mountPlainSun(canvas, gl ? { ...opts, gl } : opts)
    if (sun) { canvas.dataset.kind = 'plain'; opts.onReady?.() }
    return sun
  }
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return plain()

  let inner: Sun | null = null
  let dead = false
  const fall = () => {
    plainOnly = true
    inner?.destroy()
    inner = null
    if (dead) return
    /* The sun sets its viewport when the canvas's size changes: make it. */
    canvas.width = 1
    inner = plain()
    inner?.draw()
  }
  import('./star.ts')
    .then((m) => {
      if (dead) return
      if (plainOnly) { fall(); return }
      canvas.dataset.kind = 'star'
      inner = m.mountStar(canvas, gl, { ...opts, onGiveUp: fall })
    })
    .catch(fall)
  return {
    draw() { inner?.draw() },
    destroy() { dead = true; inner?.destroy() },
  }
}
