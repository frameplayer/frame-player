//! `motion-lab`: frames between a film's own, without the player.
//!
//! `motion-lab WxH IN FPS HZ OUT` takes yuv420p frames and writes every frame a display of HZ is given, in yuv420p10le,
//! an own one repeated where nothing is drawn; where the engine draws nothing at all (the film has enough, the card is
//! too slow) it says so and stops. `motion-lab WxH IN --motion OUT` writes the motion and the mask halfway
//! between the first two, five planes of floats of the small copy, for a comparison with the network's own code.
//! `motion-lab WxH IN --judge OUT` writes what the motion says of every two neighbours, a line a pair.

#[cfg(any(target_os = "macos", windows))]
fn main() {
    use frameplayer_neural::engine::Look;
    use frameplayer_neural::filter::Source;
    use frameplayer_neural::motion::engine::{Engine, Mover, Next, Out, Said, Shown, State};
    use frameplayer_neural::motion::filter::{Surfaces, System};
    use frameplayer_neural::motion::plan;
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    let a: Vec<String> = std::env::args().collect();
    let size = a.get(1).and_then(|s| s.split_once('x')).and_then(|(w, h)| Some((w.parse::<usize>().ok()?, h.parse::<usize>().ok()?)))
        .filter(|(w, h)| *w > 0 && *h > 0 && w % 2 == 0 && h % 2 == 0);
    let (Some((w, h)), true) = (size, a.len() >= 5) else {
        eprintln!("motion-lab WxH IN FPS HZ OUT | WxH IN --motion OUT | WxH IN --judge OUT (an even WxH)");
        std::process::exit(2);
    };
    let look = Look { w, h, matrix: 709, full_range: false, chroma: 0 };
    // SAFETY: with no device of a player's.
    let mover = unsafe { System::open(std::ptr::null_mut()) }.expect("a graphics card");
    let theirs = mover.clone();
    let mut from = std::fs::File::open(&a[2]).expect("IN");
    let mut read = || {
        let mut b = vec![0u8; w * h * 3 / 2];
        match from.read_exact(&mut b) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return None,
            r => r.expect("IN"),
        }
        // SAFETY: a struct of numbers and pointers; the field `refused` is zero.
        let mut s: Source = unsafe { std::mem::zeroed() };
        s.planes = unsafe { [b.as_ptr(), b.as_ptr().add(w * h), b.as_ptr().add(w * h * 5 / 4)] };
        s.stride = [w as i64, w as i64 / 2, w as i64 / 2];
        (s.w, s.h) = (w as i32, h as i32);
        Some(unsafe { theirs.keep(&s) }.expect("memory for a frame"))
    };
    if a[3] == "--motion" {
        let s = plan::small(w, h, 0).expect("a size");
        let mut net = mover.load(s.w, s.h).expect("a network");
        let frames = [read().expect("a frame"), read().expect("a second")];
        let seen = frames.map(|f| mover.see(&mut net, &f, &look, s.vw, s.vh).expect("seen"));
        let mut times = Vec::new();
        for _ in 0..60 {
            let t = Instant::now();
            mover.motion(&mut net, &seen[0], &seen[1]).expect("motion");
            times.push(t.elapsed().as_secs_f64() * 1e3);
        }
        times.sort_by(f64::total_cmp);
        let (m, v) = mover.motion(&mut net, &seen[0], &seen[1]).expect("motion");
        println!("{:?}, {:.1} ms at the median, {:.1} at best", v.verdict(), times[30], times[0]);
        let bytes: Vec<u8> = mover.read(&net, &m, s.vw, s.vh).iter().flat_map(|f| f.to_le_bytes()).collect();
        std::fs::write(&a[4], bytes).expect("written");
        return;
    }
    if a[3] == "--judge" {
        let s = plan::small(w, h, 0).expect("a size");
        let mut net = mover.load(s.w, s.h).expect("a network");
        let mut out = std::io::BufWriter::new(std::fs::File::create(&a[4]).expect("OUT"));
        writeln!(out, "pair verdict moved apart light moving still").expect("written");
        let (mut last, mut n) = (None, 0);
        while let Some(f) = read() {
            let seen = mover.see(&mut net, &f, &look, s.vw, s.vh).expect("seen");
            if let Some(before) = &last {
                let (_, v) = mover.motion(&mut net, before, &seen).expect("motion");
                let (light, apart) = v.shares();
                let moved = f64::from(v.moved) / f64::from(v.blocks.max(1));
                writeln!(out, "{n} {:?} {moved:.4} {apart:.4} {light:.4} {:.4} {:.4}", v.verdict(), Said::agree(&v.moving).unwrap_or(f64::NAN), Said::agree(&v.still).unwrap_or(f64::NAN)).expect("written");
                n += 1;
            }
            last = Some(seen);
        }
        out.flush().expect("written");
        return;
    }
    let (fps, hz): (f64, f64) = (a[3].parse().expect("FPS"), a[4].parse().expect("HZ"));
    let mut to = a.get(5).map(|p| std::fs::File::create(p).expect("OUT"));
    let engine = Engine::new(mover, Shown { speed: 1.0, hz, saving: false, crowded: false, still: false }, Box::new(|| {}), Box::new(|| {}));
    let Some(mut frame) = read() else { return };
    let t = Instant::now();
    while matches!(engine.status().state, State::Idle | State::Preparing) {
        engine.submit(0, look, fps, 0.0, || Some(frame.clone()));
        std::thread::sleep(Duration::from_millis(5));
    }
    println!("{:?} after {:.2} s", engine.status(), t.elapsed().as_secs_f64());
    if engine.status().state != State::Running {
        std::process::exit(1);
    }
    // The display's frames, an own one standing until the next.
    let (mut shown, mut current, t) = (0u64, None::<std::sync::Arc<_>>, Instant::now());
    let mut film = 0u64;
    let mut take = |id: u64, film: u64| loop {
        match engine.next(id) {
            Next::Wait => std::thread::sleep(Duration::from_micros(300)),
            Next::Over => return,
            Next::One(Out { at, frame: f, .. }) => {
                let when = ((film as f64 + at) * hz / fps).round() as u64;
                if let Some(to) = &mut to {
                    while shown < when {
                        let c = current.as_ref().unwrap_or(&f);
                        to.write_all(&c.yuv420p10(w, h)).expect("written");
                        shown += 1;
                    }
                    current = Some(f);
                }
            }
        }
    };
    let mut id = 1;
    loop {
        assert!(engine.submit(id, look, fps, 1.0 / fps, || Some(frame.clone())), "{:?}", engine.status());
        if id > 2 {
            take(id - 2, film);
            film += 1;
        }
        let Some(f) = read() else { break };
        frame = f;
        id += 1;
    }
    engine.finish();
    for i in id.saturating_sub(1).max(1)..=id {
        take(i, film);
        film += 1;
    }
    // The last stands until the film is over.
    if let (Some(to), Some(c)) = (&mut to, &current) {
        for _ in shown..(film as f64 * hz / fps).round() as u64 {
            to.write_all(&c.yuv420p10(w, h)).expect("written");
        }
    }
    println!("{:.2} ms a frame over {id}: {:?}", t.elapsed().as_secs_f64() * 1e3 / id as f64, engine.status());
}

#[cfg(not(any(target_os = "macos", windows)))]
fn main() {}
