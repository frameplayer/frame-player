//! One film's frames on their way through a network: which network, on which engine, and what to do when
//! the machine does not keep up.
//!
//! Everything slow happens on threads of its own, one for each engine the backend has (macOS: the neural
//! engine and the GPU). Loading a network and timing it takes a second or two, and until that is done the
//! frames are refused, which the filter answers by letting them through as they are: a film starts at
//! once and becomes sharp when the network is ready. The times are kept up to date while it runs, so a
//! machine that slows down (another program, heat, a faster playback speed) is given a lighter network,
//! and one that keeps up with none is told `slow` rather than shown a stutter.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::Instant;

use crate::pack::{self, Model, Plan};

/// What a network does to a picture depends on how the source writes its colours.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Look {
    pub w: usize,
    pub h: usize,
    /// 709, 601, 2020 or 240.
    pub matrix: i32,
    pub full_range: bool,
    /// Where the colour samples sit: 0 left, 1 centre, 2 top left.
    pub chroma: i32,
}

/// What runs a network, on one system.
pub trait Backend: Send + Sync + 'static {
    /// A source frame, kept until it was read.
    type Frame: Send + 'static;
    /// A finished picture.
    type Picture: Send + 'static;
    /// A network ready for one size on one engine. Used by the thread that made it, and only there.
    type Net;

    fn engines(&self) -> usize;
    fn load(&self, model: Model, engine: usize, w: usize, h: usize) -> Result<Self::Net, String>;
    /// Runs it once over nothing, as long as a frame would take.
    fn rehearse(&self, net: &mut Self::Net) -> Result<(), String>;
    fn run(&self, net: &mut Self::Net, frame: Self::Frame, look: &Look) -> Result<Self::Picture, String>;
    /// The time an engine's networks are measured with, in milliseconds from any one moment.
    fn clock(&self, _engine: usize) -> f64 {
        static START: OnceLock<Instant> = OnceLock::new();
        START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1e3
    }
}

/// Called when a frame is done, or when the engine's state changed.
pub type Wake = Box<dyn Fn() + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// No frame came yet.
    Idle,
    /// A network is being loaded or timed; the frames pass as they are.
    Preparing,
    Running,
    /// This machine keeps up with none of them.
    Slow,
    /// The picture is not drawn larger than it is: nothing to do.
    Resting,
    /// Not a size to enlarge.
    Size,
    /// Not a picture to enlarge: HDR, or a format other than 4:2:0.
    Format,
    /// Nothing could be loaded.
    Failed,
}

impl State {
    pub fn key(self) -> &'static str {
        match self {
            State::Idle => "idle",
            State::Preparing => "preparing",
            State::Running => "running",
            State::Slow => "slow",
            State::Resting => "resting",
            State::Size => "size",
            State::Format => "format",
            State::Failed => "failed",
        }
    }
}

struct Job<F> {
    id: u64,
    frame: F,
    look: Look,
}

struct Inner<B: Backend> {
    size: Option<(usize, usize)>,
    /// The film's last frame was not one that can be given.
    refused: bool,
    /// How long a frame of the film is on the screen, in milliseconds, at speed 1.
    frame_ms: f64,
    speed: f64,
    /// Whether the picture is drawn large enough for any of this.
    wanted: bool,
    /// Milliseconds a frame takes, by network and engine; infinity where it failed.
    measured: HashMap<(Model, usize), f64>,
    /// What each engine has loaded.
    loaded: Vec<Option<Model>>,
    jobs: VecDeque<Job<B::Frame>>,
    /// Frames an engine is working on.
    busy: Vec<u64>,
    done: HashMap<u64, Result<B::Picture, String>>,
    state: State,
    error: Option<String>,
    closing: bool,
}

impl<B: Backend> Inner<B> {
    fn plan(&self, engines: usize) -> Option<Plan> {
        let (w, h) = self.size.filter(|_| self.wanted)?;
        let models = pack::for_size(w, h);
        Some(pack::plan(models, engines, self.frame_ms / self.speed, |m, e| self.measured.get(&(m, e)).copied()))
    }

    /// Whether every engine the plan names has its network.
    fn ready(&self, plan: Plan) -> bool {
        match plan {
            Plan::Run(m, both) => self.loaded.iter().take(if both { 2 } else { 1 }).all(|&l| l == Some(m)),
            _ => false,
        }
    }

    fn state(&self, engines: usize) -> State {
        match self.plan(engines) {
            _ if self.refused => State::Format,
            None if !self.wanted => State::Resting,
            None => State::Idle,
            _ if self.size.is_some_and(|(w, h)| pack::for_size(w, h).is_empty()) => State::Size,
            Some(Plan::Slow) if self.measured.values().all(|v| v.is_infinite()) => State::Failed,
            Some(Plan::Slow) => State::Slow,
            Some(p) if self.ready(p) => State::Running,
            Some(_) => State::Preparing,
        }
    }
}

struct Shared<B: Backend> {
    backend: Arc<B>,
    inner: Mutex<Inner<B>>,
    changed: Condvar,
    /// A frame is done: the filter's, which takes it back when it closes.
    wake: Mutex<Option<Wake>>,
    /// The state is another one: the player's.
    told: Wake,
}

impl<B: Backend> Shared<B> {
    fn lock(&self) -> MutexGuard<'_, Inner<B>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// After anything that may have changed the plan.
    fn settle(&self, mut inner: MutexGuard<'_, Inner<B>>) {
        let state = inner.state(self.backend.engines());
        let other = state != inner.state;
        inner.state = state;
        drop(inner);
        self.changed.notify_all();
        if other {
            (self.told)();
        }
    }
}

pub struct Engine<B: Backend> {
    shared: Arc<Shared<B>>,
}

/// What the engine says of itself.
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    pub state: State,
    pub model: Option<Model>,
    /// Both engines at work.
    pub both: bool,
    /// Milliseconds a frame takes on the engines in use, taken together.
    pub ms: Option<f64>,
    pub error: Option<String>,
}

impl<B: Backend> Engine<B> {
    pub fn new(backend: Arc<B>, speed: f64, wanted: bool, wake: Wake, told: Wake) -> Self {
        let engines = backend.engines();
        let inner = Inner {
            size: None,
            refused: false,
            frame_ms: 0.0,
            speed: sane_speed(speed),
            wanted,
            measured: HashMap::new(),
            loaded: vec![None; engines],
            jobs: VecDeque::new(),
            busy: Vec::new(),
            done: HashMap::new(),
            state: State::Idle,
            error: None,
            closing: false,
        };
        let shared = Arc::new(Shared { backend, inner: Mutex::new(inner), changed: Condvar::new(), wake: Mutex::new(Some(wake)), told });
        for e in 0..engines {
            let shared = shared.clone();
            std::thread::Builder::new().name(format!("neural-{e}")).spawn(move || work(&shared, e)).expect("a thread");
        }
        Self { shared }
    }

    /// How many frames to keep waiting: one on each engine, one ready for it, one done.
    pub fn depth(&self) -> usize {
        self.shared.backend.engines() + 2
    }

    /// Whether the frame is taken. `keep` is called only when it is.
    pub fn submit(&self, id: u64, look: Look, fps: f64, keep: impl FnOnce() -> Option<B::Frame>) -> bool {
        let engines = self.shared.backend.engines();
        let mut inner = self.shared.lock();
        let frame_ms = if (1.0..=1000.0).contains(&fps) { 1000.0 / fps } else { 1000.0 / 24.0 };
        if inner.refused || inner.size != Some((look.w, look.h)) || (frame_ms - inner.frame_ms).abs() > 0.5 {
            if inner.size != Some((look.w, look.h)) {
                inner.size = Some((look.w, look.h));
                inner.measured.clear();
                inner.loaded.fill(None);
            }
            inner.frame_ms = frame_ms;
            inner.refused = false;
            self.shared.settle(inner);
            inner = self.shared.lock();
        }
        if !inner.plan(engines).is_some_and(|p| inner.ready(p)) {
            return false;
        }
        drop(inner);
        // A copy of a frame in memory takes a moment, and the engines need the lock.
        let Some(frame) = keep() else { return false };
        let mut inner = self.shared.lock();
        // The plan may be another one by now, and the frame would wait for a whole network to load.
        if !inner.plan(engines).is_some_and(|p| inner.ready(p)) {
            return false;
        }
        inner.jobs.push_back(Job { id, frame, look });
        drop(inner);
        self.shared.changed.notify_all();
        true
    }

    /// A frame came that is not one to enlarge, and will not be given.
    pub fn refuse(&self) {
        let mut inner = self.shared.lock();
        if !inner.refused {
            inner.refused = true;
            self.shared.settle(inner);
        }
    }

    /// None while it is being made.
    pub fn poll(&self, id: u64) -> Option<Result<B::Picture, String>> {
        let mut inner = self.shared.lock();
        if let Some(r) = inner.done.remove(&id) {
            return Some(r);
        }
        let known = inner.busy.contains(&id) || inner.jobs.iter().any(|j| j.id == id);
        (!known).then(|| Err("lost".into()))
    }

    /// Forgets every frame, and returns once none is being read.
    pub fn flush(&self) {
        let mut inner = self.shared.lock();
        inner.jobs.clear();
        while !inner.busy.is_empty() {
            inner = self.shared.changed.wait(inner).unwrap_or_else(|e| e.into_inner());
        }
        inner.done.clear();
    }

    pub fn set_speed(&self, speed: f64) {
        let mut inner = self.shared.lock();
        inner.speed = sane_speed(speed);
        self.shared.settle(inner);
    }

    /// Whether to enlarge at all. The networks stay loaded, so turning it back on is at once.
    pub fn set_wanted(&self, wanted: bool) {
        let mut inner = self.shared.lock();
        inner.wanted = wanted;
        self.shared.settle(inner);
    }

    pub fn status(&self) -> Status {
        let inner = self.shared.lock();
        let engines = self.shared.backend.engines();
        let (model, both) = match inner.plan(engines) {
            Some(Plan::Run(m, both)) => (Some(m), both),
            _ => (None, false),
        };
        let one = |e| model.and_then(|m| inner.measured.get(&(m, e))).copied();
        let ms = match (one(0), both.then(|| one(1)).flatten()) {
            (Some(a), Some(b)) => Some(1.0 / (1.0 / a + 1.0 / b)),
            (a, _) => a,
        };
        Status { state: inner.state(engines), model, both, ms, error: inner.error.clone() }
    }
}

fn sane_speed(speed: f64) -> f64 {
    if speed.is_finite() { speed.clamp(0.1, 16.0) } else { 1.0 }
}

impl<B: Backend> Drop for Engine<B> {
    /// Waits for the frames being read, which are the filter's, and for nothing else: this is mpv's own
    /// thread, and a network being loaded can take seconds. The threads end by themselves, with what they
    /// hold, and wake nobody.
    fn drop(&mut self) {
        {
            let mut inner = self.shared.lock();
            inner.closing = true;
            inner.jobs.clear();
        }
        self.shared.changed.notify_all();
        self.flush();
        *self.shared.wake.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// What an engine does next.
enum Next<F> {
    Close,
    Load(Model, usize, usize),
    Frame(Job<F>),
}

fn next<B: Backend>(shared: &Shared<B>, engine: usize) -> Next<B::Frame> {
    let engines = shared.backend.engines();
    let mut inner = shared.lock();
    loop {
        if inner.closing {
            return Next::Close;
        }
        // Frames already taken come before anything else: the filter waits for each in its place. The
        // first engine takes them even with nothing loaded for them, to say that they cannot be made.
        // The second helps only when another is waiting behind the one it would take, so that a first
        // engine which keeps up does all of them, and only with the network the plan has: one left loaded
        // from another plan would put two looks into one film.
        let waiting = inner.jobs.len();
        let helps = matches!(inner.plan(engines), Some(Plan::Run(m, true)) if inner.loaded[engine] == Some(m) && inner.loaded[0] == Some(m));
        if (engine == 0 && waiting > 0) || (waiting > 1 && helps) {
            if let Some(job) = inner.jobs.pop_front() {
                inner.busy.push(job.id);
                return Next::Frame(job);
            }
        }
        let mine = match inner.plan(engines) {
            Some(Plan::Measure(m, e)) if e == engine => Some(m),
            Some(Plan::Run(m, both)) if engine == 0 || both => Some(m),
            _ => None,
        };
        if let (Some(m), Some((w, h))) = (mine, inner.size) {
            if inner.loaded[engine] != Some(m) {
                // Its worker lets go of what it had: a speed put back meanwhile must not find that ready, and
                // take frames that would wait for a load.
                inner.loaded[engine] = None;
                return Next::Load(m, w, h);
            }
        }
        inner = shared.changed.wait(inner).unwrap_or_else(|e| e.into_inner());
    }
}

/// How many times a network is run before its time is believed, the first of them apart: that one also
/// pays for what the system prepares on first use.
const REHEARSALS: usize = 3;

/// So many frames in a row that could not be made are the network's or the machine's fault (a graphics card
/// that was taken away), not a frame's.
const HOPELESS: usize = 8;

fn work<B: Backend>(shared: &Shared<B>, engine: usize) {
    let mut net: Option<(Model, (usize, usize), B::Net)> = None;
    let mut failures = 0;
    loop {
        match next(shared, engine) {
            Next::Close => return,
            Next::Load(model, w, h) => {
                net = None;
                failures = 0;
                let mut time = f64::INFINITY;
                let loaded = shared.backend.load(model, engine, w, h).and_then(|mut n| {
                    shared.backend.rehearse(&mut n)?;
                    for _ in 0..REHEARSALS {
                        if shared.lock().closing {
                            break;
                        }
                        let t = shared.backend.clock(engine);
                        shared.backend.rehearse(&mut n)?;
                        time = time.min(shared.backend.clock(engine) - t);
                    }
                    Ok(n)
                });
                let mut inner = shared.lock();
                if inner.size != Some((w, h)) {
                    continue;
                }
                match loaded {
                    Ok(n) => {
                        net = Some((model, (w, h), n));
                        inner.loaded[engine] = Some(model);
                        inner.measured.entry((model, engine)).or_insert(time);
                    }
                    Err(e) => {
                        inner.loaded[engine] = None;
                        inner.error = Some(format!("{} on {engine}: {e}", model.key()));
                        inner.measured.insert((model, engine), f64::INFINITY);
                    }
                }
                shared.settle(inner);
            }
            Next::Frame(job) => {
                let fits = net.as_mut().filter(|(_, size, _)| *size == (job.look.w, job.look.h));
                let t = shared.backend.clock(engine);
                let (made, model) = match fits {
                    Some((m, _, n)) => (shared.backend.run(n, job.frame, &job.look), Some(*m)),
                    None => (Err("another size".into()), None),
                };
                let ms = shared.backend.clock(engine) - t;
                let mut inner = shared.lock();
                inner.busy.retain(|&id| id != job.id);
                if let (Ok(_), Some(m)) = (&made, model) {
                    // About a second of film: one late frame is not a slow machine.
                    if let Some(v) = inner.measured.get_mut(&(m, engine)).filter(|v| v.is_finite()) {
                        *v += (ms - *v) / 24.0;
                    }
                }
                failures = if made.is_ok() { 0 } else { failures + 1 };
                if let Err(e) = &made {
                    inner.error = Some(e.clone());
                    if let Some(m) = model.filter(|_| failures >= HOPELESS && inner.size == Some((job.look.w, job.look.h))) {
                        inner.measured.insert((m, engine), f64::INFINITY);
                        inner.loaded[engine] = None;
                    }
                }
                inner.done.insert(job.id, made);
                shared.settle(inner);
                if let Some(wake) = &*shared.wake.lock().unwrap_or_else(|e| e.into_inner()) {
                    wake();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    /// Engines that sleep: how long is by network and engine; `None` fails to load. Their
    /// clocks count only what was asked for, so that a busy machine, whose sleeps are longer, decides
    /// nothing.
    struct Fake {
        engines: usize,
        ms: fn(Model, usize) -> Option<u64>,
        runs: [AtomicUsize; 2],
        extra: AtomicUsize,
        clocks: [AtomicUsize; 2],
    }

    impl Fake {
        fn spend(&self, engine: usize, ms: u64) {
            std::thread::sleep(Duration::from_millis(ms));
            self.clocks[engine].fetch_add(ms as usize, Ordering::SeqCst);
        }
    }

    impl Backend for Fake {
        type Frame = u64;
        type Picture = (u64, Model, usize);
        type Net = (Model, usize, u64);
        fn engines(&self) -> usize {
            self.engines
        }
        fn load(&self, m: Model, e: usize, _: usize, _: usize) -> Result<Self::Net, String> {
            (self.ms)(m, e).map(|t| (m, e, t)).ok_or_else(|| "no".into())
        }
        fn rehearse(&self, n: &mut Self::Net) -> Result<(), String> {
            self.spend(n.1, n.2);
            Ok(())
        }
        fn run(&self, n: &mut Self::Net, f: u64, _: &Look) -> Result<Self::Picture, String> {
            self.spend(n.1, n.2 + self.extra.load(Ordering::SeqCst) as u64);
            self.runs[n.1].fetch_add(1, Ordering::SeqCst);
            if f == 13 { Err("unlucky".into()) } else { Ok((f, n.0, n.1)) }
        }
        fn clock(&self, engine: usize) -> f64 {
            self.clocks[engine].load(Ordering::SeqCst) as f64
        }
    }

    fn engine(engines: usize, ms: fn(Model, usize) -> Option<u64>) -> Engine<Fake> {
        let fake = Fake { engines, ms, runs: Default::default(), extra: AtomicUsize::new(0), clocks: Default::default() };
        Engine::new(Arc::new(fake), 1.0, true, Box::new(|| {}), Box::new(|| {}))
    }

    const HD: Look = Look { w: 1920, h: 1080, matrix: 709, full_range: false, chroma: 0 };

    fn until(what: &str, f: impl Fn() -> bool) {
        for _ in 0..10_000 {
            if f() {
                return;
            }
            std::thread::sleep(Duration::from_millis(3));
        }
        panic!("never: {what}");
    }

    fn settled(e: &Engine<Fake>) -> Status {
        until("settled", || {
            e.submit(1, HD, 25.0, || None);
            !matches!(e.status().state, State::Preparing | State::Idle)
        });
        e.status()
    }

    fn wait(e: &Engine<Fake>, id: u64) -> Result<(u64, Model, usize), String> {
        for _ in 0..10_000 {
            if let Some(r) = e.poll(id) {
                return r;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("frame {id} never came");
    }

    #[test]
    fn frames_pass_until_the_network_is_ready() {
        let e = engine(1, |_, _| Some(5));
        assert!(!e.submit(1, HD, 25.0, || panic!("not to be read")));
        let s = settled(&e);
        assert_eq!((s.state, s.model, s.both), (State::Running, Some(Model::Balanced), false));
        assert!(e.submit(2, HD, 25.0, || Some(2)));
        assert_eq!(wait(&e, 2), Ok((2, Model::Balanced, 0)));
    }

    #[test]
    fn a_second_engine_joins_only_where_it_is_needed() {
        // 40 ms a frame: 30 is too much for one, and 15 for two is not.
        let e = engine(2, |m, _| Some(if m == Model::Balanced { 60 } else { 36 }));
        let s = settled(&e);
        assert_eq!((s.state, s.model, s.both), (State::Running, Some(Model::Performance), true));
        // On a busy machine the second may wake too late for the first few.
        let helped = (1..50).any(|round| {
            let ids = round * 10..round * 10 + 3;
            for id in ids.clone() {
                assert!(e.submit(id, HD, 25.0, || Some(id)));
            }
            for id in ids {
                assert_eq!(wait(&e, id).unwrap().0, id);
            }
            e.shared.backend.runs[1].load(Ordering::SeqCst) > 0
        });
        assert!(helped);

        let e = engine(2, |_, _| Some(4));
        assert!(!settled(&e).both);
        for id in 1..6 {
            assert!(e.submit(id, HD, 25.0, || Some(id)));
        }
        for id in 1..6 {
            wait(&e, id).unwrap();
        }
        assert_eq!(e.shared.backend.runs[1].load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_machine_that_slows_down_is_given_a_lighter_network_and_then_none() {
        let e = engine(1, |m, _| Some(if m == Model::Balanced { 15 } else { 3 }));
        assert_eq!(settled(&e).model, Some(Model::Balanced));
        e.shared.backend.extra.store(20, Ordering::SeqCst);
        let mut id = 100;
        let mut feed = |want: &dyn Fn(&Status) -> bool| {
            for _ in 0..10_000 {
                id += 1;
                if e.submit(id, HD, 25.0, || Some(id)) {
                    wait(&e, id).unwrap();
                } else {
                    std::thread::sleep(Duration::from_millis(2));
                }
                if want(&e.status()) {
                    return;
                }
            }
            panic!("{:?}", e.status());
        };
        feed(&|s| s.model == Some(Model::Performance) && s.state == State::Running);
        e.shared.backend.extra.store(60, Ordering::SeqCst);
        feed(&|s| s.state == State::Slow);
        assert!(!e.submit(9999, HD, 25.0, || Some(1)));
    }

    #[test]
    fn a_faster_speed_asks_for_more_and_a_slower_one_gives_it_back() {
        let e = engine(1, |m, _| Some(if m == Model::Balanced { 20 } else { 12 }));
        assert_eq!(settled(&e).model, Some(Model::Balanced));
        e.set_speed(2.0);
        until("lighter", || e.status().model == Some(Model::Performance) && e.status().state == State::Running);
        e.set_speed(8.0);
        assert_eq!(e.status().state, State::Slow);
        e.set_speed(1.0);
        until("back", || e.status().model == Some(Model::Balanced) && e.status().state == State::Running);
    }

    #[test]
    fn a_speed_put_back_while_another_network_loads_takes_no_frames() {
        let e = engine(1, |m, _| Some(if m == Model::Balanced { 20 } else { 12 }));
        assert_eq!(settled(&e).model, Some(Model::Balanced));
        e.set_speed(2.0);
        until("the other one's load", || e.shared.lock().loaded[0] != Some(Model::Balanced));
        e.set_speed(1.0);
        assert_eq!(e.status().state, State::Preparing);
        assert!(!e.submit(60, HD, 25.0, || Some(60)));
        until("back", || e.status().model == Some(Model::Balanced) && e.status().state == State::Running);
    }

    #[test]
    fn a_small_picture_rests_and_a_large_one_goes_on_at_once() {
        let e = engine(1, |_, _| Some(3));
        settled(&e);
        e.set_wanted(false);
        assert_eq!(e.status().state, State::Resting);
        assert!(!e.submit(50, HD, 25.0, || None));
        e.set_wanted(true);
        assert_eq!(e.status().state, State::Running);
        assert!(e.submit(51, HD, 25.0, || Some(51)));
        wait(&e, 51).unwrap();
    }

    #[test]
    fn a_failure_is_the_frames_own_and_a_network_that_does_not_load_is_passed_over() {
        let e = engine(1, |m, _| (m != Model::Balanced).then_some(2));
        assert_eq!(settled(&e).model, Some(Model::Performance));
        assert!(e.submit(5, HD, 25.0, || Some(13)));
        assert_eq!(wait(&e, 5), Err("unlucky".into()));
        assert_eq!(settled(&engine(2, |_, _| None)).state, State::Failed);
    }

    #[test]
    fn a_network_that_fails_frame_after_frame_is_given_up() {
        let e = engine(1, |_, _| Some(1));
        assert_eq!(settled(&e).model, Some(Model::Balanced));
        for want in [Some(Model::Performance), None] {
            for _ in 0..HOPELESS {
                until("taken", || e.submit(5, HD, 25.0, || Some(13)));
                assert!(wait(&e, 5).is_err());
            }
            assert_eq!(settled(&e).model, want);
        }
        let s = e.status();
        assert_eq!((s.state, s.error.as_deref()), (State::Failed, Some("unlucky")));
    }

    #[test]
    fn a_second_engine_with_the_network_of_another_plan_does_not_help() {
        // Performance needs both at this rate; at a fifth of it Balanced runs on the first alone.
        let e = engine(2, |m, _| Some(if m == Model::Balanced { 100 } else { 50 }));
        assert_eq!(settled(&e).model, Some(Model::Performance));
        e.set_speed(0.2);
        until("balanced", || e.status().model == Some(Model::Balanced) && e.status().state == State::Running);
        assert!(!e.status().both);
        let before = e.shared.backend.runs[1].load(Ordering::SeqCst);
        for id in 1..5 {
            assert!(e.submit(id, HD, 25.0, || Some(id)));
        }
        for id in 1..5 {
            let _ = wait(&e, id);
        }
        assert_eq!(e.shared.backend.runs[1].load(Ordering::SeqCst), before);
    }

    #[test]
    fn closing_does_not_wait_for_a_network_that_loads() {
        let e = engine(1, |_, _| Some(2000));
        assert!(!e.submit(1, HD, 25.0, || None));
        until("loading", || e.status().state == State::Preparing);
        std::thread::sleep(Duration::from_millis(50));
        let (backend, t) = (Arc::downgrade(&e.shared.backend), Instant::now());
        drop(e);
        assert!(t.elapsed() < Duration::from_millis(1000));
        // The thread lets go of the backend when it is through.
        until("the thread's end", || backend.strong_count() == 0);
    }

    #[test]
    fn a_flush_leaves_nothing_behind() {
        let e = engine(1, |_, _| Some(8));
        settled(&e);
        for id in 1..5 {
            assert!(e.submit(id, HD, 25.0, || Some(id)));
        }
        e.flush();
        let inner = e.shared.lock();
        assert!(inner.jobs.is_empty() && inner.busy.is_empty() && inner.done.is_empty());
        drop(inner);
        assert!(e.poll(2).is_some_and(|r| r.is_err()));
    }

    #[test]
    fn another_size_starts_again() {
        let e = engine(1, |_, _| Some(3));
        settled(&e);
        let small = Look { w: 640, h: 480, ..HD };
        assert!(!e.submit(7, small, 25.0, || None));
        until("sd", || e.status().model == Some(Model::Sd) && e.status().state == State::Running);
        assert!(!e.submit(8, Look { w: 3840, h: 2160, ..HD }, 25.0, || None));
        assert_eq!(e.status().state, State::Size);
    }

    #[test]
    fn a_format_it_cannot_take_is_said_until_one_it_can() {
        let e = engine(1, |_, _| Some(3));
        e.refuse();
        assert_eq!(e.status().state, State::Format);
        settled(&e);
        assert_eq!(e.status().state, State::Running);
        e.refuse();
        assert_eq!(e.status().state, State::Format);
        assert!(e.submit(9, HD, 25.0, || Some(9)));
        assert_eq!(e.status().state, State::Running);
    }

    #[test]
    fn a_frame_of_the_size_before_is_still_answered() {
        let e = engine(1, |_, _| Some(20));
        settled(&e);
        for id in 1..4 {
            assert!(e.submit(id, HD, 25.0, || Some(id)));
        }
        assert!(!e.submit(4, Look { w: 3840, h: 2160, ..HD }, 25.0, || None));
        for id in 1..4 {
            let _ = wait(&e, id);
        }
    }
}
