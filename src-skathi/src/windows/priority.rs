//! What Windows gives the threads that put a film on the screen when other programs want every core
//! (KNOWN-ISSUES 118).
//!
//! mpv registers the thread it draws from with Windows' multimedia scheduler (MMCSS, the `Playback`
//! task), but only where it makes a window of its own (`video/out/w32_common.c`). Here it draws through
//! its render API and has none, and that work is split between two threads: the host's render thread,
//! which registers itself (`playback_thread`), and mpv's VO thread, which waits for each frame's time and
//! hands it over. Only a thread itself can join the scheduler, and the one moment the host runs on mpv's
//! is the render context's update callback, which may not change the thread it is called on (client.h,
//! `mpv_set_wakeup_callback`). So the callback notes which thread it is (`vo_calls`), and the render
//! thread gives that one the highest ordinary priority (`VoThread`).
//!
//! The priority of the whole process is the viewer's choice (Settings, Video) and only while something
//! plays: it is what reaches the threads FFmpeg decodes on, and everything else in the player with them.

use std::marker::PhantomData;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex};

use windows::core::w;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Threading::{
    AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, GetPriorityClass,
    GetProcessIdOfThread, OpenThread, SetPriorityClass, SetThreadPriority, ABOVE_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS, THREAD_PRIORITY_TIME_CRITICAL,
    THREAD_QUERY_LIMITED_INFORMATION, THREAD_SET_INFORMATION,
};

/// `FPUI_MMCSS=0`: the threads stay at a program's ordinary priority, as before, for comparing.
static WANTED: LazyLock<bool> = LazyLock::new(|| std::env::var("FPUI_MMCSS").map_or(true, |v| v != "0"));

/// The calling thread's place in the multimedia scheduler, given back when dropped. Not `Send`: only the
/// thread that joined can leave.
pub struct Playback(HANDLE, PhantomData<*const ()>);

impl Drop for Playback {
    fn drop(&mut self) {
        // SAFETY: the handle of this thread's own registration, given back once.
        let _ = unsafe { AvRevertMmThreadCharacteristics(self.0) };
    }
}

/// Puts the calling thread in the multimedia scheduler's `Playback` task for as long as the answer is
/// held. `None`, and the thread as it was, where the system refuses (the service is off).
pub fn playback_thread() -> Option<Playback> {
    if !*WANTED {
        return None;
    }
    let mut task = 0u32;
    // SAFETY: a static string and a local for the call to fill.
    match unsafe { AvSetMmThreadCharacteristicsW(w!("Playback"), &mut task) } {
        Ok(handle) => Some(Playback(handle, PhantomData)),
        Err(e) => {
            eprintln!("[frameplayer mpv] the render thread keeps an ordinary priority: {e}");
            None
        }
    }
}

/// The thread that last announced a frame (`vo_calls`); 0: none yet.
static VO: AtomicU32 = AtomicU32::new(0);

/// From the render context's update callback: which thread this is. Reads, and changes nothing of it.
pub fn vo_calls() {
    // SAFETY: no arguments, the calling thread's own id.
    VO.store(unsafe { GetCurrentThreadId() }, Ordering::Relaxed);
}

/// mpv's VO thread, as the render thread knows it. The handle is held while it is the one: Windows gives
/// no other thread its id until then.
#[derive(Default)]
pub struct VoThread {
    id: u32,
    handle: Option<HANDLE>,
}

impl VoThread {
    /// Raises the thread that announces frames, once for each such thread; otherwise a comparison. On the
    /// render thread, which hears the first call itself (setting the callback runs it) and is left alone.
    pub fn raise(&mut self) {
        let id = VO.load(Ordering::Relaxed);
        // SAFETY: plain values, and a handle of our own making.
        unsafe {
            if id == 0 || id == self.id || !*WANTED || id == GetCurrentThreadId() {
                return;
            }
            self.close();
            self.id = id;
            let raised = OpenThread(THREAD_SET_INFORMATION | THREAD_QUERY_LIMITED_INFORMATION, false, id).and_then(|thread| {
                self.handle = Some(thread);
                // Ended since it called, and its id taken by a thread of another program: not ours to raise.
                if GetProcessIdOfThread(thread) != GetCurrentProcessId() {
                    return Ok(());
                }
                SetThreadPriority(thread, THREAD_PRIORITY_TIME_CRITICAL)
            });
            if let Err(e) = raised {
                eprintln!("[frameplayer mpv] mpv's VO thread keeps an ordinary priority: {e}");
            }
        }
    }

    fn close(&mut self) {
        if let Some(thread) = self.handle.take() {
            // SAFETY: opened in `raise`, closed once.
            let _ = unsafe { CloseHandle(thread) };
        }
    }
}

impl Drop for VoThread {
    fn drop(&mut self) {
        self.close();
    }
}

/// Whether the process is above normal by `raise`, and so `raise`'s to put back.
static RAISED: Mutex<bool> = Mutex::new(false);

/// The process above normal (`on`), or back. Raised from the ordinary class only and put back from ours
/// only, so another class chosen meanwhile (the Task Manager) stays. Normal chosen there looks like the
/// default and is raised again at the next play; `priority` in the viewer's mpv.conf is the page's to
/// look at (play-priority.svelte.ts).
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

    #[test]
    fn the_thread_that_announces_frames_is_raised_by_another() {
        use windows::Win32::System::Threading::{GetCurrentThread, GetThreadPriority, THREAD_PRIORITY_NORMAL};
        let (called, done) = (std::sync::mpsc::channel(), std::sync::mpsc::channel());
        let vo = std::thread::spawn(move || {
            vo_calls();
            let before = unsafe { GetThreadPriority(GetCurrentThread()) };
            called.0.send(()).unwrap();
            done.1.recv().unwrap();
            (before, unsafe { GetThreadPriority(GetCurrentThread()) })
        });
        called.1.recv().unwrap();
        let mut known = VoThread::default();
        known.raise();
        known.raise();
        done.0.send(()).unwrap();
        assert_eq!(vo.join().unwrap(), (THREAD_PRIORITY_NORMAL.0, THREAD_PRIORITY_TIME_CRITICAL.0));
        // The thread that raises is not raised by its own call.
        vo_calls();
        known.raise();
        assert_eq!(unsafe { GetThreadPriority(GetCurrentThread()) }, THREAD_PRIORITY_NORMAL.0);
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
