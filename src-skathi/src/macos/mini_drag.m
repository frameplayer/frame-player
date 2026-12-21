// The mini player moved by hand, by us and not by the system (`fpui_mini_drag`).
//
// `-[NSWindow performWindowDragWithEvent:]` gives the window to the window server for the drag, and at the edge of
// the screen that drag is macOS's own business: held there it tiles the window (half the screen: a mini player let go
// of past the edge stayed 864x486 on a 1728 pt screen, over or instead of its way to the tab) and turns to the next
// Space. The mini player is taken past the edge on purpose, to be put away, so it follows the pointer from here: each
// drag event moves the frame, and the release ends it. An ordinary window keeps the system's drag and its tiling.
// (Windows arranges it the same way, and is kept from it by the window's style: windows/morph.rs `set_role`.)
//
// The drags are kept from the page, as the system's loop keeps them; the release goes on to it, and the click it may
// make there is one both callers already expect after a drag (input.svelte.ts `suppressNextClick`, MiniTab.svelte).
//
// The tab past the edge is no window to resize either: its edges are the button's (`fpui_tab_lock`).

#import <Cocoa/Cocoa.h>

extern void *fpui_morph_window(void);
extern int fpui_morph_busy(void);
extern int fpui_ptr_on(void);

static int g_role; // 0 the player's window, 1 the mini player, 2 its tab
static id g_monitor;
static NSPoint g_grab; // the pointer from the frame's corner
static BOOL g_regrab;

static NSWindow *fp_mini_window(void) { return (__bridge NSWindow *)fpui_morph_window(); }

static void fp_mini_grab(NSWindow *w) {
    NSPoint p = NSEvent.mouseLocation;
    g_grab = NSMakePoint(p.x - w.frame.origin.x, p.y - w.frame.origin.y);
    g_regrab = NO;
}

static void fp_mini_stop(void) {
    if (g_monitor) [NSEvent removeMonitor:g_monitor];
    g_monitor = nil;
}

// Under the menu bar the picture could not be taken hold of again: the top stops there, as in the system's drag.
static void fp_mini_follow(void) {
    NSWindow *w = fp_mini_window();
    if (!w) return;
    // A way of the page's has the frame: taken hold of anew once it is over.
    if (fpui_morph_busy()) { g_regrab = YES; return; }
    if (g_regrab) fp_mini_grab(w);
    NSPoint p = NSEvent.mouseLocation, to = NSMakePoint(round(p.x - g_grab.x), round(p.y - g_grab.y));
    for (NSScreen *s in NSScreen.screens)
        if (NSMouseInRect(p, s.frame, NO)) to.y = MIN(to.y, NSMaxY(s.visibleFrame) - w.frame.size.height);
    if (!NSEqualPoints(to, w.frame.origin)) [w setFrameOrigin:to];
}

// A mouse event of ours while the drag runs. 1: it was the drag's, and goes no further.
int fpui_mini_drag_event(void *event) {
    if (!g_monitor) return 0;
    NSEvent *e = (__bridge NSEvent *)event;
    if (e.type == NSEventTypeLeftMouseDragged) {
        fp_mini_follow();
        return 1;
    }
    // The release, or a move or a press that says it was missed.
    if (e.type == NSEventTypeLeftMouseUp) fp_mini_follow();
    fp_mini_stop();
    return 0;
}

// The drag begun, from a move with the button down: 2. 0 where it is not the mini player's, 1 where it is and the button
// is up already (a quick press whose last move came late): no drag, and none for the system.
int fpui_mini_drag(void) {
    NSWindow *w = fp_mini_window();
    if (!g_role || !w) return 0;
    if (!(NSEvent.pressedMouseButtons & 1) && !fpui_ptr_on()) return 1;
    fp_mini_stop();
    fp_mini_grab(w);
    g_monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp | NSEventMaskLeftMouseDown | NSEventMaskMouseMoved
                                                      handler:^NSEvent *(NSEvent *e) { return fpui_mini_drag_event((__bridge void *)e) ? nil : e; }];
    return 2;
}

// The tab's size is its largest as it is its smallest (the page's minimum). Not by the style's resizable bit, and only
// for the tab: a window without the bit, or at its largest size inside the screen, answers that it is zoomed, and the page
// takes it for a maximized one, which is not dragged. `on`: a way has ended in the tab (morph.m); off for the next way.
void fpui_tab_lock(NSWindow *w, int on) {
    static __weak NSWindow *locked;
    if (on) {
        w.contentMaxSize = [w contentRectForFrameRect:w.frame].size;
        locked = w;
        return;
    }
    // Skathi carries the limit over to the window it swaps in: both are freed.
    NSWindow *was = locked;
    if (!was) return;
    locked = nil;
    was.contentMaxSize = NSMakeSize(CGFLOAT_MAX, CGFLOAT_MAX);
    if (w && w != was) w.contentMaxSize = NSMakeSize(CGFLOAT_MAX, CGFLOAT_MAX);
}

// The page says `window` before the way out begins: a drag still held must not go on with the full window.
void fpui_window_role(int role) {
    g_role = role;
    if (role == 0) fp_mini_stop();
    if (role != 2) fpui_tab_lock(fp_mini_window(), 0);
}

void fpui_pointer_place(double *out) {
    NSPoint p = NSEvent.mouseLocation;
    out[0] = p.x;
    out[1] = p.y;
}
