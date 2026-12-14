// The onboarding backdrop from a clip (docs/onboarding-star.md): a star rendered beforehand
// (onboarding-star.mp4, the disc in its middle) placed in the window, with the surface's finest layer
// and the far light drawn here.
//
// The clip never meets the window's edge as a rectangle: it is faded out along an ellipse inside
// its frame, and what is outside of it is this shader's own halo, which has no end. So a window of any
// shape shows the whole picture with no bars and nothing cut off by scaling.
//
// Laid out as onboarding-sun.glsl is (the same parameters, the same unit counted from the window's
// middle), so the frame held through a fullscreen transition is the one the next size draws.
//
// The star is `star.slang` of skathi-shader-collections (MIT), rendered offline.

//!PARAM sun_x
//!DESC centre, right of the window's middle, in the unit sun_r is in
//!TYPE float
//!MINIMUM -3.0
//!MAXIMUM 3.0
0.0

//!PARAM sun_y
//!DESC centre, above the window's middle, in the unit sun_r is in
//!TYPE float
//!MINIMUM -3.0
//!MAXIMUM 3.0
0.02

//!PARAM sun_r
//!DESC radius, in heights of the window, or of a 4:3 box across it where the window is narrower
//!TYPE float
//!MINIMUM 0.05
//!MAXIMUM 3.0
0.37

//!PARAM sun_glow
//!DESC strength of the wide halo around the disc
//!TYPE float
//!MINIMUM 0.0
//!MAXIMUM 4.0
1.0

//!PARAM sun_detail
//!DESC unused here: the clip's detail is its own (the demo sets it for every backdrop)
//!TYPE float
//!MINIMUM 0.25
//!MAXIMUM 4.0
1.0

//!PARAM sun_fps
//!DESC the source's frame rate: what one count of `frame` is worth
//!TYPE float
//!MINIMUM 1.0
//!MAXIMUM 240.0
30.0

//!PARAM sun_kindle
//!DESC seconds the light takes to spread from the centre to the limb; 0 starts lit
//!TYPE float
//!MINIMUM 0.0
//!MAXIMUM 20.0
2.5

//!PARAM sun_freeze
//!DESC a fixed time in seconds instead of the clock, for the kindling; negative: the clock
//!TYPE float
//!MINIMUM -1.0
//!MAXIMUM 100000.0
-1.0

//!PARAM sun_red
//!DESC how far the clip's amber goes towards the red-orange of onboarding-sun.glsl: 0 as rendered, 1 its mean colour
//!TYPE float
//!MINIMUM 0.0
//!MAXIMUM 1.5
0.7

//!HOOK MAIN
//!BIND HOOKED
//!WIDTH OUTPUT.w
//!HEIGHT OUTPUT.h
//!DESC onboarding star: the clip placed, and the far light, per window pixel

// The clip's half width and half height in radii of the disc (2368x2072, the disc 740 px in radius).
const vec2 CLIP_HALF = vec2(1.6, 1.4);

float hash1(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
vec3 hash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
// Value noise, -1..1.
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return 2.0 * mix(mix(mix(hash1(i), hash1(i + vec3(1, 0, 0)), f.x),
                       mix(hash1(i + vec3(0, 1, 0)), hash1(i + vec3(1, 1, 0)), f.x), f.y),
                   mix(mix(hash1(i + vec3(0, 0, 1)), hash1(i + vec3(1, 0, 1)), f.x),
                       mix(hash1(i + vec3(0, 1, 1)), hash1(i + vec3(1, 1, 1)), f.x), f.y), f.z) - 1.0;
}

// The finest layer of the surface: convection cells with dark lanes between them. Left out of the
// clip and drawn here: it is a few pixels across and never still, so it was most of the clip's bytes
// and the first thing the codec smoothed away, and in a fullscreen window it was scaled up as well.
// Here it is as sharp as the window, whatever its size. `px` is one window pixel in radii.
float cells(vec3 n, float t, float px) {
  float foot = 106.0 * px / max(0.18, sqrt(n.z));
  float seen = 1.0 - smoothstep(0.33, 1.05, foot);
  if (seen <= 0.0) return 0.0;
  vec3 drift = t * vec3(0.5, 0.28, -0.38);
  vec3 p = n * 106.0 + drift;
  vec3 q = n * 30.0 + drift * 0.6;
  p += 0.45 * vec3(vnoise(q), vnoise(q.yzx + 7.13), vnoise(q.zxy - 2.47));
  vec3 i = floor(p), f = p - i;
  float f1 = 9.0, f2 = 9.0;
  for (int x = -1; x <= 1; x++)
    for (int y = -1; y <= 1; y++)
      for (int z = -1; z <= 1; z++) {
        vec3 c = vec3(x, y, z);
        vec3 d = c + 0.04 + 0.92 * hash3(i + c + 200.0) - f;
        float dd = dot(d, d);
        if (dd < f1) { f2 = f1; f1 = dd; } else if (dd < f2) f2 = dd;
      }
  f1 = sqrt(f1); f2 = sqrt(f2);
  float lanes = 1.0 - smoothstep(0.0, 0.2 + 0.2 * foot, f2 - f1);
  float grain = 0.38 - lanes + 0.52 * (0.25 - f1 * f1);
  return (0.17 * grain + 0.09 * vnoise(n * 190.0 + drift * 1.6)) * seen;
}

// The clip enlarged by Catmull-Rom: bilinear is soft at the size a fullscreen window needs.
vec3 clipAt(vec2 uv) {
  vec2 size = HOOKED_size, at = uv * size - 0.5, i = floor(at), f = at - i;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 wm = w1 + w2;
  vec2 a = (i - 0.5) / size, b = (i + 0.5 + w2 / wm) / size, c = (i + 2.5) / size;
#define AT(x, y) textureLod(HOOKED_raw, vec2(x, y), 0.0).rgb
  vec3 sum = AT(b.x, b.y) * wm.x * wm.y
           + AT(a.x, b.y) * w0.x * wm.y + AT(c.x, b.y) * w3.x * wm.y
           + AT(b.x, a.y) * wm.x * w0.y + AT(b.x, c.y) * wm.x * w3.y;
  float w = wm.x * wm.y + (w0.x + w3.x) * wm.y + wm.x * (w0.y + w3.y);
  return max(sum / w, vec3(0.0)) * HOOKED_mul;
}

vec4 hook() {
  vec2 res = target_size;
  vec2 frag = vec2(HOOKED_pos.x, 1.0 - HOOKED_pos.y) * res;
  float unit = min(res.y, res.x * 0.75);
  float rpx = sun_r * unit;
  vec2 p = (frag - (0.5 * res + vec2(sun_x, sun_y) * unit)) / rpx;
  float r = length(p);
  float t = sun_freeze >= 0.0 ? sun_freeze : float(frame) / sun_fps;
  float ig = sun_kindle > 0.0 ? clamp(t / sun_kindle, 0.0, 1.0) : 1.0;
  ig = ig * ig * (3.0 - 2.0 * ig);
  float rim = smoothstep(0.35, 0.65, ig) * ig;

  vec3 col = vec3(0.0);
  // Where the clip ends in this direction: an ellipse just inside its rectangle.
  float edge = r / max(length(p / (CLIP_HALF - 0.02)), 1e-4);
  if (r < edge) {
    vec2 uv = 0.5 + vec2(0.5, -0.5) * p / CLIP_HALF;
    vec3 clip = clipAt(uv);
    if (r < 1.0) {
      float z = sqrt(1.0 - r * r);
      float g = cells(vec3(p, z), t, 1.0 / rpx) * (1.0 - 0.95 * smoothstep(0.58, 0.85, clip.g));
      g *= smoothstep(0.0, 0.2, z);
      // As the render's own: in the tone-mapped picture red moves least and blue most.
      clip *= exp(g * vec3(0.3, 1.0, 1.8));
    }
    // Towards the other sun's palette: less green above all. The white-hot regions keep most of their
    // own colour, or they would turn pink.
    vec3 red = clip * mix(vec3(0.95, 0.67, 0.88), vec3(1.0), 0.8 * smoothstep(0.7, 0.97, clip.g));
    clip = max(mix(clip, red, sun_red), vec3(0.0));
    // The light arrives from the middle out; past the limb with the corona.
    float lit = mix(0.06, 1.0, ig) * smoothstep(0.0, 0.35, ig * 1.35 - r * 0.35 + 0.02);
    clip *= r < 1.0 ? lit : min(lit, rim);
    // Dim light is red light: plain scaling leaves the hot regions grey and the disc olive.
    clip *= mix(vec3(1.0, 0.45, 0.2), vec3(1.0), smoothstep(0.0, 1.0, lit));
    // A long fade: a short one shows as a ring where the clip's own glow gives way to the halo.
    float f = clamp((edge - r) / (edge - 1.0), 0.0, 1.0);
    col = clip * f * f * (3.0 - 2.0 * f);
  }

  // The far light: onboarding-sun.glsl's two terms, under the clip's own corona and past it.
  float d = max(r - 1.0, 0.0);
  float near = exp(-d * 1.7);
  float far = 1.0 / (1.0 + d * d * 1.4);
  vec3 halo = vec3(0.95, 0.36, 0.11) * near * 0.16 + vec3(0.62, 0.13, 0.035) * far * 0.115;
  // Grows in over the first half radius, where the clip has light of its own.
  col += halo * sun_glow * rim * smoothstep(-0.01, 0.25, r - 1.0);

  // A grain of one 8-bit step, so the long falloff does not band.
  vec2 gp = HOOKED_pos * res;
  vec3 g1 = fract(vec3(gp.xyx) * 0.1031);
  g1 += dot(g1, g1.yzx + 33.33);
  float n1 = fract((g1.x + g1.y) * g1.z);
  vec3 g2 = fract(vec3(gp.yxy) * vec3(0.1030, 0.0973, 0.1099));
  g2 += dot(g2, g2.yzx + 19.19);
  float n2 = fract((g2.x + g2.y) * g2.z);
  col += (n1 + n2 - 1.0) / 255.0;
  return vec4(max(col, vec3(0.0)), 1.0);
}
