// The default app for a file type, asked and set through LaunchServices (default_app.rs).
//
// Every string handed back is malloc'd and freed by the caller with `fpui_da_free`. None of these
// runs on the main thread: `fpui_da_set` waits for NSWorkspace's completion handler, which the
// system calls on a queue of its own.
#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

static char *fp_copy(NSString *s) {
    if (!s) return NULL;
    return strdup(s.UTF8String);
}

void fpui_da_free(char *s) { free(s); }

// The type Finder gives a file with this extension: a real one when anybody (the system, an
// application, our own Info.plist) declares it, `dyn.*` otherwise. Among several declarations for
// one extension the one LaunchServices prefers, which is the one whose default matters.
char *fpui_da_type_for_ext(const char *ext) {
    @autoreleasepool {
        NSString *e = [NSString stringWithUTF8String:ext];
        UTType *t = [UTType typeWithFilenameExtension:e conformingToType:UTTypeAudiovisualContent];
        if (!t) t = [UTType typeWithFilenameExtension:e];
        return t ? fp_copy(t.identifier) : NULL;
    }
}

// The bundle identifier of the application LaunchServices opens this type with now, or NULL.
char *fpui_da_handler(const char *uti) {
    @autoreleasepool {
        UTType *t = [UTType typeWithIdentifier:[NSString stringWithUTF8String:uti]];
        if (!t) return NULL;
        NSURL *app = [[NSWorkspace sharedWorkspace] URLForApplicationToOpenContentType:t];
        if (!app) return NULL;
        return fp_copy([NSBundle bundleWithURL:app].bundleIdentifier);
    }
}

// This process's bundle identifier when it runs from an application bundle, else NULL: a
// development build is no application LaunchServices can name as a default.
char *fpui_da_own_id(void) {
    @autoreleasepool {
        NSBundle *b = [NSBundle mainBundle];
        if (![b.bundleURL.pathExtension isEqualToString:@"app"]) return NULL;
        return fp_copy(b.bundleIdentifier);
    }
}

// Makes `bundle_id` (NULL: this application) the default for `uti`. NULL when done, else why not.
char *fpui_da_set(const char *uti, const char *bundle_id) {
    @autoreleasepool {
        UTType *t = [UTType typeWithIdentifier:[NSString stringWithUTF8String:uti]];
        if (!t) return fp_copy(@"unknown type");
        NSURL *app;
        if (bundle_id) {
            app = [[NSWorkspace sharedWorkspace]
                URLForApplicationWithBundleIdentifier:[NSString stringWithUTF8String:bundle_id]];
            if (!app) return fp_copy(@"application not found");
        } else {
            app = [NSBundle mainBundle].bundleURL;
        }
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block NSString *failure = nil;
        [[NSWorkspace sharedWorkspace] setDefaultApplicationAtURL:app
                                                toOpenContentType:t
                                                completionHandler:^(NSError *error) {
                                                  if (error) failure = [error.localizedDescription copy];
                                                  dispatch_semaphore_signal(done);
                                                }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)) != 0) {
            return fp_copy(@"no answer from the system in 10 s");
        }
        return fp_copy(failure);
    }
}

// Where the application with this bundle identifier is installed, or NULL: LaunchServices' first
// answer, which is the one it would open. Read for onboarding's list of other players (players.rs).
char *fpui_da_app_path(const char *bundle_id) {
    @autoreleasepool {
        NSURL *app = [[NSWorkspace sharedWorkspace]
            URLForApplicationWithBundleIdentifier:[NSString stringWithUTF8String:bundle_id]];
        return app ? fp_copy(app.path) : NULL;
    }
}

// The icon Finder shows for the application at `path`, as a PNG `px` pixels square, malloc'd, its
// length in `len`; NULL when there is none. Drawn into a bitmap of that size rather than asking for
// a representation, so the size is the one asked for whatever the icon file holds.
unsigned char *fpui_da_icon_png(const char *path, int px, size_t *len) {
    @autoreleasepool {
        *len = 0;
        NSString *app = [NSString stringWithUTF8String:path];
        NSImage *icon = nil;
        // An app whose icon predates macOS 26's format (an .icns named by CFBundleIconFile, no asset
        // catalog name) is drawn by the system inside a grey rounded square: its own file is read
        // instead, as its makers drew it. One with CFBundleIconName is already in the new format, and
        // the system's icon is that.
        NSBundle *bundle = [NSBundle bundleWithPath:app];
        NSString *named = [bundle objectForInfoDictionaryKey:@"CFBundleIconFile"];
        if (bundle && [named isKindOfClass:[NSString class]] && named.length && ![bundle objectForInfoDictionaryKey:@"CFBundleIconName"]) {
            NSString *file = [bundle pathForResource:named.stringByDeletingPathExtension ofType:@"icns"];
            if (file) icon = [[NSImage alloc] initWithContentsOfFile:file];
        }
        if (!icon) icon = [[NSWorkspace sharedWorkspace] iconForFile:app];
        if (!icon || px <= 0) return NULL;
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
                                                                        pixelsWide:px
                                                                        pixelsHigh:px
                                                                     bitsPerSample:8
                                                                   samplesPerPixel:4
                                                                          hasAlpha:YES
                                                                          isPlanar:NO
                                                                    colorSpaceName:NSDeviceRGBColorSpace
                                                                       bytesPerRow:0
                                                                      bitsPerPixel:0];
        if (!rep) return NULL;
        NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        if (!ctx) return NULL;
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:ctx];
        ctx.imageInterpolation = NSImageInterpolationHigh;
        [icon drawInRect:NSMakeRect(0, 0, px, px) fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];
        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!png.length) return NULL;
        unsigned char *out = malloc(png.length);
        if (!out) return NULL;
        memcpy(out, png.bytes, png.length);
        *len = png.length;
        return out;
    }
}
