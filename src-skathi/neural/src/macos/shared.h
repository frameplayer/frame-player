// What engine.m and motion.m both use.
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

struct look {
    int w, h, matrix, full_range, chroma;
};

// How a frame's numbers become RGB.
struct colours {
    float scale, y0, ys, c0, cs, kr, kb;
};

__attribute__((visibility("hidden"))) void fpn_say(char *err, int n, NSString *text);
__attribute__((visibility("hidden"))) NSDictionary *fpn_surface(void);
// 8 or 10 bits of 4:2:0, or -1.
__attribute__((visibility("hidden"))) int fpn_bits(CVPixelBufferRef b);
__attribute__((visibility("hidden"))) struct colours fpn_colours(const struct look *l, BOOL ten);
__attribute__((visibility("hidden"))) id<MTLTexture> fpn_plane(CVMetalTextureCacheRef c, CVPixelBufferRef b, size_t n, MTLPixelFormat format, BOOL write, NSMutableArray *hold);
