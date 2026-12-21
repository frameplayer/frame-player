// The scrub engine's picture into a drawable (scrub.rs, ROADMAP-v2 V2-42): one pass over the decoder's own planes,
// which are read where they are and never copied. Built with ARC.

#import <Metal/Metal.h>
#import <CoreVideo/CoreVideo.h>

id<MTLLibrary> fp_metal_library(id<MTLDevice> dev);

static struct {
    id<MTLDevice> device;
    CVMetalTextureCacheRef cache;
    NSMutableDictionary<NSNumber *, id<MTLRenderPipelineState>> *pipelines;
} S;

static id<MTLRenderPipelineState> pipeline(id<MTLDevice> dev, MTLPixelFormat format) {
    if (S.device != dev) {
        if (S.cache) CFRelease(S.cache);
        S.cache = NULL;
        S.device = dev;
        S.pipelines = [NSMutableDictionary new];
        if (CVMetalTextureCacheCreate(NULL, NULL, dev, NULL, &S.cache) != kCVReturnSuccess) S.cache = NULL;
    }
    id<MTLRenderPipelineState> p = S.pipelines[@(format)];
    if (p || !S.cache) return S.cache ? p : nil;
    id<MTLLibrary> lib = fp_metal_library(dev);
    MTLRenderPipelineDescriptor *d = [MTLRenderPipelineDescriptor new];
    d.vertexFunction = [lib newFunctionWithName:@"scrub_corners"];
    d.fragmentFunction = [lib newFunctionWithName:@"scrub_picture"];
    d.colorAttachments[0].pixelFormat = format;
    NSError *err = nil;
    p = [dev newRenderPipelineStateWithDescriptor:d error:&err];
    if (!p) fprintf(stderr, "[fpui scrub] the pass was refused: %s\n", err.localizedDescription.UTF8String);
    else S.pipelines[@(format)] = p;
    return p;
}

// What the picture is: bits a sample, and how much smaller the colour planes are. False for a layout the pass does
// not read.
bool fp_scrub_planes(void *buffer, int *bits, int *across, int *down) {
    CVPixelBufferRef b = buffer;
    if (CVPixelBufferGetPlaneCount(b) != 2) return false;
    // The engine's own (scrub/src/reader.rs `layout`). The 10-bit ones keep their samples in the high bits of 16.
    switch (CVPixelBufferGetPixelFormatType(b)) {
        case '420v': case '420f': case '422v': case '422f': *bits = 8; break;
        case 'x420': case 'xf20': case 'x422': case 'xf22': *bits = 10; break;
        default: return false;
    }
    size_t w = CVPixelBufferGetWidthOfPlane(b, 0), h = CVPixelBufferGetHeightOfPlane(b, 0);
    size_t cw = CVPixelBufferGetWidthOfPlane(b, 1), ch = CVPixelBufferGetHeightOfPlane(b, 1);
    if (!cw || !ch) return false;
    *across = cw < w ? 2 : 1;
    *down = ch < h ? 2 : 1;
    return true;
}

// Encodes the picture into `cb`: black all over `target`, the picture at `box` (x, y, w, h in the target's pixels, which
// may lie partly outside it). False when nothing was encoded.
bool fp_scrub_draw(void *cb, void *buffer, void *target, const void *look, size_t look_size, const double box[4]) {
    @autoreleasepool {
        id<MTLCommandBuffer> commands = (__bridge id<MTLCommandBuffer>)cb;
        id<MTLTexture> to = (__bridge id<MTLTexture>)target;
        CVPixelBufferRef from = buffer;
        int bits = 0, across = 0, down = 0;
        id<MTLRenderPipelineState> pipe = pipeline(commands.device, to.pixelFormat);
        if (!pipe || !fp_scrub_planes(buffer, &bits, &across, &down)) return false;
        CVMetalTextureRef planes[2] = {NULL, NULL};
        for (size_t i = 0; i < 2; i++) {
            MTLPixelFormat f = bits == 8 ? (i ? MTLPixelFormatRG8Unorm : MTLPixelFormatR8Unorm) : (i ? MTLPixelFormatRG16Unorm : MTLPixelFormatR16Unorm);
            if (CVMetalTextureCacheCreateTextureFromImage(NULL, S.cache, from, NULL, f, CVPixelBufferGetWidthOfPlane(from, i), CVPixelBufferGetHeightOfPlane(from, i), i, &planes[i]) != kCVReturnSuccess) {
                if (planes[0]) CFRelease(planes[0]);
                return false;
            }
        }
        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor new];
        pass.colorAttachments[0].texture = to;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 1);
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        id<MTLRenderCommandEncoder> e = [commands renderCommandEncoderWithDescriptor:pass];
        [e setRenderPipelineState:pipe];
        [e setViewport:(MTLViewport){box[0], box[1], box[2], box[3], 0, 1}];
        [e setScissorRect:(MTLScissorRect){0, 0, to.width, to.height}];
        [e setFragmentTexture:CVMetalTextureGetTexture(planes[0]) atIndex:0];
        [e setFragmentTexture:CVMetalTextureGetTexture(planes[1]) atIndex:1];
        [e setFragmentBytes:look length:look_size atIndex:0];
        [e drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
        [e endEncoding];
        // The planes are the decoder's memory: it may write the next picture there once they are let go.
        CVMetalTextureRef a = planes[0], b = planes[1];
        CFRetain(from);
        [commands addCompletedHandler:^(id<MTLCommandBuffer> done) {
            CFRelease(a);
            CFRelease(b);
            CFRelease(from);
        }];
        return true;
    }
}

// The textures the cache kept for pictures that are gone.
void fp_scrub_rest(void) {
    if (S.cache) CVMetalTextureCacheFlush(S.cache, 0);
}

// `--scrub-selftest`: the same pass into memory, `out` four bytes a pixel as the layer has them.
bool fp_scrub_into(void *buffer, const void *look, size_t look_size, const double box[4], bool ten, uint32_t w, uint32_t h, void *out) {
    @autoreleasepool {
        static id<MTLDevice> dev;
        static id<MTLCommandQueue> queue;
        if (!dev) { dev = MTLCreateSystemDefaultDevice(); queue = [dev newCommandQueue]; }
        MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:ten ? MTLPixelFormatBGR10A2Unorm : MTLPixelFormatBGRA8Unorm width:w height:h mipmapped:NO];
        d.usage = MTLTextureUsageRenderTarget;
        d.storageMode = MTLStorageModeShared;
        id<MTLTexture> t = [dev newTextureWithDescriptor:d];
        id<MTLCommandBuffer> cb = [queue commandBuffer];
        bool ok = fp_scrub_draw((__bridge void *)cb, buffer, (__bridge void *)t, look, look_size, box);
        [cb commit];
        [cb waitUntilCompleted];
        if (ok) [t getBytes:out bytesPerRow:w * 4 fromRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0];
        return ok;
    }
}
