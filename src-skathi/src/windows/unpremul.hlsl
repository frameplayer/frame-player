// The overlay's un-premultiply pass (mpv.rs `Unpremul`): no sampler, no constants.
Texture2D<float4> src : register(t0);
float4 vs(uint id : SV_VertexID) : SV_Position {
    float2 uv = float2((id << 1) & 2, id & 2);
    return float4(uv * float2(2, -2) + float2(-1, 1), 0, 1);
}
float4 ps(float4 pos : SV_Position) : SV_Target {
    float4 c = src.Load(int3(pos.xy, 0));
    if (c.a <= 0) return float4(0, 0, 0, 0);
    c.rgb = saturate(c.rgb / c.a);
    return c;
}
