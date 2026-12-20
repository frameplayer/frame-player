//! What Windows gives the threads that put a film on the screen when other programs want every core
//! (KNOWN-ISSUES 118).
//!
//! mpv registers the thread it draws from with Windows' multimedia scheduler (MMCSS, the `Playback`
//! task), but only where it makes a window of its own (`video/out/w32_common.c`). Here it draws through
//! its render API and has none, so the host does it for the two threads that work is split between: the
//! host's render thread, and mpv's VO thread, which waits for each frame's time and hands it over.
//!
//! The priority of the whole process is the viewer's choice (Settings, Video) and only while something
//! plays: it is what reaches the threads FFmpeg decodes on, and everything else in the player with them.

use std::cell::Cell;
use std::sync::{LazyLock, Mutex};

use windows::core::w;
use windows::Win32::System::Threading::{
    AvSetMmThreadCharacteristicsW, GetCurrentProcess, GetPriorityClass, SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
};

/// `FPUI_MMCSS=0`: the threads stay at a program's ordinary priority, as before, for comparing.
static WANTED: LazyLock<bool> = LazyLock::new(|| std::env::var("FPUI_MMCSS").map_or(true, |v| v != "0"));

/// Puts the calling thread in the multimedia scheduler's `Playback` task, once; a later call costs a look
/// at a flag, so a callback that runs for every frame may make it.
///
/// Never taken back: the threads this is for play for as long as they live, and the membership is the
/// thread's. A system that refuses (the service is off) leaves the thread as it was.
pub fn playback_thread(name: &str) {
    thread_local!(static ASKED: Cell<bool> = const { Cell::new(false) });
    if ASKED.replace(true) || !*WANTED {
        return;
    }
    let mut task = 0u32;
    // SAFETY: a static string and a local for the call to fill.
    if let Err(e) = unsafe { AvSetMmThreadCharacteristicsW(w!("Playback"), &mut task) } {
        eprintln!("[frameplayer mpv] the {name} thread keeps an ordinary priority: {e}");
    }
}

/// Whether the process is above normal by `raise`, and so `raise`'s to put back.
static RAISED: Mutex<bool> = Mutex::new(false);

/// The process above normal (`on`), or back. A class somebody else chose stays: `priority` in the
/// viewer's mpv.conf, or the Task Manager.
pub fn raise(on: bool) {
    let mut raised = RAISED.lock().unwrap_or_else(|p| p.into_inner());
    if *raised == on {
        return;
    }
    let (from, to) = if on { (NORMAL_PRIORITY_CLASS, ABOVE_NORMAL_PRIORITY_CLASS) } else { (ABOVE_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS) };
    // SAFETY: the process's own pseudo-handle and plain values.
    unsafe {
        if GetPriorityClass(GetCurrentProcess()) != from.0 {
            *raised = false;
            return;
        }
        match SetPriorityClass(GetCurrentProcess(), to) {
            Ok(()) => *raised = on,
            Err(e) => eprintln!("[frameplayer mpv] the process's priority is not changed: {e}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, PROCESS_CREATION_FLAGS};

    fn class() -> u32 {
        unsafe { GetPriorityClass(GetCurrentProcess()) }
    }
    fn set(to: PROCESS_CREATION_FLAGS) {
        unsafe { SetPriorityClass(GetCurrentProcess(), to) }.unwrap();
    }

    /// One test: the class is the whole process's.
    #[test]
    fn the_process_is_raised_and_put_back_and_another_choice_stays() {
        let before = class();
        set(NORMAL_PRIORITY_CLASS);
        raise(false);
        assert_eq!(class(), NORMAL_PRIORITY_CLASS.0);
        raise(true);
        raise(true);
        assert_eq!(class(), ABOVE_NORMAL_PRIORITY_CLASS.0);
        raise(false);
        assert_eq!(class(), NORMAL_PRIORITY_CLASS.0);

        // Chosen elsewhere before the film, and while it played.
        set(BELOW_NORMAL_PRIORITY_CLASS);
        raise(true);
        raise(false);
        assert_eq!(class(), BELOW_NORMAL_PRIORITY_CLASS.0);
        set(NORMAL_PRIORITY_CLASS);
        raise(true);
        set(BELOW_NORMAL_PRIORITY_CLASS);
        raise(false);
        assert_eq!(class(), BELOW_NORMAL_PRIORITY_CLASS.0);
        set(PROCESS_CREATION_FLAGS(before));
    }
}
