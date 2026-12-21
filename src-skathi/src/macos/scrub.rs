//! The scrub engine in the player (ROADMAP-v2 V2-42): the pictures under a moving playhead, drawn into mpv's layer.
//!
//! The engine (`scrub/`) decodes by itself; its pictures go through the same render thread, drawable and present as
//! mpv's frames (mpv.rs `render_thread_child`), so the glass, the bars and a resize need nothing of their own. A
//! gesture is `open` (a worker: the file, the decoder, and what mpv draws the film with), `go` at each move, `end` at the
//! release:
//!
//! - *moving*: mpv's frames are taken and not drawn once the engine has given a picture. mpv is sent no seek.
//! - *landing*: the page has sent mpv its exact seek. The engine's picture stays, and goes on to the exact one, until
//!   mpv says that very seek is done (`playback-restart` after the seek's own `seek`). The frame comes a moment after
//!   that word (preview.rs has the order), so mpv has the layer back with the first frame it decoded since, or after
//!   [`FRAME_WITHIN`]: given back at the word itself, the layer showed the frame from before the gesture once.
//!   Should mpv never say so, it has the layer back after [`LAND_WITHIN`].
//!
//! Where the engine or `scrub_look.rs` does not take the film, `open` answers no and the page seeks as before.

use std::ffi::{c_int, c_void};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use frameplayer_scrub::{Engine, News, PixelBuffer};

#[path = "scrub_look.rs"]
mod look;
use look::{Facts, Look};

/// The slowest exact seek measured took 2.8 s (2160p HEVC, a keyframe every 12 s).
const LAND_WITHIN: Duration = Duration::from_secs(4);
/// The landed seek's frame is taken for one mpv has given already when none comes for this long.
const FRAME_WITHIN: Duration = Duration::from_millis(40);
/// A film not scrubbed for this long is closed.
const KEEP: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    /// mpv's.
    Idle,
    Moving,
    /// `begun`: the seek waited for has started, so that the next `playback-restart` is its end and not an earlier one's.
    Landing { begun: bool, since: Instant },
    /// mpv is there; its frame is on the way.
    Landed { since: Instant },
}

struct State {
    path: String,
    track: Option<i32>,
    engine: Option<Arc<Engine>>,
    /// Counts the films opened and closed: an open that took long finds that it is not wanted any more.
    film: u64,
    phase: Phase,
    facts: Option<Facts>,
    picture: Option<PixelBuffer>,
    /// `picture` has not been drawn.
    fresh: bool,
    /// mpv has a seek under way, and when it last ended one.
    seeking: bool,
    landed: Option<Instant>,
    /// mpv has given a frame it decoded after that.
    framed: bool,
    used: Instant,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/// Never held over a call of the engine: its decoder gives pictures under a lock of its own, which `go`, `end` and
/// the engine's end wait for.
fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    let mut s = STATE.lock().unwrap_or_else(|p| p.into_inner());
    f(s.get_or_insert_with(|| State { path: String::new(), track: None, engine: None, film: 0, phase: Phase::Idle, facts: None, picture: None, fresh: false, seeking: false, landed: None, framed: true, used: Instant::now() }))
}

fn log_on() -> bool {
    static L: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *L.get_or_init(|| std::env::var_os("FPUI_SCRUB_LOG").is_some())
}

fn give(news: News) {
    let News::Picture(p) = news else { return };
    let taken = with(|s| {
        let on = s.phase != Phase::Idle;
        if on {
            s.picture = Some(p.pixels);
            s.fresh = true;
        }
        on
    });
    if taken {
        crate::child::kick();
    }
}

/// Whether the film at `path`, which mpv has open, can be scrubbed by the engine: opened if it was not. Takes tens of
/// milliseconds the first time, so not on the page's thread. `get` reads mpv's properties.
pub fn open(path: &str, get: impl Fn(&str) -> String, hdr: bool) -> bool {
    let facts = Facts::read(&get, hdr);
    if facts.is_none() {
        if log_on() {
            let said = ["video-params", "vf", "target-trc", "icc-profile", "icc-profile-auto", "video-crop", "osd-dimensions"].map(|p| format!("{p} {}", get(p)));
            eprintln!("[fpui scrub] not the engine's to draw (hdr {hdr}): {}", said.join(" | "));
        }
        return false;
    }
    // The track mpv shows: another one of the same file is another film here.
    let track = get("current-tracks/video/ff-index").parse::<i32>().ok();
    let (there, film) = with(|s| {
        if s.path == path {
            s.facts = facts.clone();
            s.used = Instant::now();
        }
        (s.path == path && s.track == track && s.engine.is_some(), s.film)
    });
    if there {
        return true;
    }
    let since = Instant::now();
    let Some(engine) = Engine::open(path, track, give) else {
        if log_on() {
            eprintln!("[fpui scrub] not taken by the engine");
        }
        return false;
    };
    let mut engine = Some(Arc::new(engine));
    let open = with(|s| {
        // Another gesture's open was first, or the film is gone.
        if s.film != film {
            return s.path == path && s.track == track && s.engine.is_some();
        }
        s.film += 1;
        s.path = path.into();
        s.track = track;
        s.facts = facts;
        s.used = Instant::now();
        std::mem::swap(&mut s.engine, &mut engine);
        true
    });
    // The one not wanted waits for its thread.
    drop(engine);
    if log_on() {
        eprintln!("[fpui scrub] open {open} in {:.0} ms", since.elapsed().as_secs_f64() * 1e3);
    }
    open
}

/// The playhead of a gesture is at `seconds`. `from`: where it begins, if it does. `only`: a key's step, whose way there is
/// not shown.
pub fn go(seconds: f64, from: Option<f64>, only: bool) {
    let engine = with(|s| {
        s.used = Instant::now();
        if s.engine.is_some() {
            s.phase = Phase::Moving;
        }
        s.engine.clone()
    });
    if let Some(e) = engine {
        if let Some(from) = from {
            e.from(from);
        }
        if only {
            e.step(seconds);
        } else {
            e.go(seconds);
        }
    }
}

/// The gesture is over. `sent`: the page is about to send mpv to where it ended; otherwise mpv has been sent there
/// already, or stays where it was.
pub fn end(sent: bool) {
    let now = with(|s| {
        if s.phase == Phase::Idle {
            return false;
        }
        let since = Instant::now();
        s.phase = if sent {
            Phase::Landing { begun: false, since }
        } else if s.seeking {
            Phase::Landing { begun: true, since }
        } else if s.framed {
            return true;
        } else {
            Phase::Landed { since: s.landed.unwrap_or(since) }
        };
        false
    });
    if now {
        give_back("it was there");
    }
}

/// mpv has the layer again: its frame is drawn on the next turn.
fn give_back(why: &str) {
    let engine = with(|s| {
        if s.phase == Phase::Idle {
            return None;
        }
        if let (true, Phase::Landing { since, .. }) = (log_on(), s.phase) {
            eprintln!("[fpui scrub] t={:.1} mpv's again after {:.0} ms ({why})", crate::child::ms(), since.elapsed().as_secs_f64() * 1e3);
        }
        s.phase = Phase::Idle;
        s.picture = None;
        s.fresh = false;
        s.used = Instant::now();
        s.engine.clone()
    });
    if let Some(e) = engine {
        e.end();
        crate::child::kick();
    }
}

/// Playback leaves the film.
pub fn close() {
    give_back("the film is closed");
    drop(with(|s| {
        s.path.clear();
        s.facts = None;
        s.film += 1;
        s.engine.take()
    }));
}

/// mpv began a seek (`seek`) or ended one (`playback-restart`).
pub fn seeking(on: bool) {
    let landed = with(|s| {
        s.seeking = on;
        if !on {
            s.landed = Some(Instant::now());
            s.framed = false;
        }
        match &mut s.phase {
            Phase::Landing { begun, .. } if on => *begun = true,
            Phase::Landing { begun: true, .. } => {
                s.phase = Phase::Landed { since: Instant::now() };
                return true;
            }
            _ => {}
        }
        false
    });
    if landed && log_on() {
        eprintln!("[fpui scrub] t={:.1} mpv has landed", crate::child::ms());
    }
}

/// The control thread's turn, every 50 ms: the picture settings and the window's size as they are now, and what
/// has lasted too long. `get` reads mpv's properties, only while a gesture runs.
pub fn tick(get: impl Fn(&str) -> String, hdr: bool) {
    let (phase, idle) = with(|s| (s.phase, s.engine.is_some() && s.used.elapsed() > KEEP));
    match phase {
        Phase::Idle if idle => close(),
        Phase::Idle => {}
        Phase::Landing { since, .. } if since.elapsed() > LAND_WITHIN => give_back("mpv never said it landed"),
        _ => match Facts::read(get, hdr) {
            Some(facts) => {
                let changed = with(|s| s.facts.as_ref() != Some(&facts) && s.facts.replace(facts).is_some());
                if changed {
                    crate::child::kick();
                }
            }
            None => give_back("the picture is not the engine's to draw any more"),
        },
    }
}

/// Whose the render thread's turn is.
pub enum Turn {
    Mpv,
    /// The engine's picture stays; mpv's frame is taken and not drawn.
    Hold,
    /// The engine's picture is to be drawn: `draw`.
    Draw,
}

/// `asked`: the layer has to be drawn whether there is a new picture or not (a new size). `decoded` answers whether mpv's
/// frame of this turn is one it decoded since the last.
pub fn turn(asked: bool, decoded: impl FnOnce() -> bool) -> Turn {
    let (turn, over) = with(|s| {
        if s.phase == Phase::Idle {
            return (Turn::Mpv, false);
        }
        let framed = decoded();
        s.framed |= framed;
        match (s.phase, &s.picture) {
            (Phase::Landed { since }, _) if framed || since.elapsed() >= FRAME_WITHIN => (Turn::Mpv, true),
            // Nothing of the engine's yet: mpv's frame goes on.
            (_, None) => (Turn::Mpv, false),
            _ if s.fresh || asked => (Turn::Draw, false),
            _ => (Turn::Hold, false),
        }
    });
    if over {
        give_back("landed");
    }
    turn
}

/// Render thread, at rest: the wait for mpv's frame has run out, and a turn is due.
pub fn overdue() -> bool {
    with(|s| matches!(s.phase, Phase::Landed { since } if since.elapsed() >= FRAME_WITHIN))
}

extern "C" {
    fn fp_scrub_planes(buffer: *const c_void, bits: *mut c_int, across: *mut c_int, down: *mut c_int) -> bool;
    fn fp_scrub_draw(cb: *mut c_void, buffer: *const c_void, target: *mut c_void, look: *const Look, look_size: usize, place: *const f64) -> bool;
    fn fp_scrub_rest();
    fn fp_scrub_into(buffer: *const c_void, look: *const Look, look_size: usize, place: *const f64, ten: bool, w: u32, h: u32, out: *mut c_void) -> bool;
}

fn look_of(facts: &Facts, picture: &PixelBuffer) -> Option<Look> {
    let (mut bits, mut across, mut down) = (0, 0, 0);
    // SAFETY: a live picture, and three integers to write.
    unsafe { fp_scrub_planes(picture.as_ptr(), &raw mut bits, &raw mut across, &raw mut down) }.then(|| facts.look(bits, across, down))
}

/// Render thread: the newest picture into `target`, a drawable's texture of `size`, by the command buffer `cb`. False when
/// there is none any more, or it is of a kind the pass does not read.
pub fn draw(cb: *mut c_void, target: *mut c_void, size: (u32, u32)) -> bool {
    let Some((picture, facts)) = with(|s| {
        s.fresh = false;
        s.picture.clone().zip(s.facts.clone())
    }) else {
        return false;
    };
    let Some(look) = look_of(&facts, &picture) else { return false };
    // SAFETY: a live picture, command buffer and texture of one device; the pass keeps the picture until the GPU is done.
    unsafe { fp_scrub_draw(cb, picture.as_ptr(), target, &raw const look, size_of::<Look>(), facts.place_on(size).as_ptr()) }
}

/// Render thread: no gesture runs. The decoder's memory is let go.
pub fn rest() {
    // SAFETY: the render thread's own cache.
    unsafe { fp_scrub_rest() };
}

/// `frameplayer --scrub-selftest OUT_DIR [NAME=VALUE…] FILE…`: places of each file drawn by mpv (the preview core, with
/// playback's own targets) and by the engine's pass, and how far apart the two are, in levels of 255: over blocks of 16
/// pixels, which is the colour, and over single ones, which is the scaling too. `NAME=VALUE` is an option for mpv.
pub fn selftest(lib_dir: &str, args: &[String]) -> i32 {
    use super::preview::{probe, Preview, Settings};
    let (options, rest): (Vec<_>, Vec<_>) = args.iter().partition(|a| a.contains('=') && !a.contains('/'));
    let Some((out, files)) = rest.split_first() else { return 2 };
    let out = std::path::Path::new(out);
    let _ = std::fs::create_dir_all(out);
    let options: Vec<(String, String)> = options.iter().filter_map(|o| o.split_once('=')).map(|(k, v)| (k.into(), v.into())).collect();
    if let Some((_, v)) = options.iter().find(|(k, _)| k == "target-trc") {
        *super::PAGE_TRC.lock().unwrap() = v.clone();
    }
    super::vk::default_env();
    let api = match super::Api::load(lib_dir) {
        Ok(a) => Arc::new(a),
        Err(e) => {
            eprintln!("{e}");
            return 1;
        }
    };
    let mut failed = false;
    for (n, file) in files.iter().enumerate() {
        let settings = Settings { hwdec: "videotoolbox".into(), render: options.clone(), width: 1280, hdr: false, env: None, play: None, tune: false, carried: Vec::new(), link: false };
        let mpv = match Preview::open(api.clone(), file, settings) {
            Ok(p) => p,
            Err(e) => {
                println!("{n}: {e}");
                failed = true;
                continue;
            }
        };
        mpv.wait_loaded(Duration::from_secs(20));
        if log_on() {
            println!("{n}: {} | crop {}", mpv.string("video-params"), mpv.string("video-crop"));
        }
        let duration: f64 = mpv.string("duration").parse().unwrap_or(0.0);
        let latest: Arc<Mutex<(Option<PixelBuffer>, bool)>> = Arc::default();
        let mine = latest.clone();
        let engine = Engine::open(file, mpv.string("current-tracks/video/ff-index").parse().ok(), move |news| {
            let mut s = mine.lock().unwrap();
            match news {
                News::Picture(p) => s.0 = Some(p.pixels),
                News::There => s.1 = true,
                News::Lost => {}
            }
        });
        let Some(engine) = engine else {
            println!("{n}: not taken by the engine");
            continue;
        };
        for (i, f) in [0.21, 0.47, 0.83].into_iter().enumerate() {
            let pos = duration * f;
            let Ok(shot) = mpv.frame(pos, Duration::from_secs(20)) else { continue };
            let Some((surface, size, hdr)) = mpv.last_surface() else { continue };
            let theirs = probe::rgba(surface, size);
            let Some(facts) = Facts::read(|name| mpv.string(name), hdr) else {
                println!("{n}: refused: {}", ["gamma", "primaries", "colormatrix", "rotate"].map(|p| mpv.string(&format!("video-params/{p}"))).join(" "));
                break;
            };
            *latest.lock().unwrap() = (None, false);
            engine.go(shot.pts);
            let since = Instant::now();
            while !latest.lock().unwrap().1 && since.elapsed() < Duration::from_secs(5) {
                std::thread::sleep(Duration::from_millis(1));
            }
            let Some(picture) = latest.lock().unwrap().0.clone() else { continue };
            engine.end();
            let Some(look) = look_of(&facts, &picture) else {
                println!("{n}: a layout the pass does not read");
                failed = true;
                break;
            };
            let mut ours = vec![0u8; theirs.len()];
            // SAFETY: `ours` holds the picture's four bytes a pixel.
            let drawn = unsafe { fp_scrub_into(picture.as_ptr(), &raw const look, size_of::<Look>(), facts.place_on(size).as_ptr(), hdr, size.0, size.1, ours.as_mut_ptr().cast()) };
            for px in ours.as_chunks_mut::<4>().0 {
                if hdr {
                    let v = u32::from_le_bytes([px[0], px[1], px[2], px[3]]);
                    px.copy_from_slice(&[(v >> 22) as u8, (v >> 12) as u8, (v >> 2) as u8, 255]);
                } else {
                    px.swap(0, 2);
                    px[3] = 255;
                }
            }
            let (single, block) = (apart(&ours, &theirs, size, 1), apart(&ours, &theirs, size, 16));
            println!("{n}: {pos:8.3} {}x{} {} colour mean {:.2} most {:.1}, pixels mean {:.2} most {:.0}{}", size.0, size.1, if hdr { "PQ" } else { "SDR" }, block.0, block.1, single.0, single.1, if drawn { "" } else { " NOT DRAWN" });
            failed |= !drawn || block.1 > 4.0;
            for (name, px) in [("mpv", &theirs), ("ours", &ours)] {
                let _ = image::save_buffer(out.join(format!("{n}-{i}-{name}.png")), px, size.0, size.1, image::ExtendedColorType::Rgba8);
            }
        }
    }
    i32::from(failed)
}

/// The mean and the greatest difference of two pictures' blocks, over the channels.
fn apart(a: &[u8], b: &[u8], (w, h): (u32, u32), block: usize) -> (f64, f64) {
    let (w, h) = (w as usize, h as usize);
    let (mut sum, mut most, mut count) = (0.0, 0f64, 0.0);
    for y in (0..h - h % block).step_by(block) {
        for x in (0..w - w % block).step_by(block) {
            for c in 0..3 {
                let mean = |px: &[u8]| (0..block * block).map(|i| f64::from(px[((y + i / block) * w + x + i % block) * 4 + c])).sum::<f64>() / (block * block) as f64;
                let d = (mean(a) - mean(b)).abs();
                sum += d;
                count += 1.0;
                most = most.max(d);
            }
        }
    }
    (sum / count, most)
}
