//! scrub-lab: the engine measured on files, with no window. `scrub-lab FILE…`
//!
//! For each file: places jumped to, and a playhead dragged from 20 to 60 % of the film. What counts is what a screen would
//! have shown: a clock of 120 Hz takes whatever picture is there at its tick.

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("the engine is macOS's only so far");
}

#[cfg(target_os = "macos")]
fn main() {
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use frameplayer_scrub::{Engine, News};

    const TICK: Duration = Duration::from_nanos(8_333_333);

    #[derive(Default)]
    struct Screen {
        at: Option<f64>,
        since: Option<Instant>,
        there: Option<Instant>,
        lost: bool,
    }

    fn usage() -> (f64, f64) {
        // SAFETY: plain reads into zeroed structures of the right kind.
        unsafe {
            let mut r: libc::rusage = std::mem::zeroed();
            libc::getrusage(libc::RUSAGE_SELF, &raw mut r);
            let s = |t: libc::timeval| t.tv_sec as f64 + f64::from(t.tv_usec) / 1e6;
            let mut i: libc::rusage_info_v2 = std::mem::zeroed();
            libc::proc_pid_rusage(libc::getpid(), libc::RUSAGE_INFO_V2, (&raw mut i).cast());
            (s(r.ru_utime) + s(r.ru_stime), i.ri_phys_footprint as f64 / 1048576.0)
        }
    }
    fn middle(v: &mut [f64]) -> f64 {
        v.sort_by(f64::total_cmp);
        v.get(v.len() / 2).copied().unwrap_or(f64::NAN)
    }

    // With `--places` each place jumped to is printed with the picture it ended on, to be held against
    // another program's list of the file's pictures.
    let places = std::env::args().any(|a| a == "--places");
    for path in std::env::args().skip(1).filter(|a| a != "--places") {
        let name = path.rsplit('/').next().unwrap_or(&path);
        let screen: Arc<Mutex<Screen>> = Arc::default();
        let mine = screen.clone();
        let opened = Instant::now();
        let Some(engine) = Engine::open(&path, None, move |news| {
            let mut s = mine.lock().unwrap();
            match news {
                News::Picture(p) => {
                    s.at = Some(p.at);
                    s.since.get_or_insert_with(Instant::now);
                }
                News::There => s.there = Some(Instant::now()),
                News::Lost => s.lost = true,
            }
        }) else {
            println!("{name}: not taken");
            continue;
        };
        println!("{name}: opened in {:.0} ms, {:.0} s", opened.elapsed().as_secs_f64() * 1e3, engine.duration);

        let (mut first, mut exact, mut lost) = (vec![], vec![], 0);
        for i in 0..12 {
            *screen.lock().unwrap() = Screen::default();
            let from = Instant::now();
            let place = engine.duration * (0.05 + 0.9 * f64::from(i * 7 % 12) / 12.0) + 0.37;
            engine.go(place);
            while from.elapsed() < Duration::from_secs(2) && screen.lock().unwrap().there.is_none() && !screen.lock().unwrap().lost {
                std::thread::sleep(Duration::from_micros(300));
            }
            let s = screen.lock().unwrap();
            let ms = |at: Instant| (at - from).as_secs_f64() * 1e3;
            first.extend(s.since.map(ms));
            match s.there {
                Some(at) => exact.push(ms(at)),
                None => lost += 1,
            }
            if places {
                println!("  place {place:.4} picture {:.4}", s.at.unwrap_or(f64::NAN));
            }
            drop(s);
            engine.end();
            std::thread::sleep(Duration::from_millis(150));
        }
        let most = exact.iter().copied().fold(0.0, f64::max);
        println!("  jump: a picture after {:.0} ms, the exact one after {:.0} (at most {most:.0}), lost {lost}", middle(&mut first), middle(&mut exact));

        for (seconds, back) in [(1.5, false), (3.0, false), (3.0, true)] {
            *screen.lock().unwrap() = Screen::default();
            let (cpu, _) = usage();
            let from = Instant::now();
            let (mut pictures, mut last, mut changed, mut freeze, mut off) = (0, f64::NAN, from, Duration::ZERO, vec![]);
            let mut tick = 0;
            while from.elapsed().as_secs_f64() < seconds {
                let k = from.elapsed().as_secs_f64() / seconds;
                let place = engine.duration * (0.2 + 0.4 * if back { 1.0 - k } else { k });
                screen.lock().unwrap().there = None;
                engine.go(place);
                tick += 1;
                std::thread::sleep((from + TICK * tick).saturating_duration_since(Instant::now()));
                if let Some(at) = screen.lock().unwrap().at {
                    if at != last {
                        pictures += 1;
                        last = at;
                        freeze = freeze.max(changed.elapsed());
                        changed = Instant::now();
                    }
                    off.push((at - place).abs());
                }
            }
            freeze = freeze.max(changed.elapsed());
            let released = Instant::now();
            let landed = loop {
                if screen.lock().unwrap().there.is_some() {
                    break format!("{:.0} ms", released.elapsed().as_secs_f64() * 1e3);
                }
                if released.elapsed() > Duration::from_secs(2) {
                    break "never".into();
                }
                std::thread::sleep(Duration::from_micros(300));
            };
            let (cpu2, mb) = usage();
            println!(
                "  drag {}{seconds} s: {:.0} pictures/s, longest freeze {:.0} ms, off by {:.2} s in the middle, exact {landed} after the release, {:.0} % of a core, {mb:.0} MB",
                if back { "back " } else { "" },
                f64::from(pictures) / seconds,
                freeze.as_secs_f64() * 1e3,
                middle(&mut off),
                (cpu2 - cpu) / seconds * 100.0,
            );
            engine.end();
            std::thread::sleep(Duration::from_millis(300));
        }
        std::thread::sleep(Duration::from_millis(1800));
        println!("  at rest: {:.0} MB", usage().1);
    }
}
