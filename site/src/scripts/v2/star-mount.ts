/*
  Select a renderer before committing the canvas to a context type. The
  shader chunks are independent, and only the selected backend is fetched.
*/
import { requiredFeatures, uniformBytes } from './generated/star-layout.ts'
import { isSoftware } from './software.ts'
import { mountSun as mountPlainSun, type Sun, type SunOptions } from './sun.ts'

export type { Sun, SunOptions }

/** Share one device across the page. Defer the WGSL import until the first
    canvas has also supplied a usable GPU context. */
async function requestGPU() {
  const gpu = navigator.gpu
  if (!globalThis.isSecureContext || !gpu) return null
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' })
  // A fallback adapter is the processor: webgl() decides what stands in.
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

type Options = SunOptions & { onUnavailable: (canvas: HTMLCanvasElement) => void }

export function mountSun(canvas: HTMLCanvasElement, opts: Options): Sun {
  let inner: Sun | null = null
  let dead = false, drawRequested = false, ready = false
  let gl: WebGL2RenderingContext | null = null
  let gpu: AbortSignal | undefined
  function onReady() {
    if (ready) return
    ready = true
    opts.onReady?.()
  }
  function stop() {
    inner?.destroy()
    inner = null
    if (!gpu) return
    gpu.removeEventListener('abort', webgl)
    gpu = undefined
    if (dead) return
    // A canvas keeps its first context type even after unconfigure().
    // Frame consumers get the new canvas with the very next onFrame.
    const next = canvas.cloneNode(false) as HTMLCanvasElement
    delete next.dataset.kind
    delete next.dataset.backend
    canvas.replaceWith(next)
    canvas = next
  }

  function plain() {
    if (dead) return
    stop()
    // Force the plain sun to set its viewport on the existing context.
    canvas.width = 1
    inner = mountPlainSun(canvas, gl ? { ...opts, gl } : opts)
    if (!inner) { opts.onUnavailable(canvas); return }
    canvas.dataset.kind = 'plain'
    canvas.dataset.backend = gl ? 'webgl2' : 'webgl'
    onReady()
    if (drawRequested) inner.draw()
  }

  function webgl() {
    if (dead) return
    stop()
    gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance',
      /* No context where WebGL would run on the processor (no GPU, or a
         blocked driver): the star takes seconds of the main thread there,
         and the page's stills and gradients stand in. The plain sun and the
         lenses ask the same. */
      failIfMajorPerformanceCaveat: true,
    })
    if (gl && isSoftware(gl)) { opts.onUnavailable(canvas); return }
    if (!gl?.getExtension('EXT_color_buffer_float')) { plain(); return }
    const context = gl
    function onError(error: unknown) {
      if (dead) return
      console.warn('star WebGL:', error)
      plain()
    }
    import('./star-webgl.ts').then(({ mountWebGL }) => {
      if (dead) return
      inner = mountWebGL(canvas, context, { ...opts, onReady, onError })
      canvas.dataset.kind = 'star'
      canvas.dataset.backend = 'webgl2'
      if (drawRequested) inner.draw()
    }).catch(onError)
  }

  async function start() {
    /* A tablet draws with WebGL 2 (a phone has a picture, film.ts). Its WebGPU is the newest path
       in a mobile browser, and the star's pipelines are heavy: on an iPhone the
       first compile kept the hero dark for seconds, and with two suns on
       the page it stalled the page's own painting until the browser was
       restarted. WebGL 2 draws the same star from the same source. */
    if (matchMedia('(pointer: coarse)').matches) { webgl(); return }
    const state = await (shared ??= requestGPU().catch(error => {
      console.warn('star WebGPU unavailable:', error)
      return null
    }))
    if (dead) return
    if (!state || state.signal.aborted) { webgl(); return }
    let context: GPUCanvasContext | null
    try { context = canvas.getContext('webgpu') }
    catch { webgl(); return }
    if (!context) { webgl(); return }
    gpu = state.signal
    gpu.addEventListener('abort', webgl, { once: true })
    function onError(error: unknown) {
      if (dead || !gpu) return
      console.warn('star WebGPU:', error)
      webgl()
    }
    try {
      const mount = await state.prepare()
      if (dead || !gpu) return
      inner = mount(canvas, context, { ...opts, onReady, onError })
      canvas.dataset.kind = 'star'
      canvas.dataset.backend = 'webgpu'
      if (drawRequested) inner.draw()
    } catch (error) { onError(error) }
  }
  void start()
  return {
    draw() { if (inner) inner.draw(); else drawRequested = true },
    destroy() { dead = true; stop() },
  }
}
