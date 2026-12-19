// The strip of an HDR10 picture behind the glass, as 8-bit sRGB (backdrop.rs `PqPass`).
Texture2D<float4> src : register(t0);
cbuffer C : register(b0) { float sdr_nits; float top; float left; float pad; };
float4 vs(uint id : SV_VertexID) : SV_Position {
    float2 u = float2((id << 1) & 2, id & 2);
    return float4(u * float2(2., -2.) + float2(-1., 1.), 0., 1.);
}
float3 pq_to_nits(float3 e) {
    const float m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
    float3 p = pow(saturate(e), 1. / m2);
    return pow(max(p - c1, 0.) / (c2 - c3 * p), 1. / m1) * 10000.;
}
float3 bt2020_to_709(float3 c) {
    return float3(dot(c, float3(1.6605, -0.5876, -0.0728)),
                  dot(c, float3(-0.1246, 1.1329, -0.0083)),
                  dot(c, float3(-0.0182, -0.1006, 1.1187)));
}
// SDR from extended linear: identity to 0.8, then a shoulder that reaches 1.0 at infinity, on the largest channel
// so hues hold.
float3 to_sdr(float3 c) {
    c = max(c, 0.);
    float m = max(max(c.r, c.g), c.b);
    if (m <= 0.8) return c;
    float k = 0.8 + 0.2 * (1. - exp(-(m - 0.8) / 0.2));
    return c * (k / m);
}
float3 linear_to_srgb(float3 c) {
    return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1. / 2.4) - 0.055;
}
float4 ps(float4 p : SV_Position) : SV_Target {
    float3 e = src.Load(int3(p.xy + float2(left, top), 0)).rgb;
    float3 lin = bt2020_to_709(pq_to_nits(e) / max(sdr_nits, 1.));
    return float4(linear_to_srgb(to_sdr(lin)), 1.);
}
