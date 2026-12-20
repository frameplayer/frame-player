//! Quitting stops the picture and the sound at once, then tears down (quit.m).
//!
//! mpv was destroyed only in `run_on_main_thread`'s exit callback (app.rs), which runs after
//! Skathi's whole quit: the page's `pagehide`, the JS runtime's end, storage and IndexedDB flushes.
//! The window went first and mpv kept playing until then. Now the first sign of a quit pauses mpv
//! and hides its layer, on the main thread, before any of that runs.
//!
//! A quit the viewer asks for (Cmd+Q, the menu, the Dock, AppleScript) asks no window to close, so the
//! page heard of it only in `pagehide`, where nothing can be waited for: a plugin never learned where
//! its film was left. It is held now while the page says what it has to (`before-quit.ts`; the page
//! bounds that itself), and goes on at its answer or after [`ANSWER`]. A quit of the system's own
//! (logging out, restarting, shutting down) is not held.

use std::ffi::c_int;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::mpv::quit_log;
use crate::sys::on_main;

extern "C" {
    fn fpui_quit_install(halt: extern "C" fn(), may_go: extern "C" fn(c_int) -> c_int) -> c_int;
    fn fpui_quit_test(way: c_int);
    fn fpui_quit_now();
    fn fpui_quit_go();
}

/// How long the page may take: over its own bound (`LAST_WORD_MS`, 1.5 s), so that this one is for a page
/// that does not answer at all.
const ANSWER: Duration = Duration::from_secs(2);
/// And the main thread, to come back and take the quit after that: a page that loops holds it, and the
/// process then ends where it stands, as an update's quit that stalls does (`velo::close_for_update`).
const STUCK: Duration = Duration::from_secs(8);

/// Where a quit is, from the first time it is asked for.
#[derive(Default)]
struct Hold {
    /// The page answers when it is asked; not while it loads, and not once it is gone.
    listening: bool,
    /// It has been asked and has not answered.
    asked: bool,
    /// The quit is Skathi's now, and nothing holds it again.
    going: bool,
}

#[derive(Debug, PartialEq)]
enum Turn {
    /// On to Skathi's quit.
    Go,
    /// Held: the page is asked, with a deadline.
    Ask,
    /// Held already (a second Cmd+Q): the page is not asked twice, and its time does not start again.
    Wait,
}

impl Hold {
    fn request(&mut self, system: bool) -> Turn {
        if self.going || system || !self.listening {
            self.going = true;
            return Turn::Go;
        }
        if self.asked {
            return Turn::Wait;
        }
        self.asked = true;
        Turn::Ask
    }

    /// The page answered, or its time is up. Whether the quit is to be asked for again: once, and not where
    /// it went on without the page meanwhile.
    fn release(&mut self) -> bool {
        let held = self.asked && !self.going;
        self.going |= held;
        held
    }
}

static HOLD: Mutex<Hold> = Mutex::new(Hold { listening: false, asked: false, going: false });
/// Tells the page of the quit; false where there is no page to tell.
static ASK: OnceLock<Box<dyn Fn() -> bool + Send + Sync>> = OnceLock::new();

extern "C" fn may_go(system: c_int) -> c_int {
    let turn = HOLD.lock().unwrap().request(system != 0);
    if turn == Turn::Ask {
        if !ASK.get().is_some_and(|ask| ask()) {
            HOLD.lock().unwrap().going = true;
            return 1;
        }
        quit_log("asked the page");
        std::thread::spawn(|| {
            std::thread::sleep(ANSWER);
            release("the page did not answer");
            // Whoever let the quit go: the main thread may be held after the page's answer too.
            std::thread::sleep(STUCK);
            if !TAKEN.load(Ordering::Relaxed) {
                eprintln!("[fpui quit] the main thread is held; ending the process");
                // Not `exit`: its destructors would run beside a page that is still running.
                unsafe { libc::_exit(0) }
            }
        });
    }
    if turn == Turn::Wait {
        quit_log("asked for again, still held");
    }
    if turn == Turn::Go {
        TAKEN.store(true, Ordering::Relaxed);
    }
    c_int::from(turn == Turn::Go)
}

/// The quit that was held reached Skathi.
static TAKEN: AtomicBool = AtomicBool::new(false);

fn release(why: &str) -> bool {
    let held = HOLD.lock().unwrap().release();
    if held {
        quit_log(why);
        unsafe { fpui_quit_go() }
    }
    held
}

/// The page answers the `quit` event from now on, or no longer.
pub fn listening(on: bool) {
    HOLD.lock().unwrap().listening = on;
}

/// The page has said what it had to.
pub fn ready() {
    release("the page is ready");
}

static HALT: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

extern "C" fn halt() {
    if let Some(h) = HALT.get() {
        h();
    }
}

/// `stop` runs on the main thread at every quit and at the close of the main window; `ask` tells the page
/// of a quit that is held for it, and answers whether there was a page to tell.
pub fn install(stop: Box<dyn Fn() + Send + Sync>, ask: Box<dyn Fn() -> bool + Send + Sync>) {
    let _ = HALT.set(stop);
    let _ = ASK.set(ask);
    // gpui sets its delegate as the app starts; setup may run before it.
    std::thread::spawn(|| {
        for _ in 0..50 {
            if on_main(Duration::from_secs(2), || unsafe { fpui_quit_install(halt, may_go) }) == Some(1) {
                test();
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        eprintln!("[fpui quit] no application delegate to install on");
    });
}

/// Quits as Cmd+Q does, from any thread and without waiting: the quit starts once the main thread is
/// back in its run loop (quit.m `fpui_quit_now`).
pub fn quit_now() {
    unsafe { fpui_quit_now() }
}

/// `FPUI_QUIT_TEST=<way>@<seconds>`: quits that way after so long, in process (quit.m
/// `fpui_quit_test`: `key` Cmd+Q's `terminate:`, `menu`, `close`, `dock`). For timing a quit.
fn test() {
    let Ok(spec) = std::env::var("FPUI_QUIT_TEST") else { return };
    let (way, secs) = spec.split_once('@').unwrap_or((&spec, "8"));
    let way: c_int = match way {
        "menu" => 1,
        "close" => 2,
        "dock" => 3,
        _ => 0,
    };
    let secs: f64 = secs.parse().unwrap_or(8.0);
    std::thread::sleep(Duration::from_secs_f64(secs));
    crate::sys::on_main(Duration::ZERO, move || unsafe { fpui_quit_test(way) });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listening() -> Hold {
        Hold { listening: true, ..Hold::default() }
    }

    #[test]
    fn a_quit_waits_for_the_page_once() {
        let mut h = listening();
        assert_eq!(h.request(false), Turn::Ask);
        // Cmd+Q pressed again: the same wait goes on.
        assert_eq!(h.request(false), Turn::Wait);
        assert!(h.release());
        // The deadline behind the answer has nothing left to do, and the quit asked for again goes through.
        assert!(!h.release());
        assert_eq!(h.request(false), Turn::Go);
    }

    #[test]
    fn a_page_that_does_not_listen_holds_nothing() {
        assert_eq!(Hold::default().request(false), Turn::Go);
    }

    #[test]
    fn the_systems_own_quit_is_never_held() {
        assert_eq!(listening().request(true), Turn::Go);
        // Nor by a wait the viewer's quit began, whose answer then starts no second one.
        let mut h = listening();
        assert_eq!(h.request(false), Turn::Ask);
        assert_eq!(h.request(true), Turn::Go);
        assert!(!h.release());
    }
}
