// The mini player's way in and out as one animated change of the window's frame (morph.rs).
//
// The window's frame is stepped once per display frame from a CADisplayLink on its content view, as the
// fullscreen transition without a Space steps it (fullscreen.m `fp_animate`), eased by the time each step will
// be on screen. While it runs the picture is mpv's last drawable held and scaled by Core Animation with the
// window (child.rs `freeze`), and the page's views are hidden: no page frame is laid out mid-way, so neither
// the controls nor a placement a frame behind the window can show. The target is clamped here, in AppKit's
// own coordinates, into the visible frame of the screen it is on, and the mini player's corner is counted
// from the visible frame of the screen the window is on: no conversion through the page's screen and scale.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>

typedef void (*fp_morph_fn)(void);
// The window the picture is in now (morph.rs): Skathi's panel swap moves the page between two windows, and a
// swap that lands while a way runs is followed to the window it moved to.
extern void *fpui_morph_window(void);
// The way back from the tab past the edge clears its blur by the steps (way_blur.m).
extern void fpui_way_blur_left(double left);
// The tab past the edge is not resized by its edges (mini_drag.m).
extern void fpui_tab_lock(NSWindow *w, int on);

@interface FPMorph : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) NSRect from, to;
@property(nonatomic) CFTimeInterval t0, duration, last, prev, stretched;
@property(nonatomic) int byTimer; // steps the timer took, for the log
@property(nonatomic) int quiet;   // display link frames on time in a row before the first step
@property(nonatomic) BOOL moving; // the first step was taken
@property(nonatomic) BOOL toTab; // ends in the tab, whose size is held from then on
@property(nonatomic) BOOL clears; // the way back from the tab: its blur goes with the steps
@property(nonatomic) BOOL easeOut; // a fit's way: eased out, from the first frame (`fpui_morph`)
@property(nonatomic) CFTimeInterval called, waited;
@property(nonatomic) NSSize minBefore;
@property(nonatomic) NSWindowAnimationBehavior behavior;
@property(nonatomic) fp_morph_fn step, done;
- (void)tick:(CADisplayLink *)link;
- (void)stepAt:(CFTimeInterval)when;
@end

static FPMorph *g_morph;
// The page's views (Skathi's GPUI views) keep their size while a way runs: hidden, they are not seen, and
// sized with every step they laid the page out at every step on the main thread, which held the steps 10-65 ms
// apart (measured). They take the window's size once, at the end.
static NSMutableArray<NSView *> *g_pinned;
static NSMutableArray<NSNumber *> *g_pinnedMasks;
static void fp_pin_page(NSWindow *window) {
    if (getenv("FPUI_MORPH_PAGE")) return;
    if (!g_pinned) { g_pinned = [NSMutableArray new]; g_pinnedMasks = [NSMutableArray new]; }
    for (NSView *v in window.contentView.subviews) {
        if (![NSStringFromClass(v.class) hasPrefix:@"GPUI"] || [g_pinned containsObject:v]) continue;
        [g_pinned addObject:v];
        [g_pinnedMasks addObject:@(v.autoresizingMask)];
        v.autoresizingMask = NSViewNotSizable;
    }
}
static void fp_unpin_page(void) {
    for (NSUInteger i = 0; i < g_pinned.count; i++) {
        NSView *v = g_pinned[i];
        v.autoresizingMask = (NSAutoresizingMaskOptions)g_pinnedMasks[i].unsignedIntegerValue;
        NSView *sup = v.superview;
        if (sup && !NSEqualRects(v.frame, sup.bounds)) v.frame = sup.bounds;
    }
    [g_pinned removeAllObjects];
    [g_pinnedMasks removeAllObjects];
}
static CADisplayLink *g_link;
static NSTimer *g_timer;
static id g_activity;

static void fp_morph_stop(void) {
    [g_link invalidate];
    g_link = nil;
    [g_timer invalidate];
    g_timer = nil;
    if (g_activity) [NSProcessInfo.processInfo endActivity:g_activity];
    g_activity = nil;
    g_morph = nil;
}

static void fp_morph_log(NSString *what) {
    if (getenv("FPUI_MORPH_LOG") || getenv("FPUI_GLASS_WINLOG")) NSLog(@"[fpui morph] %@", what);
}

@implementation FPMorph
- (void)tick:(CADisplayLink *)link {
    self.last = CACurrentMediaTime();
    CFTimeInterval frame = link.targetTimestamp - link.timestamp;
    frame = frame > 0.002 && frame < 0.05 ? frame : 1.0 / 60.0;
    if (!self.moving && ![self settled:link.targetTimestamp frame:frame]) return;
    [self catchUp:link.targetTimestamp frame:frame];
    [self stepAt:link.targetTimestamp];
}
// The first step waits for the main thread to be free: three display link frames on time in a row (a fit: one,
// `settleFrames`), 150 ms at most. The page switches mode as the way starts (the picture held, its views hidden), and
// that is a restyle of the whole page (`restyle_all`, 45 and 25 ms in two frames, measured) which, landing after the
// first steps, held the window still mid-way. Done before, it is a hold of the frame where it stands, which nobody
// sees as a jerk.
// `FPUI_MORPH_SETTLE=0`: at once, for measuring against.
- (BOOL)settled:(CFTimeInterval)when frame:(CFTimeInterval)frame {
    static int off = -1;
    if (off < 0) off = getenv("FPUI_MORPH_SETTLE") && !strcmp(getenv("FPUI_MORPH_SETTLE"), "0");
    BOOL onTime = self.prev > 0 && when - self.prev < frame * 1.5;
    self.quiet = onTime ? self.quiet + 1 : 0;
    self.prev = when;
    if (!off && self.quiet < [self settleFrames] && when - self.called < 0.15) return NO;
    self.moving = YES;
    self.waited = when - self.called;
    // The curve starts here, one frame in.
    self.t0 = when - frame;
    return YES;
}
// A fit waits one frame on time (`FIT_SETTLE`): the page changes no mode around it, and each frame waited is a frame
// of the new film beside bars in the old window. Measured over 15 fits each, the steps of a fit's first 120 ms stood
// no further apart with one frame waited than with three (at most 22-25 ms against 24-26), and no wait at all held
// them up to 33 ms apart (KNOWN-ISSUES 112). `FPUI_MORPH_FIT_SETTLE=<frames>` for measuring against (3: the ways').
static const int FIT_SETTLE = 1;
- (int)settleFrames {
    static int fit = -2;
    if (fit == -2) {
        const char *v = getenv("FPUI_MORPH_FIT_SETTLE");
        fit = v && *v ? atoi(v) : FIT_SETTLE;
    }
    return self.easeOut ? fit : 3;
}
// A step that comes late (the main thread held by the page laying itself out in the other mode, 18-37 ms in the
// first 100 ms of a way, measured) moves the curve on by one frame, not by the time that passed: the clock is
// put back by the lateness. Eased by the clock alone, each such hold was followed by a jump of two to four
// frames' travel, which read as jerks; now it reads as a short hold. At most 120 ms in all, so a long stall
// still ends the way. `FPUI_MORPH_STRETCH=0`: by the clock alone, for measuring against.
- (void)catchUp:(CFTimeInterval)when frame:(CFTimeInterval)frame {
    static int off = -1;
    if (off < 0) off = getenv("FPUI_MORPH_STRETCH") && !strcmp(getenv("FPUI_MORPH_STRETCH"), "0");
    if (off) return;
    CFTimeInterval late = when - self.prev - frame;
    if (self.prev > 0 && late > frame * 0.5 && self.stretched < 0.12) {
        late = MIN(late, 0.12 - self.stretched);
        self.t0 += late;
        self.stretched += late;
    }
    self.prev = when;
}
- (void)stepAt:(CFTimeInterval)when {
    NSWindow *now = (__bridge NSWindow *)fpui_morph_window();
    if (now && now != self.window) {
        fp_morph_log([NSString stringWithFormat:@"the page moved to another window at %@", NSStringFromRect(now.frame)]);
        NSWindow *old = self.window;
        if (old) {
            if (NSEqualSizes(old.contentMinSize, NSMakeSize(1, 1))) old.contentMinSize = self.minBefore;
            old.animationBehavior = self.behavior;
        }
        self.minBefore = now.contentMinSize;
        self.behavior = now.animationBehavior;
        now.contentMinSize = NSMakeSize(1, 1);
        now.animationBehavior = NSWindowAnimationBehaviorNone;
        self.window = now;
        fp_pin_page(now);
    }
    NSWindow *window = self.window;
    if (!window) {
        fp_unpin_page();
        fp_morph_fn done = self.done;
        fp_morph_stop();
        if (done) done();
        return;
    }
    NSRect from = self.from, to = self.to;
    double p = (when - self.t0) / self.duration;
    if (p >= 1.0) p = 1.0;
    if (p < 0) p = 0;
    // Cubic ease in and out: the window leaves its place softly and settles in the corner. A fit eases out
    // (quadratic): the new film is already on screen with bars beside it, and under the ease in the window moved
    // less than a pixel a frame for the first 20-40 ms, longest when the shape changed least (KNOWN-ISSUES 112).
    // It starts at twice the mean speed (the ease in and out peaks at one and a half times it, mid-way) and comes
    // to rest as softly. `FPUI_MORPH_EASE=inout`: a fit eased as the ways, for measuring against.
    static int inout = -1;
    if (inout < 0) inout = getenv("FPUI_MORPH_EASE") && !strcmp(getenv("FPUI_MORPH_EASE"), "inout");
    double e = self.easeOut && !inout ? 1 - (1 - p) * (1 - p) : p < 0.5 ? 4 * p * p * p : 1 - pow(-2 * p + 2, 3) / 2;
    NSRect r = p >= 1.0 ? to
                        : NSMakeRect(round(from.origin.x + (to.origin.x - from.origin.x) * e),
                                     round(from.origin.y + (to.origin.y - from.origin.y) * e),
                                     round(from.size.width + (to.size.width - from.size.width) * e),
                                     round(from.size.height + (to.size.height - from.size.height) * e));
    CFTimeInterval a = CACurrentMediaTime();
    if (!NSEqualRects(r, window.frame)) [window setFrame:r display:p >= 1.0];
    if (p >= 1.0) fp_unpin_page();
    if (self.clears) fpui_way_blur_left(1 - e);
    if (self.step) self.step();
    if (getenv("FPUI_MORPH_LOG")) fp_morph_log([NSString stringWithFormat:@"step %.2f got %@ (%.1f ms)", p, NSStringFromRect(window.frame), (CACurrentMediaTime() - a) * 1000]);
    if (p >= 1.0) {
        // The minimum the window had before, unless something set another meanwhile (the page's own).
        if (NSEqualSizes(window.contentMinSize, NSMakeSize(1, 1))) window.contentMinSize = self.minBefore;
        if (self.toTab) fpui_tab_lock(window, 1);
        window.animationBehavior = self.behavior;
        fp_morph_log([NSString stringWithFormat:@"end %@ (asked %@), first step after %.0f ms, held %.0f ms, %d steps by the timer", NSStringFromRect(window.frame), NSStringFromRect(to), self.waited * 1000, self.stretched * 1000, self.byTimer]);
        fp_unpin_page();
        fp_morph_fn done = self.done;
        fp_morph_stop();
        if (done) done();
    }
}
@end

// The screen a rectangle (AppKit coordinates) is on: the one with most of it, else the window's.
static NSScreen *fp_screen_for(NSRect r, NSWindow *window) {
    NSScreen *best = nil;
    CGFloat most = 0;
    for (NSScreen *s in NSScreen.screens) {
        NSRect i = NSIntersectionRect(s.frame, r);
        CGFloat a = i.size.width * i.size.height;
        if (a > most) {
            most = a;
            best = s;
        }
    }
    return best ?: (window.screen ?: NSScreen.mainScreen);
}

// The rectangle inside a visible frame: no larger than it, then moved in, each axis on its own.
static NSRect fp_inside(NSRect r, NSRect vf) {
    r.size.width = MIN(r.size.width, vf.size.width);
    r.size.height = MIN(r.size.height, vf.size.height);
    r.origin.x = MIN(MAX(r.origin.x, NSMinX(vf)), NSMaxX(vf) - r.size.width);
    r.origin.y = MIN(MAX(r.origin.y, NSMinY(vf)), NSMaxY(vf) - r.size.height);
    return r;
}

static CGFloat fp_primary_height(void) {
    NSArray<NSScreen *> *all = NSScreen.screens;
    return all.count ? all[0].frame.size.height : 0;
}

// `x`, `y`, `w`, `h`: the frame in points, `y` down from the primary screen's top (the page's coordinates,
// Skathi's `getBounds`). `corner`: `x` and `y` are not used, the frame goes to the bottom right corner of the
// visible frame of the screen the window is on, `pad` points in. The frame is taken inside the visible frame of
// its screen either way, unless `past`: the mini player put away past the screen's edge. `ms` 0: at once.
// `ease_out`: eased out from the first frame (a fit), else in and out.
// `clears`: the way back from the tab, whose blur goes with the steps.
// `out`: the frame it goes to, in the page's coordinates. 1 when the animation started (its end calls `done`), 2
// when the frame was set at once, 0 with no window.
int fpui_morph(void *win, double x, double y, double w, double h, int corner, double pad, double ms, int ease_out, int past, int clears,
               fp_morph_fn step, fp_morph_fn done, double *out) {
    NSWindow *window = (__bridge NSWindow *)win;
    if (!window) return 0;
    if (g_morph) {
        // A second way while one runs: the first ends where it was going, now.
        FPMorph *m = g_morph;
        m.t0 = CACurrentMediaTime() - m.duration;
        [m stepAt:CACurrentMediaTime()];
    }
    CGFloat ph = fp_primary_height();
    NSRect to;
    if (corner) {
        NSScreen *s = window.screen ?: fp_screen_for(window.frame, window);
        NSRect vf = s.visibleFrame;
        to = NSMakeRect(NSMaxX(vf) - w - pad, NSMinY(vf) + pad, w, h);
        to = fp_inside(to, vf);
    } else {
        to = NSMakeRect(x, ph - y - h, w, h);
        if (!past) to = fp_inside(to, fp_screen_for(to, window).visibleFrame);
    }
    to = NSMakeRect(round(to.origin.x), round(to.origin.y), round(to.size.width), round(to.size.height));
    out[0] = to.origin.x;
    out[1] = ph - NSMaxY(to);
    out[2] = to.size.width;
    out[3] = to.size.height;
    fpui_tab_lock(window, 0);
    NSRect from = window.frame;
    fp_morph_log([NSString stringWithFormat:@"%@ -> %@ in %.0f ms%@", NSStringFromRect(from), NSStringFromRect(to), ms, ease_out ? @", eased out" : @""]);
    if (ms <= 0 || NSEqualRects(from, to)) {
        NSSize min = window.contentMinSize;
        window.contentMinSize = NSMakeSize(1, 1);
        [window setFrame:to display:YES];
        window.contentMinSize = min;
        if (past) fpui_tab_lock(window, 1);
        return 2;
    }
    FPMorph *m = [FPMorph new];
    m.window = window;
    m.from = from;
    m.to = to;
    m.duration = ms / 1000.0;
    m.easeOut = ease_out != 0;
    m.clears = clears != 0;
    m.toTab = past != 0;
    m.step = step;
    m.done = done;
    // `setFrame:` answers to the window's minimum, which may still be the other mode's: none for the way.
    m.minBefore = window.contentMinSize;
    window.contentMinSize = NSMakeSize(1, 1);
    // The window that is ordered out after the way (Skathi's panel swap) goes without AppKit's closing animation,
    // which showed its last page frame for 40-70 ms (KNOWN-ISSUES 79).
    m.behavior = window.animationBehavior;
    window.animationBehavior = NSWindowAnimationBehaviorNone;
    g_activity = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityLatencyCritical | NSActivityUserInitiated
                                                              reason:@"mini player"];
    fp_pin_page(window);
    m.t0 = m.last = m.called = CACurrentMediaTime();
    g_morph = m;
    g_link = [window.contentView displayLinkWithTarget:m selector:@selector(tick:)];
    g_link.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
    [g_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    // The display link stops in the background now and then: a timer steps the way meanwhile.
    g_timer = [NSTimer timerWithTimeInterval:1.0 / 30.0
                                     repeats:YES
                                       block:^(NSTimer *t) {
                                         FPMorph *s = g_morph;
                                         if (s && CACurrentMediaTime() - s.last > 0.05) {
                                             s.last = CACurrentMediaTime();
                                             if (!s.moving) {
                                                 s.moving = YES;
                                                 s.waited = s.last - s.called;
                                                 s.t0 = s.last - 1.0 / 30.0;
                                                 s.prev = s.last;
                                             }
                                             [s catchUp:s.last frame:1.0 / 30.0];
                                             s.byTimer++;
                                             fp_morph_log(@"step by the timer: no display link frame for 50 ms");
                                             [s stepAt:CACurrentMediaTime()];
                                         }
                                       }];
    [NSRunLoop.mainRunLoop addTimer:g_timer forMode:NSRunLoopCommonModes];
    return 1;
}

int fpui_morph_busy(void) { return g_morph != nil; }

// The frame of the window the picture is in, in the page's coordinates (CSS px, `y` down from the primary
// screen's top), and its screen's scale. Skathi's `appWindow.getBounds()` answers the window whose frame is being
// committed, and a click in a menu's own window is handled in that window's: read then, the frame kept for the
// way back from the mini player was the menu's (an upright 256x395 at the menu's place, measured).
int fpui_window_frame(void *win, double *out) {
    NSWindow *window = (__bridge NSWindow *)win;
    if (!window) return 0;
    NSRect f = window.frame;
    out[0] = f.origin.x;
    out[1] = fp_primary_height() - NSMaxY(f);
    out[2] = f.size.width;
    out[3] = f.size.height;
    out[4] = window.backingScaleFactor;
    return 1;
}

// The window moved, its size kept, wherever that is: `x`, `y` as `fpui_morph`'s.
void fpui_window_place(void *win, double x, double y) {
    NSWindow *window = (__bridge NSWindow *)win;
    if (!window || g_morph) return;
    [window setFrameOrigin:NSMakePoint(round(x), round(fp_primary_height() - y - window.frame.size.height))];
}

// Which sides of the window's screen the mini player may be put away past (`out`: left, right): the visible frame
// reaches the screen's edge there (no Dock, nor the few points an auto-hidden one keeps) and no other screen stands
// beside it, on which the window would show instead. A screen reaching the strip beyond any part of that edge counts
// (100 pt of it: the tab's far side and its shadow): the window can be moved along it. 0 with no window.
int fpui_screen_edges(void *win, int *out) {
    NSWindow *window = (__bridge NSWindow *)win;
    if (!window) return 0;
    NSScreen *screen = fp_screen_for(window.frame, window);
    NSRect f = screen.frame, vf = screen.visibleFrame;
    out[0] = NSMinX(vf) - NSMinX(f) < 1;
    out[1] = NSMaxX(f) - NSMaxX(vf) < 1;
    for (NSScreen *s in NSScreen.screens) {
        NSRect o = s.frame;
        if (NSEqualRects(o, f) || NSMaxY(o) <= NSMinY(f) || NSMinY(o) >= NSMaxY(f)) continue;
        if (NSMinX(o) < NSMinX(f) && NSMaxX(o) > NSMinX(f) - 100) out[0] = 0;
        if (NSMaxX(o) > NSMaxX(f) && NSMinX(o) < NSMaxX(f) + 100) out[1] = 0;
    }
    return 1;
}

// Skathi's panel (the mini player's window: always on top, over other apps' Spaces) is ordered in by a swap at the
// frame the window has, and AppKit constrains a window it orders in: one mostly past the screen's edge was moved
// whole onto it (measured: x 1400 to 410 for a 1318 px window on a 1728 px screen) before the way into the mini
// player began, which the owner saw as a jump. Where the mini player stands is the page's and the morph's to say (kept
// inside the work area, or a tab of it left past the edge), so the panel takes its frame as it is.
static NSRect (*g_constrain)(id, SEL, NSRect, NSScreen *);
static NSRect fp_constrain(id self, SEL cmd, NSRect r, NSScreen *s) {
    static Class panel;
    if (!panel) panel = NSClassFromString(@"GPUIWorkspacePanel");
    if (panel && [self isKindOfClass:panel]) return r;
    return g_constrain(self, cmd, r, s);
}

void fpui_morph_install(void) {
    static BOOL done;
    if (done || getenv("FPUI_PANEL_CONSTRAIN")) return;
    done = YES;
    Method m = class_getInstanceMethod(NSWindow.class, @selector(constrainFrameRect:toScreen:));
    if (m) g_constrain = (void *)method_setImplementation(m, (IMP)fp_constrain);
}

/// For the stall watch (ptrtest.m): ms since the way's last step, or -1 when no way runs. Any thread.
double fpui_morph_since_step(void) {
    FPMorph *m = g_morph;
    return m ? (CACurrentMediaTime() - m.last) * 1000 : -1;
}
