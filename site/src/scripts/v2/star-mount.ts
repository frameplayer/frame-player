/*
  The live star. It needs WebGPU on a real GPU; without one, or when that
  fails or turns out too slow, `onUnavailable` is called and the page shows a
  film or a picture of it instead (stage.ts, film.ts).

  There is no WebGL version on purpose. It was the slowest way to a sun: the
  driver builds its shaders in the page's own drawing, up to half a second for
  one of them, and it came seconds after the film would.
*/
import { requiredFeatures, uniformBytes } from './generated/star-layout.ts'
import type { Sun, SunOptions } from './sun.ts'

export type { Sun, SunOptions }

/** Share one device across the page. Defer the WGSL import until the first
    canvas has also supplied a usable GPU context. */
async function requestGPU() {
  const gpu = navigator.gpu
  if (!globalThis.isSecureContext || !gpu) return null
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' })
  // A fallback adapter is the processor.
  if (!adapter || adapter.info?.isFallbackAdapter || !requiredFeatures.every(f => adapter.features.has(f))) return null
  if (adapter.limits.maxUniformBufferBindingSize < uniformBytes) return null
  // Both extensions are optional. The baseline uses core rgba16float.
  const features = new Set(requiredFeatures)
  if (adapter.features.has('timestamp-query')) features.add('timestamp-query')
  if (adapter.features.has('shader-f16')) features.add('shader-f16')
  const device = await adapter.requestDevice({ requiredFeatures: [...features] })
  if (!device.createRenderPipelineAsync || !device.queue.onSubmittedWorkDone) {
    device.destroy()
    return null
  }
  const lost = new AbortController()
  device.lost.then(() => lost.abort())
  device.addEventListener('uncapturederror', e => {
    console.warn('star WebGPU:', e.error.message)
    lost.abort()
    device.destroy()
  }, { once: true })
  async function compile() {
    try {
      const format = gpu.getPreferredCanvasFormat()
      const { prepareWebGPU } = await import('./star-webgpu.ts')
      return await prepareWebGPU(device, format)
    } catch (error) {
      device.destroy()
      throw error
    }
  }
  let pipelines: ReturnType<typeof compile> | undefined
  return { signal: lost.signal, prepare: () => (pipelines ??= compile()) }
}

let shared: ReturnType<typeof requestGPU> | undefined
let modest = false

/** Whether a sun has already had to leave full resolution. The hero's is the
    smallest and draws first; the footer's costs four times as much. */
export const isModest = () => modest

export interface LiveOptions extends SunOptions {
  /** There is no star, or no more. The canvas is free to be drawn into: a new
      one, in the old one's place, if that had been the star's. */
  onUnavailable: (canvas: HTMLCanvasElement) => void
  /** Waited for before a star that draws, but too slowly, is taken away. */
  standIn?: () => Promise<unknown>
}

export function mountSun(canvas: HTMLCanvasElement, opts: LiveOptions): Sun {
  let inner: Sun | null = null
  let gone = false, drawRequested = false
  let taken = false, signal: AbortSignal | undefined

  function stop() {
    gone = true
    signal?.removeEventListener('abort', giveUp)
    inner?.destroy()
    inner = null
  }
  function giveUp() {
    if (gone) return
    stop()
    if (taken) {
      // A canvas keeps its first context type even after unconfigure().
      const next = canvas.cloneNode(false) as HTMLCanvasElement
      delete next.dataset.kind
      canvas.replaceWith(next)
      canvas = next
    }
    opts.onUnavailable(canvas)
  }
  function onError(error: unknown) {
    if (gone) return
    console.warn('star:', error)
    giveUp()
  }

  async function start() {
    const state = await (shared ??= requestGPU())
    if (gone) return
    const context = state && !state.signal.aborted ? canvas.getContext('webgpu') : null
    if (!state || !context) { giveUp(); return }
    taken = true
    signal = state.signal
    signal.addEventListener('abort', giveUp, { once: true })
    const mount = await state.prepare()
    if (gone) return
    inner = mount(canvas, context, {
      ...opts, onError,
      onModest() { modest = true },
      onTooSlow() { void (opts.standIn?.() ?? Promise.resolve()).then(giveUp, () => {}) },
    })
    canvas.dataset.kind = 'star'
    if (drawRequested) inner.draw()
  }
  start().catch(onError)
  return {
    draw() { if (inner) inner.draw(); else drawRequested = true },
    destroy: stop,
  }
}
