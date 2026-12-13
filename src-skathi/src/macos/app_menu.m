// The menu bar in the page's language, with version 1's items (app_menu.rs holds the titles and says
// why). Skathi builds the bar in English and has no call to add or retitle an item, so this does it in
// AppKit's own menu: Skathi's items are found by their actions and retitled, keeping those actions
// (Close Window, Quit, fullscreen and the rest take the paths Skathi and fullscreen.m gave them), and
// the player's items go in between, each sending its id to the page (`menu` `{id}`, `runMenuAction`).
//
// A rebuild in another language takes out every item this file put in (each has a tag of its own) and
// puts them in again with the new titles; the check marks are kept here so a rebuild does not drop them.
//
// A key equivalent reaches the menu only when the page did not take the keydown (Skathi's app_menu.rs):
// the page lets Cmd+comma go while "Settings…" is here (input.svelte.ts), and no binding of the page's
// may hold any other chord here (`MAC_MENU_ACCELERATORS` in keys.svelte.ts).

#import <AppKit/AppKit.h>

// app_menu.rs's `Titles`, in this order.
typedef struct {
    const char *about, *credits, *settings, *services, *hide, *hide_others, *show_all, *quit;
    const char *file, *open, *open_link, *reveal, *info, *close_window;
    const char *view, *enter_fullscreen, *exit_fullscreen, *mini, *chapter_prev, *chapter_next;
    const char *remember, *fit_to_video, *video_size, *always_on_top, *snap_mini, *size_50, *size_100, *size_200;
    const char *window, *minimize, *zoom, *bring_all;
} FPMenuTitles;

static void (*g_action)(const char *name);
static const NSInteger kFPSettingsTag = 0x46505354; // "FPST": the Settings item, found again by its tag
static const NSInteger kFPItemTag = 0x46504D49;     // "FPMI": every other item this file put in
static NSString *g_credits, *g_site, *g_repo, *g_fsEnter, *g_fsExit;

// The check marks the page last sent, by the item's id.
static NSMutableDictionary<NSString *, NSNumber *> *g_checks;

@interface FPAppMenuTarget : NSObject
@end
@implementation FPAppMenuTarget
- (void)act:(NSMenuItem *)sender {
    NSString *name = sender.representedObject;
    if (g_action && [name isKindOfClass:[NSString class]]) g_action(name.UTF8String);
}
// The standard panel with the notice as rich text, then the site and the repository as links: the
// panel is where a viewer on a Mac looks for both. The version is the bundle's (AppKit reads it);
// an empty build version, or AppKit repeats the version after it in parentheses.
- (void)about:(id)sender {
    NSMutableParagraphStyle *centered = [NSMutableParagraphStyle new];
    centered.alignment = NSTextAlignmentCenter;
    NSDictionary *base = @{
        NSFontAttributeName: [NSFont systemFontOfSize:NSFont.smallSystemFontSize],
        NSForegroundColorAttributeName: NSColor.labelColor,
        NSParagraphStyleAttributeName: centered,
    };
    NSMutableAttributedString *credits = [NSMutableAttributedString new];
    void (^piece)(NSString *, NSString *) = ^(NSString *text, NSString *link) {
        NSMutableDictionary *attrs = [base mutableCopy];
        NSURL *url = link ? [NSURL URLWithString:link] : nil;
        if (url) attrs[NSLinkAttributeName] = url;
        [credits appendAttributedString:[[NSAttributedString alloc] initWithString:text attributes:attrs]];
    };
    piece(g_credits ?: @"", nil);
    piece(@"\n\n", nil);
    if (g_site) piece(@"frameplayer.app", g_site);
    piece(@"  ·  ", nil);
    if (g_repo) piece(@"GitHub", g_repo);
    [NSApp orderFrontStandardAboutPanelWithOptions:@{
        NSAboutPanelOptionApplicationName: @"Frame Player 2",
        NSAboutPanelOptionVersion: @"",
        NSAboutPanelOptionCredits: credits,
    }];
}
@end

static FPAppMenuTarget *g_target;

static NSString *fp_str(const char *s) {
    return s ? ([NSString stringWithUTF8String:s] ?: @"") : @"";
}

// The submenu of the bar that holds an item with `action`, nil for none.
static NSMenu *fp_menu_with(NSMenu *bar, SEL action) {
    for (NSMenuItem *top in bar.itemArray)
        for (NSMenuItem *item in top.submenu.itemArray)
            if (item.action == action) return top.submenu;
    return nil;
}

static void fp_retitle(NSMenu *menu, SEL action, NSString *title) {
    for (NSMenuItem *item in menu.itemArray)
        if (item.action == action) item.title = title;
}

// A top-level menu and its item in the bar retitled.
static void fp_retitle_menu(NSMenu *bar, NSMenu *menu, NSString *title) {
    if (!menu) return;
    menu.title = title;
    for (NSMenuItem *top in bar.itemArray)
        if (top.submenu == menu) top.title = title;
}

static NSMenuItem *fp_item(NSString *title, NSString *name, NSString *key, NSEventModifierFlags mods) {
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title action:@selector(act:) keyEquivalent:key ?: @""];
    if (key.length) item.keyEquivalentModifierMask = mods;
    item.target = g_target;
    item.representedObject = name;
    item.tag = kFPItemTag;
    NSNumber *on = g_checks[name];
    if (on) item.state = on.boolValue ? NSControlStateValueOn : NSControlStateValueOff;
    return item;
}

static NSMenuItem *fp_separator(void) {
    NSMenuItem *item = [NSMenuItem separatorItem];
    item.tag = kFPItemTag;
    return item;
}

// Every item this file put in, out of every menu of the bar.
static void fp_take_out(NSMenu *bar) {
    for (NSMenuItem *top in bar.itemArray)
        for (NSMenuItem *item in [top.submenu.itemArray copy])
            if (item.tag == kFPItemTag || item.tag == kFPSettingsTag) [top.submenu removeItem:item];
}

static void fp_insert(NSMenu *menu, NSArray<NSMenuItem *> *items, NSInteger at) {
    for (NSMenuItem *item in items) [menu insertItem:item atIndex:at++];
}

// The bar built, or rebuilt, in one language. 1 done, 0 no menu bar yet (Skathi builds it as the app
// starts). Main thread.
int fpui_app_menu_build(const FPMenuTitles *t, const char *site, const char *repo, void (*action)(const char *name)) {
    NSMenu *bar = NSApp.mainMenu;
    NSMenu *app = bar.itemArray.firstObject.submenu;
    if (!app || !t) return 0;
    g_action = action;
    if (!g_target) g_target = [FPAppMenuTarget new];
    if (!g_checks) g_checks = [NSMutableDictionary new];
    g_credits = fp_str(t->credits);
    g_site = fp_str(site);
    g_repo = fp_str(repo);
    g_fsEnter = fp_str(t->enter_fullscreen);
    g_fsExit = fp_str(t->exit_fullscreen);
    fp_take_out(bar);
    NSEventModifierFlags cmd = NSEventModifierFlagCommand;

    // The app's menu: About opens the panel with the notice; Settings… after About and its separator.
    for (NSMenuItem *item in app.itemArray) {
        if (item.action == @selector(orderFrontStandardAboutPanel:) || item.action == @selector(about:)) {
            item.title = fp_str(t->about);
            item.action = @selector(about:);
            item.target = g_target;
        } else if (item.submenu && item.submenu == NSApp.servicesMenu) {
            item.title = fp_str(t->services);
            item.submenu.title = item.title;
        }
    }
    fp_retitle(app, @selector(hide:), fp_str(t->hide));
    fp_retitle(app, @selector(hideOtherApplications:), fp_str(t->hide_others));
    fp_retitle(app, @selector(unhideAllApplications:), fp_str(t->show_all));
    fp_retitle(app, @selector(terminate:), fp_str(t->quit));
    NSMenuItem *settings = fp_item(fp_str(t->settings), @"settings", @",", cmd);
    settings.tag = kFPSettingsTag;
    NSInteger at = app.numberOfItems > 0 ? 1 : 0;
    if (at == 1 && [app itemAtIndex:1].isSeparatorItem) at = 2;
    fp_insert(app, @[ settings, fp_separator() ], at);

    // File: the ways to open something above Skathi's Close Window. Cmd+L is the macOS convention for
    // "Open Location…" (QuickTime's); Cmd+I complements the page's own bare I.
    NSMenu *file = fp_menu_with(bar, @selector(performClose:));
    if (file) {
        fp_retitle_menu(bar, file, fp_str(t->file));
        fp_retitle(file, @selector(performClose:), fp_str(t->close_window));
        fp_insert(file, @[
            fp_item(fp_str(t->open), @"open", @"o", cmd),
            fp_item(fp_str(t->open_link), @"open_link", @"l", cmd),
            fp_item(fp_str(t->reveal), @"reveal", nil, 0),
            fp_item(fp_str(t->info), @"info", @"i", cmd),
            fp_separator(),
        ], 0);
    }

    // View: after Skathi's fullscreen item (its title is fullscreen.m's validation's, in this
    // language). The mini player is Cmd+Shift+M (Cmd+M is Minimize); the chapters have no chord: an
    // arrow key equivalent never fired in version 1, and the page has Ctrl+Cmd+arrows.
    NSMenu *view = fp_menu_with(bar, @selector(toggleFullScreen:));
    if (view) {
        fp_retitle_menu(bar, view, fp_str(t->view));
        NSInteger after = 0;
        for (NSMenuItem *item in view.itemArray)
            if (item.action == @selector(toggleFullScreen:)) after = [view indexOfItem:item] + 1;
        fp_insert(view, @[
            fp_item(fp_str(t->mini), @"mini", @"m", cmd | NSEventModifierFlagShift),
            fp_separator(),
            fp_item(fp_str(t->chapter_prev), @"chapter_prev", nil, 0),
            fp_item(fp_str(t->chapter_next), @"chapter_next", nil, 0),
            fp_separator(),
            fp_item(fp_str(t->remember), @"win_remember", nil, 0),
            fp_item(fp_str(t->fit_to_video), @"win_fit", nil, 0),
            fp_item(fp_str(t->video_size), @"win_video_size", nil, 0),
            fp_item(fp_str(t->always_on_top), @"win_ontop", nil, 0),
            fp_item(fp_str(t->snap_mini), @"win_snap", nil, 0),
            fp_separator(),
            fp_item(fp_str(t->size_50), @"win_size_50", @"1", cmd),
            fp_item(fp_str(t->size_100), @"win_size_100", @"2", cmd),
            fp_item(fp_str(t->size_200), @"win_size_200", @"3", cmd),
        ], after);
    }

    NSMenu *window = fp_menu_with(bar, @selector(performMiniaturize:));
    if (window) {
        fp_retitle_menu(bar, window, fp_str(t->window));
        fp_retitle(window, @selector(performMiniaturize:), fp_str(t->minimize));
        fp_retitle(window, @selector(performZoom:), fp_str(t->zoom));
        fp_retitle(window, @selector(arrangeInFront:), fp_str(t->bring_all));
    }
    return 1;
}

// The window settings' check marks, kept for the next rebuild. Main thread.
void fpui_app_menu_checks(int remember, int fit_to_video, int video_size, int always_on_top, int snap_mini) {
    if (!g_checks) g_checks = [NSMutableDictionary new];
    g_checks[@"win_remember"] = @(remember != 0);
    g_checks[@"win_fit"] = @(fit_to_video != 0);
    g_checks[@"win_video_size"] = @(video_size != 0);
    g_checks[@"win_ontop"] = @(always_on_top != 0);
    g_checks[@"win_snap"] = @(snap_mini != 0);
    for (NSMenuItem *top in NSApp.mainMenu.itemArray)
        for (NSMenuItem *item in top.submenu.itemArray) {
            NSNumber *on = item.tag == kFPItemTag ? g_checks[item.representedObject] : nil;
            if (on) item.state = on.boolValue ? NSControlStateValueOn : NSControlStateValueOff;
        }
}

// The fullscreen item's title in the page's language (`exit` while the window fills the screen), nil
// before the menu was built: fullscreen.m's validation puts it in place of AppKit's own.
NSString *fpui_app_menu_fullscreen_title(BOOL exit) {
    return exit ? g_fsExit : g_fsEnter;
}

// Test steps (FPUI_FS_TEST `menusettings`, `cmdcomma`, `menuitems`), in process: the Settings item
// performed as a click performs it; Cmd+comma taken the way NSApplication takes a key equivalent (the
// key window first, the page, which may take it, then the menu bar); and every menu's titles, key
// equivalents and check marks printed. What took it is printed.
void fpui_app_menu_test(int what) {
    NSMenu *app = NSApp.mainMenu.itemArray.firstObject.submenu;
    NSMenuItem *item = [app itemWithTag:kFPSettingsTag];
    if (what == 0) {
        NSLog(@"[fpui menu] settings item \"%@\" key %@ there %d", item.title, item.keyEquivalent, item != nil);
        if (item) [app performActionForItemAtIndex:[app indexOfItem:item]];
        return;
    }
    if (what == 2) {
        for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
            [top.submenu update];
            NSMutableArray *rows = [NSMutableArray new];
            for (NSMenuItem *i in top.submenu.itemArray) {
                if (i.isSeparatorItem) { [rows addObject:@"-"]; continue; }
                NSString *key = i.keyEquivalent.length ? [NSString stringWithFormat:@" [%@%@]", (i.keyEquivalentModifierMask & NSEventModifierFlagShift) ? @"shift+" : @"", i.keyEquivalent] : @"";
                [rows addObject:[NSString stringWithFormat:@"%@%@%@%@", i.state == NSControlStateValueOn ? @"✓" : @"", i.title, key, i.enabled ? @"" : @" (off)"]];
            }
            NSLog(@"[fpui menu] %@: %@", top.title, [rows componentsJoinedByString:@" | "]);
        }
        return;
    }
    NSWindow *w = NSApp.keyWindow ?: NSApp.mainWindow ?: NSApp.windows.firstObject;
    NSEvent *ev = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                              modifierFlags:NSEventModifierFlagCommand timestamp:NSProcessInfo.processInfo.systemUptime
                               windowNumber:w.windowNumber context:nil characters:@"," charactersIgnoringModifiers:@","
                                  isARepeat:NO keyCode:43];
    BOOL page = [w performKeyEquivalent:ev];
    BOOL menu = page ? NO : [NSApp.mainMenu performKeyEquivalent:ev];
    NSLog(@"[fpui menu] cmd+comma: the window took it %d, the menu took it %d", page, menu);
}
