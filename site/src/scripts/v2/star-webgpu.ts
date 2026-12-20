/// <reference types="@webgpu/types" />
/* Loaded only after the device has granted the shader's required features. */
import { uniformBytes } from './generated/star-layout.ts'
import { buildPasses, mountStar, PROGRAMS, strip, type Pass, type Program, type StarOptions } from './star.ts'

const HDR = 'rgba16float'
const ADD: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' }

/** A pair of timestamps around all passes of one displayed frame. */
function frameTimer(device: GPUDevice) {
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 })
  const result = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
  const read = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  return {
    get available() { return read.mapState === 'unmapped' },
    begin: { querySet, beginningOfPassWriteIndex: 0 },
    end: { querySet, endOfPassWriteIndex: 1 },
    resolve(encoder: GPUCommandEncoder) {
      encoder.resolveQuerySet(querySet, 0, 2, result, 0)
      encoder.copyBufferToBuffer(result, 0, read, 0, 16)
    },
    async collect(timed: (ms: number) => void) {
      await read.mapAsync(GPUMapMode.READ)
      const [start, end] = new BigUint64Array(read.getMappedRange())
      read.unmap()
      timed(Number(end - start) / 1e6)
    },
    destroy() { querySet.destroy(); result.destroy(); read.destroy() },
  }
}

async function buildPipelines(device: GPUDevice, format: GPUTextureFormat, half: boolean) {
  const { bindings, WGSL } = await (half ? import('./generated/star-wgsl-f16.ts') : import('./generated/star-wgsl.ts'))
  const module = device.createShaderModule({ label: half ? 'star f16' : 'star f32', code: WGSL })
  const group = device.createBindGroupLayout({ entries: bindings })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] })
  const pipelines = {} as Record<Program, GPURenderPipeline>
  function pipeline(name: Program, output: GPUTextureFormat, fragment: string = PROGRAMS[name][1]) {
    const target: GPUColorTargetState = { format: output }
    if (strip(name) || name === 'spread') target.blend = { color: ADD, alpha: ADD }
    return device.createRenderPipelineAsync({
      label: fragment, layout,
      vertex: { module, entryPoint: PROGRAMS[name][0] },
      fragment: { module, entryPoint: fragment, targets: [target] },
      primitive: { topology: strip(name) ? 'triangle-strip' : 'triangle-list' },
    })
  }
  await Promise.all((Object.keys(PROGRAMS) as Program[]).map(async name => {
    pipelines[name] = await pipeline(name, name === 'display' ? format : HDR)
  }))
  const createHDR = () => pipeline('display', HDR, 'displayHDR')
  return { group, pipelines, createHDR, precision: half ? 'f16' : 'f32' }
}

async function selectPipelines(device: GPUDevice, format: GPUTextureFormat) {
  if (device.features.has('shader-f16')) {
    // Keep an optional shader compilation failure local to this attempt.
    // An uncaptured validation error would discard the page's device.
    device.pushErrorScope('validation')
    const result = await buildPipelines(device, format, true).catch((error: unknown) => ({ error }))
    const validation = await device.popErrorScope()
    if ('error' in result) console.warn('star f16 unavailable, trying f32', result.error)
    else if (validation) console.warn('star f16 unavailable, trying f32', validation.message)
    else return result
  }
  return buildPipelines(device, format, false)
}

function configureHDR(context: GPUCanvasContext, device: GPUDevice) {
  try {
    context.configure({ device, format: HDR, alphaMode: 'opaque', toneMapping: { mode: 'extended' } })
    // Older implementations can silently ignore the toneMapping dictionary.
    const config = context.getConfiguration()
    return config?.format === HDR && config.toneMapping?.mode === 'extended'
  } catch {
    return false
  }
}

/** All three suns share a device and pipelines. Each has its own targets,
    uniforms and canvas, so one can resize without disturbing the others. */
export async function prepareWebGPU(device: GPUDevice, format: GPUTextureFormat) {
  const { group, pipelines, createHDR, precision } = await selectPipelines(device, format)
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
  const range = matchMedia('(dynamic-range: high)')
  let hdr: Promise<GPURenderPipeline | null> | undefined
  /* An HDR canvas makes the browser compose the whole page in HDR, outside
     the star's own timings: an integrated GPU gave it two thirds of its frame
     rate. So every sun starts in SDR, and they go to HDR once the first
     frames show a GPU with time to spare. If one later has to lower its
     resolution they all return to SDR, and stay there until the page is
     loaded again rather than change back and forth in front of the reader. */
  let spare = false, strained = false
  const suns = new Set<() => Promise<void>>()
  return (canvas: HTMLCanvasElement, context: GPUCanvasContext, opts: StarOptions) => {
    const active = { ...pipelines }
    let requested = pipelines.display
    async function selectDisplay() {
      if (range.matches && spare && !strained && typeof context.getConfiguration === 'function') {
        const pipeline = await (hdr ??= createHDR().catch(error => {
          console.warn('star HDR unavailable, keeping SDR', error)
          return null
        }))
        if (!pipeline || !range.matches || strained) return
        requested = pipeline
      } else {
        requested = pipelines.display
      }
      if (requested !== active.display) sun.requestFrame()
    }

    const sdr: GPUCanvasConfiguration = { device, format, alphaMode: 'opaque' }
    context.configure(sdr)
    canvas.dataset.range = 'sdr'
    canvas.dataset.precision = precision
    // Both sizes are used in a single submission. Queue writes to one
    // buffer would leave every pass reading the last size written.
    const uniform = () => device.createBuffer({ size: uniformBytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    const air = uniform(), full = uniform()
    const textures: GPUTexture[] = []
    function target(w: number, h: number) {
      const texture = device.createTexture({
        size: [w, h], format: HDR,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      textures.push(texture)
      return texture.createView()
    }
    function bind(image: GPUTextureView, glow: GPUTextureView, atmosphere: boolean) {
      return device.createBindGroup({
        layout: group,
        entries: [
          { binding: 0, resource: { buffer: atmosphere ? air : full } },
          { binding: 1, resource: image },
          { binding: 2, resource: glow },
          { binding: 3, resource: sampler },
        ],
      })
    }
    function freeTargets() {
      for (const texture of textures) texture.destroy()
      textures.length = 0
    }

    const timer = device.features.has('timestamp-query') ? frameTimer(device) : null
    let passes: Pass<GPUTextureView, GPUBindGroup>[] = []
    let pending = 0
    const complete = () => { pending-- }
    const sun = mountStar(canvas, {
      canTime: !!timer,
      // Allow one new frame while the previous completion callback is
      // pending. Bound the queue if the GPU really falls behind.
      ready: () => pending < 2,
      resize(size) {
        if (Math.max(size.w, size.h) > device.limits.maxTextureDimension2D) throw new Error('star exceeds texture limit')
        freeTargets()
        passes = buildPasses(size, target, bind)
      },
      render({ atmosphere, surface, instances }, timed) {
        // Change the drawing buffer and the matching final pass together,
        // immediately before drawing. The rest of the frame stays in float.
        if (requested !== active.display) {
          if (requested === pipelines.display || !configureHDR(context, device)) {
            context.configure(sdr)
            requested = pipelines.display
          }
          active.display = requested
          canvas.dataset.range = active.display === pipelines.display ? 'sdr' : 'hdr'
        }
        device.queue.writeBuffer(air, 0, atmosphere)
        device.queue.writeBuffer(full, 0, surface)
        const encoder = device.createCommandEncoder()
        const sample = timed && timer?.available ? timer : null
        for (const { output, inputs, programs } of passes) {
          const pass = encoder.beginRenderPass({
            timestampWrites: programs[0] === 'wind' ? sample?.begin : !output ? sample?.end : undefined,
            colorAttachments: [{
              view: output ?? context.getCurrentTexture().createView(),
              loadOp: programs[0] === 'spread' ? 'load' : 'clear', storeOp: 'store',
            }],
          })
          pass.setBindGroup(0, inputs)
          for (const p of programs) {
            if (strip(p) && !instances[p]) continue
            pass.setPipeline(active[p])
            if (strip(p)) pass.draw(4, instances[p])
            else pass.draw(3)
          }
          pass.end()
        }
        sample?.resolve(encoder)
        device.queue.submit([encoder.finish()])
        // Device loss is handled once for the shared device in star-mount.ts.
        pending++
        const done = sample && timed ? sample.collect(timed) : device.queue.onSubmittedWorkDone()
        void done.then(complete, complete)
      },
      onSpare() {
        if (spare || strained) return
        spare = true
        for (const select of suns) void select()
      },
      onStrained() {
        if (strained) return
        strained = true
        for (const select of suns) void select()
      },
      destroy() {
        suns.delete(selectDisplay)
        range.removeEventListener('change', selectDisplay)
        delete canvas.dataset.range
        delete canvas.dataset.precision
        timer?.destroy()
        freeTargets()
        air.destroy(); full.destroy()
        context.unconfigure()
      },
    }, opts)
    range.addEventListener('change', selectDisplay)
    suns.add(selectDisplay)
    void selectDisplay()
    return sun
  }
}
