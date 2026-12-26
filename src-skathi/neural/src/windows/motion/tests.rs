use super::*;
use crate::motion::engine::Verdict;
use crate::windows::tests::turn;
use crate::windows::{support, Support};

const LOOK: Look = Look { w: 1920, h: 1080, matrix: 709, full_range: false, chroma: 0 };
/// By how much the second picture lies to the right of the first, and below it.
const SHIFT: (f64, f64) = (24.0, -9.0);

fn direct() -> Option<Arc<Direct>> {
    if support() != Support::Whole {
        eprintln!("no card with DirectML: skipped");
        return None;
    }
    let d = unsafe { Direct::open(std::ptr::null_mut()) }.unwrap();
    // A virtual machine's display is Microsoft's own adapter: it computes on the processor, where these networks
    // take longer than a card is waited for, and it has no decoder.
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    let card = unsafe { d.device.cast::<IDXGIDevice>().unwrap().GetAdapter().unwrap().GetDesc().unwrap() };
    eprintln!("adapter {:#06x}: {}", card.VendorId, String::from_utf16_lossy(&card.Description).trim_end_matches('\0'));
    if card.VendorId == 0x1414 {
        eprintln!("no graphics card of its own: skipped");
        return None;
    }
    Some(d)
}

/// Something with edges in every direction and no place like another, as light from 0 to 1.
fn drawn(x: f64, y: f64, kind: f64) -> f64 {
    let wave = |a: f64, b: f64, c: f64| (x * a + y * b + c * kind).sin();
    let v = wave(0.013, 0.021, 1.0) + wave(0.047, -0.031, 2.0) + wave(-0.083, 0.071, 3.0) + 0.6 * wave(0.19, 0.13, 5.0) + 0.6 * wave(0.11, -0.23, 7.0);
    0.5 + 0.45 * (v * 1.5).tanh()
}

/// The codes of a picture, in planes of 10 bits.
fn planes(look: &Look, by: (f64, f64), kind: f64) -> [Vec<u16>; 3] {
    let (cw, ch) = (look.w.div_ceil(2), look.h.div_ceil(2));
    let plane = |w: usize, h: usize, k: f64, from: f64, range: f64| (0..w * h).map(|i| (from + range * drawn((i % w) as f64 * k - by.0, (i / w) as f64 * k - by.1, kind)).round() as u16).collect();
    [plane(look.w, look.h, 1.0, 64.0, 876.0), plane(cw, ch, 2.0, 400.0, 200.0), plane(cw, ch, 2.0, 600.0, -200.0)]
}

fn kept(d: &Direct, look: &Look, planes: &[Vec<u16>; 3], ten: bool) -> Frame {
    let bytes = planes.each_ref().map(|p| p.iter().flat_map(|&v| if ten { v.to_le_bytes().to_vec() } else { vec![(v >> 2) as u8] }).collect::<Vec<u8>>());
    // SAFETY: a struct of numbers and pointers.
    let mut s: Source = unsafe { std::mem::zeroed() };
    let each = if ten { 2 } else { 1 };
    s.format = if ten { 2 } else { 0 };
    s.planes = bytes.each_ref().map(|b| b.as_ptr());
    s.stride = [look.w, look.w.div_ceil(2), look.w.div_ceil(2)].map(|n| (n * each) as i64);
    (s.w, s.h) = (look.w as c_int, look.h as c_int);
    unsafe { d.keep(&s) }.unwrap()
}

fn middle(mut v: Vec<f32>) -> f64 {
    v.sort_by(f32::total_cmp);
    f64::from(v[v.len() / 2])
}

/// How far a picture is from one in codes, at the root of the mean square, away from the edges.
fn away(got: &[u16], want: &[Vec<u16>; 3], look: &Look) -> f64 {
    let inside: Vec<f64> = (0..look.w * look.h)
        .filter(|i| (64..look.w - 64).contains(&(i % look.w)) && (64..look.h - 64).contains(&(i / look.w)))
        .map(|i| f64::from(got[i]) - f64::from(want[0][i]))
        .collect();
    (inside.iter().map(|v| v * v).sum::<f64>() / inside.len() as f64).sqrt()
}

#[test]
fn a_known_shift_is_found_and_the_frames_between_lie_on_its_way() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let mut net = d.load(1280, 736).unwrap();
    let (first, second) = (planes(&LOOK, (0.0, 0.0), 0.0), planes(&LOOK, SHIFT, 0.0));
    for ten in [false, true] {
        let (a, b) = (kept(&d, &LOOK, &first, ten), kept(&d, &LOOK, &second, ten));
        // Held until used: a texture that comes back from the pool is another frame's.
        assert_ne!(a.0.theirs.as_raw(), b.0.theirs.as_raw());
        assert!(away(&a.read(LOOK.w, LOOK.h).unwrap(), &first, &LOOK) < if ten { 0.01 } else { 2.5 });
        let (p, q) = (d.see(&mut net, &a, &LOOK, 1280, 720).unwrap(), d.see(&mut net, &b, &LOOK, 1280, 720).unwrap());
        let (moved, v) = d.motion(&mut net, &p, &q).unwrap();
        assert_eq!(v.verdict(), Verdict::Moves);
        let m = d.read(&net, &moved, 1280, 720);
        let plane = |n: usize| middle(m[n * 1280 * 720..][..1280 * 720].to_vec()) * 1.5;
        for (n, want) in [-SHIFT.0 / 2.0, -SHIFT.1 / 2.0, SHIFT.0 / 2.0, SHIFT.1 / 2.0].into_iter().enumerate() {
            assert!((plane(n) - want).abs() < 0.5, "plane {n}: {} and not {want}", plane(n));
        }
        for t in [0.2, 0.5, 0.8] {
            let made = d.draw(&mut net, &a, &b, &moved, &LOOK, t).unwrap();
            let off = away(&made.read(LOOK.w, LOOK.h).unwrap(), &planes(&LOOK, (SHIFT.0 * t, SHIFT.1 * t), 0.0), &LOOK);
            let mixed = away(&made.read(LOOK.w, LOOK.h).unwrap(), &first, &LOOK);
            eprintln!("ten {ten}, {t}: {off:.1} codes away, {mixed:.1} from the first");
            assert!(off < 12.0, "{t}: {off} codes away");
        }
        assert_eq!(d.motion(&mut net, &p, &p).unwrap().1.verdict(), Verdict::Held);
        // Not any kind: these are smooth waves, and some the network bends until even their edges meet, as it does with no
        // two shots of a film that were measured.
        let c = kept(&d, &LOOK, &planes(&LOOK, (0.0, 0.0), 2.0), ten);
        let r = d.see(&mut net, &c, &LOOK, 1280, 720).unwrap();
        assert_eq!(d.motion(&mut net, &p, &r).unwrap().1.verdict(), Verdict::Apart);
    }
}

#[test]
fn an_odd_picture_goes_through_and_outlives_everything() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let look = Look { w: 641, h: 359, chroma: 1, ..LOOK };
    let s = crate::motion::plan::small(look.w, look.h, 0).unwrap();
    let mut net = d.load(s.w, s.h).unwrap();
    let frame = kept(&d, &look, &planes(&look, (0.0, 0.0), 0.0), true);
    assert_eq!((frame.0.w, frame.0.h), (642, 360));
    let seen = d.see(&mut net, &frame, &look, s.vw, s.vh).unwrap();
    let (moved, _) = d.motion(&mut net, &seen, &seen).unwrap();
    let made = d.draw(&mut net, &frame, &frame, &moved, &look, 0.5).unwrap();
    // Nothing moved: the same picture, its last column too.
    let (was, is) = (frame.read(642, 360).unwrap(), made.read(642, 360).unwrap());
    assert!((0..look.h).all(|y| was[y * 642 + 640].abs_diff(is[y * 642 + 640]) < 24));
    let out = d.give(made);
    let pool = Arc::downgrade(&d.pool);
    drop((frame, seen, moved, net, d));
    assert_eq!(pool.strong_count(), 1);
    unsafe { (out.free)(out.opaque) };
    assert_eq!(pool.strong_count(), 0);
}

/// What this process holds of the card's memory.
fn held(d: &Direct) -> u64 {
    use windows::Win32::Graphics::Dxgi::*;
    unsafe {
        d.context.Flush();
        let adapter: IDXGIAdapter3 = d.device.cast::<IDXGIDevice>().unwrap().GetAdapter().unwrap().cast().unwrap();
        let mut i = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
        adapter.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut i).unwrap();
        i.CurrentUsage
    }
}

#[test]
fn a_filter_that_comes_and_goes_leaves_nothing_on_the_card() {
    use crate::motion::engine::{Engine, Next, Shown, State};
    let _turn = turn();
    let Some(first) = direct() else { return };
    let film: Vec<_> = (0..4).map(|n| planes(&LOOK, (f64::from(n) * 9.0, 0.0), 0.0)).collect();
    let shown = Shown { speed: 1.0, hz: 120.0, saving: false, crowded: false, still: false };
    let mut after = Vec::new();
    for _ in 0..8 {
        let d = unsafe { Direct::open(first.device.as_raw()) }.unwrap();
        let engine = Engine::new(d.clone(), shown, Box::new(|| {}), Box::new(|| {}));
        // From a decoder's surface and into mpv's own texture, as the player does it.
        let texture = |bind: u32, slices: u32| unsafe {
            let t = D3D11_TEXTURE2D_DESC { Width: 1920, Height: 1088, MipLevels: 1, ArraySize: slices, Format: DXGI_FORMAT_NV12, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: bind, CPUAccessFlags: 0, MiscFlags: 0 };
            let mut out = None;
            first.device.CreateTexture2D(&t, None, Some(&mut out)).unwrap();
            out.unwrap()
        };
        let (decoder, theirs) = (texture(D3D11_BIND_DECODER.0 as u32, 4), texture(D3D11_BIND_SHADER_RESOURCE.0 as u32, 1));
        for (n, p) in film.iter().enumerate() {
            let k = kept(&d, &LOOK, p, false);
            unsafe { d.context.CopySubresourceRegion(&decoder, n as u32, 0, 0, 0, &k.0.theirs, 0, None) };
        }
        let frame = |n: usize| {
            // SAFETY: a struct of numbers and pointers.
            let mut s: Source = unsafe { std::mem::zeroed() };
            (s.kind, s.format, s.handle, s.index, s.w, s.h) = (2, 1, decoder.as_raw(), (n % film.len()) as i64, 1920, 1080);
            unsafe { d.keep(&s) }.unwrap()
        };
        let since = std::time::Instant::now();
        while engine.status().state != State::Running {
            let s = engine.status();
            assert!(!matches!(s.state, State::Slow | State::Failed) && since.elapsed().as_secs() < 60, "{s:?}");
            engine.submit(0, LOOK, 24.0, 0.0, || Some(frame(0)));
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        // What mpv still shows when the filter is taken out, in the middle of the film.
        let mut given = Vec::new();
        for id in 1..=8 {
            assert!(engine.submit(id, LOOK, 24.0, 1.0 / 24.0, || Some(frame(id as usize))));
            if id > 2 {
                loop {
                    match engine.next(id - 2) {
                        Next::Wait => std::thread::sleep(std::time::Duration::from_millis(1)),
                        Next::Over => break,
                        Next::One(o) => {
                            unsafe { d.context.CopySubresourceRegion(&theirs, 0, 0, 0, 0, &o.frame.0.theirs, 0, None) };
                            given.push(d.give(o.frame));
                        }
                    }
                }
            }
            for g in given.drain(..given.len().saturating_sub(3)) {
                unsafe { (g.free)(g.opaque) };
            }
        }
        drop((engine, d));
        for g in given {
            unsafe { (g.free)(g.opaque) };
        }
        std::thread::sleep(std::time::Duration::from_millis(400));
        after.push(held(&first) as f64 / f64::from(1 << 20));
    }
    eprintln!("MiB after each: {after:.1?}");
    assert!(after[7] < after[2] + 4.0, "{after:?}");
}
