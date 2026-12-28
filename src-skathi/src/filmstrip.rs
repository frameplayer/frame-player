//! The A–B filmstrip's frames (`app/src/lib/filmstrip.svelte.ts`): exact frames, and how much each frame
//! differs from the one before it, by which the page finds the scene cuts.
//!
//! A decoder of its own, beside the storyboard's (thumbs.rs): a run through the film for the cuts would keep a
//! hover waiting. Nothing goes to disk. The film is open only while the strip is (`end`), and is let go of
//! before it leaves the disk (`release_*`).

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use crate::thumbs::{self, StripSession, Tiny};

/// The most of a film one call goes through for its cuts, s: the page asks piece by piece, so leaving the strip
/// stops the run.
const MAX_SPAN: f64 = 10.0;
/// A frame before a piece is looked for this far ahead of it, s.
const LEAD_IN: f64 = 0.25;

struct Open {
    path: String,
    session: StripSession,
    /// The last frame `changes` read, so that the next piece begins with a comparison.
    last: Option<(f64, Tiny)>,
    /// `CLOSED` at the last call that used it: which strip it is open for.
    strip: u64,
}

static OPEN: Mutex<Option<Open>> = Mutex::new(None);
/// The films a release has to know of while a run holds `OPEN`: the one it was last opened for, and the one asked
/// for last, whose call may still wait for the lock.
struct Films {
    open: String,
    asked: String,
}

static FILMS: Mutex<Films> = Mutex::new(Films { open: String::new(), asked: String::new() });
/// How many times a strip has closed or had its film released: a run for the cuts stops at its next frame.
static CLOSED: AtomicU64 = AtomicU64::new(0);

fn lock() -> MutexGuard<'static, Option<Open>> {
    OPEN.lock().unwrap_or_else(|p| p.into_inner())
}

fn films() -> MutexGuard<'static, Films> {
    FILMS.lock().unwrap_or_else(|p| p.into_inner())
}

/// The strip's lock for one call, unless the strip closed while it was waited for.
fn turn(path: &str) -> Result<(u64, MutexGuard<'static, Option<Open>>), String> {
    let closed = {
        // Together, as `release` reads the one and moves the other.
        let mut films = films();
        films.asked = path.to_string();
        CLOSED.load(Ordering::SeqCst)
    };
    let mut slot = lock();
    if slot.as_ref().is_some_and(|o| o.path != path) {
        *slot = None;
    }
    // Named as open before it is: a call for another film may take `asked` from here on.
    let mut films = films();
    still(closed)?;
    films.open = path.to_string();
    Ok((closed, slot))
}

fn still(closed: u64) -> Result<(), String> {
    if CLOSED.load(Ordering::SeqCst) == closed { Ok(()) } else { Err("the strip was closed".into()) }
}

/// The film's session, opened on first use and again after its reads ran out of budget.
fn session<'a>(slot: &'a mut Option<Open>, path: &str, strip: u64) -> Result<&'a mut Open, String> {
    if crate::preview_link::is_link(path) {
        return Err("a link is not opened for a frame".into());
    }
    if slot.as_ref().is_some_and(|o| o.session.spent()) {
        *slot = None;
    }
    if slot.is_none() {
        thumbs::init();
        *slot = Some(Open { path: path.to_string(), session: StripSession::open(path)?, last: None, strip });
    }
    let open = slot.as_mut().ok_or("no session")?;
    open.strip = strip;
    Ok(open)
}

/// The first frame at or past `pos`: `[f64 its time LE][JPEG]`.
pub fn frame(path: &str, pos: f64) -> Result<Vec<u8>, String> {
    let (closed, mut slot) = turn(path)?;
    session(&mut slot, path, closed)?.session.frame(pos)
}

/// The frames of `from..to`, each as `time, change`: how far its picture is from the frame's before it, 0..255.
/// An error when the strip closes meanwhile. The piece after this one continues where it ended.
pub fn changes(path: &str, from: f64, to: f64) -> Result<Vec<f64>, String> {
    let _qos = thumbs::background_qos_scoped();
    let (closed, mut slot) = turn(path)?;
    let open = session(&mut slot, path, closed)?;
    let to = to.min(from + MAX_SPAN);
    let mut out = Vec::new();
    let mut last = open.last.take().filter(|(at, _)| open.session.at() == Some(*at) && (*at - from).abs() < 0.5);
    let carried = last.is_some();
    if !carried {
        // From before the piece, or a cut at its first frame has nothing to be compared with.
        last = open.session.start((from - LEAD_IN).max(0.0))?;
    }
    loop {
        still(closed)?;
        let Some((before, was)) = last.take() else { break };
        if before >= to {
            last = Some((before, was));
            break;
        }
        let Some((at, now)) = open.session.next()? else { break };
        // A stream whose times stand still would never reach `to`.
        if at <= before {
            break;
        }
        if at >= from || carried {
            out.push(at);
            out.push(change(&was, &now));
        }
        last = Some((at, now));
    }
    open.last = last;
    // Stopped at the very frame that was the last.
    still(closed)?;
    Ok(out)
}

/// The mean distance between two pictures' brightness, 0..255, blind to a change of the whole picture's level (a
/// flash, a fade) up to a half: what is left is a change of what is where.
fn change(a: &Tiny, b: &Tiny) -> f64 {
    let n = a.len().min(b.len()).max(1) as f64;
    let shift = a.iter().zip(b).map(|(a, b)| f64::from(*b) - f64::from(*a)).sum::<f64>() / n;
    a.iter().zip(b).map(|(a, b)| (f64::from(*b) - f64::from(*a) - shift / 2.0).abs()).sum::<f64>() / n
}

/// The strip closed: the film is let go of. Waits for no decoder: a frame under way ends on its own thread.
pub fn end() {
    let closed = CLOSED.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let mut slot = lock();
        // Not one that a strip opened since has used.
        if slot.as_ref().is_some_and(|o| o.strip < closed) {
            *slot = None;
        }
    });
}

/// The film is about to leave the disk: closed when this returns.
pub fn release_file(path: &str) {
    release(|open| open == path);
}

pub fn release_under(dir: &Path) {
    release(|open| Path::new(open).starts_with(dir));
}

/// Another film's release leaves the strip's work alone.
fn release(gone: impl Fn(&str) -> bool) {
    {
        let films = films();
        if !gone(&films.open) && !gone(&films.asked) {
            return;
        }
        CLOSED.fetch_add(1, Ordering::SeqCst);
    }
    let mut slot = lock();
    if slot.as_ref().is_some_and(|o| gone(&o.path)) {
        *slot = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tests that take the one strip there is, one at a time.
    static ONE: Mutex<()> = Mutex::new(());

    #[test]
    fn a_change_is_of_what_is_where_and_not_of_the_light_alone() {
        let dark: Tiny = (0..100).map(|i| if i < 50 { 20 } else { 60 }).collect();
        let lit: Tiny = dark.iter().map(|v| v + 40).collect();
        let other: Tiny = (0..100).map(|i| if i < 50 { 120 } else { 20 }).collect();
        assert_eq!(change(&dark, &dark), 0.0);
        assert_eq!(change(&dark, &lit), 20.0);
        assert!(change(&dark, &other) > 60.0);
    }

    #[test]
    fn a_release_stops_a_call_that_waits_for_the_lock() {
        let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
        let held = lock();
        let waiting = std::thread::spawn(|| turn("/films/a.mkv").map(|_| ()));
        while films().asked != "/films/a.mkv" {
            std::thread::yield_now();
        }
        let closed = CLOSED.load(Ordering::SeqCst);
        let release = std::thread::spawn(|| release_file("/films/a.mkv"));
        while CLOSED.load(Ordering::SeqCst) == closed {
            std::thread::yield_now();
        }
        drop(held);
        release.join().unwrap();
        assert!(waiting.join().unwrap().is_err());
    }

    #[test]
    fn a_release_stops_a_call_that_has_the_lock_and_has_opened_nothing_yet() {
        let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
        let (closed, slot) = turn("/films/a.mkv").unwrap();
        films().asked = "/films/b.mkv".into();
        let release = std::thread::spawn(|| release_file("/films/a.mkv"));
        while still(closed).is_ok() {
            assert!(!release.is_finished(), "the release passed the call by");
            std::thread::yield_now();
        }
        assert!(!release.is_finished());
        drop(slot);
        release.join().unwrap();
    }

    /// Needs FP_TEST_VIDEO; FP_TEST_POS=from,to, `MAX_SPAN` apart at most.
    #[test]
    fn strip_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else { return };
        let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
        let at: Vec<f64> = std::env::var("FP_TEST_POS").unwrap_or("10,20".into()).split(',').filter_map(|v| v.parse().ok()).collect();
        let started = std::time::Instant::now();
        let whole = changes(&path, at[0], at[1]).unwrap();
        eprintln!("{} frames in {:?}", whole.len() / 2, started.elapsed());
        for c in whole.chunks(2).filter(|c| c[1] > 12.0) {
            eprintln!("  {:.3} {:.1}", c[0], c[1]);
        }
        assert!(whole.len() > 10 && whole.chunks(2).all(|c| c[0] > at[0] - 1.0 && c[0] < at[1] + 1.0));
        // In two pieces the same frames, none of them twice or missing.
        end();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let end_at = at[1].min(at[0] + MAX_SPAN);
        let half = (at[0] + end_at) / 2.0;
        let mut pieces = changes(&path, at[0], half).unwrap();
        pieces.extend(changes(&path, half, end_at).unwrap());
        assert!(pieces == whole, "{} frames in two pieces, {} in one", pieces.len() / 2, whole.len() / 2);
        // Another film's release stops nothing, and leaves the carried frame.
        release_under(Path::new("/no/such/folder"));
        assert!(lock().as_ref().is_some_and(|o| o.last.is_some()));
        // A piece begun cold compares its first frame too: at any frame it may be a cut.
        let k = 2 * (whole.len() / 4);
        end();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let cold = changes(&path, whole[k] - 0.001, end_at).unwrap();
        assert!(cold[..2] == whole[k..k + 2], "{:?} cold, {:?} in the run", &cold[..2], &whole[k..k + 2]);
        // A frame asked for by its own time is that frame.
        let t = whole[2 * (whole.len() / 4)];
        let answer = frame(&path, t - 0.005).unwrap();
        assert!((f64::from_le_bytes(answer[..8].try_into().unwrap()) - t).abs() < 1e-6);
    }
}
