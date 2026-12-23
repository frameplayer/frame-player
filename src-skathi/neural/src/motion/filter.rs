//! The other side of libmpv's `fpmotion` filter (`patches/mpv-fphost.diff`), and what the player says to it: the sister
//! of `crate::filter`, which has the reasons for what is kept here.

use std::ffi::{c_char, c_int, c_void};
use std::sync::{Arc, Mutex, Weak};

use super::engine::{Engine, Mover, Next, Refusal, Shown, State, Status};
use crate::engine::Look;
use crate::filter::{copy, guarded, Picture, Source, Told, WakeAt, WakeFn};

/// `struct mpv_fp_host_motion`.
#[repr(C)]
pub struct HostMotion {
    version: c_int,
    user: *mut c_void,
    open: unsafe extern "C" fn(*mut c_void, *mut c_void, WakeFn, *mut c_void) -> *mut c_void,
    depth: unsafe extern "C" fn(*mut c_void) -> c_int,
    submit: unsafe extern "C" fn(*mut c_void, u64, *const Source, f64) -> c_int,
    finish: unsafe extern "C" fn(*mut c_void),
    next: unsafe extern "C" fn(*mut c_void, u64, *mut Picture, *mut f64, *mut c_int) -> c_int,
    flush: unsafe extern "C" fn(*mut c_void),
    meta: unsafe extern "C" fn(*mut c_void, c_int, *mut c_char, c_int, *mut c_char, c_int) -> c_int,
    close: unsafe extern "C" fn(*mut c_void),
}

/// `mpv_fp_host_motion_set` of the library.
pub type SetFn = unsafe extern "C" fn(*const HostMotion) -> c_int;

/// What a system's `Mover` adds to be behind the filter.
pub trait Surfaces: Mover {
    /// Keeps the frame past the call. `None`: it could not.
    ///
    /// # Safety
    /// `source` is what the filter gave, and holds until this returns.
    unsafe fn keep(&self, source: &Source) -> Option<Self::Frame>;
    fn give(&self, frame: Self::Frame) -> Picture;
    /// With the `ID3D11Device *` the pictures are to be on; null on macOS.
    ///
    /// # Safety
    /// `device` is null or what it is said to be, and holds until this returns.
    unsafe fn open(device: *mut c_void) -> Result<Arc<Self>, String>;
}

/// This system's.
#[cfg(target_os = "macos")]
pub type System = crate::macos::motion::Metal;
#[cfg(windows)]
pub type System = crate::windows::motion::Direct;

struct Player {
    shown: Shown,
    told: Option<Arc<Told>>,
    /// The filter in use: mpv makes the next one before it closes the last.
    engine: Weak<Engine<System>>,
    error: Option<String>,
}

static PLAYER: Mutex<Player> = Mutex::new(Player { shown: Shown { speed: 1.0, hz: 60.0, saving: false, crowded: false, still: false }, told: None, engine: Weak::new(), error: None });

fn player() -> std::sync::MutexGuard<'static, Player> {
    PLAYER.lock().unwrap_or_else(|e| e.into_inner())
}

/// Gives libmpv the functions. `false`: the library speaks another version. `told` is called, on any thread, when
/// `status` would say another state.
///
/// # Safety
/// `set` is the library's `mpv_fp_host_motion_set`.
pub unsafe fn register(set: SetFn, told: Told) -> bool {
    player().told = Some(Arc::new(told));
    let host = HostMotion { version: 1, user: std::ptr::null_mut(), open, depth, submit, finish, next, flush, meta, close };
    set(&host) == 1
}

/// What was said last, whoever asks: two threads may say something at once, and neither may bring back what the other
/// replaced. The engine's lock is taken before the player's here, and nobody takes them the other way round.
fn latest(s: &mut Shown) {
    *s = player().shown;
}

/// How the film is shown: the filter in use hears of it at once, and the next one starts with it.
pub fn show(change: impl Fn(&mut Shown)) {
    let engine = {
        let mut p = player();
        change(&mut p.shown);
        p.engine.upgrade()
    };
    if let Some(e) = engine {
        e.show(latest);
    }
}

/// What the filter in use is doing; `None` when there is none.
pub fn status() -> Option<Status> {
    let (engine, error) = {
        let p = player();
        (p.engine.upgrade(), p.error.clone())
    };
    match engine {
        Some(e) => Some(e.status()),
        None => error.map(|e| Status { state: State::Failed, rate: None, fps: 0.0, lines: None, ms: None, drawn: 0, held: 0, apart: 0, error: Some(e) }),
    }
}

struct Instance {
    engine: Arc<Engine<System>>,
    mover: Arc<System>,
}

unsafe extern "C" fn open(_: *mut c_void, device: *mut c_void, wake: WakeFn, ctx: *mut c_void) -> *mut c_void {
    guarded(std::ptr::null_mut(), || {
        let told = || {
            let told = player().told.clone();
            if let Some(t) = told {
                t();
            }
        };
        let mover = match System::open(device) {
            Ok(m) => m,
            Err(e) => {
                let mut p = player();
                p.engine = Weak::new();
                p.error = Some(e);
                drop(p);
                told();
                return std::ptr::null_mut();
            }
        };
        let (wake, shown) = (WakeAt(wake, ctx), player().shown);
        let engine = Arc::new(Engine::new(mover.clone(), shown, Box::new(move || wake.call()), Box::new(told)));
        let mut p = player();
        p.engine = Arc::downgrade(&engine);
        p.error = None;
        // Changed while the engine was being made.
        let changed = p.shown != shown;
        drop(p);
        if changed {
            engine.show(latest);
        }
        Box::into_raw(Box::new(Instance { engine, mover })).cast()
    })
}

unsafe fn instance<'a>(p: *mut c_void) -> &'a Instance {
    &*p.cast::<Instance>()
}

/// The one being shown, the one after it, and one on its way through the network.
unsafe extern "C" fn depth(_: *mut c_void) -> c_int {
    3
}

unsafe extern "C" fn submit(p: *mut c_void, id: u64, source: *const Source, since: f64) -> c_int {
    guarded(0, || {
        let (i, s) = (instance(p), &*source);
        let (Ok(w), Ok(h)) = (usize::try_from(s.w), usize::try_from(s.h)) else { return 0 };
        if s.format < 0 || w == 0 || h == 0 {
            i.engine.refuse(if s.format < 0 { Refusal::from_code(s.refused) } else { Refusal::Format });
            return 0;
        }
        let look = Look { w, h, matrix: s.matrix, full_range: s.full_range != 0, chroma: s.chroma };
        c_int::from(i.engine.submit(id, look, s.fps, since, || i.mover.keep(s)))
    })
}

unsafe extern "C" fn finish(p: *mut c_void) {
    guarded((), || instance(p).engine.finish());
}

unsafe extern "C" fn next(p: *mut c_void, id: u64, out: *mut Picture, at: *mut f64, own: *mut c_int) -> c_int {
    guarded(2, || {
        let i = instance(p);
        match i.engine.next(id) {
            Next::Wait => 0,
            Next::Over => 2,
            Next::One(o) => {
                out.write(i.mover.give(o.frame));
                at.write(o.at);
                own.write(c_int::from(o.own));
                1
            }
        }
    })
}

unsafe extern "C" fn flush(p: *mut c_void) {
    guarded((), || instance(p).engine.flush());
}

unsafe extern "C" fn meta(p: *mut c_void, n: c_int, key: *mut c_char, key_size: c_int, value: *mut c_char, value_size: c_int) -> c_int {
    guarded(0, || {
        let s = instance(p).engine.status();
        let pairs = [
            ("state", s.state.key().to_string()),
            ("rate", s.rate.map(|v| format!("{v:.3}")).unwrap_or_default()),
            ("lines", s.lines.map(|v| v.to_string()).unwrap_or_default()),
            ("ms", s.ms.map(|v| format!("{v:.1}")).unwrap_or_default()),
            ("held", s.held.to_string()),
            ("apart", s.apart.to_string()),
            ("error", s.error.unwrap_or_default().chars().filter(char::is_ascii).collect()),
        ];
        let Some((k, v)) = usize::try_from(n).ok().and_then(|n| pairs.get(n)) else { return 0 };
        copy(k, key, key_size);
        copy(v, value, value_size);
        1
    })
}

unsafe extern "C" fn close(p: *mut c_void) {
    // As `crate::filter`'s: `status` may hold the engine a moment longer.
    guarded((), || {
        let mut engine = Box::from_raw(p.cast::<Instance>()).engine;
        loop {
            match Arc::try_unwrap(engine) {
                Ok(e) => return drop(e),
                Err(shared) => engine = shared,
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
    });
}
