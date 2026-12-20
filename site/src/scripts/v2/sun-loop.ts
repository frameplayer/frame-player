import type { Sun, SunOptions } from './sun.ts'

interface Animation {
  /** Return false while pipelines or a previous frame are still in flight. */
  frame: (width: number, height: number, still: boolean) => boolean
  scale: () => number
  fps?: () => number
  onSlow: () => void
  restore?: () => void
  destroy: () => void
}

/** One visible frame per tick at most, including resizes. Count late frames
    even on browsers without GPU timers. Never draw extra frames to time them. */
export function animateSun(canvas: HTMLCanvasElement, opts: SunOptions, animation: Animation): Sun & { requestFrame(): void } {
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let visible = false, lost = false, dead = false
  let width = 0, height = 0
  let raf = 0, next = 0, last = 0, frames = 0, late = 0

  function draw() {
    if (dead || lost) return false
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = width || canvas.clientWidth, h = height || canvas.clientHeight
    const scale = animation.scale() * Math.min(dpr * (opts.scale ?? 0.8),
      Math.sqrt((opts.maxPixels ?? 1_000_000) / Math.max(1, w * h)))
    return animation.frame(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), motion.matches)
  }

  function start() {
    if (!raf && visible && !document.hidden && !lost && !dead) raf = requestAnimationFrame(loop)
  }
  function restart() {
    cancelAnimationFrame(raf)
    raf = next = last = frames = late = 0
    start()
  }
  function loop(now: number) {
    raf = 0
    if (!visible || document.hidden || lost || dead) return
    if (now >= next - 1 && draw()) {
      if (motion.matches) return
      const interval = 1000 / (animation.fps?.() ?? 30)
      if (last) {
        if (now - last > interval * 1.5) late++
        if (++frames === 15) {
          if (late >= 8) animation.onSlow()
          late = frames = 0
        }
      }
      last = now
      // Carry fractional refresh intervals forward on e.g. 144 Hz screens.
      // After a stall, resume at the current time without catching up.
      next = (next && now - next < interval ? next : now) + interval
    }
    start()
  }

  const io = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting
    restart()
  })
  io.observe(canvas)
  const ro = new ResizeObserver(([entry]) => {
    width = entry.contentRect.width
    height = entry.contentRect.height
    start()
  })
  ro.observe(canvas)
  const onLost = (e: Event) => { e.preventDefault(); lost = true; restart() }
  const onRestored = () => { lost = false; animation.restore?.(); restart() }
  if (animation.restore) {
    canvas.addEventListener('webglcontextlost', onLost)
    canvas.addEventListener('webglcontextrestored', onRestored)
  }
  document.addEventListener('visibilitychange', restart)
  motion.addEventListener('change', restart)
  return {
    // A renderer that is not ready for a frame now gets it on a later tick.
    draw() { if (!draw()) start() },
    // Wake a still image without drawing hidden or off-screen canvases.
    requestFrame: start,
    destroy() {
      dead = true
      cancelAnimationFrame(raf)
      io.disconnect()
      ro.disconnect()
      document.removeEventListener('visibilitychange', restart)
      motion.removeEventListener('change', restart)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      animation.destroy()
      delete canvas.dataset.level
      delete canvas.dataset.probe
    },
  }
}
