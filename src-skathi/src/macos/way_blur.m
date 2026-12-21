// The blur of the mini player's way into its tab past the screen's edge and back (morph.m, the ways with `tab`).
//
// The window goes from the film's shape to a narrow upright one, and the picture held in it is squeezed with it
// (child.rs `stretch`). Seen sharp that is a film out of its proportions; blurred as the tab blurs it (MiniTab.svelte:
// the same radius and saturation), it is the film's colours gathering into the tab. The page cannot draw it: its views
// are hidden for the way. So the filter is on the video layer: on the way in it comes up while the window still stands
// (the way waits for the page's restyle, morph.m `settled`), run by the window server, and stays until the page, with the
// tab's own blur, is shown (child.rs `show_page`); on the way back it is there from the start and clears with the steps.
//
// `CAFilter` is QuartzCore's own and not public: where it is not there, or its keys are not, the way goes without it.

#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>

@interface NSObject (FPFilter)
+ (id)filterWithType:(NSString *)type;
@end

// MiniTab.svelte's `backdrop-filter: blur(14px) saturate(1.5)`, and app.css's `--tab-veil` over it.
static const double RADIUS = 14, SATURATION = 1.5;
static const CGFloat VEIL[] = {16 / 255.0, 16 / 255.0, 22 / 255.0, 0.22};
static const double COMES_UP = 0.09;

static __weak CALayer *g_layer;
static CALayer *g_veil;

static id fp_filter(NSString *type, NSString *name, NSString *key, double value) {
    @try {
        id f = [NSClassFromString(@"CAFilter") filterWithType:type];
        [f setValue:name forKey:@"name"];
        [f setValue:@(value) forKey:key];
        return f;
    } @catch (NSException *e) {
        return nil;
    }
}

static void fp_ramp(CALayer *layer, NSString *path, double from, double to) {
    CABasicAnimation *a = [CABasicAnimation animationWithKeyPath:path];
    a.fromValue = @(from);
    a.toValue = @(to);
    a.duration = COMES_UP;
    a.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    [layer addAnimation:a forKey:path];
}

void fpui_way_blur_end(void) {
    CALayer *layer = g_layer;
    g_layer = nil;
    if (!layer) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [layer removeAnimationForKey:@"filters.fpblur.inputRadius"];
    [layer removeAnimationForKey:@"filters.fpcolour.inputAmount"];
    layer.filters = nil;
    [g_veil removeFromSuperlayer];
    g_veil = nil;
    [CATransaction commit];
}

// `in`: into the tab, the blur coming up; else back from it, at its whole strength now. In the turn the picture is held.
void fpui_way_blur(void *metal, int in) {
    fpui_way_blur_end();
    CALayer *layer = (__bridge CALayer *)metal;
    id blur = fp_filter(@"gaussianBlur", @"fpblur", @"inputRadius", RADIUS);
    id colour = fp_filter(@"colorSaturate", @"fpcolour", @"inputAmount", SATURATION);
    if (!layer || !blur || !colour) return;
    @try {
        // Without it the edges fade out over what is behind the window.
        [blur setValue:@YES forKey:@"inputNormalizeEdges"];
    } @catch (NSException *e) {
        return;
    }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    layer.filters = @[ blur, colour ];
    // Far larger than the window at either end of the way, so that nothing has to size it.
    g_veil = [CALayer layer];
    g_veil.frame = CGRectMake(-4000, -4000, 12000, 12000);
    g_veil.zPosition = 1000;
    CGColorRef ink = CGColorCreateSRGB(VEIL[0], VEIL[1], VEIL[2], VEIL[3]);
    g_veil.backgroundColor = ink;
    CGColorRelease(ink);
    [layer addSublayer:g_veil];
    if (in) {
        fp_ramp(layer, @"filters.fpblur.inputRadius", 0, RADIUS);
        fp_ramp(layer, @"filters.fpcolour.inputAmount", 1, SATURATION);
        fp_ramp(g_veil, @"opacity", 0, 1);
    }
    [CATransaction commit];
    g_layer = layer;
}

// A step of the way back, `left` of it still to go (1 to 0).
void fpui_way_blur_left(double left) {
    CALayer *layer = g_layer;
    if (!layer) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [layer setValue:@(RADIUS * left) forKeyPath:@"filters.fpblur.inputRadius"];
    [layer setValue:@(1 + (SATURATION - 1) * left) forKeyPath:@"filters.fpcolour.inputAmount"];
    g_veil.opacity = (float)left;
    [CATransaction commit];
}
