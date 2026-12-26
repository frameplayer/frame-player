//! Frame Player version 2: version 1's interface (`../src`) on Skathi, with mpv drawing through its
//! render API into the page (`<sk-surface>`) or into a native layer under it (`<sk-layer>`).
//!
//!   frameplayer [file …]
//!
//! The files on the command line are what the interface's `take_pending_files` gets at start, as an
//! "Open with" would hand them over. The environment switches are listed in `../README.md`.
//!
//! Modules shared by both platforms sit at the top; each platform has its own renderer and its own
//! `app.rs` (the `native:mpv` module and the start). `color`, `crop`, `power`, `lan_sweep`, `net_route`,
//! `upnp`, `feed`, `catalog`, `torrent_storage` and what is under `cast/`, `dlna/` and `torrent/` began as version
//! 1's files and are this crate's own copies: a fix both versions need is made in both.

// No console window for a Windows release build (an installed copy flashed one, and its errors went
// nowhere). A redirected stderr still works; without one an installed copy logs to a file (velo.rs).
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
// ld on macOS reports some 350 atoms of the JavaScriptCore, WTF and bmalloc archives Skathi's engine
// ships prebuilt as "alignment (1) … too small": a property of how those archives were compiled, not
// of anything linked from here, and rustc turns each into a warning of this crate.
#![cfg_attr(target_os = "macos", allow(linker_messages))]

mod activity;
mod airplay;
mod airplay_hls;
mod announce;
mod audio_meta;
mod audio_output;
// Windows keeps its mpv on the start screen (`unload` in src/windows/app.rs), so nothing is carried there yet.
#[cfg(target_os = "macos")]
mod carry;
mod cast;
mod cast_module;
mod catalog;
mod catalog_module;
mod commands;
mod covers;
mod crash;
mod credentials;
mod dlna;
mod feed;
mod feedback;
mod file_types;
mod frame_step;
mod guest;
mod guest_ask;
mod guest_save;
mod lan_sweep;
mod logs;
mod net_route;
mod net_runtime;
mod neural_module;
mod oembed;
mod opensubtitles;
mod picture_shape;
mod players;
mod plugins;
mod plugins_module;
mod share_module;
mod subtitle_fonts;
mod subtitles_module;
mod thumbs;
mod torrent;
mod torrent_module;
mod torrent_storage;
mod update;
mod update_fetch;
mod upnp;
mod ytdlp;

mod color;
mod credits;
mod crop;
mod hdr_choice;
mod import_v1;
mod intro;
mod power;
mod preview_link;
mod preview_release;
mod preview_verdict;
mod relaunch;
mod render_watch;
mod skip_times;
mod stream_cells;

#[cfg(target_os = "macos")]
#[path = "macos/airplay.rs"]
mod macos_airplay;
#[cfg(target_os = "macos")]
#[path = "macos/accent.rs"]
mod accent;
#[cfg(target_os = "macos")]
#[path = "macos/app.rs"]
mod app;
#[cfg(target_os = "macos")]
#[path = "macos/child.rs"]
mod child;
#[cfg(target_os = "macos")]
#[path = "macos/preview_layer.rs"]
mod preview_layer;
#[cfg(target_os = "macos")]
#[path = "macos/glass.rs"]
mod glass;
#[cfg(target_os = "macos")]
#[path = "macos/backdrop.rs"]
mod backdrop;
#[cfg(target_os = "macos")]
#[path = "macos/app_menu.rs"]
mod app_menu;
#[cfg(target_os = "macos")]
#[path = "macos/default_app.rs"]
mod default_app;
#[cfg(target_os = "macos")]
#[path = "macos/fullscreen.rs"]
mod fullscreen;
#[cfg(target_os = "macos")]
#[path = "macos/live_resize.rs"]
mod live_resize;
#[cfg(target_os = "macos")]
#[path = "macos/menu_watch.rs"]
mod menu_watch;
#[cfg(target_os = "macos")]
#[path = "macos/morph.rs"]
mod morph;
#[cfg(target_os = "macos")]
#[path = "macos/mpv.rs"]
mod mpv;
#[cfg(target_os = "macos")]
#[path = "macos/pinch.rs"]
mod pinch;
#[cfg(target_os = "macos")]
#[path = "macos/now_playing.rs"]
mod now_playing;
#[cfg(target_os = "macos")]
#[path = "macos/quit.rs"]
mod quit;
#[cfg(target_os = "macos")]
#[path = "macos/scroll_phase.rs"]
mod scroll_phase;
#[cfg(target_os = "macos")]
#[path = "macos/sys.rs"]
mod sys;
#[cfg(target_os = "macos")]
#[path = "macos/velo.rs"]
mod velo;
#[cfg(target_os = "macos")]
#[path = "macos/vk.rs"]
mod vk;

#[cfg(windows)]
#[path = "windows/accent.rs"]
mod accent;
#[cfg(windows)]
#[path = "windows/app.rs"]
mod app;
#[cfg(windows)]
#[path = "windows/backdrop.rs"]
mod backdrop;
#[cfg(windows)]
#[path = "windows/delta.rs"]
mod delta;
#[cfg(windows)]
#[path = "windows/glass.rs"]
mod glass;
#[cfg(windows)]
#[path = "windows/gpu_choice.rs"]
mod gpu_choice;
#[cfg(windows)]
#[path = "windows/morph.rs"]
mod morph;
#[cfg(windows)]
#[path = "windows/mpv.rs"]
mod mpv;
#[cfg(windows)]
#[path = "windows/shell.rs"]
mod shell;
#[cfg(windows)]
#[path = "windows/sys.rs"]
mod sys;
#[cfg(windows)]
#[path = "windows/pace.rs"]
mod pace;
#[cfg(windows)]
#[path = "windows/priority.rs"]
mod priority;
#[cfg(windows)]
#[path = "windows/rz.rs"]
mod rz;
#[cfg(windows)]
#[path = "windows/velo.rs"]
mod velo;

#[cfg(not(any(target_os = "macos", windows)))]
compile_error!("version 2 runs on macOS and Windows only");

fn main() {
    // A plugin's isolate at the process level is this executable started again: it runs its helper here and
    // never returns. Before everything else, since the helper starts with an empty environment and must
    // not wait for a restart, sweep an import, meet Velopack or open a window.
    skathi::isolator::run_helper_if_requested();
    // A developer build's F12 starts this executable again as Skathi's inspector (`inspector_exe`, app.rs).
    #[cfg(feature = "devtools")]
    if std::env::args().nth(1).as_deref() == Some("--devtools") {
        return skathi::run_exe();
    }
    crash::install();
    // `no_proxy` put where FFmpeg does not look (a plugin's film is held to its addresses by a proxy).
    plugins::gate::at_start();
    // A restart of the player waits here for the process that started it (relaunch.rs).
    relaunch::wait_if_asked();
    // What an import's read left when the player ended under it (import_v1.rs).
    std::thread::spawn(import_v1::sweep_leftovers);
    app::main()
}
