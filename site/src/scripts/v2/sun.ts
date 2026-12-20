/*
  The sun of the version 2 page: one fragment shader, drawn on a full-screen
  triangle, in the look of a 304 Å solar image — a saturated red disc, dark
  filaments, two belts of bright active regions, a thin limb with prominences.

  What keeps it cheap on an integrated GPU:

  - it renders below the CSS size (`scale`) and under a pixel cap, and the
    browser scales the canvas up — the sun is soft by nature, so nothing a
    reader can see is lost;
  - it draws at most 30 times a second: everything on it moves slowly;
  - it draws nothing while it is off screen or the tab is hidden;
  - the noise outside the disc is only computed near the limb;
  - under `prefers-reduced-motion` it draws one frame and stops;
  - repeated missed frames reduce resolution, then noise detail and frame
    rate. Each canvas adapts independently.
*/
import { animateSun } from './sun-loop.ts'

/* The steps: a share of the pixel cap, the noise's detail, the frame rate. */
const LEVELS = [
  { px: 1, low: 0, fps: 30 },
  { px: 0.5, low: 0, fps: 30 },
  { px: 0.28, low: 1, fps: 24 },
]

const VERT = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uIgnite;
uniform vec3 uSun;   // centre (fractions of width and height) and radius (in heights)
uniform float uSpin;
uniform float uHalo;  // strength of the wide light around the disc; 0 where the sun is a picture on a screen
uniform float uDetail; // surface frequency: a bigger disc on screen wants finer texture
uniform float uLow;    // 1 on a slow GPU: three layers of noise for the surface, no granules

vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbm3(vec3 p) {
  float f = 0.5 * snoise(p);
  f += 0.25 * snoise(p * 2.03);
  f += 0.125 * snoise(p * 4.01);
  return f / 0.875;
}

float fbm4(vec3 p) {
  float f = 0.5 * snoise(p);
  f += 0.25 * snoise(p * 2.02);
  f += 0.125 * snoise(p * 4.03);
  f += 0.0625 * snoise(p * 8.05);
  return f / 0.9375;
}

// The "warm amber" palette (v2.css): ember, red-orange, amber, pale gold,
// then near white where the active regions burn hottest.
vec3 ramp(float h) {
  h = clamp(h, 0.0, 1.2);
  vec3 c = mix(vec3(0.05, 0.012, 0.004), vec3(0.56, 0.165, 0.063), smoothstep(0.0, 0.3, h));
  c = mix(c, vec3(0.91, 0.34, 0.165), smoothstep(0.24, 0.46, h));
  c = mix(c, vec3(0.96, 0.6, 0.24), smoothstep(0.52, 0.7, h));
  c = mix(c, vec3(1.0, 0.85, 0.6), smoothstep(0.7, 0.86, h));
  c = mix(c, vec3(1.0, 0.98, 0.92), smoothstep(0.86, 1.05, h));
  return c;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  float rpx = uSun.z * uRes.y;
  vec2 p = (frag - uSun.xy * uRes) / rpx;
  float r = length(p);
  float t = uTime;
  float ig = uIgnite;
  vec3 col = vec3(0.0);

  if (r < 1.0) {
    float z = sqrt(1.0 - r * r);
    vec3 n = vec3(p.x, p.y, z);
    float a = t * uSpin;
    float ca = cos(a), sa = sin(a);
    n = vec3(ca * n.x + sa * n.z, n.y, -sa * n.x + ca * n.z);

    vec3 q = n * 2.2 * uDetail;
    vec2 w = vec2(fbm3(q + vec3(0.0, 0.0, t * 0.03)), fbm3(q + vec3(5.2, 1.3, -t * 0.025)));
    vec3 gp = n * 5.0 * uDetail + vec3(w * 1.6, t * 0.02);
    float g = uLow > 0.5 ? fbm3(gp) : fbm4(gp);
    float fil = abs(snoise(n * 22.0 * uDetail + vec3(w * 3.0, t * 0.05)));
    float act = fbm3(n * 1.4 + vec3(11.7, 3.1, t * 0.008));
    float lat = abs(n.y);
    float belt = smoothstep(0.06, 0.26, lat) * (1.0 - smoothstep(0.5, 0.74, lat));
    act = smoothstep(0.1, 0.55, act) * belt;

    float gran = uLow > 0.5 ? 0.0 : snoise(n * 46.0 * uDetail + vec3(0.0, 0.0, t * 0.08));
    float h = 0.4 + 0.3 * g;
    h -= (1.0 - smoothstep(0.0, 0.1, fil)) * 0.12;
    h += max(gran, 0.0) * 0.1;
    h += act * (0.48 + 0.4 * g);
    h += pow(1.0 - z, 4.0) * 0.2;
    h *= mix(0.3, 1.0, ig);

    // Kindling: the light catches at the centre and spreads to the limb,
    // complete by ig = 0.6; past 1 the flare only brightens.
    float front = ig * 2.25;
    float reveal = 1.0 - smoothstep(front - 0.35, front, r);
    col = ramp(h) * smoothstep(0.0, 0.25, ig) * mix(0.1, 1.0, reveal);
    col *= smoothstep(1.0 + 0.5 / rpx, 1.0 - 1.5 / rpx, r);
  }

  // The corona and prominences wait for the light to reach the limb.
  float rim = smoothstep(0.35, 0.65, ig) * ig;
  float d = r - 1.0;
  if (d > -0.02 && d < 0.3) {
    float ang = atan(p.y, p.x);
    vec3 ap = vec3(cos(ang) * 4.0, sin(ang) * 4.0, t * 0.05);
    float sp = fbm3(ap);
    float spic = smoothstep(0.05, 0.7, sp);
    float dd = max(d, 0.0);
    float prom = spic * exp(-dd * (60.0 - spic * 42.0));
    col += vec3(0.96, 0.45, 0.18) * prom * 0.75 * rim * smoothstep(-0.006, 0.004, d);
  }
  float glow = exp(-max(d, 0.0) * 6.0) * smoothstep(-0.012, 0.0, d);
  col += vec3(0.91, 0.3, 0.12) * glow * 0.45 * rim;
  // The far light: one more falloff, four times as long, so a sun that rises
  // behind a page lights the page and not only its own edge. The near glow is
  // taken out of it: next to the limb it adds nothing, and the text a page
  // sets just over the disc is read against what it was.
  float far = exp(-max(d, 0.0) * 1.5) - exp(-max(d, 0.0) * 6.0);
  col += vec3(0.8, 0.2, 0.07) * far * uHalo * rim;

  col += (fract(sin(dot(frag, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`

export interface SunOptions {
  /** Centre of the disc, as fractions of the canvas width and height (y up). */
  center: [number, number]
  /** Radius, in canvas heights. */
  radius: number
  /** Surface frequency; 1 for a disc a few hundred pixels across. */
  detail?: number
  /** Turn speed, radians a second. */
  spin?: number
  /** Drawing-buffer pixels per CSS pixel, before the device ratio cap. */
  scale?: number
  /** The most pixels the buffer may hold. */
  maxPixels?: number
  /** How strong the wide light around the disc is; 0 (the default) draws none. */
  halo?: number
  /** Read every frame: 0 is a dark disc, 1 a fully lit sun. */
  ignite?: () => number
  /** The time in seconds and the canvas containing this frame; `fresh` is false
      when it still holds the last one (a picture, film.ts). */
  onFrame?: (t: number, source: HTMLCanvasElement, fresh?: boolean) => void
  /** Called once, when there is something to draw with: at once for this sun, after its
      shaders are built for the star (star-mount.ts, which is what calls it). */
  onReady?: () => void
  /** The star only: how far round it has already turned when it is mounted, in radians. Which
      active regions face the reader is a matter of this, and they are the brightest thing on it. */
  turn?: number
  /** The star only: its clock against the wall's (1). Everything on it moves by this clock —
      the surface, the loops, the eruptions, the turning; `onFrame` still gets real seconds. */
  pace?: number
  /** Start with cheaper atmospheric effects until the GPU reports its cost. */
  startLight?: boolean
  /** Reuse the WebGL 2 context when the HDR shader is unavailable. */
  gl?: WebGLRenderingContext
}

export interface Sun {
  /** Draws one frame now, whether or not the loop is running. */
  draw(): void
  destroy(): void
}

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type)
  if (!s) return null
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.warn('sun shader:', gl.getShaderInfoLog(s))
    return null
  }
  return s
}

export function mountSun(canvas: HTMLCanvasElement, opts: SunOptions): Sun | null {
  const gl = opts.gl ?? canvas.getContext('webgl', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'low-power', preserveDrawingBuffer: false, failIfMajorPerformanceCaveat: true })
  if (!gl) return null
  const vs = compile(gl, gl.VERTEX_SHADER, VERT)
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG)
  if (!vs || !fs) return null
  const prog = gl.createProgram()!
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null
  gl.useProgram(prog)

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'a')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

  const uRes = gl.getUniformLocation(prog, 'uRes')
  const uTime = gl.getUniformLocation(prog, 'uTime')
  const uIgnite = gl.getUniformLocation(prog, 'uIgnite')
  const uSun = gl.getUniformLocation(prog, 'uSun')
  const uSpin = gl.getUniformLocation(prog, 'uSpin')
  gl.uniform3f(uSun, opts.center[0], opts.center[1], opts.radius)
  gl.uniform1f(gl.getUniformLocation(prog, 'uHalo'), opts.halo ?? 0)
  gl.uniform1f(uSpin, opts.spin ?? 0.012)
  gl.uniform1f(gl.getUniformLocation(prog, 'uDetail'), opts.detail ?? 1)

  const uLow = gl.getUniformLocation(prog, 'uLow')
  let level = 0
  function setLevel(n: number) {
    level = n
    gl!.uniform1f(uLow, LEVELS[n].low)
    canvas.dataset.level = String(n)
  }
  setLevel(level)

  const t0 = performance.now() - (opts.center[1] < 0 ? 40_000 : 0)
  return animateSun(canvas, opts, {
    scale: () => Math.sqrt(LEVELS[level].px),
    fps: () => LEVELS[level].fps,
    onSlow() { if (level < LEVELS.length - 1) setLevel(level + 1) },
    frame(w, h, still) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
        gl.uniform2f(uRes, w, h)
      }
      const t = still ? 25 : (performance.now() - t0) / 1000
      gl.uniform1f(uTime, t)
      gl.uniform1f(uIgnite, opts.ignite ? opts.ignite() : 1)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      opts.onFrame?.(t, canvas)
      return true
    },
    destroy() {
      gl.deleteBuffer(buf)
      gl.deleteProgram(prog)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
    },
  })
}
