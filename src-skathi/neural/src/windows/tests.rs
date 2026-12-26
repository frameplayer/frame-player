use super::*;
use crate::onnx::{Blob, Op};

/// Held by a test for as long as it has anything of the card's: bound first, so let go of last. Windows' own renderer in
/// software, which is all a build machine has, falls over in its shader compiler (`d3d10warp.dll`) when several threads
/// give it work, and it still compiles at a dispatch: a lock round the making of things is not enough. A real card is
/// given the tests side by side.
pub(super) fn turn() -> Option<MutexGuard<'static, ()>> {
    static TURN: Mutex<()> = Mutex::new(());
    let microsofts = card().and_then(|c| unsafe { c.GetDesc1() }).is_ok_and(|d| d.VendorId == 0x1414);
    microsofts.then(|| TURN.lock().unwrap_or_else(|e| e.into_inner()))
}

/// The backend on this machine's card, or `None` where there is none to test with: a build machine has only
/// the software one.
fn direct() -> Option<Arc<Direct>> {
    if support() != Support::Whole {
        eprintln!("no card with DirectML: skipped");
        return None;
    }
    let config = Config { models: "none".into(), cache: "none".into() };
    Some(unsafe { Direct::open(&config, std::ptr::null_mut()) }.unwrap())
}

/// The picture twice as large, each pixel repeated: what is left is the arithmetic round the network.
fn twice() -> onnx::Net {
    onnx::Net { channels: 3, ops: vec![Op::Nearest { x: 0 }], output: 1, multiple: 1 }
}

/// Where a color sample is taken from, and how much of each.
type Taps = &'static [(i64, f64)];

/// A made-up picture's planes in codes of 8 or 10 bits, and nothing beyond them.
struct Planes {
    w: usize,
    h: usize,
    planes: [Vec<u16>; 3],
}

fn planes(w: usize, h: usize, ten: bool) -> Planes {
    let mut seed = 0x2545_f491u32;
    let mut plane = |w: usize, h: usize| {
        (0..w * h)
            .map(|i| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                // Slopes with noise on them, and full of colors no RGB has.
                let v = (40 + (i % w) * 150 / w + (i / w) * 40 / h) as u32 + seed % 24;
                (if ten { v * 4 + seed % 4 } else { v }) as u16
            })
            .collect()
    };
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    Planes { w, h, planes: [plane(w, h), plane(cw, ch), plane(cw, ch)] }
}

impl Planes {
    /// As one of the filter's four formats, with rows longer than the picture.
    fn bytes(&self, format: c_int) -> ([Vec<u8>; 3], [i64; 3]) {
        let ten = format >= 2;
        let row = |v: &[u16], up: u32| {
            let mut r: Vec<u8> = v.iter().flat_map(|&v| (v << up).to_le_bytes().into_iter().take(if ten { 2 } else { 1 })).collect();
            r.resize(r.len() + 32, 0xaa);
            r
        };
        let cw = self.w.div_ceil(2);
        let up = if format == 3 { 6 } else { 0 };
        let rows = |p: &[u16], n: usize| p.chunks(n).flat_map(|r| row(r, up)).collect::<Vec<u8>>();
        let luma = rows(&self.planes[0], self.w);
        let stride = |p: &Vec<u8>, h: usize| (p.len() / h) as i64;
        let ch = self.h.div_ceil(2);
        let (u, v) = if format % 2 == 0 {
            (rows(&self.planes[1], cw), rows(&self.planes[2], cw))
        } else {
            let both: Vec<u16> = self.planes[1].iter().zip(&self.planes[2]).flat_map(|(&u, &v)| [u, v]).collect();
            (rows(&both, cw * 2), Vec::new())
        };
        let strides = [stride(&luma, self.h), stride(&u, ch), stride(&v, ch)];
        ([luma, u, v], strides)
    }

    /// What `twice` should give for it, in codes, by the definitions: the colors to RGB, and back at twice
    /// the size.
    fn expected(&self, look: &Look, ten: bool) -> [Vec<f64>; 3] {
        let a = args(look, ten);
        let (y0, ys, c0, cs) = (f64::from(a.y0), f64::from(a.ys), f64::from(a.c0), f64::from(a.cs));
        let (kr, kb) = (f64::from(a.kr), f64::from(a.kb));
        let (left, top) = (look.chroma != 1, look.chroma == 2);
        let (w, h) = (self.w, self.h);
        let (cw, ch) = (w.div_ceil(2) as i64, h.div_ceil(2) as i64);
        let color = |plane: usize, x: f64, y: f64| {
            let at = |x: i64, y: i64| f64::from(self.planes[plane][(y.clamp(0, ch - 1) * cw + x.clamp(0, cw - 1)) as usize]);
            let (i, j) = (x.floor(), y.floor());
            let (fx, fy, i, j) = (x - i, y - j, i as i64, j as i64);
            let v = (at(i, j) * (1.0 - fx) + at(i + 1, j) * fx) * (1.0 - fy) + (at(i, j + 1) * (1.0 - fx) + at(i + 1, j + 1) * fx) * fy;
            (v - c0) * cs
        };
        let rgb: Vec<[f64; 3]> = (0..w * h)
            .map(|n| {
                let (x, y) = ((n % w) as f64 * 0.5 - if left { 0.0 } else { 0.25 }, (n / w) as f64 * 0.5 - if top { 0.0 } else { 0.25 });
                let (l, u, v) = ((f64::from(self.planes[0][n]) - y0) * ys, color(1, x, y), color(2, x, y));
                let (r, b) = (l + 2.0 * (1.0 - kr) * v, l + 2.0 * (1.0 - kb) * u);
                [r, (l - kr * r - kb * b) / (1.0 - kr - kb), b].map(|c| c.clamp(0.0, 1.0))
            })
            .collect();
        let large = |x: i64, y: i64| rgb[(y.clamp(0, 2 * h as i64 - 1) / 2) as usize * w + (x.clamp(0, 2 * w as i64 - 1) / 2) as usize];
        let light = |c: [f64; 3]| kr * c[0] + (1.0 - kr - kb) * c[1] + kb * c[2];
        let luma = (0..4 * w * h).map(|n| 64.0 + 876.0 * light(large((n % (2 * w)) as i64, (n / (2 * w)) as i64))).collect();
        let (across, down): (Taps, Taps) = (
            if left { &[(-1, 0.25), (0, 0.5), (1, 0.25)] } else { &[(0, 0.5), (1, 0.5)] },
            if top { &[(-1, 0.25), (0, 0.5), (1, 0.25)] } else { &[(0, 0.5), (1, 0.5)] },
        );
        let (mut us, mut vs) = (Vec::new(), Vec::new());
        for n in 0..w * h {
            let mut c = [0.0; 3];
            for &(dy, wy) in down {
                for &(dx, wx) in across {
                    let p = large((n % w) as i64 * 2 + dx, (n / w) as i64 * 2 + dy);
                    (0..3).for_each(|i| c[i] += p[i] * wx * wy);
                }
            }
            us.push(512.0 + 896.0 * (c[2] - light(c)) / (2.0 * (1.0 - kb)));
            vs.push(512.0 + 896.0 * (c[0] - light(c)) / (2.0 * (1.0 - kr)));
        }
        [luma, us, vs]
    }
}

fn source(s: &([Vec<u8>; 3], [i64; 3]), format: c_int, look: &Look) -> Source {
    // SAFETY: a struct of numbers and pointers.
    let mut out: Source = unsafe { std::mem::zeroed() };
    out.format = format;
    out.planes = [0, 1, 2].map(|i| if s.0[i].is_empty() { std::ptr::null() } else { s.0[i].as_ptr() });
    out.stride = s.1;
    (out.w, out.h, out.matrix, out.chroma) = (look.w as c_int, look.h as c_int, look.matrix, look.chroma);
    out.full_range = c_int::from(look.full_range);
    out
}

/// The largest difference from what was expected, in codes of 10 bits.
fn worst(got: &[u16], want: &[Vec<f64>; 3]) -> f64 {
    let want: Vec<f64> = want.iter().flatten().copied().collect();
    assert_eq!(got.len(), want.len());
    got.iter().zip(want).map(|(&g, w)| (f64::from(g) - w).abs()).fold(0.0, f64::max)
}

#[test]
fn every_way_of_writing_colors_comes_out_as_it_went_in() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    for (w, h) in [(96, 64), (97, 65)] {
        let mut net = d.build(&twice(), w, h).unwrap();
        for format in 0..4 {
            let ten = format >= 2;
            let p = planes(w, h, ten);
            let bytes = p.bytes(format);
            for matrix in [709, 601, 2020, 240] {
                for full_range in [false, true] {
                    for chroma in 0..3 {
                        let look = Look { w, h, matrix, full_range, chroma };
                        let frame = unsafe { d.keep(&source(&bytes, format, &look)) }.unwrap();
                        let (made, _, _) = d.run(&mut net, frame, &look).unwrap();
                        let off = worst(&made.read(2 * w, 2 * h).unwrap(), &p.expected(&look, ten));
                        // Half a code of rounding, and what a half float cannot hold.
                        assert!(off < 1.0, "{look:?}, format {format}: {off:.2} codes away");
                    }
                }
            }
        }
    }
}

#[test]
fn a_decoders_surface_is_read_from_its_own_slice() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let look = Look { w: 97, h: 65, matrix: 709, full_range: false, chroma: 0 };
    let mut net = d.build(&twice(), look.w, look.h).unwrap();
    for (format, layout) in [(1, DXGI_FORMAT_NV12), (3, DXGI_FORMAT_P010)] {
        // Windows' own renderer in software, which is all a build machine has, decodes nothing.
        let can = unsafe { d.device.CheckFormatSupport(layout) }.unwrap_or(0);
        if can & D3D11_FORMAT_SUPPORT_DECODER_OUTPUT.0 as u32 == 0 {
            eprintln!("no decoder for {layout:?}: skipped");
            continue;
        }
        let p = planes(look.w, look.h, format == 3);
        let (bytes, stride) = p.bytes(format);
        // Two slices larger than the picture, as a decoder has them; the first stays empty.
        let (tw, th, each) = (128usize, 80usize, if format == 3 { 2 } else { 1 });
        let mut full = vec![0u8; tw * each * th * 3 / 2];
        for y in 0..look.h {
            full[y * tw * each..][..look.w * each].copy_from_slice(&bytes[0][y * stride[0] as usize..][..look.w * each]);
        }
        for y in 0..look.h.div_ceil(2) {
            let n = look.w.div_ceil(2) * 2 * each;
            full[(th + y) * tw * each..][..n].copy_from_slice(&bytes[1][y * stride[1] as usize..][..n]);
        }
        let empty = vec![0u8; full.len()];
        let texture = unsafe {
            let about = D3D11_TEXTURE2D_DESC {
                Width: tw as u32,
                Height: th as u32,
                MipLevels: 1,
                ArraySize: 2,
                Format: layout,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_DECODER.0 as u32,
                ..Default::default()
            };
            let mut t = None;
            let made = d.device.CreateTexture2D(&about, None, Some(&mut t));
            let t = got(made, t, "a decoder's texture").unwrap();
            let lines = (tw * each) as u32;
            for (slice, data) in [&empty, &full].into_iter().enumerate() {
                d.context.UpdateSubresource(&t, slice as u32, None, data.as_ptr().cast(), lines, 0);
            }
            t
        };
        let mut s = source(&(Default::default(), [0; 3]), format, &look);
        (s.kind, s.handle, s.index) = (2, texture.as_raw(), 1);
        let frame = unsafe { d.keep(&s) }.unwrap();
        let picture = d.run(&mut net, frame, &look).unwrap();
        assert!(worst(&picture.0.read(2 * look.w, 2 * look.h).unwrap(), &p.expected(&look, format == 3)) < 1.0);
        s.index = 2;
        assert!(unsafe { d.keep(&s) }.is_none());
    }
}

#[test]
fn a_picture_outlives_the_backend_and_goes_back_to_be_used_again() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let look = Look { w: 64, h: 64, matrix: 709, full_range: false, chroma: 0 };
    let mut net = d.build(&twice(), 64, 64).unwrap();
    d.rehearse(&mut net).unwrap();
    assert_eq!(d.pool.free().len(), 1);
    let picture = d.run(&mut net, Frame { ten: false, what: What::Nothing }, &look).unwrap();
    assert!(d.pool.free().is_empty());
    let out = d.give(picture);
    assert_eq!((out.w, out.h), (128, 128));
    let pool = Arc::downgrade(&d.pool);
    drop(net);
    drop(d);
    assert_eq!(pool.strong_count(), 1);
    unsafe { (out.free)(out.opaque) };
    assert_eq!(pool.strong_count(), 0);
}

/// Every step a network may have, each against the same thing worked out here.
#[test]
fn the_steps_mean_what_onnx_says() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let half = |f: f32| -> u16 {
        // Only for the few plain numbers below.
        let b = f.to_bits();
        if f == 0.0 { 0 } else { ((b >> 16) & 0x8000) as u16 | ((((b >> 23) & 0xff) - 112) << 10) as u16 | ((b >> 13) & 0x3ff) as u16 }
    };
    let blob = |shape: &[usize], f: &dyn Fn(usize) -> f32| Blob { shape: shape.to_vec(), data: (0..shape.iter().product()).map(|i| half(f(i))).collect() };
    // RGB unshuffled into 12, passed through a convolution that keeps it, and shuffled by 4 out of 48 that
    // repeat it: the picture again, twice as large, if every order is the right one.
    let keep = blob(&[12, 12, 3, 3], &|i| if i / 108 == (i / 9) % 12 && i % 9 == 4 { 1.0 } else { 0.0 });
    // Channel c * 16 + (y * 4 + x) of 48 is pixel (x, y) of the 4 by 4 block, which is pixel (x / 2, y / 2) of the
    // 2 by 2 one: channel c * 4 + (y / 2) * 2 + x / 2 of 12.
    let grow = blob(&[48, 12, 1, 1], &|i| {
        let (out, from) = (i / 12, i % 12);
        let (c, y, x) = (out / 16, out % 16 / 4, out % 4);
        if from == c * 4 + (y / 2) * 2 + x / 2 { 1.0 } else { 0.0 }
    });
    let none = |n: usize| blob(&[n], &|_| 0.0);
    let ops = vec![
        Op::Unshuffle { x: 0 },
        Op::Conv { x: 1, weight: keep.clone(), bias: none(12) },
        Op::Relu { x: 2 },
        // Minus itself through a slope of a quarter, four times over, is taken away again.
        Op::Conv { x: 3, weight: blob(&[12, 12, 1, 1], &|i| if i / 12 == i % 12 { -1.0 } else { 0.0 }), bias: none(12) },
        Op::PRelu { x: 4, slope: blob(&[12], &|i| if i % 2 == 0 { 0.25 } else { 0.5 }) },
        Op::Conv { x: 5, weight: blob(&[12, 12, 1, 1], &|i| if i / 12 == i % 12 { if i % 2 == 0 { -2.0 } else { -1.0 } } else { 0.0 }), bias: none(12) },
        Op::Add { x: 6, y: 6 },
        // Two of the same, of which a convolution takes the second.
        Op::Concat { xs: vec![3, 7] },
        Op::Conv { x: 8, weight: blob(&[12, 24, 1, 1], &|i| if i % 24 == i / 24 + 12 { 1.0 } else { 0.0 }), bias: none(12) },
        Op::Conv { x: 9, weight: grow, bias: none(48) },
        Op::Shuffle { x: 10, by: 4 },
        Op::Clamp { x: 11 },
        // Nothing reads this one.
        Op::Tanh { x: 3 },
    ];
    let net = onnx::Net { channels: 3, ops, output: 12, multiple: 2 };
    let look = Look { w: 96, h: 64, matrix: 709, full_range: false, chroma: 0 };
    let p = planes(look.w, look.h, true);
    let bytes = p.bytes(3);
    let mut net = d.build(&net, look.w, look.h).unwrap();
    let frame = unsafe { d.keep(&source(&bytes, 3, &look)) }.unwrap();
    let made = d.run(&mut net, frame, &look).unwrap();
    let off = worst(&made.0.read(2 * look.w, 2 * look.h).unwrap(), &p.expected(&look, true));
    assert!(off < 1.5, "{off:.2} codes away");
}

#[test]
fn what_is_not_a_frame_is_not_kept() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let look = Look { w: 64, h: 64, matrix: 709, full_range: false, chroma: 0 };
    let mut s = source(&(Default::default(), [0; 3]), 0, &look);
    assert!(unsafe { d.keep(&s) }.is_none());
    s.kind = 1;
    assert!(unsafe { d.keep(&s) }.is_none());
    s.kind = 2;
    assert!(unsafe { d.keep(&s) }.is_none());
}

#[test]
fn the_ranges_are_the_standards() {
    let look = Look { w: 97, h: 64, matrix: 601, full_range: false, chroma: 1 };
    let a = args(&look, true);
    assert_eq!((a.size, a.net, a.left, a.top), ([97, 64], [98, 64], 0, 0));
    assert_eq!((a.y0, a.c0, a.kr, a.kb), (64.0, 512.0, 0.299, 0.114));
    // The largest code of ten bits, as a texture of 16 hands it over.
    assert!((1023.0f32 * 64.0 / 65535.0 * a.scale - 1023.0).abs() < 1e-3);
    let a = args(&Look { full_range: true, chroma: 2, ..look }, false);
    assert_eq!((a.y0, a.c0, a.scale, a.left, a.top), (0.0, 128.0, 255.0, 1, 1));
}

/// What the card makes of a network for some numbers.
fn through(card: &Arc<Card>, graph: Graph, input: &[f32]) -> Result<Vec<f32>, String> {
    let gpu = &card.gpu;
    let (sent, to) = gpu.upload(input.len() as u64 * 2).unwrap();
    let out = unsafe { graph.output.GetDesc() }.Width;
    let back = gpu.buffer(out, D3D12_HEAP_TYPE_READBACK).unwrap();
    let (before, after) = (gpu.list().unwrap(), gpu.list().unwrap());
    unsafe {
        input.iter().enumerate().for_each(|(i, &v)| to.cast::<u16>().add(i).write(onnx::to_half(v)));
        before.record(|l| {
            l.CopyBufferRegion(&graph.input, 0, &sent, 0, input.len() as u64 * 2);
            transition(l, &[(&graph.input, D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_UNORDERED_ACCESS)]);
            Ok(())
        }).unwrap();
        after.record(|l| {
            transition(l, &[(&graph.output, D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE)]);
            l.CopyBufferRegion(&back, 0, &graph.output, 0, out);
            Ok(())
        }).unwrap();
        if let Err(e) = gpu.run(&[&before, &graph.list, &after]) {
            // The card may still be at it.
            card.give_up();
            card.release((graph, sent, back, before, after));
            return Err(e);
        }
        let mut p = std::ptr::null_mut();
        back.Map(0, None, Some(&mut p)).unwrap();
        let made = std::slice::from_raw_parts(p.cast::<u16>(), out as usize / 2).iter().map(|&v| motion::from_half(v)).collect();
        back.Unmap(0, None);
        Ok(made)
    }
}

/// The motion network's steps with weights that are alike in no direction, against their definitions.
#[test]
fn a_halving_and_a_doubling_are_pytorchs() {
    let _turn = turn();
    let Some(d) = direct() else { return };
    let mut seed = 7u32;
    let mut numbers = |n: usize| -> Vec<f32> {
        (0..n)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed >> 16) as f32 / 65536.0 - 0.5
            })
            .collect()
    };
    let (w, h, a, b) = (32usize, 16usize, 5usize, 3usize);
    let (x, halve, halve_by, double, double_by) = (numbers(3 * w * h), numbers(a * 3 * 9), numbers(a), numbers(a * b * 16), numbers(b));
    let blob = |shape: &[usize], v: &[f32]| Blob { shape: shape.to_vec(), data: v.iter().map(|&f| onnx::to_half(f)).collect() };
    let ops = vec![
        Op::Halve { x: 0, weight: blob(&[a, 3, 3, 3], &halve), bias: blob(&[a], &halve_by) },
        Op::Leaky { x: 1 },
        // Its own step, for the one before it is taken.
        Op::Leaky { x: 2 },
        Op::Double { x: 3, weight: blob(&[a, b, 4, 4], &double), bias: blob(&[b], &double_by) },
    ];
    let (hw, hh) = (w / 2, h / 2);
    let mut small = vec![0f32; a * hw * hh];
    for (i, v) in small.iter_mut().enumerate() {
        let (c, y, px) = (i / (hw * hh), i / hw % hh, i % hw);
        *v = halve_by[c];
        for k in 0..27 {
            let (from, sy, sx) = (k / 9, (2 * y + k / 3 % 3).wrapping_sub(1), (2 * px + k % 3).wrapping_sub(1));
            if sy < h && sx < w {
                *v += halve[c * 27 + k] * x[(from * h + sy) * w + sx];
            }
        }
        // Twice through what keeps a fifth.
        *v *= if *v < 0.0 { 0.04 } else { 1.0 };
    }
    let mut want: Vec<f32> = (0..b * w * h).map(|i| double_by[i / (w * h)]).collect();
    for (i, v) in small.iter().enumerate() {
        let (c, y, px) = (i / (hw * hh), i / hw % hh, i % hw);
        for k in 0..b * 16 {
            let (to, dy, dx) = (k / 16, (2 * y + k / 4 % 4).wrapping_sub(1), (2 * px + k % 4).wrapping_sub(1));
            if dy < h && dx < w {
                want[(to * h + dy) * w + dx] += v * double[c * b * 16 + k];
            }
        }
    }
    let (card, _) = d.card().unwrap();
    let graph = Graph::new(&card.gpu, &onnx::Net { channels: 3, ops, output: 4, multiple: 2 }, w, h, None).unwrap();
    let got = through(&card, graph, &x).unwrap();
    let off = got.iter().zip(&want).map(|(g, w)| (g - w).abs()).fold(0.0, f32::max);
    assert!(got.len() == want.len() && off < 0.01, "{off} away");
}

/// A card that is waited for in vain goes on with what it was given, after everybody else has let go of it.
#[test]
fn what_the_card_never_answered_for_stays_until_it_is_done() {
    let look = Look { w: 96, h: 64, matrix: 709, full_range: false, chroma: 0 };
    let bytes = planes(look.w, look.h, true).bytes(3);
    for upscaled in [true, false] {
        let _turn = turn();
        let Some(d) = direct() else { return };
        let (card, _) = d.card().unwrap();
        let mut net = d.build(&twice(), look.w, look.h).unwrap();
        let graph = Graph::new(&card.gpu, &twice(), 32, 32, None).unwrap();
        let used = if upscaled { net.has.graph.output.clone() } else { graph.output.clone() };
        let (device, queue) = (card.gpu.device.clone(), card.gpu.queue.clone());
        let fence = || unsafe { device.CreateFence::<ID3D12Fence>(0, D3D12_FENCE_FLAG_NONE) }.unwrap();
        let (gate, done) = (fence(), fence());
        // Closed only now: the making of a network is a piece of work of its own, waited for as well.
        unsafe { queue.Wait(&gate, 1) }.unwrap();
        card.gpu.patience_ms.store(20, Ordering::Relaxed);
        if upscaled {
            let frame = unsafe { d.keep(&source(&bytes, 3, &look)) }.unwrap();
            assert!(d.run(&mut net, frame, &look).is_err());
        } else {
            assert!(through(&card, graph, &[0.5; 3 * 32 * 32]).is_err());
        }
        assert!(card.lost.load(Ordering::SeqCst));
        drop((net, card, d));
        unsafe {
            // One reference is this test's. A software card need not fall over what is gone, so it is counted.
            let held = used.cast::<windows::core::IUnknown>().unwrap();
            (held.vtable().AddRef)(held.as_raw());
            assert!((held.vtable().Release)(held.as_raw()) > 2, "let go of while the card may use it");
            queue.Signal(&done, 1).unwrap();
            gate.Signal(1).unwrap();
            let since = std::time::Instant::now();
            while done.GetCompletedValue() < 1 {
                assert!(since.elapsed().as_secs() < 60);
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            device.GetDeviceRemovedReason().unwrap();
        }
    }
}
