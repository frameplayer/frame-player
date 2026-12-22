// CoreML and Metal for the networks: a frame's 4:2:0 to the RGB they take, the network, and its RGB to
// 10-bit 4:2:0. Every buffer is an IOSurface, so that nothing is copied between the three.

#import <CoreML/CoreML.h>
#import "shared.h"

// The kernels' numbers; laid out as `Args` in SHADER.
struct args {
    int w, h, nw, nh;       // the picture, and the network's input
    float scale, y0, ys, c0, cs;
    float kr, kb;
    int left, top;          // colour samples on the left column, on the top line
};

static NSString *const SHADER = @
"#include <metal_stdlib>\n"
"using namespace metal;\n"
"struct Args { int w, h, nw, nh; float scale, y0, ys, c0, cs, kr, kb; int left, top; };\n"
// Beyond the picture the last line is repeated, for a picture of an odd size.
"kernel void before(texture2d<float> luma [[texture(0)]], texture2d<float> chroma [[texture(1)]],\n"
"    texture2d<half, access::write> out [[texture(2)]], constant Args &a [[buffer(0)]], uint2 at [[thread_position_in_grid]]) {\n"
"    int2 p = min(int2(at), int2(a.w, a.h) - 1);\n"
"    float y = (luma.read(uint2(p)).r * a.scale - a.y0) * a.ys;\n"
"    float2 c = float2(p) * .5 + float2(a.left ? 0. : -.25, a.top ? 0. : -.25);\n"
"    int2 last = (int2(a.w, a.h) + 1) / 2 - 1, i = int2(floor(c));\n"
"    float2 f = c - float2(i);\n"
"    int2 lo = clamp(i, int2(0), last), hi = clamp(i + 1, int2(0), last);\n"
"    float2 v = mix(mix(chroma.read(uint2(lo)).rg, chroma.read(uint2(hi.x, lo.y)).rg, f.x),\n"
"                   mix(chroma.read(uint2(lo.x, hi.y)).rg, chroma.read(uint2(hi)).rg, f.x), f.y);\n"
"    v = (v * a.scale - a.c0) * a.cs;\n"
"    float r = y + 2. * (1. - a.kr) * v.y, b = y + 2. * (1. - a.kb) * v.x;\n"
"    float g = (y - a.kr * r - a.kb * b) / (1. - a.kr - a.kb);\n"
"    float3 rgb = saturate(float3(r, g, b));\n"
"    for (uint n = 0; n < 3; n++) out.write(half4(half(rgb[n])), uint2(at.x, at.y + n * uint(a.nh)));\n"
"}\n"
"static float3 rgb(texture2d<float> t, int2 p, constant Args &a) {\n"
"    uint2 q = uint2(clamp(p, int2(0), int2(a.w, a.h) * 2 - 1));\n"
"    uint h = uint(a.nh) * 2;\n"
"    return saturate(float3(t.read(q).r, t.read(q + uint2(0, h)).r, t.read(q + uint2(0, 2 * h)).r));\n"
"}\n"
// One colour sample and the four pixels round it at a time. 10 bits lie at the top of 16.
"kernel void after(texture2d<float> in [[texture(0)]], texture2d<float, access::write> luma [[texture(1)]],\n"
"    texture2d<float, access::write> chroma [[texture(2)]], constant Args &a [[buffer(0)]], uint2 at [[thread_position_in_grid]]) {\n"
"    const float3 k = float3(a.kr, 1. - a.kr - a.kb, a.kb);\n"
"    int2 p = int2(at) * 2;\n"
"    float3 sum = 0.;\n"
"    int x0 = a.left ? -1 : 0, y0 = a.top ? -1 : 0;\n"
"    for (int y = y0; y < 2; y++) for (int x = x0; x < 2; x++) {\n"
"        float3 c = rgb(in, p + int2(x, y), a);\n"
"        sum += c * (a.left ? (x == 0 ? .5 : .25) : .5) * (a.top ? (y == 0 ? .5 : .25) : .5);\n"
"        if (x >= 0 && y >= 0) luma.write(float4(round(64. + 876. * dot(c, k)) * 64. / 65535.), uint2(p + int2(x, y)));\n"
"    }\n"
"    float y = dot(sum, k);\n"
"    float2 c = float2((sum.b - y) / (2. * (1. - a.kb)), (sum.r - y) / (2. * (1. - a.kr)));\n"
"    chroma.write(float4(round(512. + 896. * c) * 64. / 65535., 0., 0.), at);\n"
"}\n";

@interface FPNContext : NSObject {
@public
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLComputePipelineState> before, after;
    CVMetalTextureCacheRef cache;
}
@end
@implementation FPNContext
- (void)dealloc {
    if (cache) CFRelease(cache);
}
@end

@interface FPNNet : NSObject {
@public
    FPNContext *ctx;
    MLModel *model;
    MLDictionaryFeatureProvider *input;
    MLPredictionOptions *options;
    NSString *result;
    MLMultiArray *backing;
    CVPixelBufferRef in, out;
    CVPixelBufferPoolRef pool;
    int w, h, poolW, poolH;
}
@end
@implementation FPNNet
- (void)dealloc {
    if (in) CFRelease(in);
    if (out) CFRelease(out);
    if (pool) CFRelease(pool);
}
@end

void fpn_say(char *err, int n, NSString *text) {
    if (err && n > 0) snprintf(err, n, "%s", text.UTF8String ?: "unknown");
}

NSDictionary *fpn_surface(void) {
    return @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}, (id)kCVPixelBufferMetalCompatibilityKey: @YES};
}

void *fpn_open(char *err, int n) {
    @autoreleasepool {
        FPNContext *c = [FPNContext new];
        c->device = MTLCreateSystemDefaultDevice();
        c->queue = [c->device newCommandQueue];
        c->queue.label = @"neural";
        NSError *e = nil;
        id<MTLLibrary> lib = [c->device newLibraryWithSource:SHADER options:nil error:&e];
        if (lib) c->before = [c->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"before"] error:&e];
        if (c->before) c->after = [c->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"after"] error:&e];
        if (!c->after || CVMetalTextureCacheCreate(NULL, NULL, c->device, NULL, &c->cache) != kCVReturnSuccess) {
            fpn_say(err, n, e.localizedDescription ?: @"no Metal");
            return NULL;
        }
        return (void *)CFBridgingRetain(c);
    }
}

void fpn_close(void *ctx) {
    CFRelease(ctx);
}

int fpn_compile(const char *package, const char *to, char *err, int n) {
    @autoreleasepool {
        NSError *e = nil;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        // The one that waits: this is a thread of our own.
        NSURL *made = [MLModel compileModelAtURL:[NSURL fileURLWithPath:@(package)] error:&e];
#pragma clang diagnostic pop
        NSURL *dest = [NSURL fileURLWithPath:@(to)];
        if (made && [NSFileManager.defaultManager moveItemAtURL:made toURL:dest error:&e]) return 1;
        fpn_say(err, n, e.localizedDescription);
        return 0;
    }
}

static MLMultiArray *planar(int w, int h, CVPixelBufferRef *keep) {
    // CoreML takes three planes one under another as a one-component picture.
    if (CVPixelBufferCreate(NULL, w, h * 3, kCVPixelFormatType_OneComponent16Half, (__bridge CFDictionaryRef)fpn_surface(), keep) != kCVReturnSuccess) return nil;
    return [[MLMultiArray alloc] initWithPixelBuffer:*keep shape:@[@1, @3, @(h), @(w)]];
}

void *fpn_load(void *ctx, const char *compiled, int gpu, int w, int h, char *err, int n) {
    @autoreleasepool {
        FPNNet *net = [FPNNet new];
        net->ctx = (__bridge FPNContext *)ctx;
        net->w = w;
        net->h = h;
        MLModelConfiguration *c = [MLModelConfiguration new];
        c.computeUnits = gpu ? MLComputeUnitsCPUAndGPU : MLComputeUnitsCPUAndNeuralEngine;
        NSError *e = nil;
        net->model = [MLModel modelWithContentsOfURL:[NSURL fileURLWithPath:@(compiled)] configuration:c error:&e];
        MLMultiArray *in = net->model ? planar(w, h, &net->in) : nil;
        MLMultiArray *out = in ? planar(w * 2, h * 2, &net->out) : nil;
        if (out) {
            NSString *x = net->model.modelDescription.inputDescriptionsByName.allKeys.firstObject;
            NSString *y = net->model.modelDescription.outputDescriptionsByName.allKeys.firstObject;
            net->input = [[MLDictionaryFeatureProvider alloc] initWithDictionary:@{x: in} error:&e];
            net->options = [MLPredictionOptions new];
            net->options.outputBackings = @{y: out};
            net->result = y;
            net->backing = out;
        }
        if (!net->input) {
            fpn_say(err, n, e.localizedDescription ?: @"no memory");
            return NULL;
        }
        return (void *)CFBridgingRetain(net);
    }
}

void fpn_unload(void *net) {
    CFRelease(net);
}

static BOOL predict(FPNNet *net, char *err, int n) {
    NSError *e = nil;
    @try {
        id<MLFeatureProvider> made = [net->model predictionFromFeatures:net->input options:net->options error:&e];
        // CoreML may leave the backing alone and answer in memory of its own.
        if (made && [made featureValueForName:net->result].multiArrayValue == net->backing) return YES;
        fpn_say(err, n, made ? @"the picture came back in other memory" : e.localizedDescription);
    } @catch (NSException *x) {
        fpn_say(err, n, x.reason);
    }
    return NO;
}

int fpn_rehearse(void *net, char *err, int n) {
    @autoreleasepool {
        return predict((__bridge FPNNet *)net, err, n);
    }
}

id<MTLTexture> fpn_plane(CVMetalTextureCacheRef c, CVPixelBufferRef b, size_t n, MTLPixelFormat format, BOOL write, NSMutableArray *hold) {
    CVMetalTextureRef t = NULL;
    size_t w = CVPixelBufferIsPlanar(b) ? CVPixelBufferGetWidthOfPlane(b, n) : CVPixelBufferGetWidth(b);
    size_t h = CVPixelBufferIsPlanar(b) ? CVPixelBufferGetHeightOfPlane(b, n) : CVPixelBufferGetHeight(b);
    NSDictionary *usage = @{(id)kCVMetalTextureUsage: @(write ? MTLTextureUsageShaderWrite : MTLTextureUsageShaderRead)};
    if (CVMetalTextureCacheCreateTextureFromImage(NULL, c, b, (__bridge CFDictionaryRef)usage, format, w, h, n, &t) != kCVReturnSuccess) return nil;
    [hold addObject:(__bridge_transfer id)t];
    return CVMetalTextureGetTexture(t);
}

static BOOL compute(FPNContext *c, id<MTLComputePipelineState> with, NSArray<id<MTLTexture>> *textures, const struct args *a, MTLSize grid) {
    id<MTLCommandBuffer> b = [c->queue commandBuffer];
    id<MTLComputeCommandEncoder> e = [b computeCommandEncoder];
    [e setComputePipelineState:with];
    for (NSUInteger n = 0; n < textures.count; n++) [e setTexture:textures[n] atIndex:n];
    [e setBytes:a length:sizeof(*a) atIndex:0];
    [e dispatchThreads:grid threadsPerThreadgroup:MTLSizeMake(16, 16, 1)];
    [e endEncoding];
    [b commit];
    [b waitUntilCompleted];
    return b.status == MTLCommandBufferStatusCompleted;
}

int fpn_bits(CVPixelBufferRef b) {
    switch (CVPixelBufferGetPixelFormatType(b)) {
    case kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange:
    case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange: return 8;
    case kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange:
    case kCVPixelFormatType_420YpCbCr10BiPlanarFullRange: return 10;
    default: return -1;
    }
}

struct colours fpn_colours(const struct look *l, BOOL ten) {
    // Codes: 8 bits as they are, 10 bits at the top of 16.
    float s = ten ? 4 : 1, top = ten ? 1023 : 255;
    struct colours a = {.scale = ten ? 65535.f / 64 : 255, .y0 = l->full_range ? 0 : 16 * s, .ys = 1 / (l->full_range ? top : 219 * s),
                        .c0 = 128 * s, .cs = 1 / (l->full_range ? top : 224 * s)};
    switch (l->matrix) {
    case 601: a.kr = .299f; a.kb = .114f; break;
    case 2020: a.kr = .2627f; a.kb = .0593f; break;
    case 240: a.kr = .212f; a.kb = .087f; break;
    default: a.kr = .2126f; a.kb = .0722f;
    }
    return a;
}

static struct args describe(FPNNet *net, const struct look *l, BOOL ten) {
    struct colours c = fpn_colours(l, ten);
    return (struct args){.w = l->w, .h = l->h, .nw = net->w, .nh = net->h, .left = l->chroma != 1, .top = l->chroma == 2,
                         .scale = c.scale, .y0 = c.y0, .ys = c.ys, .c0 = c.c0, .cs = c.cs, .kr = c.kr, .kb = c.kb};
}

void *fpn_run(void *opaque, void *frame, const struct look *l, char *err, int n) {
    @autoreleasepool {
        FPNNet *net = (__bridge FPNNet *)opaque;
        FPNContext *c = net->ctx;
        CVPixelBufferRef from = frame, to = NULL;
        if (fpn_bits(from) < 0) {
            fpn_say(err, n, @"another pixel format");
            return NULL;
        }
        BOOL ten = fpn_bits(from) == 10;
        if ((size_t)l->w > CVPixelBufferGetWidth(from) || (size_t)l->h > CVPixelBufferGetHeight(from) || l->w > net->w || l->h > net->h) {
            fpn_say(err, n, @"another size");
            return NULL;
        }
        if (!net->pool || net->poolW != l->w || net->poolH != l->h) {
            if (net->pool) CFRelease(net->pool);
            net->pool = NULL;
            NSMutableDictionary *about = [fpn_surface() mutableCopy];
            about[(id)kCVPixelBufferPixelFormatTypeKey] = @(kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange);
            about[(id)kCVPixelBufferWidthKey] = @(l->w * 2);
            about[(id)kCVPixelBufferHeightKey] = @(l->h * 2);
            CVPixelBufferPoolCreate(NULL, NULL, (__bridge CFDictionaryRef)about, &net->pool);
            net->poolW = l->w;
            net->poolH = l->h;
        }
        if (!net->pool || CVPixelBufferPoolCreatePixelBuffer(NULL, net->pool, &to) != kCVReturnSuccess) {
            fpn_say(err, n, @"no memory for a picture");
            return NULL;
        }
        struct args a = describe(net, l, ten);
        NSMutableArray *hold = [NSMutableArray array];
        id<MTLTexture> y = fpn_plane(c->cache, from, 0, ten ? MTLPixelFormatR16Unorm : MTLPixelFormatR8Unorm, NO, hold);
        id<MTLTexture> uv = fpn_plane(c->cache, from, 1, ten ? MTLPixelFormatRG16Unorm : MTLPixelFormatRG8Unorm, NO, hold);
        id<MTLTexture> in = fpn_plane(c->cache, net->in, 0, MTLPixelFormatR16Float, YES, hold);
        id<MTLTexture> out = fpn_plane(c->cache, net->out, 0, MTLPixelFormatR16Float, NO, hold);
        id<MTLTexture> toY = fpn_plane(c->cache, to, 0, MTLPixelFormatR16Unorm, YES, hold);
        id<MTLTexture> toUV = fpn_plane(c->cache, to, 1, MTLPixelFormatRG16Unorm, YES, hold);
        BOOL ok = y && uv && in && out && toY && toUV;
        if (!ok) fpn_say(err, n, @"no texture");
        if (ok && !(ok = compute(c, c->before, @[y, uv, in], &a, MTLSizeMake(net->w, net->h, 1)))) fpn_say(err, n, @"the frame could not be read");
        ok = ok && predict(net, err, n);
        if (ok && !(ok = compute(c, c->after, @[out, toY, toUV], &a, MTLSizeMake(l->w, l->h, 1)))) fpn_say(err, n, @"the picture could not be written");
        y = uv = in = out = toY = toUV = nil;
        [hold removeAllObjects];
        CVMetalTextureCacheFlush(c->cache, 0);
        if (!ok) {
            CFRelease(to);
            return NULL;
        }
        return to;
    }
}

// A frame in memory, as the hardware decoder would have given it. format: 0 yuv420p, 1 nv12, 2 yuv420p10,
// 3 p010.
void *fpn_upload(int format, int w, int h, int full, const uint8_t *const *planes, const int64_t *stride) {
    @autoreleasepool {
        BOOL ten = format >= 2, split = format == 0 || format == 2;
        OSType type = ten ? (full ? kCVPixelFormatType_420YpCbCr10BiPlanarFullRange : kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange)
                          : (full ? kCVPixelFormatType_420YpCbCr8BiPlanarFullRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange);
        CVPixelBufferRef b = NULL;
        if (CVPixelBufferCreate(NULL, w, h, type, (__bridge CFDictionaryRef)fpn_surface(), &b) != kCVReturnSuccess) return NULL;
        if (CVPixelBufferLockBaseAddress(b, 0) != kCVReturnSuccess) {
            CFRelease(b);
            return NULL;
        }
        uint8_t *y = CVPixelBufferGetBaseAddressOfPlane(b, 0), *c = CVPixelBufferGetBaseAddressOfPlane(b, 1);
        size_t ys = CVPixelBufferGetBytesPerRowOfPlane(b, 0), cs = CVPixelBufferGetBytesPerRowOfPlane(b, 1);
        int cw = (w + 1) / 2, ch = (h + 1) / 2;
        for (int i = 0; i < h; i++) {
            const uint8_t *from = planes[0] + i * stride[0];
            if (format == 2) {
                const uint16_t *s = (const uint16_t *)from;
                uint16_t *d = (uint16_t *)(y + i * ys);
                for (int x = 0; x < w; x++) d[x] = s[x] << 6;
            } else {
                memcpy(y + i * ys, from, ten ? w * 2 : w);
            }
        }
        for (int i = 0; i < ch; i++) {
            const uint8_t *u = planes[1] + i * stride[1], *v = split ? planes[2] + i * stride[2] : NULL;
            if (!split) {
                memcpy(c + i * cs, u, ten ? cw * 4 : cw * 2);
            } else if (ten) {
                const uint16_t *su = (const uint16_t *)u, *sv = (const uint16_t *)v;
                uint16_t *d = (uint16_t *)(c + i * cs);
                for (int x = 0; x < cw; x++) d[2 * x] = su[x] << 6, d[2 * x + 1] = sv[x] << 6;
            } else {
                uint8_t *d = c + i * cs;
                for (int x = 0; x < cw; x++) d[2 * x] = u[x], d[2 * x + 1] = v[x];
            }
        }
        CVPixelBufferUnlockBaseAddress(b, 0);
        return b;
    }
}

// The even w by h picture as yuv420p10le.
void fpn_download(void *opaque, int w, int h, uint8_t *to) {
    CVPixelBufferRef b = opaque;
    CVPixelBufferLockBaseAddress(b, kCVPixelBufferLock_ReadOnly);
    uint16_t *out = (uint16_t *)to, *u = out + w * h, *v = u + w * h / 4;
    // A film of eight bits stays one.
    OSType kind = CVPixelBufferGetPixelFormatType(b);
    bool ten = kind == kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange || kind == kCVPixelFormatType_420YpCbCr10BiPlanarFullRange;
    for (int i = 0; i < h; i++) {
        const uint16_t *s = (const uint16_t *)((uint8_t *)CVPixelBufferGetBaseAddressOfPlane(b, 0) + i * CVPixelBufferGetBytesPerRowOfPlane(b, 0));
        const uint8_t *e = (const uint8_t *)s;
        for (int x = 0; x < w; x++) *out++ = ten ? s[x] >> 6 : e[x] << 2;
    }
    for (int i = 0; i < h / 2; i++) {
        const uint16_t *s = (const uint16_t *)((uint8_t *)CVPixelBufferGetBaseAddressOfPlane(b, 1) + i * CVPixelBufferGetBytesPerRowOfPlane(b, 1));
        const uint8_t *e = (const uint8_t *)s;
        for (int x = 0; x < w / 2; x++) *u++ = ten ? s[2 * x] >> 6 : e[2 * x] << 2, *v++ = ten ? s[2 * x + 1] >> 6 : e[2 * x + 1] << 2;
    }
    CVPixelBufferUnlockBaseAddress(b, kCVPixelBufferLock_ReadOnly);
}

void fpn_retain(void *b) {
    CFRetain(b);
}

void fpn_release(void *b) {
    CFRelease(b);
}
