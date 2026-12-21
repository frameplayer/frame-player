//! The thread that follows the playhead.
//!
//! One decoder, one place wanted at a time. A new place never waits for the old one: the thread looks at it
//! before each packet it sends, and a few packets under way are all that is ever left of a way given up. Each picture that
//! comes back is given out if it is nearer to the place wanted now than the last one given out, so on a
//! long way the screen moves with the decoding, and a picture of an abandoned way is shown exactly when it still helps.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

use crate::decoder::{Decoder, PixelBuffer, Sink};
use crate::reader::Reader;
use crate::window::{Find, Window};

/// Packets the decoder has at once. Enough to keep it busy; each one is also a picture's worth of time
/// before a new place is turned to.
const UNDER_WAY: usize = 6;
/// Without a place to go to for this long the decoder is let go, with its memory.
const REST: Duration = Duration::from_millis(1500);
/// A decoder that keeps failing on one place is made again this often, no more.
const TRIES: u32 = 2;

pub struct Picture {
    /// Seconds into the film.
    pub at: f64,
    pub pixels: PixelBuffer,
}

pub enum News {
    /// Nearer to the playhead than the one before it.
    Picture(Picture),
    /// The last picture given is the one of the place asked for last: nothing more comes until the next `go`.
    There,
    /// No picture could be made for that place, and what was given last is as near as it gets.
    Lost,
}

type Show = Box<dyn Fn(News) + Send + Sync>;

#[derive(Default)]
struct State {
    /// The place wanted, in the stream's units, and which wish it is.
    want: Option<i64>,
    wish: u64,
    /// The picture the wish is for, once the window says.
    aim: Option<i64>,
    /// The last picture given out.
    shown: Option<i64>,
    /// Until there is one, what is on the screen or on its way there from somebody else (`from`).
    from: Option<i64>,
    /// Nothing is given out on the way: a step of a key, whose way is not to be seen (`step`).
    only: bool,
    /// Then the newest picture at or before the place, which may turn out to be the one.
    kept: Option<(i64, PixelBuffer)>,
    /// The decoder answered for `aim` with no picture.
    missed: bool,
    under_way: usize,
    closed: bool,
}

struct Shared {
    state: Mutex<State>,
    turn: Condvar,
    show: Show,
    to_seconds: Box<dyn Fn(i64) -> f64 + Send + Sync>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The wish is over, unless it is not the wish any more.
    fn settle(&self, wish: u64, there: bool) {
        let s = self.lock();
        if s.wish == wish && s.want.is_some() {
            (self.show)(if there { News::There } else { News::Lost });
        }
    }
}

impl Sink for Shared {
    fn decoded(&self, pts: i64, picture: Option<PixelBuffer>) {
        let mut s = self.lock();
        s.under_way = s.under_way.saturating_sub(1);
        let exact = s.aim == Some(pts);
        s.missed |= exact && picture.is_none();
        let nearer = match (s.want, s.shown) {
            (Some(_), shown) if s.only => exact && shown != Some(pts),
            (Some(want), None) => exact || s.from.is_none_or(|from| pts.abs_diff(want) < from.abs_diff(want)),
            // The aim is the picture on screen at `want`, and the one after it may be nearer in time.
            (Some(want), Some(shown)) => shown != pts && s.aim != Some(shown) && (exact || pts.abs_diff(want) < shown.abs_diff(want)),
            (None, _) => false,
        };
        let keep = s.only && s.want.is_some_and(|want| pts <= want) && s.kept.as_ref().is_none_or(|(kept, _)| pts > *kept);
        match picture {
            Some(pixels) if nearer => {
                s.shown = Some(pts);
                // Under the lock, or two pictures could be given out in the other order.
                (self.show)(News::Picture(Picture { at: (self.to_seconds)(pts), pixels }));
            }
            Some(pixels) if keep => s.kept = Some((pts, pixels)),
            _ => {}
        }
        self.turn.notify_all();
    }
}

pub struct Engine {
    shared: Arc<Shared>,
    to_pts: Box<dyn Fn(f64) -> i64 + Send + Sync>,
    pub duration: f64,
    thread: Option<JoinHandle<()>>,
}

impl Engine {
    /// None for a file the engine does not take (`Reader::open`) or the system has no decoder for. `show` is called on the
    /// decoder's thread and must not wait: it takes the picture and returns.
    pub fn open(path: &str, track: Option<i32>, show: impl Fn(News) + Send + Sync + 'static) -> Option<Self> {
        let reader = Reader::open(path, track)?;
        let duration = reader.duration;
        // The clock's two numbers, for the threads that have no reader.
        let (zero, second) = (reader.to_pts(0.0), reader.to_pts(1000.0));
        let rate = (second - zero) as f64 / 1000.0;
        let shared = Arc::new(Shared {
            state: Mutex::default(),
            turn: Condvar::new(),
            show: Box::new(show),
            to_seconds: Box::new(move |pts| (pts - zero) as f64 / rate),
        });
        // Asked once here, so that a file is refused at the start and not in the middle of a drag.
        make(&reader, &shared)?;
        let mine = shared.clone();
        let thread = std::thread::Builder::new().name("scrub".into()).spawn(move || follow(reader, &mine)).ok()?;
        Some(Self { shared, to_pts: Box::new(move |s| zero + (s * rate).round() as i64), duration, thread: Some(thread) })
    }

    /// The playhead is at `seconds`. Returns at once.
    pub fn go(&self, seconds: f64) {
        self.want(seconds, false);
    }

    /// As `go`, for a jump whose way is not to be seen: only the picture of the place itself is given out.
    pub fn step(&self, seconds: f64) {
        self.want(seconds, true);
    }

    /// What is on the screen as a gesture begins, given out by somebody else: only what is nearer to the playhead takes
    /// its place. Without this the first picture is the keyframe before the place, wherever that is.
    pub fn from(&self, seconds: f64) {
        let pts = (self.to_pts)(seconds);
        self.shared.lock().from = Some(pts);
    }

    fn want(&self, seconds: f64, only: bool) {
        let pts = (self.to_pts)(seconds);
        let mut s = self.shared.lock();
        if s.want == Some(pts) && s.only == only {
            return;
        }
        s.only = only;
        s.kept = None;
        s.want = Some(pts);
        s.wish += 1;
        s.aim = None;
        s.missed = false;
        drop(s);
        self.shared.turn.notify_all();
    }

    /// The gesture is over: nothing more is given out, and the next `go` begins with whatever comes first.
    pub fn end(&self) {
        let mut s = self.shared.lock();
        s.want = None;
        s.aim = None;
        s.shown = None;
        s.from = None;
        s.kept = None;
        s.wish += 1;
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shared.lock().closed = true;
        self.shared.turn.notify_all();
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn make(reader: &Reader, shared: &Arc<Shared>) -> Option<Decoder> {
    Decoder::new(reader.codec, reader.size, &reader.record, reader.layout, shared.clone())
}

fn follow(mut reader: Reader, shared: &Arc<Shared>) {
    let mut decoder: Option<Decoder> = None;
    // The next packet of the way the decoder is on, and the keyframe the way began at.
    let mut next: Option<(usize, usize)> = None;
    // A wish that is met, or that cannot be.
    let mut done = 0;
    let mut tries = (0, 0);
    // The wish the file was last sought for: a place is sought once, and read on to from there. An index that
    // counts by decode time may name the keyframe after the place for ever.
    let mut sought = 0;
    loop {
        let (want, wish) = {
            let mut s = shared.lock();
            loop {
                if s.closed {
                    return;
                }
                if let (Some(want), true) = (s.want, s.wish != done) {
                    break (want, s.wish);
                }
                let (back, waited) = shared.turn.wait_timeout(s, REST).unwrap_or_else(|p| p.into_inner());
                s = back;
                if waited.timed_out() && decoder.is_some() && (s.want.is_none() || s.wish == done) {
                    drop(s);
                    // Its last pictures come through the lock.
                    decoder = None;
                    next = None;
                    reader.window = Window { reorder: reader.window.reorder, ..Window::default() };
                    s = shared.lock();
                }
            }
        };

        let (key, picture) = match reader.window.find(want) {
            Find::At { key, picture } => (key, picture),
            Find::ReadOn if sought == wish || !reader.better_from_a_key(want) => {
                // On the way there already: what has been read is sent meanwhile.
                reader.read();
                if let Some(at) = reader.window.packets.iter().rposition(|p| p.key && p.pts <= want) {
                    step(&reader, &mut decoder, &mut next, shared, at, reader.window.packets.len() - 1);
                }
                continue;
            }
            found => {
                next = None;
                // Sought and still behind the window: the picture leans on the group before the one found.
                let first = reader.window.packets.first().map(|p| p.pts);
                let to = match (found, first) {
                    (Find::Before, Some(first)) if sought == wish => first.min(want) - 1,
                    _ => want,
                };
                let again = sought == wish;
                sought = wish;
                if !reader.seek(to) || (again && reader.window.packets.first().map(|p| p.pts) == first) {
                    // Nothing is shown there: before the first picture, or a file that cannot be sought.
                    done = wish;
                }
                // The keyframe goes at once, before the way from it is known.
                if done == wish {
                    shared.settle(wish, false);
                } else {
                    step(&reader, &mut decoder, &mut next, shared, 0, 0);
                }
                continue;
            }
        };

        let aim = reader.window.packets[picture].pts;
        {
            let mut s = shared.lock();
            if s.wish != wish {
                continue;
            }
            s.aim = Some(aim);
            // It came before it was known to be the one.
            if s.only && s.shown != Some(aim) && s.kept.as_ref().is_some_and(|(k, _)| *k == aim) {
                if let Some((_, pixels)) = s.kept.take() {
                    s.shown = Some(aim);
                    (shared.show)(News::Picture(Picture { at: (shared.to_seconds)(aim), pixels }));
                }
            }
            if s.shown == Some(aim) {
                drop(s);
                done = wish;
                shared.settle(wish, true);
                continue;
            }
        }
        // Sent already on this way, or still to send.
        let passed = next.is_some_and(|(from, at)| from == key && at > picture);
        if !passed {
            if !step(&reader, &mut decoder, &mut next, shared, key, picture) {
                decoder = None;
                next = None;
                tries = if tries.0 == wish { (wish, tries.1 + 1) } else { (wish, 1) };
                if tries.1 > TRIES {
                    done = wish;
                    shared.settle(wish, false);
                }
            }
            if next.is_none_or(|(_, at)| at <= picture) {
                continue;
            }
            if let Some(d) = &decoder {
                d.flush();
            }
        }
        // Everything the place needs is with the decoder.
        let mut s = shared.lock();
        while !s.closed && s.wish == wish && s.shown != Some(aim) && !s.missed && s.under_way > 0 {
            s = shared.turn.wait_timeout(s, REST).unwrap_or_else(|p| p.into_inner()).0;
        }
        if s.wish != wish {
            continue;
        }
        let there = s.shown == Some(aim);
        let over = there || (tries.0 == wish && tries.1 >= TRIES);
        if over {
            done = wish;
        } else {
            // Passed by an earlier way, or lost: the way from the keyframe again.
            tries = if tries.0 == wish { (wish, tries.1 + 1) } else { (wish, 1) };
            s.missed = false;
            next = None;
        }
        drop(s);
        if over {
            shared.settle(wish, there);
        }
        let gone = reader.window.trim(key);
        next = next.filter(|(from, at)| *from >= gone && *at >= gone).map(|(from, at)| (from - gone, at - gone));
    }
}

/// Sends the next packet of the way from `key` to `last`, once the decoder has room for it. False when the
/// decoder will not take it.
fn step(reader: &Reader, decoder: &mut Option<Decoder>, next: &mut Option<(usize, usize)>, shared: &Arc<Shared>, key: usize, last: usize) -> bool {
    if decoder.is_none() {
        *decoder = make(reader, shared);
    }
    let Some(decoder) = decoder else { return false };
    let mut at = match *next {
        Some((from, at)) if from == key => at,
        _ => key,
    };
    let packets = &reader.window.packets;
    while at < last && packets[at].spare {
        at += 1;
    }
    if at > last {
        return true;
    }
    {
        let mut s = shared.lock();
        while s.under_way >= UNDER_WAY && !s.closed {
            s = shared.turn.wait(s).unwrap_or_else(|p| p.into_inner());
        }
        s.under_way += 1;
    }
    *next = Some((key, at + 1));
    let sent = decoder.send(packets[at].pts, &packets[at].data);
    if !sent {
        let mut s = shared.lock();
        s.under_way = s.under_way.saturating_sub(1);
    }
    sent
}
