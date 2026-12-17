/* WebGL 2 fallback. Keep linking in the background where the driver allows it. */
import { GLSL } from './generated/star-glsl.ts'
import { uniformBytes } from './generated/star-layout.ts'
import { buildPasses, mountStar, PROGRAMS, strip, type Pass, type StarOptions } from './star.ts'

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
  let linked = false

  function compile() {
    const made: Record<string, WebGLShader> = {}
    function shader(type: number, name: string) {
      if (made[name]) return made[name]
      const s = gl.createShader(type)!
      gl.shaderSource(s, GLSL[name])
      gl.compileShader(s)
      shaders.push(s)
      return (made[name] = s)
    }
    for (const [name, [vertex, fragment]] of Object.entries(PROGRAMS)) {
      const p = gl.createProgram()!
      gl.attachShader(p, shader(gl.VERTEX_SHADER, name === 'display' ? 'screenUp' : vertex))
      gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fragment))
      gl.linkProgram(p)
      programs[name] = p
    }
    ubo = gl.createBuffer()
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo)
    gl.bufferData(gl.UNIFORM_BUFFER, uniformBytes, gl.DYNAMIC_DRAW)
    linked = false
  }

  function ready() {
    if (gl.isContextLost()) return false
    if (linked) return true
    if (parallel) for (const p of Object.values(programs)) {
      if (!gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR)) return false
    }
    for (const [name, p] of Object.entries(programs)) {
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
    }
    linked = true
    return true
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
      gl.blendFunc(gl.ONE, gl.ONE)
      for (const { output, inputs, programs: layers } of passes) {
        if (layers[0] === 'plasma') gl.bufferSubData(gl.UNIFORM_BUFFER, 0, surface)
        gl.bindFramebuffer(gl.FRAMEBUFFER, output?.fb ?? null)
        gl.viewport(0, 0, output?.w ?? canvas.width, output?.h ?? canvas.height)
        if (layers[0] === 'plasma' || layers[0] === 'wind') gl.clear(gl.COLOR_BUFFER_BIT)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, inputs.image.tex)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, inputs.glow.tex)
        for (const p of layers) {
          if (strip(p) && !instances[p]) continue
          if (strip(p) || p === 'spread') gl.enable(gl.BLEND)
          else gl.disable(gl.BLEND)
          gl.useProgram(programs[p])
          if (strip(p)) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instances[p])
          else gl.drawArrays(gl.TRIANGLES, 0, 3)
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
