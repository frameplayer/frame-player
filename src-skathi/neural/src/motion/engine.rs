//! The film's frames on their way to the display, and the ones drawn between them.
//!
//! One thread does everything slow. A frame waits for the one after it, since the motion is between the two; until the
//! network is ready, and where the machine does not keep up, a frame is refused and the filter lets it through at once.
//! Two frames that are the same drawing, or that no motion joins (a cut), stay as they are: the network says which, and
//! a network that is asked for a frame between two different pictures draws a mixture of both.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Instant;

use super::plan::{self, Clock, Small, LEVELS};
use crate::engine::{Look, Wake};

/// What the motion says of two frames.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Between them there is something to draw.
    Moves,
    /// One drawing, held.
    Held,
    /// Two pictures that have nothing to do with each other.
    Apart,
}

/// What the two frames' blocks of 4 by 4 pixels add up to, as the shaders count them: those that are black in both, the
/// bars of a letterbox among them, are left out.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct Said {
    pub blocks: u32,
    /// How many moved by a third of a pixel.
    pub moved: u32,
    /// How many still differ by a tenth of white once moved to where they meet.
    pub apart: u32,
    /// How many are of each of 32 lightnesses in either frame.
    pub a: [u32; 32],
    pub b: [u32; 32],
    /// The edges of the one times those of the other, and each times itself: once moved, and where they are.
    pub moving: [i32; 3],
    pub still: [i32; 3],
}

impl Said {
    /// How far the edges agree, 1 where every one lies on its own. Light that changes leaves it as it was. `None`: one
    /// of the two has no edges, which says nothing.
    pub fn agree(n: &[i32; 3]) -> Option<f64> {
        let [both, a, b] = n.map(f64::from);
        (a > 0.0 && b > 0.0).then(|| both / (a * b).sqrt())
    }

    /// How differently the two are lit, and how much of them no motion joins.
    pub fn shares(&self) -> (f64, f64) {
        let n = f64::from(self.blocks.max(1));
        let other = self.a.iter().zip(&self.b).map(|(x, y)| f64::from(x.abs_diff(*y))).sum::<f64>() / (2.0 * n);
        (other, f64::from(self.apart) / n)
    }

    /// Comparing the frames themselves for a held drawing does not do: the grain laid over a television episode moves
    /// though nothing drawn does, and the network does not see motion in it.
    ///
    /// Nor for a cut: between two dark shots hardly anything differs by a tenth of white, and a flash or a fade differs
    /// all over with every edge still in its place. So the edges decide where they are clear, and the light between.
    /// Measured (docs/ROADMAP-v2.md, V2-35): cuts lie under 0.2, and of what moves nearly all is over 0.4.
    pub fn verdict(&self) -> Verdict {
        let (other, apart) = self.shares();
        // Without any, the light alone decides.
        let edges = Self::agree(&self.moving).unwrap_or(0.4);
        if f64::from(self.moved) / f64::from(self.blocks.max(1)) < 0.02 {
            Verdict::Held
        } else if edges < 0.2 || (edges < 0.6 && (apart > 0.3 || (other > 0.25 && apart > 0.1))) {
            Verdict::Apart
        } else {
            Verdict::Moves
        }
    }
}

/// What finds the motion and draws with it, on one system.
pub trait Mover: Send + Sync + 'static {
    /// A frame, the film's or drawn; a clone is the same one.
    type Frame: Clone + Send + 'static;
    /// The network made ready for one size.
    type Net;
    /// A frame as the network sees it.
    type Seen;
    type Moved;

    fn load(&self, w: usize, h: usize) -> Result<Self::Net, String>;
    /// `vw` by `vh` is the part of the network's picture the frame fills.
    fn see(&self, net: &mut Self::Net, frame: &Self::Frame, look: &Look, vw: usize, vh: usize) -> Result<Self::Seen, String>;
    fn motion(&self, net: &mut Self::Net, a: &Self::Seen, b: &Self::Seen) -> Result<(Self::Moved, Said), String>;
    fn draw(&self, net: &mut Self::Net, a: &Self::Frame, b: &Self::Frame, moved: &Self::Moved, look: &Look, t: f64) -> Result<Self::Frame, String>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// No frame came yet.
    Idle,
    Preparing,
    Running,
    /// This machine does not keep up.
    Slow,
    /// The film has as many frames as the display shows.
    Enough,
    /// Not a frame this can read.
    Format,
    /// Frames without a time, which nothing can be put between.
    NoTime,
    /// Dolby Vision with no base layer of its own (profile 5) or with an enhancement layer (profile 7).
    DolbyVision,
    Failed,
}

/// Why the filter did not give a frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Format,
    NoTime,
    DolbyVision,
}

impl Refusal {
    /// `mpv_fp_frame.refused`; an unknown number, or none, is the format.
    pub fn from_code(code: i32) -> Self {
        match code {
            2 => Refusal::NoTime,
            3 => Refusal::DolbyVision,
            _ => Refusal::Format,
        }
    }

    fn state(self) -> State {
        match self {
            Refusal::Format => State::Format,
            Refusal::NoTime => State::NoTime,
            Refusal::DolbyVision => State::DolbyVision,
        }
    }
}

impl State {
    pub fn key(self) -> &'static str {
        match self {
            State::Idle => "idle",
            State::Preparing => "preparing",
            State::Running => "running",
            State::Slow => "slow",
            State::Enough => "enough",
            State::Format => "format",
            State::NoTime => "time",
            State::DolbyVision => "dolbyvision",
            State::Failed => "failed",
        }
    }
}

/// How the film is shown.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shown {
    pub speed: f64,
    /// The display's refreshes in a second.
    pub hz: f64,
    /// On battery.
    pub saving: bool,
    /// More frames were made than the graphics card had time to show.
    pub crowded: bool,
    /// Paused: only the film's own frames, so that a step is a step of the film.
    pub still: bool,
}

/// One frame for the display.
#[derive(Debug, Clone, PartialEq)]
pub struct Out<F> {
    /// Where on the way from the film's frame to the next.
    pub at: f64,
    /// The film's own.
    pub own: bool,
    pub frame: F,
}

impl<F> Out<F> {
    fn own(at: f64, frame: F) -> Self {
        Self { at, own: true, frame }
    }
}

/// The answer about a frame of the film.
pub enum Next<F> {
    Wait,
    One(Out<F>),
    /// It had no more.
    Over,
}

struct Entry<F> {
    id: u64,
    frame: F,
    given: usize,
    /// `None`: not decided yet.
    out: Option<VecDeque<Out<F>>>,
}

enum Job<F> {
    /// The seconds to it from the one before.
    Frame(u64, F, Look, f64),
    /// Nothing follows the last one.
    End,
}

struct Inner<F> {
    look: Option<Look>,
    fps: f64,
    refused: Option<Refusal>,
    shown: Shown,
    /// Milliseconds a pair takes at a level, and one drawing; infinity where the network could not be made.
    pair: [Option<f64>; LEVELS.len()],
    draw: [f64; LEVELS.len()],
    ready: Option<usize>,
    jobs: VecDeque<Job<F>>,
    /// A frame is being worked on.
    busy: bool,
    /// The thread is to forget the frame it holds: the next one follows from elsewhere.
    forget: bool,
    entries: VecDeque<Entry<F>>,
    drawn: u64,
    held: u64,
    apart: u64,
    state: State,
    /// The rate last told, beside the state.
    said: Option<f64>,
    error: Option<String>,
    closing: bool,
}

/// The part of a frame's time the work may take: the rest is the upscaler's bad moments and the display's.
const ROOM: f64 = 0.75;

impl<F> Inner<F> {
    fn rate(&self) -> Option<f64> {
        plan::rate(self.fps, self.shown.speed, self.shown.hz, self.shown.saving, self.shown.crowded)
    }

    /// The best level that keeps up, or that nobody has timed.
    fn level(&self) -> Option<usize> {
        let (l, r) = (self.look?, self.rate()?);
        let budget = 1000.0 / (self.fps * self.shown.speed) * ROOM;
        (0..LEVELS.len()).find(|&i| plan::small(l.w, l.h, i).is_some() && self.pair[i].is_none_or(|ms| ms + self.draw[i] * r <= budget))
    }

    fn state(&self) -> State {
        if let Some(why) = self.refused {
            return why.state();
        }
        let Some(l) = self.look else { return State::Idle };
        if plan::small(l.w, l.h, 0).is_none() {
            State::Format
        } else if self.rate().is_none() {
            State::Enough
        } else {
            match self.level() {
                Some(i) if self.ready == Some(i) => State::Running,
                Some(_) => State::Preparing,
                None if self.pair.iter().all(|p| p.is_some_and(f64::is_infinite)) => State::Failed,
                None => State::Slow,
            }
        }
    }

    fn entry(&mut self, id: u64) -> Option<&mut Entry<F>> {
        self.entries.iter_mut().find(|e| e.id == id)
    }
}

struct Shared<M: Mover> {
    mover: Arc<M>,
    inner: Mutex<Inner<M::Frame>>,
    changed: Condvar,
    wake: Mutex<Option<Wake>>,
    told: Wake,
}

impl<M: Mover> Shared<M> {
    fn lock(&self) -> MutexGuard<'_, Inner<M::Frame>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn settle(&self, mut inner: MutexGuard<'_, Inner<M::Frame>>) {
        let (state, rate) = (inner.state(), inner.rate());
        let other = state != inner.state || rate != inner.said;
        (inner.state, inner.said) = (state, rate);
        drop(inner);
        self.changed.notify_all();
        if other {
            (self.told)();
        }
    }

    fn wake(&self) {
        if let Some(w) = &*self.wake.lock().unwrap_or_else(|e| e.into_inner()) {
            w();
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    pub state: State,
    /// Frames shown for one of the film's.
    pub rate: Option<f64>,
    pub fps: f64,
    /// The lines the network sees.
    pub lines: Option<usize>,
    /// Milliseconds a frame of the film takes, its drawings with it.
    pub ms: Option<f64>,
    pub drawn: u64,
    pub held: u64,
    pub apart: u64,
    pub error: Option<String>,
}

pub struct Engine<M: Mover> {
    shared: Arc<Shared<M>>,
}

impl<M: Mover> Engine<M> {
    pub fn new(mover: Arc<M>, shown: Shown, wake: Wake, told: Wake) -> Self {
        let inner = Inner {
            look: None,
            fps: 0.0,
            refused: None,
            shown,
            pair: [None; LEVELS.len()],
            draw: [0.0; LEVELS.len()],
            ready: None,
            jobs: VecDeque::new(),
            busy: false,
            forget: false,
            entries: VecDeque::new(),
            drawn: 0,
            held: 0,
            apart: 0,
            state: State::Idle,
            said: None,
            error: None,
            closing: false,
        };
        let shared = Arc::new(Shared { mover, inner: Mutex::new(inner), changed: Condvar::new(), wake: Mutex::new(Some(wake)), told });
        let theirs = shared.clone();
        std::thread::Builder::new().name("motion".into()).spawn(move || work(&theirs)).expect("a thread");
        Self { shared }
    }

    /// Whether the frame is taken; `next` answers for one that is. `since`: the seconds from the frame before. A frame
    /// that is refused goes out as it came, and so does the one before it, which had been waiting for this one.
    pub fn submit(&self, id: u64, look: Look, fps: f64, since: f64, keep: impl Fn() -> Option<M::Frame>) -> bool {
        let mut inner = self.shared.lock();
        let fps = if (1.0..=1000.0).contains(&fps) { fps } else if since > 0.001 { 1.0 / since } else { 24.0 };
        let size = |l: &Look| (l.w, l.h);
        if inner.refused.is_some() || inner.look != Some(look) || (inner.fps - fps).abs() > 0.02 * fps {
            if inner.look.as_ref().map(size) != Some(size(&look)) {
                inner.pair = [None; LEVELS.len()];
                inner.draw = [0.0; LEVELS.len()];
                inner.ready = None;
            }
            inner.look = Some(look);
            inner.fps = fps;
            inner.refused = None;
            self.shared.settle(inner);
            inner = self.shared.lock();
        }
        let kept = if inner.state == State::Running && !inner.shown.still {
            drop(inner);
            let kept = keep();
            inner = self.shared.lock();
            kept.filter(|_| inner.state == State::Running)
        } else {
            None
        };
        let Some(frame) = kept else {
            // The first of a size: the thread times itself with it.
            if inner.state == State::Preparing && inner.jobs.is_empty() {
                drop(inner);
                if let Some(frame) = keep() {
                    let mut inner = self.shared.lock();
                    inner.jobs.push_back(Job::Frame(0, frame, look, 0.0));
                }
                inner = self.shared.lock();
            }
            Self::end(&mut inner);
            drop(inner);
            self.shared.changed.notify_all();
            return false;
        };
        inner.entries.push_back(Entry { id, frame: frame.clone(), given: 0, out: None });
        inner.jobs.push_back(Job::Frame(id, frame, look, since));
        drop(inner);
        self.shared.changed.notify_all();
        true
    }

    fn end(inner: &mut Inner<M::Frame>) {
        if inner.entries.iter().any(|e| e.out.is_none()) && !matches!(inner.jobs.back(), Some(Job::End)) {
            inner.jobs.push_back(Job::End);
        }
    }

    /// Nothing follows the last frame: the film is over, or what follows is not one to take.
    pub fn finish(&self) {
        Self::end(&mut self.shared.lock());
        self.shared.changed.notify_all();
    }

    /// A frame came that cannot be read, and will not be given.
    pub fn refuse(&self, why: Refusal) {
        let mut inner = self.shared.lock();
        Self::end(&mut inner);
        inner.refused = Some(why);
        self.shared.settle(inner);
    }

    /// The next frame for the display out of this one of the film.
    pub fn next(&self, id: u64) -> Next<M::Frame> {
        let mut inner = self.shared.lock();
        let still = inner.shown.still;
        let Some(e) = inner.entry(id) else { return Next::Over };
        let Some(out) = &mut e.out else { return Next::Wait };
        if still {
            // Paused in the middle: the film's own frame, if nothing of it was shown, and none of the drawn ones.
            out.clear();
            if e.given == 0 {
                out.push_back(Out::own(0.0, e.frame.clone()));
            }
        }
        if let Some(one) = out.pop_front() {
            e.given += 1;
            return Next::One(one);
        }
        inner.entries.retain(|e| e.id != id);
        Next::Over
    }

    /// Forgets every frame, and returns once none is being read.
    pub fn flush(&self) {
        let mut inner = self.shared.lock();
        inner.jobs.clear();
        inner.forget = true;
        while inner.busy {
            inner = self.shared.changed.wait(inner).unwrap_or_else(|e| e.into_inner());
        }
        inner.entries.clear();
    }

    pub fn show(&self, change: impl FnOnce(&mut Shown)) {
        let mut inner = self.shared.lock();
        change(&mut inner.shown);
        // A pause answers for a frame that was waiting for the next, which will not come.
        if inner.shown.still {
            Self::end(&mut inner);
        }
        self.shared.settle(inner);
        self.shared.wake();
    }

    pub fn status(&self) -> Status {
        let i = self.shared.lock();
        let (state, rate) = (i.state(), i.rate());
        let level = i.ready.filter(|_| state == State::Running);
        Status {
            state,
            rate,
            fps: i.fps * i.shown.speed,
            lines: level.zip(i.look).and_then(|(n, l)| plan::small(l.w, l.h, n)).map(|s| s.vh),
            ms: level.and_then(|n| i.pair[n].map(|ms| (ms, i.draw[n]))).map(|(ms, draw)| ms + draw * rate.unwrap_or(0.0)),
            drawn: i.drawn,
            held: i.held,
            apart: i.apart,
            error: i.error.clone(),
        }
    }
}

impl<M: Mover> Drop for Engine<M> {
    /// Waits for the frame in hand, whose surfaces are the filter's, and for nothing else.
    fn drop(&mut self) {
        self.shared.lock().closing = true;
        self.shared.changed.notify_all();
        self.flush();
        *self.shared.wake.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// The frame the next one is compared with.
struct Last<M: Mover> {
    id: u64,
    frame: M::Frame,
    seen: M::Seen,
    look: Look,
}

/// So many pairs in a row that could not be drawn are the machine's fault, not a frame's.
const HOPELESS: usize = 8;

fn work<M: Mover>(shared: &Shared<M>) {
    let mover = &*shared.mover;
    let mut net: Option<(usize, Small, M::Net)> = None;
    let mut last: Option<Last<M>> = None;
    let mut clock = Clock::default();
    let mut failures = 0;
    loop {
        let (job, level, rate, ready) = {
            let mut inner = shared.lock();
            loop {
                if inner.closing {
                    return;
                }
                if std::mem::take(&mut inner.forget) {
                    last = None;
                    clock.reset();
                }
                if let Some(job) = inner.jobs.pop_front() {
                    inner.busy = true;
                    break (job, inner.level(), inner.rate(), inner.ready);
                }
                inner = shared.changed.wait(inner).unwrap_or_else(|e| e.into_inner());
            }
        };
        // The one before goes out alone where nothing follows from it.
        let alone = |last: &mut Option<Last<M>>, clock: &mut Clock| {
            clock.reset();
            last.take().map(|l| (l.id, VecDeque::from([Out::own(0.0, l.frame)])))
        };
        let mut answers: Vec<(u64, VecDeque<Out<M::Frame>>)> = Vec::new();
        let (mut took, mut drew, mut verdict, mut error) = (None, (0, 0.0), None, None);
        match job {
            Job::End => answers.extend(alone(&mut last, &mut clock)),
            Job::Frame(id, frame, look, _) if net.is_none() || ready != level || net.as_ref().map(|n| n.1) != level.and_then(|i| plan::small(look.w, look.h, i)) => {
                // Another size, or another level than the one that was too slow. A film and the same film enlarged look
                // alike to the network and not to the drawing: `submit` took `ready` back, and it is timed again.
                answers.extend(alone(&mut last, &mut clock));
                net = None;
                if id != 0 {
                    answers.push((id, VecDeque::from([Out::own(0.0, frame.clone())])));
                }
                if let Some((i, s)) = level.and_then(|i| Some((i, plan::small(look.w, look.h, i)?))) {
                    let made = prepare(mover, s, &frame, &look, || shared.lock().closing);
                    let mut inner = shared.lock();
                    if inner.look.is_some_and(|l| (l.w, l.h) == (look.w, look.h)) {
                        match made {
                            Ok((n, pair, draw)) => {
                                net = Some((i, s, n));
                                inner.ready = Some(i);
                                inner.pair[i].get_or_insert(pair);
                                inner.draw[i] = draw;
                            }
                            Err(e) => {
                                inner.ready = None;
                                inner.pair[i] = Some(f64::INFINITY);
                                inner.error = Some(e);
                            }
                        }
                    }
                }
            }
            // Only for timing, and that is done.
            Job::Frame(0, ..) => {}
            Job::Frame(id, frame, look, since) => {
                let (_, s, n) = net.as_mut().expect("the arm above");
                let t = Instant::now();
                match mover.see(n, &frame, &look, s.vw, s.vh) {
                    Ok(seen) => {
                        // A gap in the film, or a jump back in it.
                        let follows = since > 0.0 && since < 0.3 && last.as_ref().is_some_and(|l| l.look == look);
                        if let (Some(l), true, Some(rate)) = (&last, follows, rate) {
                            match mover.motion(n, &l.seen, &seen) {
                                Ok((moved, said)) => {
                                    let v = said.verdict();
                                    took = Some(t.elapsed());
                                    verdict = Some(v);
                                    let times = clock.times(rate);
                                    let mut out = VecDeque::new();
                                    let own = |at| Out::own(at, l.frame.clone());
                                    if v == Verdict::Moves {
                                        let t = Instant::now();
                                        for at in times {
                                            out.push_back(if at == 0.0 {
                                                own(0.0)
                                            } else {
                                                match mover.draw(n, &l.frame, &frame, &moved, &look, at) {
                                                    Ok(f) => {
                                                        drew.0 += 1;
                                                        Out { at, own: false, frame: f }
                                                    }
                                                    Err(e) => {
                                                        error = Some(e);
                                                        break;
                                                    }
                                                }
                                            });
                                        }
                                        drew.1 = t.elapsed().as_secs_f64() * 1e3;
                                    } else {
                                        // Once is enough: it stays until another comes.
                                        out.extend(times.first().map(|&at| own(at)));
                                    }
                                    if out.is_empty() {
                                        out.push_back(own(0.0));
                                    }
                                    answers.push((l.id, out));
                                }
                                Err(e) => {
                                    error = Some(e);
                                    answers.extend(alone(&mut last, &mut clock));
                                }
                            }
                        } else {
                            answers.extend(alone(&mut last, &mut clock));
                        }
                        last = Some(Last { id, frame, seen, look });
                    }
                    Err(e) => {
                        error = Some(e);
                        answers.extend(alone(&mut last, &mut clock));
                        answers.push((id, VecDeque::from([Out::own(0.0, frame)])));
                    }
                }
            }
        }
        let mut inner = shared.lock();
        inner.busy = false;
        failures = if error.is_some() { failures + 1 } else if took.is_some() { 0 } else { failures };
        if let Some(e) = error {
            inner.error = Some(e);
        }
        if let Some(i) = net.as_ref().map(|n| n.0) {
            if failures >= HOPELESS {
                failures = 0;
                inner.pair[i] = Some(f64::INFINITY);
            } else if let (Some(d), Some(v)) = (took, &mut inner.pair[i]) {
                // About a second of film: one late pair is not a slow machine.
                *v += (d.as_secs_f64() * 1e3 - *v) / 24.0;
            }
        }
        if drew.0 > 0 {
            inner.drawn += drew.0;
            if let Some(i) = net.as_ref().map(|n| n.0) {
                inner.draw[i] += (drew.1 / drew.0 as f64 - inner.draw[i]) / 24.0;
            }
        }
        match verdict {
            Some(Verdict::Held) => inner.held += 1,
            Some(Verdict::Apart) => inner.apart += 1,
            _ => {}
        }
        for (id, out) in answers {
            if let Some(e) = inner.entry(id) {
                e.out = Some(out);
            }
        }
        shared.settle(inner);
        shared.wake();
    }
}

/// The network made and timed with a frame against itself: milliseconds of a pair, and of a drawing.
fn prepare<M: Mover>(mover: &M, s: Small, frame: &M::Frame, look: &Look, closing: impl Fn() -> bool) -> Result<(M::Net, f64, f64), String> {
    let mut n = mover.load(s.w, s.h)?;
    let (mut pair, mut draw) = (f64::INFINITY, f64::INFINITY);
    // The first also pays for what the system prepares on first use.
    for _ in 0..4 {
        let t = Instant::now();
        let seen = mover.see(&mut n, frame, look, s.vw, s.vh)?;
        let (moved, _) = mover.motion(&mut n, &seen, &seen)?;
        pair = pair.min(t.elapsed().as_secs_f64() * 1e3);
        let t = Instant::now();
        mover.draw(&mut n, frame, frame, &moved, look, 0.5)?;
        draw = draw.min(t.elapsed().as_secs_f64() * 1e3);
        if closing() {
            break;
        }
    }
    Ok((n, pair, draw))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    /// A frame is a number; one drawn is where it lies between two, and what the motion says is in the numbers.
    struct Fake {
        cost: AtomicU64,
    }

    impl Mover for Fake {
        type Frame = f64;
        type Net = usize;
        type Seen = f64;
        type Moved = ();

        fn load(&self, _: usize, h: usize) -> Result<usize, String> {
            Ok(h)
        }
        fn see(&self, h: &mut usize, frame: &f64, _: &Look, _: usize, _: usize) -> Result<f64, String> {
            // The larger picture costs more.
            std::thread::sleep(Duration::from_millis(self.cost.load(Ordering::Relaxed) * (*h > 600) as u64));
            Ok(*frame)
        }
        fn motion(&self, _: &mut usize, a: &f64, b: &f64) -> Result<((), Said), String> {
            if *b == 13.0 {
                return Err("unlucky".into());
            }
            Ok(((), Said { blocks: 100, moved: if a == b { 0 } else { 100 }, moving: [if (a - b).abs() > 50.0 { 0 } else { 100 }, 100, 100], ..Said::default() }))
        }
        fn draw(&self, _: &mut usize, a: &f64, b: &f64, _: &(), _: &Look, t: f64) -> Result<f64, String> {
            Ok(a + (b - a) * t)
        }
    }

    const LOOK: Look = Look { w: 1920, h: 1080, matrix: 709, full_range: false, chroma: 0 };
    const FPS: f64 = 24.0;

    fn engine(hz: f64, cost: u64) -> Engine<Fake> {
        Engine::new(Arc::new(Fake { cost: cost.into() }), Shown { speed: 1.0, hz, saving: false, crowded: false, still: false }, Box::new(|| {}), Box::new(|| {}))
    }

    fn until(e: &Engine<Fake>, state: State) {
        for _ in 0..4000 {
            e.submit(0, LOOK, FPS, 0.0, || Some(0.0));
            if e.status().state == state {
                return;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("{:?} never came: {:?}", state, e.status());
    }

    fn all(e: &Engine<Fake>, id: u64) -> Vec<(f64, bool, f64)> {
        let mut out = Vec::new();
        loop {
            match e.next(id) {
                Next::Wait => std::thread::sleep(Duration::from_millis(1)),
                Next::One(o) => out.push(((o.at * 100.0).round() / 100.0, o.own, (o.frame * 100.0).round() / 100.0)),
                Next::Over => return out,
            }
        }
    }

    fn give(e: &Engine<Fake>, id: u64, frame: f64) {
        assert!(e.submit(id, LOOK, FPS, if id == 1 { 0.0 } else { 1.0 / FPS }, || Some(frame)), "{:?}", e.status());
    }

    #[test]
    fn frames_are_drawn_between_the_films_own() {
        let e = engine(60.0, 0);
        assert!(!e.submit(1, LOOK, FPS, 0.0, || Some(1.0)), "nothing is ready yet");
        until(&e, State::Running);
        for (id, f) in [(1, 10.0), (2, 20.0), (3, 30.0)] {
            give(&e, id, f);
        }
        assert_eq!(all(&e, 1), [(0.0, true, 10.0), (0.4, false, 14.0), (0.8, false, 18.0)]);
        assert_eq!(all(&e, 2), [(0.2, false, 22.0), (0.6, false, 26.0)]);
        // The last waits for the next, and is told that there is none.
        assert!(matches!(e.next(3), Next::Wait));
        e.finish();
        assert_eq!(all(&e, 3), [(0.0, true, 30.0)]);
        assert_eq!(e.status().drawn, 4);
    }

    #[test]
    fn a_refusal_says_why_until_a_frame_is_taken() {
        let e = engine(60.0, 0);
        assert_eq!(e.status().state, State::Idle);
        for (why, state) in [(Refusal::DolbyVision, State::DolbyVision), (Refusal::NoTime, State::NoTime), (Refusal::Format, State::Format)] {
            e.refuse(why);
            assert_eq!(e.status().state, state);
        }
        // An old library says nothing of why, and an unknown number is the format.
        assert_eq!([0, 1, 2, 3, 9].map(Refusal::from_code), [Refusal::Format, Refusal::Format, Refusal::NoTime, Refusal::DolbyVision, Refusal::Format]);
        e.refuse(Refusal::DolbyVision);
        until(&e, State::Running);
    }

    #[test]
    fn a_held_drawing_and_a_cut_stay_as_they_are() {
        let e = engine(120.0, 0);
        until(&e, State::Running);
        for (id, f) in [(1, 10.0), (2, 10.0), (3, 100.0), (4, 101.0)] {
            give(&e, id, f);
        }
        assert_eq!(all(&e, 1), [(0.0, true, 10.0)]);
        assert_eq!(all(&e, 2), [(0.0, true, 10.0)]);
        assert_eq!(all(&e, 3).len(), 5);
        let s = e.status();
        assert_eq!((s.held, s.apart, s.drawn), (1, 1, 4));
    }

    #[test]
    fn a_pause_leaves_the_films_own_frames() {
        let e = engine(60.0, 0);
        until(&e, State::Running);
        for (id, f) in [(1, 10.0), (2, 20.0), (3, 30.0)] {
            give(&e, id, f);
        }
        while matches!(e.next(2), Next::Wait) {
            std::thread::sleep(Duration::from_millis(1));
        }
        e.show(|s| s.still = true);
        // The first was not shown yet, the second was begun.
        assert_eq!(all(&e, 1), [(0.0, true, 10.0)]);
        assert_eq!(all(&e, 2), []);
        assert!(!e.submit(4, LOOK, FPS, 1.0 / FPS, || Some(40.0)));
        assert_eq!(all(&e, 3), [(0.0, true, 30.0)]);
        e.show(|s| s.still = false);
        assert!(e.submit(5, LOOK, FPS, 0.0, || Some(50.0)));
    }

    #[test]
    fn a_pause_lets_go_of_the_frame_that_waits_for_the_next() {
        let e = engine(60.0, 0);
        until(&e, State::Running);
        give(&e, 1, 10.0);
        assert!(matches!(e.next(1), Next::Wait));
        e.show(|s| s.still = true);
        assert_eq!(all(&e, 1), [(0.0, true, 10.0)]);
    }

    #[test]
    fn a_jump_joins_nothing_and_a_seek_forgets() {
        let e = engine(60.0, 0);
        until(&e, State::Running);
        give(&e, 1, 10.0);
        assert!(e.submit(2, LOOK, FPS, 5.0, || Some(20.0)));
        assert!(e.submit(3, LOOK, FPS, -1.0, || Some(12.0)));
        assert_eq!(all(&e, 1), [(0.0, true, 10.0)]);
        assert_eq!(all(&e, 2), [(0.0, true, 20.0)]);
        e.flush();
        assert!(matches!(e.next(3), Next::Over));
        give(&e, 4, 30.0);
        give(&e, 5, 40.0);
        // From the start of the beat again, and not from the frame before the seek.
        assert_eq!(all(&e, 4), [(0.0, true, 30.0), (0.4, false, 34.0), (0.8, false, 38.0)]);
    }

    #[test]
    fn a_slow_machine_sees_less_and_then_nothing_is_drawn() {
        let e = engine(60.0, 40);
        until(&e, State::Running);
        assert_eq!(e.status().lines, Some(540));
        // A film of 60 frames on its own display wants nothing.
        assert!(!e.submit(1, LOOK, 60.0, 0.0, || Some(1.0)));
        assert_eq!(e.status().state, State::Enough);
        e.show(|s| s.hz = 144.0);
        until(&e, State::Running);
    }

    #[test]
    fn a_film_enlarged_on_the_way_is_timed_again() {
        let e = engine(60.0, 0);
        until(&e, State::Running);
        let large = Look { w: 3840, h: 2160, ..LOOK };
        // The network's picture is the same for both.
        assert_eq!(plan::small(large.w, large.h, 0), plan::small(LOOK.w, LOOK.h, 0));
        for _ in 0..2000 {
            e.submit(0, large, FPS, 0.0, || Some(0.0));
            if e.status().state == State::Running {
                assert!(e.submit(1, large, FPS, 0.0, || Some(1.0)));
                return;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        panic!("never ready again: {:?}", e.status());
    }

    #[test]
    fn a_pair_that_fails_goes_out_as_it_came() {
        let e = engine(60.0, 0);
        until(&e, State::Running);
        for (id, f) in [(1, 10.0), (2, 13.0), (3, 20.0)] {
            give(&e, id, f);
        }
        e.finish();
        assert_eq!(all(&e, 1), [(0.0, true, 10.0)]);
        assert_eq!(all(&e, 2).len(), 3);
        assert_eq!(all(&e, 3), [(0.0, true, 20.0)]);
        assert_eq!(e.status().error.as_deref(), Some("unlucky"));
    }

    #[test]
    fn the_counts_say_what_two_frames_are() {
        let (mut a, mut b) = ([0; 32], [0; 32]);
        a[10] = 1000;
        b[10] = 1000;
        let of = |moved, apart, b, edges| Said { blocks: 1000, moved, apart, a, b, moving: [edges, 100, 100], still: [0; 3] }.verdict();
        assert_eq!(of(5, 0, b, 0), Verdict::Held);
        assert_eq!(of(700, 100, b, 40), Verdict::Moves);
        assert_eq!(of(900, 400, b, 40), Verdict::Apart);
        // Two dark shots, whose lightness is much the same.
        assert_eq!(of(900, 20, b, 5), Verdict::Apart);
        assert_eq!(of(900, 20, b, -5), Verdict::Apart);
        b[10] = 0;
        b[3] = 1000;
        assert_eq!(of(900, 150, b, 40), Verdict::Apart);
        assert_eq!(of(900, 20, b, 40), Verdict::Moves);
        // Into a picture without an edge.
        let flat = Said { blocks: 1000, moved: 900, apart: 900, a, b, moving: [0, 100, 0], still: [0; 3] };
        assert_eq!(flat.verdict(), Verdict::Apart);
        assert_eq!(Said { apart: 20, ..flat }.verdict(), Verdict::Moves);
        // A flash, or a fade.
        assert_eq!(of(900, 900, b, 90), Verdict::Moves);
        // All black.
        assert_eq!(Said::default().verdict(), Verdict::Held);
    }
}
