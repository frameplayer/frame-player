//! The macOS menu bar in the page's language, with version 1's items (its `macos_menu.rs`), built
//! into the menu Skathi makes (app_menu.m). The page tells the host its language (`app_menu`) and the
//! window settings' check marks (`app_menu_checks`); an item does nothing itself but send the page
//! `menu` `{id}`, which `runMenuAction` (app-menu.ts) runs: the menu and the context menu run the
//! same code.
//!
//! Skathi builds the bar in English (the app's menu, File with Close Window, View with Enter Full
//! Screen, Window with Minimize, Zoom and Bring All to Front) and has no call to add an item or to
//! retitle one. app_menu.m therefore retitles those items, which keep their actions (so Close,
//! Quit and fullscreen take the paths Skathi and fullscreen.m gave them), and puts version 1's
//! items between them. There is no Edit menu, unlike version 1: Skathi's text fields take Cut, Paste
//! and Select All from the keyboard themselves, which version 1's web view needed the menu for.
//!
//! **The accelerator rule.** A key equivalent reaches the menu only when the page did not
//! `preventDefault()` the keydown (Skathi's `app_menu.rs`), so an item's chord never takes a key
//! from a binding of the page's: it is what the chord does when nothing in the page holds it. The
//! hotkey editor still refuses every chord here (`MAC_MENU_ACCELERATORS` in `keys.svelte.ts`), since
//! one bound there would make the menu item's shortcut silently stop working. **Adding or changing a
//! chord here means editing that set.**

use std::ffi::{c_char, c_int, CStr, CString};
use std::sync::OnceLock;

/// The titles app_menu.m puts in, in one language. The same order as its `FPMenuTitles`.
pub struct Strings {
    pub about: &'static str,
    /// The About panel's notice: LGPL-2.1 section 6 asks for a prominent one naming the libraries,
    /// and that panel is where a viewer on a Mac looks for it.
    pub credits: &'static str,
    pub settings: &'static str,
    pub services: &'static str,
    pub hide: &'static str,
    pub hide_others: &'static str,
    pub show_all: &'static str,
    pub quit: &'static str,
    pub file: &'static str,
    pub open: &'static str,
    pub open_link: &'static str,
    pub reveal: &'static str,
    pub info: &'static str,
    pub close_window: &'static str,
    pub view: &'static str,
    /// The fullscreen item's two titles: AppKit retitles it by the window's state, in its own
    /// language (fullscreen.m's validation puts these in instead).
    pub enter_fullscreen: &'static str,
    pub exit_fullscreen: &'static str,
    pub mini: &'static str,
    pub chapter_prev: &'static str,
    pub chapter_next: &'static str,
    pub remember: &'static str,
    pub fit_to_video: &'static str,
    pub video_size: &'static str,
    pub always_on_top: &'static str,
    pub snap_mini: &'static str,
    pub size_50: &'static str,
    pub size_100: &'static str,
    pub size_200: &'static str,
    pub window: &'static str,
    pub minimize: &'static str,
    pub zoom: &'static str,
    pub bring_all: &'static str,
}

/// The three tables mirror the page's dictionaries by hand: the menu is built natively and cannot
/// reach them. Chinese follows Apple's own zh-CN menu wording (全屏幕, 缩放, 打开位置…) where a
/// standard item exists, so it differs from the page's menus on purpose.
pub const EN: Strings = Strings {
    about: "About Frame Player 2",
    credits: "Frame Player 2 is free software under the GNU GPL, version 3 or later. It uses mpv, FFmpeg, libplacebo and other libraries under the LGPL and other licenses. Full texts are in LICENSE and THIRD-PARTY-NOTICES.md inside the application.",
    settings: "Settings…",
    services: "Services",
    hide: "Hide Frame Player 2",
    hide_others: "Hide Others",
    show_all: "Show All",
    quit: "Quit Frame Player 2",
    file: "File",
    open: "Open Files…",
    open_link: "Open Location…",
    reveal: "Show in Finder",
    info: "Media Information",
    close_window: "Close Window",
    view: "View",
    enter_fullscreen: "Enter Full Screen",
    exit_fullscreen: "Exit Full Screen",
    mini: "Mini Player",
    chapter_prev: "Previous Chapter",
    chapter_next: "Next Chapter",
    remember: "Remember Size and Position",
    fit_to_video: "Match Video Aspect Ratio",
    video_size: "Open at Video Size",
    always_on_top: "Always on Top",
    snap_mini: "Snap Mini Player to Edges",
    size_50: "50% of Video Size",
    size_100: "100% of Video Size",
    size_200: "200% of Video Size",
    window: "Window",
    minimize: "Minimize",
    zoom: "Zoom",
    bring_all: "Bring All to Front",
};

pub const RU: Strings = Strings {
    about: "О Frame Player 2",
    credits: "Frame Player 2 — свободная программа под GNU GPL версии 3 или новее. Он использует mpv, FFmpeg, libplacebo и другие библиотеки — по LGPL и другим лицензиям. Полные тексты в LICENSE и THIRD-PARTY-NOTICES.md внутри приложения.",
    settings: "Параметры…",
    services: "Службы",
    hide: "Скрыть Frame Player 2",
    hide_others: "Скрыть остальные",
    show_all: "Показать все",
    quit: "Завершить Frame Player 2",
    file: "Файл",
    open: "Открыть файлы…",
    open_link: "Открыть ссылку…",
    reveal: "Показать в Finder",
    info: "Сведения о файле",
    close_window: "Закрыть окно",
    view: "Вид",
    enter_fullscreen: "Войти в полноэкранный режим",
    exit_fullscreen: "Выйти из полноэкранного режима",
    mini: "Мини-плеер",
    chapter_prev: "Предыдущая глава",
    chapter_next: "Следующая глава",
    remember: "Запоминать размер и положение",
    fit_to_video: "Подгонять под пропорции видео",
    video_size: "Открывать в размере видео",
    always_on_top: "Поверх всех окон",
    snap_mini: "Прилипание мини-плеера",
    size_50: "50% размера видео",
    size_100: "100% размера видео",
    size_200: "200% размера видео",
    window: "Окно",
    minimize: "Свернуть",
    zoom: "Развернуть",
    bring_all: "Все окна — на передний план",
};

pub const ZH: Strings = Strings {
    about: "关于 Frame Player 2",
    credits: "Frame Player 2 是依据 GNU GPL 第 3 版或更高版本发布的自由软件。它使用了 mpv、FFmpeg、libplacebo 等库，这些库采用 LGPL 及其他许可证。完整的许可证文本见应用内的 LICENSE 和 THIRD-PARTY-NOTICES.md。",
    settings: "设置…",
    services: "服务",
    hide: "隐藏 Frame Player 2",
    hide_others: "隐藏其他",
    show_all: "全部显示",
    quit: "退出 Frame Player 2",
    file: "文件",
    open: "打开文件…",
    open_link: "打开位置…",
    reveal: "在访达中显示",
    info: "媒体信息",
    close_window: "关闭窗口",
    view: "显示",
    enter_fullscreen: "进入全屏幕",
    exit_fullscreen: "退出全屏幕",
    mini: "迷你播放器",
    chapter_prev: "上一章节",
    chapter_next: "下一章节",
    remember: "记住大小和位置",
    fit_to_video: "匹配视频画面比例",
    video_size: "以视频尺寸打开",
    always_on_top: "始终置顶",
    snap_mini: "迷你播放器贴边吸附",
    size_50: "视频尺寸的 50%",
    size_100: "视频尺寸的 100%",
    size_200: "视频尺寸的 200%",
    window: "窗口",
    minimize: "最小化",
    zoom: "缩放",
    bring_all: "前置全部窗口",
};

/// The table for one of the page's languages (`ru`, `zh`, `zh-CN`, …); English for any other.
pub fn strings(lang: &str) -> &'static Strings {
    if lang.starts_with("ru") {
        &RU
    } else if lang.starts_with("zh") {
        &ZH
    } else {
        &EN
    }
}

/// The site and the repository, as links under the About panel's notice. As `lib/links.ts` has them.
const SITE_URL: &str = "https://frameplayer.app";
const REPO_URL: &str = "https://github.com/frameplayer/frame-player";

/// app_menu.m's `FPMenuTitles`, field for field: each a NUL-terminated UTF-8 string alive for the call.
#[repr(C)]
struct Titles {
    fields: [*const c_char; 32],
}

extern "C" {
    fn fpui_app_menu_build(titles: *const Titles, site: *const c_char, repo: *const c_char, action: extern "C" fn(*const c_char)) -> c_int;
    fn fpui_app_menu_checks(remember: c_int, fit_to_video: c_int, video_size: c_int, always_on_top: c_int, snap_mini: c_int);
}

/// What an item's id is handed to.
type Action = Box<dyn Fn(&str) + Send + Sync>;

static ACTION: OnceLock<Action> = OnceLock::new();

extern "C" fn action(id: *const c_char) {
    if id.is_null() {
        return;
    }
    // SAFETY: app_menu.m passes the item's id, a NUL-terminated UTF-8 string alive for the call.
    let id = unsafe { CStr::from_ptr(id) }.to_string_lossy();
    if let Some(f) = ACTION.get() {
        f(&id);
    }
}

/// What a click on an item (or its chord) does with the item's id (set once, in the host's setup).
pub fn on_action(f: Action) {
    let _ = ACTION.set(f);
}

impl Strings {
    /// The titles in `FPMenuTitles`' order.
    fn ordered(&self) -> [&'static str; 32] {
        [
            self.about,
            self.credits,
            self.settings,
            self.services,
            self.hide,
            self.hide_others,
            self.show_all,
            self.quit,
            self.file,
            self.open,
            self.open_link,
            self.reveal,
            self.info,
            self.close_window,
            self.view,
            self.enter_fullscreen,
            self.exit_fullscreen,
            self.mini,
            self.chapter_prev,
            self.chapter_next,
            self.remember,
            self.fit_to_video,
            self.video_size,
            self.always_on_top,
            self.snap_mini,
            self.size_50,
            self.size_100,
            self.size_200,
            self.window,
            self.minimize,
            self.zoom,
            self.bring_all,
        ]
    }
}

/// The menu built, or rebuilt, in `lang`. Main thread (the page's). False while Skathi has not built
/// its menu bar yet: the page asks again (`syncAppMenu`).
pub fn set_language(lang: &str) -> bool {
    let owned: Vec<CString> = strings(lang).ordered().iter().filter_map(|t| CString::new(*t).ok()).collect();
    if owned.len() != 32 {
        return false;
    }
    let mut titles = Titles { fields: [std::ptr::null(); 32] };
    for (slot, text) in titles.fields.iter_mut().zip(&owned) {
        *slot = text.as_ptr();
    }
    let (Ok(site), Ok(repo)) = (CString::new(SITE_URL), CString::new(REPO_URL)) else { return false };
    // SAFETY: AppKit's menu of this process, on the main thread; every string is alive for the call
    // and copied by app_menu.m (NSString) before it returns.
    unsafe { fpui_app_menu_build(&titles, site.as_ptr(), repo.as_ptr(), action) == 1 }
}

/// The window settings' check marks, which the page owns: the menu only shows them. Kept by
/// app_menu.m across a rebuild in another language. Main thread.
pub fn set_checks(remember: bool, fit_to_video: bool, video_size: bool, always_on_top: bool, snap_mini: bool) {
    // SAFETY: AppKit's menu of this process, on the main thread; plain integers.
    unsafe { fpui_app_menu_checks(remember.into(), fit_to_video.into(), video_size.into(), always_on_top.into(), snap_mini.into()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_language_has_its_table_and_any_other_is_english() {
        assert_eq!(strings("ru").view, "Вид");
        assert_eq!(strings("zh-CN").view, "显示");
        assert_eq!(strings("de").view, "View");
        assert_eq!(strings("").view, "View");
    }

    #[test]
    fn every_title_is_there_and_names_this_player() {
        for s in [&EN, &RU, &ZH] {
            assert!(s.ordered().iter().all(|t| !t.trim().is_empty() && !t.contains('\0')));
            // Version 1's name alone would be another application's.
            for t in [s.about, s.hide, s.quit, s.credits] {
                assert!(t.contains("Frame Player 2"), "{t}");
            }
            // The items that open a dialog say so.
            for t in [s.settings, s.open, s.open_link] {
                assert!(t.ends_with('…'), "{t}");
            }
            assert!(s.credits.contains("LGPL") && s.credits.contains("THIRD-PARTY-NOTICES.md"));
        }
    }
}
