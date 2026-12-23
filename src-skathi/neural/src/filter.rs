//! The other side of libmpv's `fphost` filter (`patches/mpv-fphost.diff`): the functions it calls, and
//! what the player says to them.
//!
//! The filter is made by mpv whenever `vf` names it, on threads of mpv's, so what it needs is kept here:
//! where the networks are, the playback speed, and whom to tell when the state changes.

use std::ffi::{c_char, c_int, c_void};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};

use crate::engine::{Backend, Engine, Look, State, Status};
use crate::pack::{self, Model};

/// A source frame as the filter describes it; the layout is `struct mpv_fp_frame`'s.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Source {
    /// 0 in memory, 1 a `CVPixelBufferRef`, 2 an `ID3D11Texture2D *`.
    pub kind: c_int,
    /// 0 yuv420p, 1 nv12, 2 yuv420p10, 3 p010; -1 a frame that is only told of, being none of them or HDR.
    pub format: c_int,
    pub handle: *mut c_void,
    pub index: i64,
    pub planes: [*const u8; 3],
    pub stride: [i64; 3],
    pub w: c_int,
    pub h: c_int,
    pub matrix: c_int,
    pub full_range: c_int,
    pub chroma: c_int,
    /// With `format` -1, why: 1 the format, 2 no time, 3 Dolby Vision with no base layer of its own; 0 otherwise.
    pub refused: c_int,
    pub fps: f64,
}

/// `struct mpv_fp_picture`: 10-bit 4:2:0, limited range.
#[repr(C)]
pub struct Picture {
    pub handle: *mut c_void,
    pub index: i64,
    pub w: c_int,
    pub h: c_int,
    pub free: unsafe extern "C" fn(*mut c_void),
    pub opaque: *mut c_void,
}

pub(crate) type WakeFn = unsafe extern "C" fn(*mut c_void);

/// `struct mpv_fp_host_filter`.
#[repr(C)]
pub struct HostFilter {
    version: c_int,
    user: *mut c_void,
    open: unsafe extern "C" fn(*mut c_void, *mut c_void, WakeFn, *mut c_void) -> *mut c_void,
    depth: unsafe extern "C" fn(*mut c_void) -> c_int,
    submit: unsafe extern "C" fn(*mut c_void, u64, *const Source) -> c_int,
    poll: unsafe extern "C" fn(*mut c_void, u64, *mut Picture) -> c_int,
    flush: unsafe extern "C" fn(*mut c_void),
    meta: unsafe extern "C" fn(*mut c_void, c_int, *mut c_char, c_int, *mut c_char, c_int) -> c_int,
    close: unsafe extern "C" fn(*mut c_void),
}

/// `mpv_fp_host_filter_set` of the library.
pub type SetFn = unsafe extern "C" fn(*const HostFilter) -> c_int;

/// What a system's backend adds to running networks: taking the filter's frames and giving its pictures.
pub trait Surfaces: Backend {
    /// Keeps the frame past the call. `None`: it could not.
    ///
    /// # Safety
    /// `source` is what the filter gave, and holds until this returns.
    unsafe fn keep(&self, source: &Source) -> Option<Self::Frame>;
    fn give(&self, picture: Self::Picture) -> Picture;
    /// With where the networks are read from, and the `ID3D11Device *` the pictures are to be on. Null on macOS,
    /// and on Windows for a device of its own.
    ///
    /// # Safety
    /// `device` is null or what it is said to be, and holds until this returns.
    unsafe fn open(config: &Config, device: *mut c_void) -> Result<Arc<Self>, String>;
}

/// This system's backend.
#[cfg(target_os = "macos")]
pub type System = crate::macos::CoreMl;
#[cfg(windows)]
pub type System = crate::windows::Direct;

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    /// The folder with the pack's files.
    pub models: PathBuf,
    /// Where what is made from them is kept; it can be emptied at any time.
    pub cache: PathBuf,
}

impl Config {
    /// The network's file, checked: a filter can be put in from an mpv.conf too, with nobody having asked
    /// whether the pack is whole, and what is compiled from the file is kept under its published sum.
    pub fn read(&self, model: Model) -> Result<Vec<u8>, String> {
        let file = pack::networks().find(|f| f.name == model.file().name).ok_or("no such network")?;
        file.read(&self.models)
    }

    /// Whether the networks are there.
    pub fn networks(&self) -> bool {
        pack::networks().all(|f| f.there(&self.models))
    }
}

pub type Told = Box<dyn Fn() + Send + Sync>;

struct Player {
    config: Option<Config>,
    speed: f64,
    wanted: bool,
    told: Option<Arc<Told>>,
    /// The filter in use: mpv makes the next one before it closes the last.
    engine: Weak<Engine<System>>,
    /// Every backend made that may still hold the networks' files: a closed engine ends a moment later.
    backends: Vec<Weak<System>>,
    /// Why there is no engine.
    error: Option<String>,
}

static PLAYER: Mutex<Player> = Mutex::new(Player { config: None, speed: 1.0, wanted: true, told: None, engine: Weak::new(), backends: Vec::new(), error: None });

fn player() -> std::sync::MutexGuard<'static, Player> {
    PLAYER.lock().unwrap_or_else(|e| e.into_inner())
}

/// Gives libmpv the functions. `false`: the library speaks another version. `told` is called, on any
/// thread, when `status` would say another state.
///
/// # Safety
/// `set` is the library's `mpv_fp_host_filter_set`.
pub unsafe fn register(set: SetFn, told: Told) -> bool {
    player().told = Some(Arc::new(told));
    let host = HostFilter { version: 1, user: std::ptr::null_mut(), open, depth, submit, poll, flush, meta, close };
    set(&host) == 1
}

/// Where the networks are, or that there are none. Taken up by the next filter mpv makes.
pub fn configure(config: Option<Config>) {
    player().config = config;
}

/// Where the networks are, if they are.
pub fn config() -> Option<Config> {
    player().config.clone()
}

pub fn set_speed(speed: f64) {
    let engine = {
        let mut p = player();
        p.speed = speed;
        p.engine.upgrade()
    };
    if let Some(e) = engine {
        e.set_speed(speed);
    }
}

/// Whether the picture is drawn larger than it was decoded; without that the frames pass as they are.
pub fn set_wanted(wanted: bool) {
    let engine = {
        let mut p = player();
        p.wanted = wanted;
        p.engine.upgrade()
    };
    if let Some(e) = engine {
        e.set_wanted(wanted);
    }
}

/// Whether the networks' files may still be read.
pub fn in_use() -> bool {
    let mut p = player();
    p.backends.retain(|b| b.strong_count() > 0);
    !p.backends.is_empty()
}

/// What the filter in use is doing; `None` when there is none.
pub fn status() -> Option<Status> {
    let (engine, error) = {
        let p = player();
        (p.engine.upgrade(), p.error.clone())
    };
    match engine {
        Some(e) => Some(e.status()),
        None => error.map(|e| Status { state: State::Failed, model: None, both: false, ms: None, error: Some(e) }),
    }
}

/// `depth` and `poll` are called often enough that a panic across them would be likely if anywhere.
pub(crate) fn guarded<T>(neutral: T, f: impl FnOnce() -> T) -> T {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or(neutral)
}

struct Instance {
    engine: Arc<Engine<System>>,
    backend: Arc<System>,
}

/// The filter's own pointer, which it allows on any thread until `close` has returned.
pub(crate) struct WakeAt(pub WakeFn, pub *mut c_void);
unsafe impl Send for WakeAt {}
unsafe impl Sync for WakeAt {}
impl WakeAt {
    pub fn call(&self) {
        unsafe { (self.0)(self.1) }
    }
}

unsafe extern "C" fn open(_: *mut c_void, device: *mut c_void, wake: WakeFn, ctx: *mut c_void) -> *mut c_void {
    guarded(std::ptr::null_mut(), || {
        let (config, speed, wanted) = {
            let p = player();
            (p.config.clone(), p.speed, p.wanted)
        };
        let made = config.ok_or_else(|| "no networks".to_string()).and_then(|c| System::open(&c, device));
        let backend = match made {
            Ok(b) => b,
            Err(e) => {
                let told = {
                    let mut p = player();
                    p.engine = Weak::new();
                    p.error = Some(e);
                    p.told.clone()
                };
                if let Some(t) = told {
                    t();
                }
                return std::ptr::null_mut();
            }
        };
        let wake = WakeAt(wake, ctx);
        let told = || {
            let told = player().told.clone();
            if let Some(t) = told {
                t();
            }
        };
        let engine = Arc::new(Engine::new(backend.clone(), speed, wanted, Box::new(move || wake.call()), Box::new(told)));
        let mut p = player();
        p.engine = Arc::downgrade(&engine);
        p.backends.retain(|b| b.strong_count() > 0);
        p.backends.push(Arc::downgrade(&backend));
        p.error = None;
        drop(p);
        Box::into_raw(Box::new(Instance { engine, backend })).cast()
    })
}

unsafe fn instance<'a>(p: *mut c_void) -> &'a Instance {
    &*p.cast::<Instance>()
}

unsafe extern "C" fn depth(p: *mut c_void) -> c_int {
    guarded(1, || instance(p).engine.depth() as c_int)
}

unsafe extern "C" fn submit(p: *mut c_void, id: u64, source: *const Source) -> c_int {
    guarded(0, || {
        let (i, s) = (instance(p), &*source);
        if s.format < 0 {
            i.engine.refuse();
            return 0;
        }
        let (Ok(w), Ok(h)) = (usize::try_from(s.w), usize::try_from(s.h)) else { return 0 };
        let look = Look { w, h, matrix: s.matrix, full_range: s.full_range != 0, chroma: s.chroma };
        c_int::from(i.engine.submit(id, look, s.fps, || i.backend.keep(s)))
    })
}

unsafe extern "C" fn poll(p: *mut c_void, id: u64, out: *mut Picture) -> c_int {
    guarded(-1, || {
        let i = instance(p);
        match i.engine.poll(id) {
            None => 0,
            Some(Err(_)) => -1,
            Some(Ok(picture)) => {
                out.write(i.backend.give(picture));
                1
            }
        }
    })
}

unsafe extern "C" fn flush(p: *mut c_void) {
    guarded((), || instance(p).engine.flush());
}

pub(crate) unsafe fn copy(text: &str, to: *mut c_char, size: c_int) {
    let n = text.len().min((size.max(1) - 1) as usize);
    std::ptr::copy_nonoverlapping(text.as_ptr().cast(), to, n);
    *to.add(n) = 0;
}

unsafe extern "C" fn meta(p: *mut c_void, n: c_int, key: *mut c_char, key_size: c_int, value: *mut c_char, value_size: c_int) -> c_int {
    guarded(0, || {
        let s = instance(p).engine.status();
        let pairs = [
            ("state", s.state.key().to_string()),
            ("model", s.model.map(Model::key).unwrap_or_default().to_string()),
            ("engines", if s.both { "2" } else { "1" }.to_string()),
            ("ms", s.ms.map(|v| format!("{v:.1}")).unwrap_or_default()),
            ("error", s.error.unwrap_or_default().chars().filter(char::is_ascii).collect()),
        ];
        let Some((k, v)) = usize::try_from(n).ok().and_then(|n| pairs.get(n)) else { return 0 };
        copy(k, key, key_size);
        copy(v, value, value_size);
        1
    })
}

unsafe extern "C" fn close(p: *mut c_void) {
    // The engine must be dropped before this returns, after which it calls the filter no more. `status`
    // may hold it for a moment longer than that.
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
