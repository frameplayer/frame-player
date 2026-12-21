// The player's window with corners of the viewer's own radius (window-look.ts).
//
// The window is not opaque, so AppKit takes its shadow and its hairline from what is drawn: cut by the
// content view's layer at a radius above the system's own (16 pt on macOS 26) both follow the cut
// (measured in captures at 22 and 26). At the system's radius or less there is nothing to cut.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>

void *fpui_fs_window(void);

/// `radius` in points; 0 for square corners (fullscreen, where the screen has its own). Main thread.
void fpui_window_corners(double radius) {
    NSWindow *w = (__bridge NSWindow *)fpui_fs_window();
    NSView *content = w.contentView;
    if (!content.layer) return;
    if (content.layer.cornerRadius == radius) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    content.layer.cornerRadius = radius;
    content.layer.masksToBounds = radius > 0;
    [CATransaction commit];
    [w invalidateShadow];
}
