/*
  Whether a context runs on the processor. `failIfMajorPerformanceCaveat`
  refuses Chrome's own software renderer (SwiftShader) but not Windows' one
  (WARP, "Microsoft Basic Render Driver"), which a browser without a usable
  GPU gets there: the star and the lenses then take seconds of every core,
  and the page's stills and gradients stand in for them.
*/
export function isSoftware(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  return /basic render|swiftshader|llvmpipe|softpipe/i.test(name)
}
