//! `native:neural`: the networks for animation (docs/ROADMAP.md, 42), which are not part of the player.
//! What the page asks: whether this player can run them, the download, what the engine is doing.
//!
//! The engine is a crate of its own (`neural/`); libmpv's `fphost` filter calls it, and the page puts the
//! filter in (`lib/upscale.svelte.ts`). The files are the author's, whose licence forbids commercial use:
//! they come from his repository to the viewer's machine when the viewer asks, never through a server of
//! the player's, and are checked against the sums the crate holds before anything reads them.
//!
//! A download is started with a number and answered by the `done` event, its whole percent coming as
//! `progress` between; `state` says that the engine's state is another one.
//!
//! Beside them, the network that makes frames between the film's own (`frameplayer_neural::motion`, libmpv's
//! `fpmotion`): it is part of the player, so there is nothing to download, only the filter to put in. What it
//! has to know besides the film is told here: the speed and the pause by the page, the display's rate and the
//! battery by the host.
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use frameplayer_neural::filter::{self, Config};
use frameplayer_neural::motion::filter as motion;
use frameplayer_neural::pack;
use serde_json::{json, Value};

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// Whether the loaded libmpv took the engine's functions.
static HOOKED: AtomicBool = AtomicBool::new(false);

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

fn emit(event: &str, data: &Value) {
    if let Some(ui) = UI.get() {
        let _ = ui.emit_to("neural", event, data);
    }
}

/// Once libmpv is loaded and before the first player is made.
///
/// # Safety
/// `set` is the library's `mpv_fp_host_filter_set`.
pub unsafe fn hook(set: filter::SetFn) {
    let config = config();
    // Not `complete`, which takes its time: the page puts no filter in before `neuralInfo` said the rest.
    filter::configure(config.networks().then(|| config.clone()));
    HOOKED.store(filter::register(set, Box::new(|| emit("state", &state()))), Ordering::Release);
}

/// Whether the loaded libmpv took the motion network's functions.
static MOTION: AtomicBool = AtomicBool::new(false);

/// As `hook`, for `fpmotion`.
///
/// # Safety
/// `set` is the library's `mpv_fp_host_motion_set`.
pub unsafe fn hook_motion(set: motion::SetFn) {
    MOTION.store(motion::register(set, Box::new(|| emit("motion", &motion_state()))), Ordering::Release);
}

/// The window's display, when it is known and when it is another one. `FPUI_MOTION_HZ` stands in for its rate.
pub fn display(hz: Option<f32>) {
    if let Some(hz) = std::env::var("FPUI_MOTION_HZ").ok().and_then(|v| v.parse().ok()).or(hz).filter(|hz| *hz >= 20.0) {
        motion::show(|s| s.hz = f64::from(hz));
    }
}

/// `{state, fps, rate, lines, ms, error}`: what the filter in use is doing; null when there is none. `rate` is how many
/// frames one of the film becomes, null when it stays one.
fn motion_state() -> Value {
    motion::status().map_or(Value::Null, |s| {
        json!({ "state": s.state.key(), "fps": s.fps, "rate": s.rate, "lines": s.lines, "ms": s.ms, "error": s.error })
    })
}

fn root() -> PathBuf {
    crate::commands::data_dir().join("upscalers")
}

fn config() -> Config {
    Config { models: root().join("animejanai"), cache: root().join("compiled") }
}

/// `{state, model, engines, ms, error}`: what the filter in use is doing; null when there is none.
fn state() -> Value {
    filter::status().map_or(Value::Null, |s| {
        json!({ "state": s.state.key(), "model": s.model.map(|m| m.key()), "engines": if s.both { 2 } else { 1 }, "ms": s.ms, "error": s.error })
    })
}

/// Whether this machine has a graphics card the networks run on; every Mac of the player's does.
fn able() -> bool {
    #[cfg(windows)]
    return frameplayer_neural::windows::support() != frameplayer_neural::windows::Support::None;
    #[cfg(not(windows))]
    true
}

/// Whether it has one the motion network runs on. A Windows without a DirectML of its own has one only beside the
/// networks above, whose download brings it.
fn able_motion() -> bool {
    #[cfg(windows)]
    return frameplayer_neural::windows::motion::able();
    #[cfg(not(windows))]
    true
}

/// One download or removal at a time: they write the same files.
static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: tokio::sync::Notify = tokio::sync::Notify::const_new();
/// The viewer's word on the download asked for last, which may come before it has begun to listen.
static CANCELLED: AtomicBool = AtomicBool::new(false);

struct Busy;
impl Busy {
    fn take() -> Result<Busy, String> {
        BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).map(|_| Busy).map_err(|_| "busy".to_string())
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

/// Puts checked bytes in place, written beside it and renamed: a file by its own name is a whole one.
fn put(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let part = target.with_extension(format!("{}.part", std::process::id()));
    std::fs::write(&part, bytes).and_then(|()| std::fs::rename(&part, target)).map_err(|e| {
        let _ = std::fs::remove_file(&part);
        e.to_string()
    })
}

/// What was sent for a file, as the file: some come deflated, out of a larger one.
fn unpacked(file: &pack::Fetch, sent: Vec<u8>) -> Result<Vec<u8>, String> {
    if file.inside.is_none() {
        return Ok(sent);
    }
    let mut out = Vec::with_capacity(file.bytes as usize);
    let mut deflated = flate2::read::DeflateDecoder::new(&sent[..]).take(file.bytes + 1);
    deflated.read_to_end(&mut out).map_err(|_| "the download is damaged".to_string())?;
    Ok(out)
}

/// Fetches what is missing of the pack. Files that are there already, from a download that was stopped, are
/// not fetched again.
async fn download(models: PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(&models).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        // No limit on the whole; a link that stalls is one.
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let (all, mut had, mut last) = (pack::bytes(), 0, None);
    for file in &pack::fetches() {
        if file.read(&models).is_err() {
            let mut request = client.get(&*file.url);
            if let Some((first, n)) = file.inside {
                request = request.header("Range", format!("bytes={first}-{}", first + n - 1));
            }
            let response = request.send().await.and_then(|r| r.error_for_status()).map_err(|e| e.without_url().to_string())?;
            if file.inside.is_some() && response.status().as_u16() != 206 {
                return Err("the server does not send a part of a file".into());
            }
            let mut bytes = Vec::with_capacity(file.sent() as usize);
            let mut stream = response.bytes_stream();
            while let Some(chunk) = futures_util::StreamExt::next(&mut stream).await {
                bytes.extend_from_slice(&chunk.map_err(|e| e.without_url().to_string())?);
                if bytes.len() as u64 > file.sent() {
                    break;
                }
                let now = (had + bytes.len() as u64) * 100 / all;
                if last != Some(now) {
                    last = Some(now);
                    emit("progress", &json!(now));
                }
            }
            let bytes = unpacked(file, bytes)?;
            if pack::sha256_hex(&bytes) != file.sha256 {
                return Err("the download does not match its checksum".into());
            }
            put(&file.path(&models), &bytes)?;
        }
        had += file.sent();
    }
    Ok(())
}

async fn install() -> Result<(), String> {
    let _busy = Busy::take()?;
    let config = config();
    let cancelled = async {
        let word = CANCEL.notified();
        tokio::pin!(word);
        // Listening first, then a look: a word between the two is not lost.
        word.as_mut().enable();
        if !CANCELLED.load(Ordering::Acquire) {
            word.await;
        }
    };
    tokio::select! {
        done = download(config.models.clone()) => done?,
        () = cancelled => return Err("cancelled".into()),
    }
    filter::configure(Some(config));
    Ok(())
}

fn remove() -> Result<(), String> {
    let _busy = Busy::take()?;
    // The page took the filter out; mpv lets go of it a moment later.
    let since = std::time::Instant::now();
    while filter::in_use() {
        if since.elapsed() > Duration::from_secs(2) {
            return Err("in use".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    filter::configure(None);
    let config = config();
    for dir in [&config.models, &config.cache] {
        loop {
            match std::fs::remove_dir_all(dir) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                // Somebody else may have a file open for a moment, and Windows deletes none that is.
                Err(_) if since.elapsed() < Duration::from_secs(3) => std::thread::sleep(Duration::from_millis(50)),
                Err(e) => {
                    // What is still whole can still be used.
                    filter::configure(config.networks().then(|| config.clone()));
                    return Err(e.to_string());
                }
                Ok(()) => break,
            }
        }
    }
    Ok(())
}

#[derive(Default)]
pub struct NeuralModule;

#[skathi::module(events(done = Value, progress = Value, state = Value, motion = Value))]
impl NeuralModule {
    /// `{supported, installed, bytes, library}`: whether this player can run the networks, whether they are
    /// here, what there is to download, and whether Microsoft's DirectML is part of it.
    #[task]
    pub fn neural_info(&self) -> Value {
        let models = config().models;
        let installed = pack::fetches().iter().all(|f| f.read(&models).is_ok());
        json!({ "supported": HOOKED.load(Ordering::Acquire) && able(), "installed": installed, "bytes": pack::bytes(), "library": pack::fetches().iter().any(|f| f.name == pack::DIRECTML.name) })
    }

    /// Downloads the networks from their author; answered by `done`. The error `cancelled` is `neuralCancel`'s.
    pub fn neural_install(&self, id: f64) {
        CANCELLED.store(false, Ordering::Release);
        crate::net_runtime::spawn(async move {
            let answer = match crate::net_runtime::spawn(install()).await {
                Ok(Ok(())) => json!({ "id": id, "ok": true }),
                Ok(Err(error)) => json!({ "id": id, "ok": false, "error": error }),
                Err(e) => json!({ "id": id, "ok": false, "error": format!("internal error: {e}") }),
            };
            emit("done", &answer);
        });
    }

    pub fn neural_cancel(&self) {
        // Nobody waits when there is no download, and a permit kept for later would stop the next one;
        // the flag is for a download still on its way to listening, and the next one clears it.
        CANCELLED.store(true, Ordering::Release);
        CANCEL.notify_waiters();
    }

    /// Deletes the networks and what was made from them; the page takes the filter out first. The error, or null.
    #[task]
    pub fn neural_remove(&self) -> Value {
        remove().err().map_or(Value::Null, Value::String)
    }

    /// `{state, model, engines, ms, error}`, null when no filter is in; a change of `state` is the event.
    pub fn neural_state(&self) -> Value {
        state()
    }

    /// The playback speed: twice as fast leaves a frame half the time.
    pub fn neural_speed(&self, speed: f64) {
        filter::set_speed(speed);
    }

    /// Whether the picture is drawn larger than it was decoded.
    pub fn neural_wanted(&self, wanted: bool) {
        filter::set_wanted(wanted);
    }

    /// Whether this player can make frames between the film's own. Another answer once the networks came or went: a
    /// Windows without a DirectML of its own has theirs. The first asks the graphics card, which takes its time.
    #[task]
    pub fn motion_supported(&self) -> bool {
        MOTION.load(Ordering::Acquire) && able_motion()
    }

    /// `{state, fps, rate, lines, ms, error}`, null when no filter is in; a change of `state` or `rate` is the event.
    pub fn motion_state(&self) -> Value {
        motion_state()
    }

    /// How the film is played: at what speed, whether it stands, and whether mpv has been dropping frames. The battery is looked at here, so the page says
    /// it again now and then.
    pub fn motion_show(&self, speed: f64, still: bool, crowded: bool) {
        // A display's rate given for a test is asked for whatever the machine runs on.
        let saving = crate::power::on_battery() && std::env::var_os("FPUI_MOTION_HZ").is_none();
        motion::show(|s| (s.speed, s.still, s.saving, s.crowded) = (speed, still, saving, crowded));
    }
}
