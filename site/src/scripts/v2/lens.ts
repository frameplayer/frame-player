/*
  The glass bar, refracting for real: a WebGL pass draws the picture under
  the bar the way version 2's glass does: a light blur across the panel, and
  refraction only in a narrow band along the rim, bending inward, where the
  colours also split a little.

  The lens's canvas covers the bar and nothing else: it is placed over the
  bar's box, follows it when the bar moves, and takes its light from a source
  covering the whole picture (the sun's canvas, or the film composed into a
  2D canvas), so the picture around the bar is the source itself, never a
  second full-size layer drawn over it. The shader works in the source's
  pixels; the lens canvas is only a window onto them.

  Without WebGL the player keeps its ordinary frosted bar (v2.css), and so it
  does until the lens's shader is built: that is left to the browser's own
  threads, as asking for the result at once held the page for a quarter of a
  second on a first visit.
*/
import { isSoftware } from './software.ts'

const VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'
/* All in the source's pixels, y up: O is where the lens canvas's corner
   falls in it, K source pixels per lens pixel, B the bar's box, DPR source
   pixels per CSS pixel, F the rows the light may come from. */
const FS = `precision highp float;
uniform sampler2D T;uniform vec2 R,O,K,F;uniform vec4 B;uniform float RAD,DPR,AMT,DK;
vec3 tex(vec2 p){p.y=clamp(p.y,F.x,F.y);return texture2D(T,p/R).rgb;}
float box(vec2 p){vec2 c=(B.xy+B.zw)*.5,h=(B.zw-B.xy)*.5;vec2 q=abs(p-c)-h+RAD;return length(max(q,0.))+min(max(q.x,q.y),0.)-RAD;}
// A light blur: nine taps. The app's is 2–3 px in a window of full size;
// these windows are under half of one, so the blur is under half as wide.
vec3 soft(vec2 p,float r){vec3 s=vec3(0.);for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++)s+=tex(p+vec2(float(i),float(j))*r);return s/9.;}
void main(){
  vec2 p=O+gl_FragCoord.xy*K;float d=box(p);
  // Past the edge by a pixel or more: the picture. The pixel on the edge is drawn as much glass as
  // the rounded box covers of it, so a corner is smooth rather than a staircase.
  if(d>=1.||AMT<=0.){gl_FragColor=vec4(texture2D(T,p/R).rgb,1.);return;}
  vec2 n=normalize(vec2(box(p+vec2(1,0))-box(p-vec2(1,0)),box(p+vec2(0,1))-box(p-vec2(0,1)))+1e-5);
  // The app's numbers (Overrides.svelte: liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, …, 1.25, 0.25))
  // at the mocks' scale S, since a mock window is smaller than the app's. Refraction only in the rim
  // (\`bevel\`), bending inward up to \`depth\`: what crosses the edge is drawn squeezed toward the
  // middle; the middle is the picture as it is, under a light blur.
  float S=.7;
  float edge=clamp(1.+d/(14.*S*DPR),0.,1.);
  float r=max(.9,1.6*edge)*S*DPR;
  // The app's bezel (\`lens\` 24px, \`lensPull\` 26px): the pull and its slope both end at nothing, so a
  // line crossing the rim turns instead of breaking; its direction by corners at least as round as the
  // bezel is wide.
  float L=24.*S*DPR,x=clamp(-d/L,0.,1.);
  vec2 h=(B.zw-B.xy)*.5,c=p-(B.xy+B.zw)*.5,q=abs(c)-h+min(max(RAD,L*1.1),min(h.x,h.y));
  vec2 w=q.x>0.&&q.y>0.?normalize(q):(q.x>q.y?vec2(1.,0.):vec2(0.,1.));
  vec2 o=-w*sign(c)*26.*S*DPR*(1.-sqrt((2.-x)*x));
  // The colours apart evenly on both sides of green, as the app splits them.
  vec3 col=vec3(soft(p+o*1.08,r).r,soft(p+o,r).g,soft(p+o*.92,r).b);
  // Saturation 1.25, and the rim darkened toward its edge (rimDark 0.25), which is what sets the
  // panel off from a picture of the same tone.
  col=mix(vec3(dot(col,vec3(.2126,.7152,.0722))),col,1.25);
  col=col*.94+.02;
  col*=1.-.25*edge*edge;
  // A darker glass where the page asks for one (the HDR figure): inside the glass only.
  col*=1.-DK;
  // The rim light, liquid-plus.slang's own: a hairline all the way round, strongest where it faces
  // the light from the top left, never gone on the far side, a faint glow just inside the lit edge,
  // at the app's strength (specular 0.6).
  float f=dot(n,vec2(-.6,.8));
  float line=clamp(1.+d/(1.5*DPR),0.,1.);
  float light=line*(.3+.7*max(f,0.)+.4*max(-f,0.));
  float glow=pow(edge,4.)*max(f,0.)*.18;
  col=clamp(col+.6*(light+glow),0.,1.);
  float cov=clamp(.5-d,0.,1.);
  gl_FragColor=vec4(mix(texture2D(T,p/R).rgb,col,AMT*cov),1.);
}`

/** A box in CSS pixels. */
interface Box { x: number; y: number; w: number; h: number }

interface Pass {
  /** The bar's top-left corner in the source, in CSS pixels from its top-left. */
  at: { x: number; y: number }
  /** The bar's size and corner radius, in CSS pixels. */
  size: { w: number; h: number; r: number }
  /** The source's pixels per CSS pixel, across and down. */
  k: [number, number]
  /** The rows the lens may take light from (the film's), in CSS pixels from the source's top. */
  rows?: [number, number]
  /** 0: the picture as it is, 1: the full lens — how a style change fades it. */
  amount?: number
  /** How much darker the picture is inside the glass, 0–1. */
  dark?: number
}

/* One WebGL canvas that sits over the bar and draws a source (an image, a
   canvas) through the bar's lens. Null without WebGL; `onReady` once it can
   draw, always after this returns, and never if the shader fails. */
function createLens(canvas: HTMLCanvasElement, onReady: () => void) {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true })
  if (!gl || isSoftware(gl)) return null
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }
  const vs = shader(gl.VERTEX_SHADER, VS), fs = shader(gl.FRAGMENT_SHADER, FS)
  const pr = gl.createProgram()!
  gl.attachShader(pr, vs)
  gl.attachShader(pr, fs)
  gl.bindAttribLocation(pr, 0, 'a')
  gl.linkProgram(pr)
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v)
  const locate = () => {
    const U = (n: string) => gl.getUniformLocation(pr, n)
    return { R: U('R'), O: U('O'), K: U('K'), B: U('B'), F: U('F'), RAD: U('RAD'), DPR: U('DPR'), AMT: U('AMT'), DK: U('DK') }
  }
  let u: ReturnType<typeof locate>
  const poll = () => {
    if (gl.isContextLost()) return
    if (parallel && !gl.getProgramParameter(pr, parallel.COMPLETION_STATUS_KHR)) { setTimeout(poll, 30); return }
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { console.warn('lens shader:', gl.getProgramInfoLog(pr)); return }
    gl.useProgram(pr)
    u = locate()
    onReady()
  }
  setTimeout(poll, 30)
  let placed = ''

  return {
    /** Lays the canvas over `box` (CSS pixels from its parent's corner) at
        `dpr`; a move is a transform, a new size a new buffer. False while the
        box has no size. */
    place(box: Box, dpr: number) {
      const W = Math.round(box.w * dpr), H = Math.round(box.h * dpr)
      if (!W || !H) return false
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
      const key = `${box.x.toFixed(2)},${box.y.toFixed(2)},${box.w},${box.h}`
      if (key !== placed) {
        placed = key
        canvas.style.width = `${box.w}px`
        canvas.style.height = `${box.h}px`
        canvas.style.transform = `translate(${box.x}px, ${box.y}px)`
      }
      return true
    },
    /** `upload` false draws again from the texture already sent: a bar that
        only moved over the same picture need not send the whole frame. */
    draw(source: TexImageSource & { width: number; height: number }, pass: Pass, upload = true) {
      const W = canvas.width, H = canvas.height, { at, size, k: [kx, ky] } = pass
      const SH = source.height
      if (upload) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
      gl.viewport(0, 0, W, H)
      gl.uniform2f(u.R, source.width, SH)
      const x0 = at.x * kx, y0 = SH - (at.y + size.h) * ky
      gl.uniform2f(u.O, x0, y0)
      gl.uniform2f(u.K, (size.w * kx) / W, (size.h * ky) / H)
      gl.uniform4f(u.B, x0, y0, x0 + size.w * kx, y0 + size.h * ky)
      const [top, bottom] = pass.rows ?? [0, SH / ky]
      gl.uniform2f(u.F, SH - bottom * ky + 1, SH - top * ky - 1)
      gl.uniform1f(u.RAD, size.r * (kx + ky) / 2)
      gl.uniform1f(u.DPR, (kx + ky) / 2)
      gl.uniform1f(u.AMT, pass.amount ?? 1)
      gl.uniform1f(u.DK, pass.dark ?? 0)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
  }
}

/* The bar against the lens canvas's parent and against the source. */
function measure(canvas: HTMLCanvasElement, osc: HTMLElement, source: Element) {
  const p = canvas.parentElement!.getBoundingClientRect(), b = osc.getBoundingClientRect(), s = source.getBoundingClientRect()
  return {
    box: { x: b.left - p.left, y: b.top - p.top, w: b.width, h: b.height },
    at: { x: b.left - s.left, y: b.top - s.top },
    src: s,
    r: parseFloat(getComputedStyle(osc).borderTopLeftRadius) || 0,
  }
}

/*
  A still film, composed once per size and again when the root says so (a
  `lens:redraw` event). A `lens:move` event says only the bar moved (the
  floating bar under a drag): the lens is laid over its new box and drawn from
  the picture already composed and sent, so a drag costs no recomposition.
  Used by every mock with a `data-lens` root:
    canvas  `canvas[data-lens-canvas]`, its parent the frame the bar is in
    picture the shown `img` under `.v2-scope` (or `[data-lens-src]`): the one
            in an element with `.on`, when there are several
    bar     `[data-lens-bar]`, or the player's `.gp-osc`
    dark    `[data-lens-dark="0.45"]`: the glass shows the picture that much
            darker, inside the glass only
  The picture keeps its CSS `object-position`, so the lens and the page agree.
*/
export function mountLens(gp: HTMLElement) {
  const canvas = gp.querySelector<HTMLCanvasElement>('canvas[data-lens-canvas]')
  const scope = gp.querySelector<HTMLElement>('[data-lens-src], .v2-scope')
  const osc = gp.querySelector<HTMLElement>('[data-lens-bar]') ?? gp.querySelector<HTMLElement>('.gp-osc')
  const dark = Number(gp.querySelector<HTMLElement>('[data-lens-dark]')?.dataset.lensDark ?? 0)
  const sub = gp.querySelector<HTMLElement>('.v2-burn')
  const pic = canvas?.parentElement
  if (!canvas || !osc || !scope || !pic) return
  const lens = createLens(canvas, () => {
    /* Every picture that may be shown: a redraw once each has loaded. */
    scope.querySelectorAll('img').forEach((im) => {
      if (!im.complete) im.addEventListener('load', draw, { once: true })
    })
    draw()
    gp.addEventListener('lens:redraw', draw)
    gp.addEventListener('lens:move', move)
    new ResizeObserver(draw).observe(gp)
  })
  if (!lens) return
  const current = () => scope.querySelector<HTMLImageElement>('.on img') ?? scope.querySelector<HTMLImageElement>('img')

  /* The picture as the page shows it, at the device's resolution: black,
     the film covering its rectangle, the subtitle over it. */
  const frame = document.createElement('canvas')
  const fc = frame.getContext('2d')!

  const draw = () => {
    const img = current()
    const dpr = Math.min(2, devicePixelRatio || 1)
    const m = measure(canvas, osc, pic)
    if (!img || !img.naturalWidth || !m.src.width || !lens.place(m.box, dpr)) return
    const W = Math.round(m.src.width * dpr), H = Math.round(m.src.height * dpr)
    frame.width = W
    frame.height = H
    const at = (r: DOMRect) => ({ x: (r.left - m.src.left) * dpr, y: (r.top - m.src.top) * dpr, w: r.width * dpr, h: r.height * dpr })

    const f = at(scope.getBoundingClientRect())
    fc.fillStyle = '#000'
    fc.fillRect(0, 0, W, H)
    const k = Math.max(f.w / img.naturalWidth, f.h / img.naturalHeight)
    const iw = img.naturalWidth * k, ih = img.naturalHeight * k
    const [px, py] = getComputedStyle(img).objectPosition.split(' ').map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : 0.5))
    fc.save()
    fc.beginPath()
    fc.rect(f.x, f.y, f.w, f.h)
    fc.clip()
    fc.drawImage(img, f.x + (f.w - iw) * px, f.y + (f.h - ih) * (py ?? 0.5), iw, ih)
    fc.restore()
    if (sub) {
      const s = at(sub.getBoundingClientRect())
      const cs = getComputedStyle(sub)
      fc.font = `${parseFloat(cs.fontSize) * dpr}px ${cs.fontFamily}`
      fc.textAlign = 'center'
      fc.textBaseline = 'middle'
      fc.fillStyle = '#fff'
      fc.shadowColor = '#000'
      fc.shadowBlur = 4 * dpr
      fc.fillText(sub.textContent ?? '', s.x + s.w / 2, s.y + s.h / 2)
      fc.shadowBlur = 0
    }
    sent = { k: [W / m.src.width, H / m.src.height], rows: [f.y / dpr, (f.y + f.h) / dpr], dpr }
    lens.draw(frame, { at: m.at, size: { w: m.box.w, h: m.box.h, r: m.r }, k: sent.k, rows: sent.rows, dark })
    gp.classList.add('has-lens')
  }

  /* What the last full draw composed and sent, which a move draws again from. */
  let sent: { k: [number, number]; rows: [number, number]; dpr: number } | null = null
  const move = () => {
    if (!sent) return draw()
    const m = measure(canvas, osc, pic)
    if (!lens.place(m.box, sent.dpr)) return
    lens.draw(frame, { at: m.at, size: { w: m.box.w, h: m.box.h, r: m.r }, k: sent.k, rows: sent.rows, dark }, false)
  }
}

/*
  A live source: the sun's own canvas, taken right after each of its frames
  (the sun calls `frame`). The bar's box is read every time because the
  demos move it. The lens is the glass bar's only: switching to matte or
  minimal fades it out over the same 0.4 s the frost takes, and the bar's CSS
  material takes over.

  `level`, when given, sets the lens's strength outright instead: the hero's
  bar comes in frame by frame with the picture, and the lens comes with it.

  `onReady` is called once the lens can draw: a sun that stands still (reduced
  motion) may have drawn its only frame before that, and has to draw it again.
*/
export function mountLiveLens(gp: HTMLElement, onReady: () => void, level?: () => number) {
  const canvas = gp.querySelector<HTMLCanvasElement>('canvas[data-lens-canvas]')
  const osc = gp.querySelector<HTMLElement>('.gp-osc')
  if (!canvas || !osc || !canvas.parentElement) return null
  /* What has the bar's material while it changes its layout (bar-motion.ts). */
  const plate = osc.querySelector<HTMLElement>('.gp-plate')
  let ready = false
  const lens = createLens(canvas, () => { ready = true; onReady() })
  if (!lens) return null
  let amount = gp.dataset.mode === 'glass' ? 1 : 0, last = 0, drawn = ''
  return {
    frame(source: HTMLCanvasElement, fresh = true) {
      if (!ready) return
      const now = performance.now(), dt = last ? (now - last) / 1000 : 0
      last = now
      const target = gp.dataset.mode === 'glass' ? 1 : 0
      amount = level ? Math.min(1, Math.max(0, level())) * target
        : target > amount ? Math.min(target, amount + dt / 0.4) : Math.max(target, amount - dt / 0.25)
      gp.classList.toggle('has-lens', amount > 0)
      if (amount <= 0 || !source.width) return
      const m = measure(canvas, plate && 'moving' in osc.dataset ? plate : osc, source)
      if (!m.src.width || !lens.place(m.box, Math.min(1.5, devicePixelRatio || 1))) return
      /* The same picture under the same bar: what the canvas holds is right
         already, unless a new pixel density has resized it, which empties it. */
      const key = [canvas.width, canvas.height, m.at.x, m.at.y, m.box.w, m.box.h, m.r, m.src.width, amount].join()
      if (!fresh && key === drawn) return
      drawn = key
      lens.draw(source, { at: m.at, size: { w: m.box.w, h: m.box.h, r: m.r }, k: [source.width / m.src.width, source.height / m.src.height], amount })
    },
  }
}
