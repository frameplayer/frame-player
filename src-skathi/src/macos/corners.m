// The player's window with corners of the viewer's own radius (window-look.ts).
//
// The window is not opaque, so AppKit takes its shadow and its hairline from what is drawn, and the window's
// background is drawn too: Skathi's is black at 0.0001, which nobody sees and the shadow follows, at the
// system's own radius (16 pt on macOS 26). The content cut at 26 then stood inside a hairline at 16 with a
// clear wedge between the two. With a clear background both follow the cut (measured in captures of a window
// with its shadow, at 20 and 26). At the system's radius or less there is nothing to cut.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>

void *fpui_fs_window(void);

/// What the page asked for last. Its first call comes before the host has the window (fullscreen.m
/// `fpui_fs_install`), which then asks for it again: without that a start kept the system's corners.
static double g_radius;

/// `radius` in points; 0 for square corners (fullscreen, where the screen has its own). Main thread.
void fpui_window_corners(double radius) {
    g_radius = radius;
    NSWindow *w = (__bridge NSWindow *)fpui_fs_window();
    NSView *content = w.contentView;
    if (!content.layer) return;
    // Clear only while there is a cut: square, the window keeps the background Skathi gave it.
    static NSColor *own;
    NSColor *ground = w.backgroundColor;
    BOOL clear = [ground isEqual:NSColor.clearColor];
    if (!clear) own = ground;
    if (content.layer.cornerRadius == radius && clear == (radius > 0)) return;
    if (radius > 0) w.backgroundColor = NSColor.clearColor;
    else if (own) w.backgroundColor = own;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    content.layer.cornerRadius = radius;
    content.layer.masksToBounds = radius > 0;
    [CATransaction commit];
    [w invalidateShadow];
}

/// The window is there: the corners asked for before it was. Main thread.
void fpui_window_corners_again(void) { fpui_window_corners(g_radius); }
