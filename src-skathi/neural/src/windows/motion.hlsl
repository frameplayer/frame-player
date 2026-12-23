// The motion network's shaders, the same arithmetic as the Mac's (macos/motion.metal, which says why each is as it is).
// cs_5_0, whose typed views turn half floats into floats on any card.
SamplerState S : register(s0);

// ---- A frame to the small copy the network sees --------------------------------------------------------------------

cbuffer Small : register(b0) {
    int s_w, s_h, s_vw, s_vh;       // the network's picture, and the part of it the frame fills
    int s_taps;                     // on each side, for the area a small pixel stands for
    float s_scale, s_y0, s_ys, s_c0, s_cs, s_kr, s_kb;
    float s_cx, s_cy;               // where the colours sit, in pixels of the frame, against the middle of four
    float s_fw, s_fh;               // the frame's part of its textures, and one over their size
    float s_tw, s_th;
};
Texture2D<float> Luma : register(t0);
Texture2D<float2> Chroma : register(t1);
RWBuffer<float4> Picture : register(u0);
RWBuffer<float> Planes : register(u1);

// Past the frame its last line and column are repeated. Once for the shaders, and once in planes for the encoder.
[numthreads(8, 8, 1)]
void see(uint3 id : SV_DispatchThreadID) {
    int2 at = id.xy;
    float2 p = min(at, int2(s_vw, s_vh) - 1), size = float2(s_fw, s_fh), one = float2(s_tw, s_th), step = size / float2(s_vw, s_vh);
    float y = 0;
    float2 c = 0;
    [loop] for (int j = 0; j < s_taps; j++) [loop] for (int i = 0; i < s_taps; i++) {
        float2 q = (p + (float2(i, j) + .5) / s_taps) * step;
        // A tap half a pixel inside, so that nothing past a cropped frame's edge is read.
        q = clamp(q, .5, size - .5);
        y += Luma.SampleLevel(S, q * one, 0);
        c += Chroma.SampleLevel(S, (q + float2(s_cx, s_cy)) * one, 0);
    }
    y = (y / (s_taps * s_taps) * s_scale - s_y0) * s_ys;
    c = (c / (s_taps * s_taps) * s_scale - s_c0) * s_cs;
    float r = y + 2 * (1 - s_kr) * c.y, b = y + 2 * (1 - s_kb) * c.x;
    float3 v = saturate(float3(r, (y - s_kr * r - s_kb * b) / (1 - s_kr - s_kb), b));
    int n = at.y * s_w + at.x, plane = s_w * s_h;
    Picture[n] = float4(v, 1);
    Planes[n] = v.r;
    Planes[n + plane] = v.g;
    Planes[n + 2 * plane] = v.b;
}

// ---- Between the blocks --------------------------------------------------------------------------------------------

cbuffer Stage : register(b0) {
    int w, h;               // the network's picture
    int block;              // how many blocks have answered
    float time;
    int vw, vh;
};
// The blocks' answers, a pixel's channels together: 13 in four of these, the last block's 5 in two.
Buffer<float4> T0 : register(t0);
Buffer<float4> T1 : register(t1);
Buffer<float4> T2 : register(t2);
Buffer<float4> T3 : register(t3);
Buffer<float4> A : register(t4);
Buffer<float4> B : register(t5);
Buffer<float4> FA : register(t6);
Buffer<float4> FB : register(t7);

struct Tap {
    int4 at;
    float2 f;
};

// Four neighbours of a point in a picture of so many; past its edge the edge.
Tap tap(int2 size, float2 p) {
    p = clamp(p, 0, float2(size - 1));
    int2 i = int2(p), j = min(i + 1, size - 1);
    Tap k;
    k.at = int4(i.y * size.x + i.x, i.y * size.x + j.x, j.y * size.x + i.x, j.y * size.x + j.x);
    k.f = p - i;
    return k;
}

float4 at4(Buffer<float4> t, Tap k, int lanes, int lane) {
    int4 n = k.at * lanes + lane;
    return lerp(lerp(t[n.x], t[n.y], k.f.x), lerp(t[n.z], t[n.w], k.f.x), k.f.y);
}

// Where an answer of a block that sees the picture so much smaller is read.
Tap answer(int scale, float2 p) { return tap(int2(w, h) / scale, (p + .5) / scale - .5); }

// The motion at a pixel of the picture after `block` answers: every one adds to those before.
float4 motion(float2 p) {
    float4 sum = 0;
    if (block > 0) sum += at4(T0, answer(8, p), 4, 0) * 8;
    if (block > 1) sum += at4(T1, answer(4, p), 4, 0) * 4;
    if (block > 2) sum += at4(T2, answer(2, p), 4, 0) * 2;
    if (block > 3) sum += at4(T3, answer(1, p), 2, 0);
    return sum;
}

RWBuffer<float> Reads : register(u0);

// What the next block reads, at the size it reads it.
[numthreads(8, 8, 1)]
void gather(uint3 id : SV_DispatchThreadID) {
    int2 at = id.xy, small = int2(w, h) / (8 >> block);
    // The groups are of 8, and a row past the last is the first of the next plane.
    if (any(at >= small)) return;
    int scale = 8 >> block, n = scale == 1 ? 1 : 2, first = scale == 1 ? 0 : scale / 2 - 1;
    float3 a = 0, b = 0;
    float4 fa = 0, fb = 0, m0 = 0, m1 = 0, flow = 0;
    float m2 = 0;
    // PyTorch shrinks without smoothing: a pixel is the four in the middle of those it stands for.
    [loop] for (int j = 0; j < n; j++) [loop] for (int i = 0; i < n; i++) {
        int2 q = at * scale + first + int2(i, j);
        float2 p = q;
        [branch] if (block == 0) {
            int k = q.y * w + q.x;
            a += A[k].rgb, b += B[k].rgb, fa += FA[k], fb += FB[k];
        } else {
            float4 f = motion(p);
            Tap ka = tap(int2(w, h), p + f.xy), kb = tap(int2(w, h), p + f.zw);
            a += at4(A, ka, 1, 0).rgb, b += at4(B, kb, 1, 0).rgb, fa += at4(FA, ka, 1, 0), fb += at4(FB, kb, 1, 0);
            Tap l = answer(scale * 2, p);
            if (block == 1) m0 += at4(T0, l, 4, 1), m1 += at4(T0, l, 4, 2), m2 += at4(T0, l, 4, 3).x;
            else if (block == 2) m0 += at4(T1, l, 4, 1), m1 += at4(T1, l, 4, 2), m2 += at4(T1, l, 4, 3).x;
            else m0 += at4(T2, l, 4, 1), m1 += at4(T2, l, 4, 2), m2 += at4(T2, l, 4, 3).x;
            flow += f / scale;
        }
    }
    float v[28] = { a.x, a.y, a.z, b.x, b.y, b.z, fa.x, fa.y, fa.z, fa.w, fb.x, fb.y, fb.z, fb.w, 0,
                    m0.x, m0.y, m0.z, m0.w, m1.x, m1.y, m1.z, m1.w, m2, flow.x, flow.y, flow.z, flow.w };
    int channels = block == 0 ? 15 : 28, to = at.y * small.x + at.x;
    [loop] for (int c = 0; c < channels; c++) Reads[c * small.x * small.y + to] = c == 14 ? time : v[c] / (n * n);
}

RWTexture2D<float4> FlowOut : register(u0);
RWTexture2D<float> MaskOut : register(u1);

// The motion and the mask of all four, as textures of the part the frame fills.
[numthreads(8, 8, 1)]
void settle(uint3 id : SV_DispatchThreadID) {
    int2 at = id.xy;
    if (any(at >= int2(vw, vh))) return;
    FlowOut[at] = motion(at);
    MaskOut[at] = 1 / (1 + exp(-at4(T3, answer(1, at), 2, 1).x));
}

Texture2D<float4> Flow : register(t0);
// The blocks, those that moved, those that differ, 32 lightnesses of either frame, and the edges' sums: moved, and as
// they are.
RWBuffer<uint> Counts : register(u0);

// How the light runs across the four taps of a block. Held short, so that a lamp does not outweigh a dark room.
float2 edge(float4 l) {
    float2 g = float2(l.y + l.w - l.x - l.z, l.z + l.w - l.x - l.y) / 2;
    return g * min(1, .125 / max(length(g), 1e-6));
}

static const float BLACK = .01;

bool black(float4 l) { return min(min(l.x, l.y), min(l.z, l.w)) < BLACK; }

// Two edges against each other, and each against itself. The first may be below zero: two's complement adds up.
void add(int n, float2 g, float2 h) {
    InterlockedAdd(Counts[n], asuint(int(round(dot(g, h) * 1048576))));
    InterlockedAdd(Counts[n + 1], asuint(int(round(dot(g, g) * 1048576))));
    InterlockedAdd(Counts[n + 2], asuint(int(round(dot(h, h) * 1048576))));
}

// What the motion says of the two frames, a block of 4 by 4 pixels at a time: whether anything moved, whether the two
// still differ once moved to where they meet, how light each is, and whether their edges agree, moved and as they are.
[numthreads(8, 8, 1)]
void judge(uint3 id : SV_DispatchThreadID) {
    int2 at = id.xy, size = int2(w, h);
    if (any(at >= int2(vw, vh) / 4)) return;
    float2 p = float2(at) * 4 + 1.5;
    float4 f = Flow.SampleLevel(S, (p + .5) / float2(vw, vh), 0);
    const float3 luma = float3(.2126, .7152, .0722);
    float3 x = 0, y = 0, x0 = 0, y0 = 0;
    float4 l = 0, r = 0, l0 = 0, r0 = 0;
    [unroll] for (int i = 0; i < 4; i++) {
        float2 q = p + float2(i & 1 ? 1 : -1, i & 2 ? 1 : -1);
        float3 u = at4(A, tap(size, q + f.xy), 1, 0).rgb, v = at4(B, tap(size, q + f.zw), 1, 0).rgb;
        float3 u0 = at4(A, tap(size, q), 1, 0).rgb, v0 = at4(B, tap(size, q), 1, 0).rgb;
        x += u, y += v, x0 += u0, y0 += v0;
        l[i] = dot(u, luma), r[i] = dot(v, luma), l0[i] = dot(u0, luma), r0[i] = dot(v0, luma);
    }
    const float3 k = luma / 4;
    float3 d = abs(x - y) / 4;
    // Black in both is a letterbox, or a night: it agrees with itself whatever the film does. So does its edge.
    float3 most = max(x0, y0) / 4;
    if (max(most.r, max(most.g, most.b)) < BLACK) return;
    InterlockedAdd(Counts[0], 1);
    if (length(f.zw - f.xy) > .3) InterlockedAdd(Counts[1], 1);
    if (max(d.x, max(d.y, d.z)) > .1) InterlockedAdd(Counts[2], 1);
    InterlockedAdd(Counts[3 + clamp(int(dot(x0, k) * 32), 0, 31)], 1);
    InterlockedAdd(Counts[35 + clamp(int(dot(y0, k) * 32), 0, 31)], 1);
    if (!black(l) || !black(r)) add(67, edge(l), edge(r));
    if (!black(l0) || !black(r0)) add(70, edge(l0), edge(r0));
}

// ---- A frame between two -------------------------------------------------------------------------------------------

cbuffer Move : register(b0) {
    float m_w, m_h;         // the frame's part of its planes, in pixels of this plane
    float m_tw, m_th;       // one over the planes' size
    float m_t;
    float m_fx, m_fy;       // a small copy's pixel in pixels of this plane
};
Texture2D<float4> From : register(t0);
Texture2D<float4> To : register(t1);
Texture2D<float4> Way : register(t2);
Texture2D<float> Mask : register(t3);
RWTexture2D<unorm float4> Out : register(u0);

// Catmull-Rom in five taps, held within them: sharp, and without a halo.
float4 sharp(Texture2D<float4> t, float2 p) {
    float2 c = floor(p - .5) + .5, f = p - c;
    float2 w0 = f * (-.5 + f * (1 - .5 * f)), w1 = 1 + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2 - 1.5 * f)), w3 = f * f * (-.5 + .5 * f);
    float2 k12 = w1 + w2, one = float2(m_tw, m_th), last = float2(m_w, m_h) - .5;
    float2 a = clamp(c - 1, .5, last) * one, b = clamp(c + w2 / k12, .5, last) * one, d = clamp(c + 2, .5, last) * one;
    float4 v = t.SampleLevel(S, b, 0), n = t.SampleLevel(S, float2(b.x, a.y), 0), s = t.SampleLevel(S, float2(b.x, d.y), 0);
    float4 l = t.SampleLevel(S, float2(a.x, b.y), 0), r = t.SampleLevel(S, float2(d.x, b.y), 0);
    float k = k12.x * k12.y, kn = k12.x * w0.y, ks = k12.x * w3.y, kl = w0.x * k12.y, kr = w3.x * k12.y;
    return clamp((v * k + n * kn + s * ks + l * kl + r * kr) / (k + kn + ks + kl + kr), min(v, min(min(n, s), min(l, r))), max(v, max(max(n, s), max(l, r))));
}

// One plane. The motion was found for the middle, so it is stretched to the time asked for, and the mask with it.
[numthreads(8, 8, 1)]
void move(uint3 id : SV_DispatchThreadID) {
    float2 p = float2(id.xy) + .5, q = p / float2(m_w, m_h);
    float4 f = Way.SampleLevel(S, q, 0) * float4(m_fx, m_fy, m_fx, m_fy);
    float k = Mask.SampleLevel(S, q, 0), x = k * (1 - m_t), y = (1 - k) * m_t;
    k = x + y > 1e-6 ? x / (x + y) : 1 - m_t;
    Out[id.xy] = lerp(sharp(To, p + f.zw * (2 * (1 - m_t))), sharp(From, p + f.xy * (2 * m_t)), k);
}
