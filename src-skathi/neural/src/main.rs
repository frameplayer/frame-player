//! `neural-lab`: the networks without the player.
//!
//! `neural-lab MODELS_DIR WxH [FRAMES] [FPS]` says which network this machine is given for that size and what a frame
//! costs. `neural-lab MODELS_DIR WxH --yuv IN OUT` puts frames of yuv420p through it and writes yuv420p10le of
//! twice the size, for comparing with a reference.

#[cfg(any(target_os = "macos", windows))]
fn main() {
    use frameplayer_neural::engine::{Engine, Look, State};
    use frameplayer_neural::filter::{Config, Source, Surfaces, System};
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    let a: Vec<String> = std::env::args().collect();
    let Some((w, h)) = a.get(2).and_then(|s| s.split_once('x')).and_then(|(w, h)| Some((w.parse::<usize>().ok()?, h.parse::<usize>().ok()?))) else {
        eprintln!("neural-lab MODELS_DIR WxH [FRAMES] [FPS] | --yuv IN OUT");
        std::process::exit(2);
    };
    let config = Config { models: a[1].clone().into(), cache: std::env::temp_dir().join("neural-lab") };
    // SAFETY: no device, so the backend takes one of its own.
    let backend = unsafe { System::open(&config, std::ptr::null_mut()) }.expect("an engine");
    let engine = Engine::new(backend.clone(), 1.0, true, Box::new(|| {}), Box::new(|| {}));
    let yuv = a.get(3).is_some_and(|s| s == "--yuv");
    let fps = if yuv { 1.0 } else { a.get(4).and_then(|s| s.parse().ok()).unwrap_or(24000.0 / 1001.0) };
    let mut bytes = vec![128u8; w * h + 2 * w.div_ceil(2) * h.div_ceil(2)];
    let look = Look { w, h, matrix: 709, full_range: false, chroma: 0 };
    let source = |b: &[u8]| {
        let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
        // SAFETY: a struct of numbers and pointers; the field `refused` is zero.
        let mut s: Source = unsafe { std::mem::zeroed() };
        let y = b.as_ptr();
        s.planes = unsafe { [y, y.add(w * h), y.add(w * h + cw * ch)] };
        s.stride = [w as i64, cw as i64, cw as i64];
        (s.w, s.h, s.matrix) = (w as i32, h as i32, 709);
        s
    };
    let t = Instant::now();
    while matches!(engine.status().state, State::Idle | State::Preparing) {
        engine.submit(0, look, fps, || None);
        std::thread::sleep(Duration::from_millis(5));
    }
    println!("{:?} after {:.2} s", engine.status(), t.elapsed().as_secs_f64());
    if engine.status().state != State::Running {
        std::process::exit(1);
    }
    let take = |id: u64| loop {
        if let Some(r) = engine.poll(id) {
            return r.expect("a picture");
        }
        std::thread::sleep(Duration::from_micros(300));
    };
    if yuv {
        let (mut from, mut to) = (std::fs::File::open(&a[4]).expect("IN"), std::fs::File::create(&a[5]).expect("OUT"));
        let mut id = 1;
        while from.read_exact(&mut bytes).is_ok() {
            assert!(engine.submit(id, look, fps, || unsafe { backend.keep(&source(&bytes)) }));
            to.write_all(&take(id).0.yuv420p10(w * 2, h * 2)).expect("written");
            id += 1;
        }
        println!("{} frames", id - 1);
        return;
    }
    let frames: u64 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(120);
    let (t, depth) = (Instant::now(), engine.depth() as u64);
    for id in 1..=frames {
        assert!(engine.submit(id, look, fps, || unsafe { backend.keep(&source(&bytes)) }), "{:?}", engine.status());
        if id > depth {
            take(id - depth);
        }
    }
    for id in frames.saturating_sub(depth) + 1..=frames {
        take(id);
    }
    println!("{:.2} ms a frame over {frames}: {:?}", t.elapsed().as_secs_f64() * 1e3 / frames as f64, engine.status());
}

#[cfg(not(any(target_os = "macos", windows)))]
fn main() {}
