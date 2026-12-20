/*
  WebGL 2 fallback. Keep linking in the background where the driver allows it.

  A linked program is not yet a ready one: ANGLE and the drivers under it
  finish a shader at its first draw, and nine first draws in one frame held
  the browser's GPU process, so nothing on the page moved, scrolling included.
  Each program therefore gets its first draw alone, into a target of a few
  pixels, one per frame (`ready`), and the page is drawn between them.
*/
import { GLSL } from './generated/star-glsl.ts'
import { uniformBytes } from './generated/star-layout.ts'
import { buildPasses, mountStar, PROGRAMS, strip, type Pass, type Program, type StarOptions } from './star.ts'

type Target = { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number }
type Inputs = { image: Target; glow: Target }

function frameTimer(gl: WebGL2RenderingContext) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
  const query = ext && gl.createQuery()
  if (!query) return
  let pending: ((ms: number) => void) | undefined
  return {
    poll() {
      if (!pending || !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) pending(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6)
      pending = undefined
    },
    begin(timed: (ms: number) => void) {
      if (pending) return false
      pending = timed
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
      return true
    },
    end() { gl.endQuery(ext.TIME_ELAPSED_EXT) },
    destroy() { gl.deleteQuery(query) },
  }
}

export function mountWebGL(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, opts: StarOptions) {
  let parallel = gl.getExtension('KHR_parallel_shader_compile')
  let programs: Record<string, WebGLProgram> = {}
  let shaders: WebGLShader[] = []
  let ubo: WebGLBuffer | null = null
  let order: [string, readonly [string, string]][] = []
  let warm: { source: Target; output: Target } | undefined

  let made: Record<string, WebGLShader> = {}

  function link([name, [vertex, fragment]]: (typeof order)[number]) {
    function shader(type: number, name: string) {
      if (made[name]) return made[name]
      const s = gl.createShader(type)!
      gl.shaderSource(s, GLSL[name])
      gl.compileShader(s)
      shaders.push(s)
      return (made[name] = s)
    }
    const p = gl.createProgram()!
    gl.attachShader(p, shader(gl.VERTEX_SHADER, name === 'display' ? 'screenUp' : vertex))
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fragment))
    gl.linkProgram(p)
    programs[name] = p
  }

  function compile() {
    made = {}
    order = Object.entries(PROGRAMS)
    warm = undefined
    // Where the driver links in the background, all of them at once; where it
    // does not, `ready` links one a frame.
    if (parallel) order.forEach(link)
    ubo = gl.createBuffer()
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo)
    // Ones, as integers: until the first frame's values the warm-up draws read
    // these, and a loop in the shader that steps by a uniform must not step by 0.
    gl.bufferData(gl.UNIFORM_BUFFER, new Uint32Array(uniformBytes / 4).fill(1), gl.DYNAMIC_DRAW)
  }

  /** One step towards a drawable star per call, which is per frame. */
  function ready() {
    if (gl.isContextLost()) return false
    const next = order[0]
    if (!next) return true
    const [name] = next
    const p = programs[name]
    if (!p) { link(next); return false }
    if (parallel && !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR)) return false
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`)
    gl.useProgram(p)
    // Uniform blocks, the image sampler and Naga's first instance default
    // to zero. Only the glow sampler needs the second texture unit.
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < count; i++) {
      const uniform = gl.getActiveUniform(p, i)!
      if (uniform.type === gl.SAMPLER_2D && uniform.name.includes('binding_2')) {
        gl.uniform1i(gl.getUniformLocation(p, uniform.name), 1)
      }
    }
    firstDraw(name as Program)
    order.shift()
    return false
  }

  /** The states of the real draw (`render`), the size of a few pixels. The
      first `resize` frees the targets with the rest. */
  function firstDraw(name: Program) {
    const { source, output } = (warm ??= { source: target(4, 4), output: target(4, 4) })
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo)
    gl.bindFramebuffer(gl.FRAMEBUFFER, name === 'display' ? null : output.fb)
    gl.viewport(0, 0, 4, 4)
    for (const unit of [gl.TEXTURE1, gl.TEXTURE0]) {
      gl.activeTexture(unit)
      gl.bindTexture(gl.TEXTURE_2D, source.tex)
    }
    draw(name, 1)
    if (name === 'display') gl.clear(gl.COLOR_BUFFER_BIT)
    gl.flush()
  }

  function draw(p: Program, instances: number) {
    if (strip(p) || p === 'spread') { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE) }
    else gl.disable(gl.BLEND)
    gl.useProgram(programs[p])
    if (strip(p)) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instances)
    else gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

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
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('incomplete star framebuffer')
    return t
  }
  const freeTargets = () => {
    for (const t of owned) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb) }
    owned = []
  }

  let passes: Pass<Target, Inputs>[] = []
  let timer = frameTimer(gl)
  compile()
  return mountStar(canvas, {
    canTime: !!timer,
    ready,
    restore() {
      if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('float targets unavailable after context restore')
      parallel = gl.getExtension('KHR_parallel_shader_compile')
      timer = frameTimer(gl)
      programs = {}; shaders = []; owned = []
      compile()
    },
    resize(size) {
      freeTargets()
      passes = buildPasses(size, target, (image, glow) => ({ image, glow }))
    },
    render({ atmosphere, surface, instances }, timed) {
      timer?.poll()
      const measuring = timed && timer?.begin(timed)
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo)
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, atmosphere)
      for (const { output, inputs, programs: layers } of passes) {
        if (layers[0] === 'plasma') gl.bufferSubData(gl.UNIFORM_BUFFER, 0, surface)
        gl.bindFramebuffer(gl.FRAMEBUFFER, output?.fb ?? null)
        gl.viewport(0, 0, output?.w ?? canvas.width, output?.h ?? canvas.height)
        if (layers[0] === 'plasma' || layers[0] === 'wind') gl.clear(gl.COLOR_BUFFER_BIT)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, inputs.image.tex)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, inputs.glow.tex)
        for (const p of layers) {
          if (strip(p) && !instances[p]) continue
          draw(p, strip(p) ? instances[p] : 0)
        }
      }
      if (measuring) timer?.end()
    },
    destroy() {
      if (gl.isContextLost()) return
      timer?.destroy()
      freeTargets()
      for (const p of Object.values(programs)) gl.deleteProgram(p)
      for (const s of shaders) gl.deleteShader(s)
      gl.deleteBuffer(ubo)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.disable(gl.BLEND)
      gl.activeTexture(gl.TEXTURE0)
    },
  }, opts)
}
