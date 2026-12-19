// The host's Metal library (kernels.metal, compiled by build.rs and carried by the executable).
#import <Metal/Metal.h>

const void *fp_metallib(size_t *len); // vk.rs

id<MTLLibrary> fp_metal_library(id<MTLDevice> dev) {
    size_t len = 0;
    const void *bytes = fp_metallib(&len);
    // The bytes are the executable's own, so the destructor has nothing to free.
    dispatch_data_t data = dispatch_data_create(bytes, len, NULL, ^{});
    NSError *err = nil;
    id<MTLLibrary> lib = [dev newLibraryWithData:data error:&err];
    if (!lib) fprintf(stderr, "[fpui metal] the library was refused: %s\n", err.localizedDescription.UTF8String);
    return lib;
}
