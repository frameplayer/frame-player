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
