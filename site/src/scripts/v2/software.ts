/*
  Whether a context runs on the processor. `failIfMajorPerformanceCaveat`
  refuses Chrome's own software renderer (SwiftShader) but not Windows' one
  (WARP, "Microsoft Basic Render Driver"), which a browser without a usable
  GPU gets there: a moving sun and the lenses then take seconds of every core,
  and the page's stills stand in for them.
*/
export function isSoftware(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  return /basic render|swiftshader|llvmpipe|softpipe/i.test(name)
}

let known: boolean | undefined
/** Whether a GPU draws this page. Asked only where there is no WebGPU: the
    answer takes a context, which is given back at once. */
export function hasGPU() {
  if (known !== undefined) return known
  const gl = document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true })
  known = !!gl && !isSoftware(gl)
  gl?.getExtension('WEBGL_lose_context')?.loseContext()
  return known
}
