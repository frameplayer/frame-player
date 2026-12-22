// The two passes round a network, the same arithmetic as the Mac's (macos/engine.m): a 4:2:0 picture into planar
// RGB, and planar RGB of twice the size into 10-bit 4:2:0. cs_5_0, whose typed views turn half floats into floats
// on any card.
cbuffer Args : register(b0) {
    int2 size;       // of the source picture
    int2 net;        // of what the network reads: the same, or one more where it is odd
    int left, top;   // whether the colour samples sit on the first of each two columns, and rows
    float scale, y0, ys, c0, cs, kr, kb;
};
Texture2D<float> LumaIn : register(t0);
Texture2D<float2> ChromaIn : register(t1);
Buffer<float> NetOut : register(t2);
RWBuffer<float> NetIn : register(u0);
RWTexture2D<unorm float> LumaOut : register(u1);
RWTexture2D<unorm float2> ChromaOut : register(u2);

// Beyond the picture the last line is repeated, for a picture of an odd size.
[numthreads(8, 8, 1)]
void before(uint3 id : SV_DispatchThreadID) {
    int2 at = id.xy;
    if (any(at >= net)) return;
    int2 p = min(at, size - 1);
    float y = (LumaIn[p] * scale - y0) * ys;
    float2 c = p * .5 + float2(left ? 0 : -.25, top ? 0 : -.25);
    int2 last = (size + 1) / 2 - 1, i = int2(floor(c));
    float2 f = c - i;
    int2 lo = clamp(i, 0, last), hi = clamp(i + 1, 0, last);
    float2 v = lerp(lerp(ChromaIn[lo], ChromaIn[int2(hi.x, lo.y)], f.x), lerp(ChromaIn[int2(lo.x, hi.y)], ChromaIn[hi], f.x), f.y);
    v = (v * scale - c0) * cs;
    float r = y + 2 * (1 - kr) * v.y, b = y + 2 * (1 - kb) * v.x;
    float g = (y - kr * r - kb * b) / (1 - kr - kb);
    int plane = net.x * net.y, n = at.y * net.x + at.x;
    NetIn[n] = saturate(r);
    NetIn[n + plane] = saturate(g);
    NetIn[n + 2 * plane] = saturate(b);
}

float3 Rgb(int2 p) {
    p = clamp(p, 0, size * 2 - 1);
    int plane = net.x * net.y * 4, n = p.y * net.x * 2 + p.x;
    return saturate(float3(NetOut[n], NetOut[n + plane], NetOut[n + 2 * plane]));
}

// 10 bits lie at the top of 16.
float Code(float v) { return floor(v + .5) * 64 / 65535; }

// One colour sample and the four pixels round it at a time.
[numthreads(8, 8, 1)]
void after(uint3 id : SV_DispatchThreadID) {
    int2 at = id.xy;
    if (any(at >= size)) return;
    const float3 k = float3(kr, 1 - kr - kb, kb);
    int2 p = at * 2;
    float3 sum = 0;
    [unroll] for (int y = -1; y < 2; y++) [unroll] for (int x = -1; x < 2; x++) {
        if ((x < 0 && !left) || (y < 0 && !top)) continue;
        float3 c = Rgb(p + int2(x, y));
        sum += c * (left ? (x == 0 ? .5 : .25) : .5) * (top ? (y == 0 ? .5 : .25) : .5);
        if (x >= 0 && y >= 0) LumaOut[p + int2(x, y)] = Code(64 + 876 * dot(c, k));
    }
    float l = dot(sum, k);
    ChromaOut[at] = float2(Code(512 + 896 * (sum.b - l) / (2 * (1 - kb))), Code(512 + 896 * (sum.r - l) / (2 * (1 - kr))));
}
