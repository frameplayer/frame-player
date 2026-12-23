// The motion between two frames, and the frames between them. The convolutions are MPSGraph's, everything round them
// motion.metal's; src/motion/net.rs has the network and why it is taken apart.

#import <MetalPerformanceShadersGraph/MetalPerformanceShadersGraph.h>

#import "shared.h"

// A step of a chain; the layout is macos/motion.rs's.
struct step {
    int kind;               // 0 convolution, 1 halving, 2 doubling, 3 leaky, 4 add, 5 shuffle
    int x, y;
    int from, to;           // channels
    const void *weight, *bias;
};

struct chain {
    const struct step *steps;
    int n, channels;
    int scale;              // by how much its picture is smaller than the network's
};

struct verdict {
    unsigned blocks, moved, apart, a[32], b[32];
    int moving[3], still[3];
};

// The shaders' own, as motion.metal has them.
struct small { int w, h, vw, vh, taps; struct colours c; float cx, cy, fw, fh, tw, th; };
struct stage { int w, h, block; float time; int vw, vh; };
struct move { float w, h, tw, th, t, fx, fy; };

@interface FPMContext : NSObject {
@public
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLComputePipelineState> see, gather, settle, judge, move;
    CVMetalTextureCacheRef cache;
}
@end
@implementation FPMContext
- (void)dealloc {
    if (cache) CFRelease(cache);
}
@end

@interface FPMNet : NSObject {
@public
    FPMContext *ctx;
    int w, h;
    MPSGraphExecutable *encoder, *blocks[4];
    id<MTLBuffer> in[4], answer[4], counts;
    MPSGraphTensorData *inData[4], *answerData[4];
    CVPixelBufferPoolRef pool;
    OSType poolType;
    int poolW, poolH;
}
@end
@implementation FPMNet
- (void)dealloc {
    if (pool) CFRelease(pool);
}
@end

// A frame as the network sees it.
@interface FPMSeen : NSObject {
@public
    id<MTLBuffer> picture, features;
    int vw, vh;
}
@end
@implementation FPMSeen
@end

@interface FPMMotion : NSObject {
@public
    id<MTLTexture> flow, mask;
}
@end
@implementation FPMMotion
@end

void *fpm_open(const char *source, char *err, int n) {
    @autoreleasepool {
        FPMContext *c = [FPMContext new];
        c->device = MTLCreateSystemDefaultDevice();
        c->queue = [c->device newCommandQueue];
        c->queue.label = @"motion";
        NSError *e = nil;
        id<MTLLibrary> lib = [c->device newLibraryWithSource:@(source) options:nil error:&e];
        id<MTLComputePipelineState> __strong *all[] = {&c->see, &c->gather, &c->settle, &c->judge, &c->move};
        NSArray *names = @[@"see", @"gather", @"settle", @"judge", @"move"];
        for (NSUInteger i = 0; i < names.count; i++) {
            if (lib) *all[i] = [c->device newComputePipelineStateWithFunction:[lib newFunctionWithName:names[i]] error:&e];
            if (!*all[i]) {
                fpn_say(err, n, e.localizedDescription ?: @"no Metal");
                return NULL;
            }
        }
        if (CVMetalTextureCacheCreate(NULL, NULL, c->device, NULL, &c->cache) != kCVReturnSuccess) {
            fpn_say(err, n, @"no Metal");
            return NULL;
        }
        return (void *)CFBridgingRetain(c);
    }
}

static MPSGraphExecutable *compile(FPMContext *c, const struct chain *chain, int w, int h, BOOL padded) {
    MPSGraph *g = [MPSGraph new];
    // A picture lies in fours, its last number unused.
    NSArray *shape = @[@1, @(h), @(w), @(padded ? 4 : chain->channels)];
    MPSGraphTensor *in = [g placeholderWithShape:shape dataType:MPSDataTypeFloat16 name:nil];
    MPSGraphTensor *first = padded ? [g sliceTensor:in dimension:3 start:0 length:chain->channels name:nil] : in;
    NSMutableArray<MPSGraphTensor *> *v = [NSMutableArray arrayWithObject:first];
    int size[128] = {w}, high[128] = {h};
    if (chain->n >= 128) return nil;
    for (int i = 0; i < chain->n; i++) {
        const struct step *s = &chain->steps[i];
        MPSGraphTensor *x = v[s->x], *r = nil;
        int sw = size[s->x], sh = high[s->x];
        MPSGraphTensor *(^weights)(const void *, NSArray *) = ^(const void *at, NSArray *of) {
            NSUInteger count = 1;
            for (NSNumber *d in of) count *= d.unsignedIntegerValue;
            // The weights are the program's own and stay where they are.
            return [g constantWithData:[NSData dataWithBytes:at length:count * 2] shape:of dataType:MPSDataTypeFloat16];
        };
        if (s->kind <= 2) {
            int k = s->kind == 2 ? 4 : 3, stride = s->kind == 0 ? 1 : 2;
            MPSGraphConvolution2DOpDescriptor *d =
                [MPSGraphConvolution2DOpDescriptor descriptorWithStrideInX:stride strideInY:stride dilationRateInX:1 dilationRateInY:1 groups:1 paddingLeft:1 paddingRight:1 paddingTop:1 paddingBottom:1
                                                              paddingStyle:MPSGraphPaddingStyleExplicit dataLayout:MPSGraphTensorNamedDataLayoutNHWC weightsLayout:MPSGraphTensorNamedDataLayoutOIHW];
            if (s->kind == 2) {
                sw *= 2, sh *= 2;
                r = [g convolutionTranspose2DWithSourceTensor:x weightsTensor:weights(s->weight, @[@(s->from), @(s->to), @(k), @(k)]) outputShape:@[@1, @(sh), @(sw), @(s->to)] descriptor:d name:nil];
            } else {
                sw /= stride, sh /= stride;
                r = [g convolution2DWithSourceTensor:x weightsTensor:weights(s->weight, @[@(s->to), @(s->from), @(k), @(k)]) descriptor:d name:nil];
            }
            r = [g additionWithPrimaryTensor:r secondaryTensor:weights(s->bias, @[@1, @1, @1, @(s->to)]) name:nil];
        } else if (s->kind == 3) {
            r = [g leakyReLUWithTensor:x alpha:.2 name:nil];
        } else if (s->kind == 4) {
            r = [g additionWithPrimaryTensor:x secondaryTensor:v[s->y] name:nil];
        } else {
            sw *= 2, sh *= 2;
            r = [g depthToSpace2DTensor:x widthAxis:2 heightAxis:1 depthAxis:3 blockSize:2 usePixelShuffleOrder:YES name:nil];
        }
        [v addObject:r];
        size[i + 1] = sw;
        high[i + 1] = sh;
    }
    MPSGraphCompilationDescriptor *d = [MPSGraphCompilationDescriptor new];
    // The GPU and nothing else: the neural engine is the upscaler's.
    d.optimizationLevel = MPSGraphOptimizationLevel0;
    return [g compileWithDevice:[MPSGraphDevice deviceWithMTLDevice:c->device] feeds:@{in: [[MPSGraphShapedType alloc] initWithShape:shape dataType:MPSDataTypeFloat16]} targetTensors:@[v.lastObject] targetOperations:nil compilationDescriptor:d];
}

static id<MTLBuffer> memory(FPMContext *c, NSUInteger halves) {
    return [c->device newBufferWithLength:halves * 2 options:MTLResourceStorageModePrivate];
}

static MPSGraphTensorData *tensor(id<MTLBuffer> b, int w, int h, int channels) {
    return [[MPSGraphTensorData alloc] initWithMTLBuffer:b shape:@[@1, @(h), @(w), @(channels)] dataType:MPSDataTypeFloat16];
}

// The encoder's chain, then the four blocks'. w and h are multiples of 32.
void *fpm_load(void *ctx, const struct chain *chains, int w, int h, char *err, int n) {
    @autoreleasepool {
        @try {
            FPMNet *net = [FPMNet new];
            FPMContext *c = net->ctx = (__bridge FPMContext *)ctx;
            net->w = w;
            net->h = h;
            net->encoder = compile(c, &chains[0], w, h, YES);
            BOOL ok = net->encoder != nil;
            for (int i = 0; ok && i < 4; i++) {
                const struct chain *b = &chains[i + 1];
                int bw = w / b->scale, bh = h / b->scale, out = b->steps[b->n - 2].to / 4;
                net->blocks[i] = compile(c, b, bw, bh, NO);
                net->in[i] = memory(c, (NSUInteger)bw * bh * b->channels);
                net->answer[i] = memory(c, (NSUInteger)bw * bh * out);
                ok = net->blocks[i] && net->in[i] && net->answer[i];
                if (ok) {
                    net->inData[i] = tensor(net->in[i], bw, bh, b->channels);
                    net->answerData[i] = tensor(net->answer[i], bw, bh, out);
                }
            }
            net->counts = [c->device newBufferWithLength:sizeof(struct verdict) options:MTLResourceStorageModeShared];
            if (!ok || !net->counts) {
                fpn_say(err, n, @"the motion network could not be made");
                return NULL;
            }
            return (void *)CFBridgingRetain(net);
        } @catch (NSException *x) {
            fpn_say(err, n, x.reason);
            return NULL;
        }
    }
}

static void run(MPSCommandBuffer *b, MPSGraphExecutable *with, MPSGraphTensorData *in, MPSGraphTensorData *out) {
    [with encodeToCommandBuffer:b inputsArray:@[in] resultsArray:@[out] executionDescriptor:nil];
}

static BOOL finish(MPSCommandBuffer *b, char *err, int n) {
    // The one that is really committed: MPSGraph may have begun another.
    id<MTLCommandBuffer> last = b.rootCommandBuffer;
    [b commit];
    [last waitUntilCompleted];
    if (last.status == MTLCommandBufferStatusCompleted) return YES;
    fpn_say(err, n, last.error.localizedDescription ?: @"the graphics card gave up");
    return NO;
}

// The frame made small, vw by vh in the network's picture, and what the network makes of it alone.
void *fpm_see(void *opaque, void *frame, const struct look *l, int vw, int vh, char *err, int n) {
    @autoreleasepool {
        @try {
            FPMNet *net = (__bridge FPMNet *)opaque;
            FPMContext *c = net->ctx;
            CVPixelBufferRef from = frame;
            BOOL ten = fpn_bits(from) == 10;
            if (fpn_bits(from) < 0 || (size_t)l->w > CVPixelBufferGetWidth(from) || (size_t)l->h > CVPixelBufferGetHeight(from)) {
                fpn_say(err, n, @"another pixel format or size");
                return NULL;
            }
            FPMSeen *s = [FPMSeen new];
            NSUInteger size = (NSUInteger)net->w * net->h * 4;
            s->picture = memory(c, size);
            s->features = memory(c, size);
            s->vw = vw;
            s->vh = vh;
            NSMutableArray *hold = [NSMutableArray array];
            id<MTLTexture> y = fpn_plane(c->cache, from, 0, ten ? MTLPixelFormatR16Unorm : MTLPixelFormatR8Unorm, NO, hold);
            id<MTLTexture> uv = fpn_plane(c->cache, from, 1, ten ? MTLPixelFormatRG16Unorm : MTLPixelFormatRG8Unorm, NO, hold);
            if (!y || !uv || !s->picture || !s->features) {
                fpn_say(err, n, @"no memory for a frame");
                return NULL;
            }
            float shrink = MAX((float)l->w / vw, (float)l->h / vh);
            struct small a = {.w = net->w, .h = net->h, .vw = vw, .vh = vh, .taps = shrink > 1.01 ? MAX(2, (int)ceilf(shrink / 2)) : 1, .c = fpn_colours(l, ten),
                              .cx = l->chroma == 1 ? 0 : .5, .cy = l->chroma == 2 ? .5 : 0, .fw = l->w, .fh = l->h, .tw = 1.f / y.width, .th = 1.f / y.height};
            MPSCommandBuffer *b = [MPSCommandBuffer commandBufferFromCommandQueue:c->queue];
            id<MTLComputeCommandEncoder> e = [b computeCommandEncoder];
            [e setComputePipelineState:c->see];
            [e setTexture:y atIndex:0];
            [e setTexture:uv atIndex:1];
            [e setBuffer:s->picture offset:0 atIndex:0];
            [e setBytes:&a length:sizeof(a) atIndex:1];
            [e dispatchThreads:MTLSizeMake(net->w, net->h, 1) threadsPerThreadgroup:MTLSizeMake(16, 8, 1)];
            [e endEncoding];
            run(b, net->encoder, tensor(s->picture, net->w, net->h, 4), tensor(s->features, net->w, net->h, 4));
            BOOL ok = finish(b, err, n);
            y = uv = nil;
            [hold removeAllObjects];
            return ok ? (void *)CFBridgingRetain(s) : NULL;
        } @catch (NSException *x) {
            fpn_say(err, n, x.reason);
            return NULL;
        }
    }
}

// The motion halfway between two frames seen, and what it says of them.
void *fpm_motion(void *opaque, void *first, void *second, struct verdict *said, char *err, int n) {
    @autoreleasepool {
        @try {
            FPMNet *net = (__bridge FPMNet *)opaque;
            FPMContext *c = net->ctx;
            FPMSeen *p = (__bridge FPMSeen *)first, *q = (__bridge FPMSeen *)second;
            FPMMotion *m = [FPMMotion new];
            MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float width:p->vw height:p->vh mipmapped:NO];
            d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
            d.storageMode = MTLStorageModePrivate;
            m->flow = [c->device newTextureWithDescriptor:d];
            d.pixelFormat = MTLPixelFormatR16Float;
            m->mask = [c->device newTextureWithDescriptor:d];
            if (!m->flow || !m->mask) {
                fpn_say(err, n, @"no memory for the motion");
                return NULL;
            }
            memset(net->counts.contents, 0, sizeof(struct verdict));
            MPSCommandBuffer *b = [MPSCommandBuffer commandBufferFromCommandQueue:c->queue];
            for (int i = 0; i <= 4; i++) {
                struct stage s = {.w = net->w, .h = net->h, .block = i, .time = .5, .vw = p->vw, .vh = p->vh};
                id<MTLComputeCommandEncoder> e = [b computeCommandEncoder];
                for (int k = 0; k < 4; k++) [e setBuffer:net->answer[k] offset:0 atIndex:1 + k];
                [e setBuffer:p->picture offset:0 atIndex:5];
                [e setBuffer:q->picture offset:0 atIndex:6];
                [e setBuffer:p->features offset:0 atIndex:7];
                [e setBuffer:q->features offset:0 atIndex:8];
                [e setBytes:&s length:sizeof(s) atIndex:9];
                if (i < 4) {
                    int scale = 8 >> i;
                    [e setComputePipelineState:c->gather];
                    [e setBuffer:net->in[i] offset:0 atIndex:0];
                    [e dispatchThreads:MTLSizeMake(net->w / scale, net->h / scale, 1) threadsPerThreadgroup:MTLSizeMake(16, 8, 1)];
                    [e endEncoding];
                    run(b, net->blocks[i], net->inData[i], net->answerData[i]);
                    continue;
                }
                [e setComputePipelineState:c->settle];
                [e setTexture:m->flow atIndex:0];
                [e setTexture:m->mask atIndex:1];
                [e dispatchThreads:MTLSizeMake(p->vw, p->vh, 1) threadsPerThreadgroup:MTLSizeMake(16, 8, 1)];
                [e setComputePipelineState:c->judge];
                [e setBuffer:net->counts offset:0 atIndex:0];
                [e dispatchThreads:MTLSizeMake(p->vw / 4, p->vh / 4, 1) threadsPerThreadgroup:MTLSizeMake(16, 8, 1)];
                [e endEncoding];
            }
            if (!finish(b, err, n)) return NULL;
            memcpy(said, net->counts.contents, sizeof(*said));
            return (void *)CFBridgingRetain(m);
        } @catch (NSException *x) {
            fpn_say(err, n, x.reason);
            return NULL;
        }
    }
}

// The frame at `t` between two of one size and kind, in that kind.
void *fpm_move(void *opaque, void *first, void *second, void *motion, const struct look *l, float t, char *err, int n) {
    @autoreleasepool {
        FPMNet *net = (__bridge FPMNet *)opaque;
        FPMContext *c = net->ctx;
        FPMMotion *m = (__bridge FPMMotion *)motion;
        CVPixelBufferRef p = first, q = second, to = NULL;
        OSType type = CVPixelBufferGetPixelFormatType(p);
        int w = (int)CVPixelBufferGetWidth(p), h = (int)CVPixelBufferGetHeight(p);
        if (type != CVPixelBufferGetPixelFormatType(q) || fpn_bits(p) < 0 || (size_t)w != CVPixelBufferGetWidth(q) || (size_t)h != CVPixelBufferGetHeight(q)) {
            fpn_say(err, n, @"two frames of two kinds");
            return NULL;
        }
        if (!net->pool || net->poolW != w || net->poolH != h || net->poolType != type) {
            if (net->pool) CFRelease(net->pool);
            net->pool = NULL;
            NSMutableDictionary *about = [fpn_surface() mutableCopy];
            about[(id)kCVPixelBufferPixelFormatTypeKey] = @(type);
            about[(id)kCVPixelBufferWidthKey] = @(w);
            about[(id)kCVPixelBufferHeightKey] = @(h);
            CVPixelBufferPoolCreate(NULL, NULL, (__bridge CFDictionaryRef)about, &net->pool);
            net->poolW = w, net->poolH = h, net->poolType = type;
        }
        if (!net->pool || CVPixelBufferPoolCreatePixelBuffer(NULL, net->pool, &to) != kCVReturnSuccess) {
            fpn_say(err, n, @"no memory for a picture");
            return NULL;
        }
        BOOL ten = fpn_bits(p) == 10, ok = YES;
        NSMutableArray *hold = [NSMutableArray array];
        id<MTLCommandBuffer> b = [c->queue commandBuffer];
        id<MTLComputeCommandEncoder> e = [b computeCommandEncoder];
        [e setComputePipelineState:c->move];
        for (int i = 0; ok && i < 2; i++) {
            MTLPixelFormat f = i ? (ten ? MTLPixelFormatRG16Unorm : MTLPixelFormatRG8Unorm) : (ten ? MTLPixelFormatR16Unorm : MTLPixelFormatR8Unorm);
            id<MTLTexture> x = fpn_plane(c->cache, p, i, f, NO, hold), y = fpn_plane(c->cache, q, i, f, NO, hold), o = fpn_plane(c->cache, to, i, f, YES, hold);
            ok = x && y && o;
            if (!ok) break;
            float pw = i ? (l->w + 1) / 2 : l->w, ph = i ? (l->h + 1) / 2 : l->h;
            struct move a = {.w = pw, .h = ph, .tw = 1.f / x.width, .th = 1.f / x.height, .t = t, .fx = pw / m->flow.width, .fy = ph / m->flow.height};
            [e setTexture:x atIndex:0];
            [e setTexture:y atIndex:1];
            [e setTexture:m->flow atIndex:2];
            [e setTexture:m->mask atIndex:3];
            [e setTexture:o atIndex:4];
            [e setBytes:&a length:sizeof(a) atIndex:0];
            [e dispatchThreads:MTLSizeMake(o.width, o.height, 1) threadsPerThreadgroup:MTLSizeMake(16, 8, 1)];
        }
        [e endEncoding];
        if (ok) {
            [b commit];
            [b waitUntilCompleted];
            ok = b.status == MTLCommandBufferStatusCompleted;
        }
        b = nil, e = nil;
        [hold removeAllObjects];
        CVMetalTextureCacheFlush(c->cache, 0);
        if (ok) return to;
        fpn_say(err, n, @"the picture could not be written");
        CFRelease(to);
        return NULL;
    }
}

// Whichever of the above.
void fpm_release(void *p) {
    CFRelease(p);
}

// The motion and the mask as five planes of floats, for the comparison with the network's own code.
void fpm_read(void *opaque, void *motion, float *to) {
    @autoreleasepool {
        FPMContext *c = ((__bridge FPMNet *)opaque)->ctx;
        FPMMotion *m = (__bridge FPMMotion *)motion;
        NSUInteger w = m->flow.width, h = m->flow.height;
        id<MTLBuffer> f = [c->device newBufferWithLength:w * h * 8 options:MTLResourceStorageModeShared], k = [c->device newBufferWithLength:w * h * 2 options:MTLResourceStorageModeShared];
        id<MTLCommandBuffer> b = [c->queue commandBuffer];
        id<MTLBlitCommandEncoder> e = [b blitCommandEncoder];
        MTLSize size = MTLSizeMake(w, h, 1);
        [e copyFromTexture:m->flow sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:size toBuffer:f destinationOffset:0 destinationBytesPerRow:w * 8 destinationBytesPerImage:w * h * 8];
        [e copyFromTexture:m->mask sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:size toBuffer:k destinationOffset:0 destinationBytesPerRow:w * 2 destinationBytesPerImage:w * h * 2];
        [e endEncoding];
        [b commit];
        [b waitUntilCompleted];
        const __fp16 *a = f.contents, *q = k.contents;
        for (NSUInteger i = 0; i < w * h; i++) {
            for (int n = 0; n < 4; n++) to[n * w * h + i] = a[i * 4 + n];
            to[4 * w * h + i] = q[i];
        }
    }
}
