// The motion network's shaders, compiled when the filter is opened (motion.m).
#include <metal_stdlib>
using namespace metal;

constexpr sampler S(filter::linear, address::clamp_to_edge);

// ---- A frame to the small copy the network sees --------------------------------------------------------------------

struct Small {
    int w, h, vw, vh;       // the network's picture, and the part of it the frame fills
    int taps;               // on each side, for the area a small pixel stands for
    float scale, y0, ys, c0, cs, kr, kb;
    float cx, cy;           // where the colours sit, in pixels of the frame, against the middle of four
    float fw, fh;           // the frame's part of its textures, and one over their size
    float tw, th;
};

// Past the frame its last line and column are repeated.
kernel void see(texture2d<float> luma [[texture(0)]], texture2d<float> chroma [[texture(1)]], device half4 *out [[buffer(0)]],
                constant Small &a [[buffer(1)]], uint2 at [[thread_position_in_grid]]) {
    float2 p = float2(min(int2(at), int2(a.vw, a.vh) - 1)), step = float2(a.fw / a.vw, a.fh / a.vh);
    float y = 0;
    float2 c = 0;
    for (int j = 0; j < a.taps; j++) for (int i = 0; i < a.taps; i++) {
        float2 q = (p + (float2(i, j) + .5) / a.taps) * step;
        // A tap half a pixel inside, so that nothing past a cropped frame's edge is read.
        q = clamp(q, .5, float2(a.fw, a.fh) - .5);
        y += luma.sample(S, q * float2(a.tw, a.th)).r;
        c += chroma.sample(S, (q + float2(a.cx, a.cy)) * float2(a.tw, a.th)).rg;
    }
    y = (y / (a.taps * a.taps) * a.scale - a.y0) * a.ys;
    c = (c / (a.taps * a.taps) * a.scale - a.c0) * a.cs;
    float r = y + 2 * (1 - a.kr) * c.y, b = y + 2 * (1 - a.kb) * c.x;
    out[at.y * uint(a.w) + at.x] = half4(half3(saturate(float3(r, (y - a.kr * r - a.kb * b) / (1 - a.kr - a.kb), b))), 1);
}

// ---- Between the blocks --------------------------------------------------------------------------------------------

struct Stage {
    int w, h;               // the network's picture
    int block;              // how many blocks have answered
    float time;
    int vw, vh;
};

constant int SCALE[4] = {8, 4, 2, 1};

struct Tap {
    int a, b, c, d;
    float u, v;
};

// Four neighbours of a point in a picture of w by h; past its edge the edge.
static Tap tap(int w, int h, float2 p) {
    p = clamp(p, 0, float2(w - 1, h - 1));
    int2 i = int2(p), j = min(i + 1, int2(w, h) - 1);
    return {i.y * w + i.x, i.y * w + j.x, j.y * w + i.x, j.y * w + j.x, p.x - i.x, p.y - i.y};
}

static float4 at4(device const half4 *t, Tap k) {
    return mix(mix(float4(t[k.a]), float4(t[k.b]), k.u), mix(float4(t[k.c]), float4(t[k.d]), k.u), k.v);
}

// n values of an answer from channel c on, enlarged to the picture.
static void answer(device const half *t, int scale, int channels, constant Stage &s, float2 p, int c, int n, thread float *out) {
    Tap k = tap(s.w / scale, s.h / scale, (p + .5) / scale - .5);
    for (int i = 0; i < n; i++) {
        float l = mix(float(t[k.a * channels + c + i]), float(t[k.b * channels + c + i]), k.u);
        float r = mix(float(t[k.c * channels + c + i]), float(t[k.d * channels + c + i]), k.u);
        out[i] = mix(l, r, k.v);
    }
}

#define ANSWERS device const half *t0 [[buffer(1)]], device const half *t1 [[buffer(2)]], device const half *t2 [[buffer(3)]], device const half *t3 [[buffer(4)]]

static device const half *pick(int n, device const half *t0, device const half *t1, device const half *t2, device const half *t3) {
    return n == 0 ? t0 : n == 1 ? t1 : n == 2 ? t2 : t3;
}

// The motion at a pixel of the picture after `block` answers: every one adds to those before.
static float4 motion(constant Stage &s, float2 p, device const half *t0, device const half *t1, device const half *t2, device const half *t3) {
    float4 sum = 0;
    for (int n = 0; n < s.block; n++) {
        float f[4];
        answer(pick(n, t0, t1, t2, t3), SCALE[n], n == 3 ? 5 : 13, s, p, 0, 4, f);
        sum += float4(f[0], f[1], f[2], f[3]) * SCALE[n];
    }
    return sum;
}

// What the next block reads, at the size it reads it.
kernel void gather(device half *out [[buffer(0)]], ANSWERS, device const half4 *a [[buffer(5)]], device const half4 *b [[buffer(6)]],
                   device const half4 *fa [[buffer(7)]], device const half4 *fb [[buffer(8)]], constant Stage &s [[buffer(9)]],
                   uint2 at [[thread_position_in_grid]]) {
    int scale = SCALE[s.block], n = scale == 1 ? 1 : 2, first = scale == 1 ? 0 : scale / 2 - 1;
    float v[28] = {0};
    // PyTorch shrinks without smoothing: a pixel is the four in the middle of those it stands for.
    for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
        int2 q = int2(at) * scale + first + int2(i, j);
        float2 p = float2(q);
        float4 A, B, FA, FB, f = 0;
        float more[9];
        if (s.block == 0) {
            int k = q.y * s.w + q.x;
            A = float4(a[k]), B = float4(b[k]), FA = float4(fa[k]), FB = float4(fb[k]);
        } else {
            f = motion(s, p, t0, t1, t2, t3);
            Tap ka = tap(s.w, s.h, p + f.xy), kb = tap(s.w, s.h, p + f.zw);
            A = at4(a, ka), B = at4(b, kb), FA = at4(fa, ka), FB = at4(fb, kb);
            answer(pick(s.block - 1, t0, t1, t2, t3), SCALE[s.block - 1], 13, s, p, 4, 9, more);
        }
        for (int c = 0; c < 3; c++) v[c] += A[c], v[3 + c] += B[c];
        for (int c = 0; c < 4; c++) v[6 + c] += FA[c], v[10 + c] += FB[c];
        if (s.block > 0) {
            for (int c = 0; c < 9; c++) v[15 + c] += more[c];
            for (int c = 0; c < 4; c++) v[24 + c] += f[c] / scale;
        }
    }
    int channels = s.block == 0 ? 15 : 28;
    device half *to = out + (int(at.y) * (s.w / scale) + int(at.x)) * channels;
    for (int c = 0; c < channels; c++) to[c] = c == 14 ? half(s.time) : half(v[c] / (n * n));
}

// The motion and the mask of all four, as textures of the part the frame fills.
kernel void settle(texture2d<half, access::write> flow [[texture(0)]], texture2d<half, access::write> mask [[texture(1)]], ANSWERS,
                   constant Stage &s [[buffer(9)]], uint2 at [[thread_position_in_grid]]) {
    float2 p = float2(at);
    float m;
    answer(t3, 1, 5, s, p, 4, 1, &m);
    flow.write(half4(motion(s, p, t0, t1, t2, t3)), at);
    mask.write(half4(half(1 / (1 + exp(-m)))), at);
}

struct Counts {
    atomic_uint blocks, moved, apart, a[32], b[32];
    atomic_int moving[3], still[3];
};

// How the light runs across the four taps of a block. Held short, so that a lamp does not outweigh a dark room.
static float2 edge(thread const float *l) {
    float2 g = float2(l[1] + l[3] - l[0] - l[2], l[2] + l[3] - l[0] - l[1]) / 2;
    return g * min(1.f, .125 / max(length(g), 1e-6));
}

constant float BLACK = .01;

// One tap is enough: a block across the edge of a letterbox is half picture, and that edge is in every frame.
static bool black(thread const float *l) {
    return min(min(l[0], l[1]), min(l[2], l[3])) < BLACK;
}

// Two edges against each other, and each against itself. A block adds 16384 at most, so the 57600 of 720 lines fit.
static void add(device atomic_int *n, float2 g, float2 h) {
    atomic_fetch_add_explicit(&n[0], int(rint(dot(g, h) * 1048576)), memory_order_relaxed);
    atomic_fetch_add_explicit(&n[1], int(rint(dot(g, g) * 1048576)), memory_order_relaxed);
    atomic_fetch_add_explicit(&n[2], int(rint(dot(h, h) * 1048576)), memory_order_relaxed);
}

// What the motion says of the two frames, a block of 4 by 4 pixels at a time: whether anything moved, whether the two
// still differ once moved to where they meet, how light each is, and whether their edges agree, moved and as they are.
kernel void judge(texture2d<float> flow [[texture(0)]], device Counts &n [[buffer(0)]], device const half4 *a [[buffer(5)]],
                  device const half4 *b [[buffer(6)]], constant Stage &s [[buffer(9)]], uint2 at [[thread_position_in_grid]]) {
    float2 p = float2(at) * 4 + 1.5;
    float4 f = flow.sample(S, (p + .5) / float2(s.vw, s.vh));
    const float3 luma = float3(.2126, .7152, .0722);
    float3 x = 0, y = 0, x0 = 0, y0 = 0;
    float l[4], r[4], l0[4], r0[4];
    for (int i = 0; i < 4; i++) {
        float2 q = p + float2(i & 1 ? 1 : -1, i & 2 ? 1 : -1);
        float3 u = at4(a, tap(s.w, s.h, q + f.xy)).rgb, v = at4(b, tap(s.w, s.h, q + f.zw)).rgb;
        float3 u0 = at4(a, tap(s.w, s.h, q)).rgb, v0 = at4(b, tap(s.w, s.h, q)).rgb;
        x += u, y += v, x0 += u0, y0 += v0;
        l[i] = dot(u, luma), r[i] = dot(v, luma), l0[i] = dot(u0, luma), r0[i] = dot(v0, luma);
    }
    const float3 k = luma / 4;
    float3 d = abs(x - y) / 4;
    // Black in both is a letterbox, or a night: it agrees with itself whatever the film does. So does its edge.
    if (max3(max(x0.r, y0.r), max(x0.g, y0.g), max(x0.b, y0.b)) / 4 < BLACK) return;
    atomic_fetch_add_explicit(&n.blocks, 1, memory_order_relaxed);
    if (length(f.zw - f.xy) > .3) atomic_fetch_add_explicit(&n.moved, 1, memory_order_relaxed);
    if (max(d.x, max(d.y, d.z)) > .1) atomic_fetch_add_explicit(&n.apart, 1, memory_order_relaxed);
    atomic_fetch_add_explicit(&n.a[clamp(int(dot(x0, k) * 32), 0, 31)], 1, memory_order_relaxed);
    atomic_fetch_add_explicit(&n.b[clamp(int(dot(y0, k) * 32), 0, 31)], 1, memory_order_relaxed);
    if (!black(l) || !black(r)) add(n.moving, edge(l), edge(r));
    if (!black(l0) || !black(r0)) add(n.still, edge(l0), edge(r0));
}

// ---- A frame between two -------------------------------------------------------------------------------------------

struct Move {
    float w, h;             // the frame's part of its planes, in pixels of this plane
    float tw, th;           // one over the planes' size
    float t;
    float fx, fy;           // a small copy's pixel in pixels of this plane
};

// Catmull-Rom in five taps, held within them: sharp, and without a halo.
static float4 sharp(texture2d<float> t, float2 p, constant Move &m) {
    float2 c = floor(p - .5) + .5, f = p - c;
    float2 w0 = f * (-.5 + f * (1 - .5 * f)), w1 = 1 + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2 - 1.5 * f)), w3 = f * f * (-.5 + .5 * f);
    float2 w = w1 + w2, one = float2(m.tw, m.th), last = float2(m.w, m.h) - .5;
    float2 a = clamp(c - 1, .5, last) * one, b = clamp(c + w2 / w, .5, last) * one, d = clamp(c + 2, .5, last) * one;
    float4 v = t.sample(S, b), n = t.sample(S, float2(b.x, a.y)), s = t.sample(S, float2(b.x, d.y)), l = t.sample(S, float2(a.x, b.y)), r = t.sample(S, float2(d.x, b.y));
    float k = w.x * w.y, kn = w.x * w0.y, ks = w.x * w3.y, kl = w0.x * w.y, kr = w3.x * w.y;
    return clamp((v * k + n * kn + s * ks + l * kl + r * kr) / (k + kn + ks + kl + kr), min(v, min(min(n, s), min(l, r))), max(v, max(max(n, s), max(l, r))));
}

// One plane. The motion was found for the middle, so it is stretched to the time asked for, and the mask with it.
kernel void move(texture2d<float> a [[texture(0)]], texture2d<float> b [[texture(1)]], texture2d<float> flow [[texture(2)]],
                 texture2d<float> mask [[texture(3)]], texture2d<float, access::write> out [[texture(4)]], constant Move &m [[buffer(0)]],
                 uint2 at [[thread_position_in_grid]]) {
    float2 p = float2(at) + .5, q = p / float2(m.w, m.h);
    float4 f = flow.sample(S, q) * float4(m.fx, m.fy, m.fx, m.fy);
    float k = mask.sample(S, q).r, x = k * (1 - m.t), y = (1 - k) * m.t;
    k = x + y > 1e-6 ? x / (x + y) : 1 - m.t;
    out.write(mix(sharp(b, p + f.zw * (2 * (1 - m.t)), m), sharp(a, p + f.xy * (2 * m.t), m), k), at);
}
