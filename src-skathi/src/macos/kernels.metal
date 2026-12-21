// The host's own Metal kernels, compiled by build.rs into one library that the executable carries
// (metal_library.m): nothing is compiled at start.
#include <metal_stdlib>
using namespace metal;

// The overlay's un-premultiply pass (unpremul.m).
static half3 enc(half3 l) {
  float3 c = clamp(float3(l), 0.0, 1.0);
  return half3(select(1.055 * pow(c, 1.0 / 2.4) - 0.055, 12.92 * c, c <= 0.0031308));
}
static half4 fix(half4 c, uint mode) {
  if (c.a <= 0.0h) return half4(0.0h);
  if (c.a < 1.0h) c.rgb = c.rgb / c.a;
  if (mode & 1u) c.rgb = enc(c.rgb);
  return c;
}
kernel void unpremul(texture2d<half, access::read_write> t [[texture(0)]],
                     constant uint2 &p [[buffer(0)]],
                     uint2 g [[thread_position_in_grid]]) {
  if (g.x >= t.get_width() || g.y >= t.get_height()) return;
  half4 c = t.read(g);
  if (c.a < 1.0h || (p.y & 1u)) t.write(fix(c, p.y), g);
}
kernel void band(texture2d<half, access::read> s [[texture(0)]],
                 texture2d<half, access::write> d [[texture(1)]],
                 constant uint2 &p [[buffer(0)]],
                 uint2 g [[thread_position_in_grid]]) {
  if (g.x >= d.get_width() || g.y >= d.get_height()) return;
  d.write(fix(s.read(uint2(g.x, g.y + p.x)), p.y), g);
}
kernel void scan(texture2d<half, access::read> s [[texture(0)]],
                 device atomic_uint *box [[buffer(0)]],
                 uint2 g [[thread_position_in_grid]]) {
  if (g.x >= s.get_width() || g.y >= s.get_height()) return;
  if (s.read(g).a > 0.0h) {
    atomic_fetch_min_explicit(&box[0], g.y, memory_order_relaxed);
    atomic_fetch_max_explicit(&box[1], g.y, memory_order_relaxed);
  }
}

// The strip of an HDR picture behind the glass, PQ to 8-bit sRGB (backdrop.m).
static float3 pq_to_nits(float3 e) {
  const float m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
  float3 p = pow(clamp(e, 0., 1.), 1. / m2);
  return pow(max(p - c1, 0.) / (c2 - c3 * p), 1. / m1) * 10000.;
}
static float3 bt2020_to_709(float3 c) {
  return float3(dot(c, float3(1.6605, -0.5876, -0.0728)),
                dot(c, float3(-0.1246, 1.1329, -0.0083)),
                dot(c, float3(-0.0182, -0.1006, 1.1187)));
}
static float3 to_sdr(float3 c) {
  c = max(c, 0.);
  float m = max(max(c.r, c.g), c.b);
  if (m <= 0.8) return c;
  float k = 0.8 + 0.2 * (1. - exp(-(m - 0.8) / 0.2));
  return c * (k / m);
}
static float3 linear_to_srgb(float3 c) {
  return select(1.055 * pow(c, 1. / 2.4) - 0.055, c * 12.92, c <= 0.0031308);
}
// dst is the strip; it starts `top` rows down the drawable.
kernel void fp_pq_to_srgb(texture2d<float, access::read> src [[texture(0)]],
                          texture2d<float, access::write> dst [[texture(1)]],
                          constant uint &top [[buffer(0)]],
                          uint2 at [[thread_position_in_grid]]) {
  if (at.x >= dst.get_width() || at.y >= dst.get_height()) return;
  float3 lin = bt2020_to_709(pq_to_nits(src.read(uint2(at.x, at.y + top)).rgb) / 100.);
  dst.write(float4(linear_to_srgb(saturate(to_sdr(lin))), 1.), at);
}

// The scrub engine's picture (scrub.m), in the colours mpv gives the same frame. `scrub.rs` `Look` is this struct.
struct ScrubLook {
  float4 rgb[3];        // rows: red, green, blue from (y, cb, cr, 1)
  float4 primaries[3];  // rows, on linear light
  float4 crop;          // the part of the picture shown: x, y, w, h, 0 to 1
  float2 colour;        // where the colour planes' samples lie, in their own texels
  float gamma;          // the viewer's, as an exponent
  uint turns;           // quarter turns clockwise
  uint curve;           // 0 as coded, 1 as the system draws SDR, 2 other primaries
};
struct ScrubCorner {
  float4 at [[position]];
  float2 uv;
};
vertex ScrubCorner scrub_corners(uint i [[vertex_id]]) {
  float2 uv = float2(i & 1, i >> 1);
  return {float4(uv.x * 2. - 1., 1. - uv.y * 2., 0., 1.), uv};
}
// Catmull-Rom from nine filtered reads: a picture made larger keeps the edges mpv's scaler gives it.
static float4 smooth_read(texture2d<float> t, sampler s, float2 uv) {
  float2 size = float2(t.get_width(), t.get_height());
  float2 p = uv * size, c = floor(p - .5) + .5, f = p - c;
  float2 w0 = f * (-.5 + f * (1. - .5 * f)), w1 = 1. + f * f * (-2.5 + 1.5 * f);
  float2 w2 = f * (.5 + f * (2. - 1.5 * f)), w3 = f * f * (-.5 + .5 * f);
  float2 w12 = w1 + w2;
  float2 x[3] = {(c - 1.) / size, (c + w2 / w12) / size, (c + 2.) / size}, w[3] = {w0, w12, w3};
  float4 sum = 0.;
  for (int j = 0; j < 3; j++)
    for (int i = 0; i < 3; i++) sum += t.sample(s, float2(x[i].x, x[j].y)) * w[i].x * w[j].y;
  return sum;
}
fragment float4 scrub_picture(ScrubCorner in [[stage_in]],
                              texture2d<float> luma [[texture(0)]],
                              texture2d<float> colour [[texture(1)]],
                              constant ScrubLook &look [[buffer(0)]]) {
  constexpr sampler s(filter::linear, address::clamp_to_edge);
  float2 uv = in.uv;
  switch (look.turns & 3u) {
    case 1: uv = float2(uv.y, 1. - uv.x); break;
    case 2: uv = 1. - uv; break;
    case 3: uv = float2(1. - uv.y, uv.x); break;
  }
  uv = look.crop.xy + uv * look.crop.zw;
  float2 size = float2(luma.get_width(), luma.get_height());
  float2 dx = dfdx(uv), dy = dfdy(uv);
  // The picture's pixels in one of the screen's.
  float2 step = max(abs(dx), abs(dy)) * size;
  float y;
  if (max(step.x, step.y) < 1.) {
    y = smooth_read(luma, s, uv).r;
  } else {
    // Made smaller: every pixel under this one counts.
    int2 n = clamp(int2(ceil(step)), 1, 6);
    y = 0.;
    for (int j = 0; j < n.y; j++)
      for (int i = 0; i < n.x; i++) y += luma.sample(s, uv + ((float2(i, j) + .5) / float2(n) - .5) * step / size).r;
    y /= float(n.x * n.y);
  }
  float2 c = colour.sample(s, uv + look.colour / float2(colour.get_width(), colour.get_height())).rg;
  float4 v = float4(y, c, 1.);
  float3 rgb = float3(dot(look.rgb[0], v), dot(look.rgb[1], v), dot(look.rgb[2], v));
  if (look.gamma != 1.) rgb = pow(max(rgb, 0.), look.gamma);
  if (look.curve == 1u || look.curve == 2u) {
    float4 l = float4(pow(max(rgb, 0.), look.curve == 1u ? 2.2 : 2.4), 1.);
    float3 lin = max(float3(dot(look.primaries[0], l), dot(look.primaries[1], l), dot(look.primaries[2], l)), 0.);
    rgb = look.curve == 1u ? linear_to_srgb(lin) : pow(lin, 1. / 2.4);
  }
  return float4(clamp(rgb, 0., 1.), 1.);
}
