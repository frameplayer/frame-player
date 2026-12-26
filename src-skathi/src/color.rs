//! A decoded frame into sRGB or PQ bytes. Began as version 1's `color.rs`; a fix both need is made
//! in both files.
//!
//! SDR stays on swscale, told the matrix and the range at the call site. HDR comes here: swscale
//! gives `yuv444p16le`, only resized, and the rest is floating point on a 320px frame.
//!
//! Enough for a preview, not a color-managed pipeline: a saved frame goes through mpv's own
//! `screenshot-to-file`.

/// How a frame's luminance and color are encoded, when it is not SDR.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Hdr {
    /// SMPTE ST 2084 — HDR10, and the common case for a 4K release.
    Pq,
    /// ARIB STD-B67 — HLG, mostly broadcast.
    Hlg,
    /// Dolby Vision profile 5: IPT-PQ-C2 rather than Y'CbCr, its RPU not applied by a plain decoder
    /// (`dolby5_to_linear`).
    Dolby5,
}

/// Which primaries the linear RGB coming out of the conversion is in.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Primaries {
    Bt709,
    Bt2020,
}

/// ITU reference white, 203 nits: what becomes white on an SDR thumbnail of PQ or HLG.
const DIFFUSE_WHITE: f32 = 203.0 / 10_000.0;

/// How much brighter a card of an HDR film is than mpv's SDR picture of it: mpv puts SDR white at 203 nits, a studio's
/// SDR grade at 100. Within 2-3 levels of 255 of the SDR release on five scenes (5-15 without it). Hover previews do
/// not take it: they stand beside a picture mpv drew.
pub const CARD_GAIN: f32 = 203.0 / 100.0;

/// The black a PQ card is raised to (0.05 nits, as light): mpv lifts the shadows when it fits a film into SDR's
/// contrast. Fitted on the same five scenes.
const CARD_BLACK: f32 = 0.05 / 10_000.0;

/// The linear level the shoulder of `lift_for_card` starts at; below it the gain is plain.
const CARD_KNEE: f32 = 0.5;

/// A pixel of mpv's SDR picture of an HDR frame (sRGB, 0-1), brightened for a card. One gain, taken from the largest
/// channel, so the hue stays; above the knee it rolls off to white.
pub fn lift_for_card(rgb: [f32; 3]) -> [f32; 3] {
    let lin = rgb.map(|v| srgb_eotf(v.clamp(0.0, 1.0)));
    let max = lin[0].max(lin[1]).max(lin[2]);
    if max <= 0.0 {
        return [0.0; 3];
    }
    let y = max * CARD_GAIN;
    let mapped = if y <= CARD_KNEE {
        y
    } else {
        let t = (y - CARD_KNEE) / (1.0 - CARD_KNEE);
        let top = (CARD_GAIN - CARD_KNEE) / (1.0 - CARD_KNEE);
        CARD_KNEE + (1.0 - CARD_KNEE) * (t * (1.0 + t / (top * top)) / (1.0 + t))
    };
    lin.map(|v| srgb_oetf((v * mapped / max).clamp(0.0, 1.0)))
}

/// White for a Dolby Vision profile 5 base layer: fitted, since its levels mean nits only once the
/// RPU has reshaped them. Fitted against the player's own output on four scenes, from a sunlit park
/// to a night exterior; at 203 an interior comes out almost black. A larger value darkens every
/// frame alike.
const DOLBY_WHITE: f32 = 60.0 / 10_000.0;

/// How far above white the roll-off reaches before it clips, in units of white (extended Reinhard).
const HIGHLIGHT_HEADROOM: f32 = 4.0;

/// SMPTE ST 2084 (PQ) EOTF: the encoded value to luminance, 1.0 = 10 000 nits.
pub fn pq_eotf(v: f32) -> f32 {
    const M1: f32 = 2610.0 / 16384.0;
    const M2: f32 = (2523.0 / 4096.0) * 128.0;
    const C1: f32 = 3424.0 / 4096.0;
    const C2: f32 = (2413.0 / 4096.0) * 32.0;
    const C3: f32 = (2392.0 / 4096.0) * 32.0;
    let p = v.max(0.0).powf(1.0 / M2);
    ((p - C1).max(0.0) / (C2 - C3 * p)).powf(1.0 / M1)
}

/// ARIB STD-B67 (HLG) EOTF on a 1000-nit display, on the scale of `pq_eotf`.
pub fn hlg_eotf(v: f32) -> f32 {
    const A: f32 = 0.17883277;
    const B: f32 = 1.0 - 4.0 * A;
    // `ln` is not const.
    let c = 0.5 - A * (4.0 * A).ln();
    let v = v.clamp(0.0, 1.0);
    let e = if v <= 0.5 {
        v * v / 3.0
    } else {
        (((v - c) / A).exp() + B) / 12.0
    };
    // System gamma for a 1000-nit reference display, then the 10 000-nit scale.
    e.powf(1.2) * 0.1
}

/// IPT → LMS' (still PQ-encoded), the inverse of the Ebner–Fairchild matrix.
///
/// **IPT, not ICtCp**: the ICtCp inverse renders foliage red and looks plausible on interiors and
/// skin. The planes are `I, P, T`: the U plane is P (red–green), the V plane T.
fn ipt_to_lms(i: f32, p: f32, t: f32) -> [f32; 3] {
    [
        i + 0.097_569 * p + 0.205_226 * t,
        i - 0.113_876 * p + 0.133_217 * t,
        i + 0.032_615 * p - 0.676_887 * t,
    ]
}

/// Undo the 2 % channel cross-talk Dolby mixes into LMS before encoding (the "C2"); left in, it
/// tints everything. The mix is `(1 − 3a)·I + a·J`, so the inverse has **(1 − a)** on its diagonal,
/// not the (1 − 2a) of the forward matrix.
fn undo_crosstalk([l, m, s]: [f32; 3]) -> [f32; 3] {
    const A: f32 = 0.02;
    let d = 1.0 - 3.0 * A;
    [
        ((1.0 - A) * l - A * m - A * s) / d,
        (-A * l + (1.0 - A) * m - A * s) / d,
        (-A * l - A * m + (1.0 - A) * s) / d,
    ]
}

/// LMS → linear BT.2020 RGB (the inverse of the BT.2100 LMS matrix).
fn lms_to_bt2020([l, m, s]: [f32; 3]) -> [f32; 3] {
    [
        3.436_607 * l - 2.506_452 * m + 0.069_845 * s,
        -0.791_330 * l + 1.9836 * m - 0.192_271 * s,
        -0.025_950 * l - 0.098_914 * m + 1.124_864 * s,
    ]
}

/// SMPTE ST 2084 inverse EOTF: luminance (1.0 = 10 000 nits) → the encoded value.
pub fn pq_oetf(l: f32) -> f32 {
    const M1: f32 = 2610.0 / 16384.0;
    const M2: f32 = (2523.0 / 4096.0) * 128.0;
    const C1: f32 = 3424.0 / 4096.0;
    const C2: f32 = (2413.0 / 4096.0) * 32.0;
    const C3: f32 = (2392.0 / 4096.0) * 32.0;
    let p = l.clamp(0.0, 1.0).powf(M1);
    ((C1 + C2 * p) / (1.0 + C3 * p)).powf(M2)
}

/// Linear BT.709 → linear BT.2020 (BT.2087), for the odd file that is PQ-tagged in BT.709 primaries.
fn bt709_to_bt2020([r, g, b]: [f32; 3]) -> [f32; 3] {
    [
        0.627_404 * r + 0.329_283 * g + 0.043_313 * b,
        0.069_097 * r + 0.919_541 * g + 0.011_362 * b,
        0.016_391 * r + 0.088_013 * g + 0.895_595 * b,
    ]
}

/// Linear BT.2020 → linear BT.709. Values outside the smaller gamut go negative and are clipped by
/// the caller.
fn bt2020_to_bt709([r, g, b]: [f32; 3]) -> [f32; 3] {
    [
        1.660_491 * r - 0.587_641 * g - 0.072_850 * b,
        -0.124_550 * r + 1.1329 * g - 0.008_350 * b,
        -0.018_151 * r - 0.100_579 * g + 1.118_73 * b,
    ]
}

/// sRGB code -> linear light, both 0-1.
fn srgb_eotf(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

/// The sRGB transfer function, which is what a JPEG thumbnail is read as.
fn srgb_oetf(x: f32) -> f32 {
    if x <= 0.003_130_8 {
        12.92 * x
    } else {
        1.055 * x.powf(1.0 / 2.4) - 0.055
    }
}

/// Y'CbCr → R'G'B' for a normalized, range-corrected pixel: BT.2020 non-constant luminance, or
/// BT.709 for the odd file that is PQ-tagged without being BT.2020.
fn ycbcr_to_rgb(y: f32, cb: f32, cr: f32, bt2020: bool) -> [f32; 3] {
    let (kr, kb) = if bt2020 { (0.2627, 0.0593) } else { (0.2126, 0.0722) };
    let kg = 1.0 - kr - kb;
    [
        y + 2.0 * (1.0 - kr) * cr,
        y - (2.0 * (kb * (1.0 - kb) * cb + kr * (1.0 - kr) * cr)) / kg,
        y + 2.0 * (1.0 - kb) * cb,
    ]
}

/// Dolby Vision profile 5 without the RPU, whose reshaping curves libavcodec does not apply: the
/// color is a good approximation, the level a calibration (`DOLBY_WHITE`).
fn dolby5_to_linear(i: f32, p: f32, t: f32) -> [f32; 3] {
    let lms = ipt_to_lms(i, p, t);
    let linear = [pq_eotf(lms[0]), pq_eotf(lms[1]), pq_eotf(lms[2])];
    lms_to_bt2020(undo_crosstalk(linear))
}

/// Where white sits: **one number for the whole file, never the frame's own light**, or a night
/// scene comes back as a gray afternoon (the 99.5th percentile of four scenes of one episode runs
/// from 4.8 to 95.8 nits).
fn white_point(kind: Hdr) -> f32 {
    match kind {
        Hdr::Dolby5 => DOLBY_WHITE,
        Hdr::Pq | Hdr::Hlg => DIFFUSE_WHITE,
    }
}

/// Above white, rolls off towards `HIGHLIGHT_HEADROOM` instead of clipping.
fn expose(x: f32, white: f32) -> f32 {
    let y = x / white;
    const W2: f32 = HIGHLIGHT_HEADROOM * HIGHLIGHT_HEADROOM;
    (y * (1.0 + y / W2)) / (1.0 + y)
}

/// A frame of planar 16-bit YUV → packed sRGB, `w * h * 3` bytes. `planes` are Y, U, V (for Dolby
/// Vision I, P, T), strides in *samples*; `full_range` is the frame's own flag; `card`: the picture
/// of a start-screen card (`CARD_GAIN`, `CARD_BLACK`).
#[allow(clippy::too_many_arguments)]
pub fn yuv444_16_to_srgb(
    planes: [&[u16]; 3],
    strides: [usize; 3],
    w: usize,
    h: usize,
    kind: Hdr,
    primaries: Primaries,
    full_range: bool,
    card: bool,
) -> Vec<u8> {
    // The container's range flag means little for Dolby Vision, whose RPU decides. Full is what the
    // format specifies, and being wrong costs contrast, not hue.
    let full = full_range || kind == Hdr::Dolby5;
    let white = white_point(kind) / if card { CARD_GAIN } else { 1.0 };
    let black = if card && kind == Hdr::Pq { pq_oetf(CARD_BLACK) } else { 0.0 };
    let wide = primaries == Primaries::Bt2020 || kind == Hdr::Dolby5;
    let mut out = vec![0u8; w * h * 3];
    for y in 0..h {
        for x in 0..w {
            let s = |p: usize| planes[p][y * strides[p] + x] as f32 / 65535.0;
            let (mut a, mut b, mut c) = (s(0), s(1) - 0.5, s(2) - 0.5);
            if !full {
                a = (a - 16.0 / 255.0) / (219.0 / 255.0);
                b /= 224.0 / 255.0;
                c /= 224.0 / 255.0;
            }
            let linear = match kind {
                Hdr::Dolby5 => dolby5_to_linear(a, b, c),
                Hdr::Pq | Hdr::Hlg => {
                    let e = ycbcr_to_rgb(a, b, c, primaries == Primaries::Bt2020);
                    let f = if kind == Hdr::Pq { pq_eotf } else { hlg_eotf };
                    // As it is unless a card's black is raised.
                    e.map(|v| f(if black > 0.0 { black + v.max(0.0) * (1.0 - black) } else { v }))
                }
            };
            let mut v = [
                expose(linear[0].max(0.0), white),
                expose(linear[1].max(0.0), white),
                expose(linear[2].max(0.0), white),
            ];
            if wide {
                v = bt2020_to_bt709(v);
            }
            let o = (y * w + x) * 3;
            for ch in 0..3 {
                out[o + ch] = (srgb_oetf(v[ch].clamp(0.0, 1.0)) * 255.0).round() as u8;
            }
        }
    }
    out
}

/// A PQ cell (`yuv444_16_to_pq`) → a start-screen card, with the arithmetic of a card decoded from
/// the file, so the two do not differ in the shadows.
pub fn pq_to_card(rgb: &[u8]) -> Vec<u8> {
    let black = pq_oetf(CARD_BLACK);
    let mut out = Vec::with_capacity(rgb.len());
    for px in rgb.as_chunks::<3>().0 {
        let light = px.map(|v| expose(pq_eotf(black + f32::from(v) / 255.0 * (1.0 - black)), DIFFUSE_WHITE / CARD_GAIN));
        out.extend(bt2020_to_bt709(light).map(|v| (srgb_oetf(v.clamp(0.0, 1.0)) * 255.0).round() as u8));
    }
    out
}

/// A frame of planar 16-bit YUV → packed R'G'B' **in PQ and BT.2020**: what mpv writes for an HDR
/// picture shown as HDR, so a storyboard cell and the preview core's exact frame share a layer with
/// no change of light (ROADMAP-v2 V2-12, step 5).
///
/// PQ in BT.2020 (HDR10, the base layer of Dolby Vision 7 and 8) is only the matrix. The others go
/// through linear light; profile 5 with `DOLBY_WHITE` landing on 203 nits.
///
/// Eight bits of PQ step four times as coarsely as mpv's ten, so the rounding is dithered (4x4
/// ordered): a sky reads as grain, not bands.
pub fn yuv444_16_to_pq(
    planes: [&[u16]; 3],
    strides: [usize; 3],
    w: usize,
    h: usize,
    kind: Hdr,
    primaries: Primaries,
    full_range: bool,
) -> Vec<u8> {
    const BAYER: [[f32; 4]; 4] = [[0.0, 8.0, 2.0, 10.0], [12.0, 4.0, 14.0, 6.0], [3.0, 11.0, 1.0, 9.0], [15.0, 7.0, 13.0, 5.0]];
    let full = full_range || kind == Hdr::Dolby5;
    let bt2020 = primaries == Primaries::Bt2020;
    let dolby_gain = DIFFUSE_WHITE / DOLBY_WHITE;
    let mut out = vec![0u8; w * h * 3];
    for y in 0..h {
        for x in 0..w {
            let s = |p: usize| planes[p][y * strides[p] + x] as f32 / 65535.0;
            let (mut a, mut b, mut c) = (s(0), s(1) - 0.5, s(2) - 0.5);
            if !full {
                a = (a - 16.0 / 255.0) / (219.0 / 255.0);
                b /= 224.0 / 255.0;
                c /= 224.0 / 255.0;
            }
            let encoded = match kind {
                Hdr::Pq if bt2020 => ycbcr_to_rgb(a, b, c, true),
                Hdr::Pq => {
                    let e = ycbcr_to_rgb(a, b, c, false);
                    bt709_to_bt2020([pq_eotf(e[0]), pq_eotf(e[1]), pq_eotf(e[2])]).map(pq_oetf)
                }
                Hdr::Hlg => {
                    let e = ycbcr_to_rgb(a, b, c, bt2020);
                    let l = [hlg_eotf(e[0]), hlg_eotf(e[1]), hlg_eotf(e[2])];
                    (if bt2020 { l } else { bt709_to_bt2020(l) }).map(pq_oetf)
                }
                Hdr::Dolby5 => dolby5_to_linear(a, b, c).map(|v| pq_oetf(v * dolby_gain)),
            };
            let dither = (BAYER[y & 3][x & 3] + 0.5) / 16.0 - 0.5;
            let o = (y * w + x) * 3;
            for ch in 0..3 {
                out[o + ch] = (encoded[ch].clamp(0.0, 1.0) * 255.0 + dither).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The two ends and the reference point of the curve, from ST 2084.
    #[test]
    fn pq_hits_its_reference_levels() {
        assert!(pq_eotf(0.0).abs() < 1e-6);
        assert!((pq_eotf(1.0) - 1.0).abs() < 1e-3);
        // 0.5081 is the ST 2084 code for 100 nits.
        assert!((pq_eotf(0.508_1) - 0.01).abs() < 5e-4, "{}", pq_eotf(0.508_1));
    }

    /// Neutral in, neutral out, whatever the path.
    #[test]
    fn gray_stays_gray() {
        for (kind, card) in [(Hdr::Pq, false), (Hdr::Dolby5, false), (Hdr::Pq, true)] {
            let y = vec![32768u16; 4];
            let c = vec![32768u16; 4];
            let out = yuv444_16_to_srgb(
                [&y, &c, &c],
                [2, 2, 2],
                2,
                2,
                kind,
                Primaries::Bt2020,
                true,
                card,
            );
            for px in out.chunks(3) {
                let (r, g, b) = (px[0] as i32, px[1] as i32, px[2] as i32);
                assert!((r - g).abs() <= 2 && (g - b).abs() <= 2, "{kind:?} gave {px:?}");
            }
        }
    }

    /// Black, white and the hue stay, the shadows take the plain gain, and the curve never folds.
    #[test]
    fn a_card_is_lifted_without_clipping_or_folding() {
        assert_eq!(lift_for_card([0.0; 3]), [0.0; 3]);
        assert!(lift_for_card([1.0; 3]).iter().all(|v| (v - 1.0).abs() < 1e-3));
        let dark = lift_for_card([0.2, 0.1, 0.05]);
        for (v, from) in dark.iter().zip([0.2, 0.1, 0.05]) {
            assert!((srgb_eotf(*v) / srgb_eotf(from) - CARD_GAIN).abs() < 1e-2, "{dark:?}");
        }
        let grays: Vec<f32> = (0..=255).map(|i| lift_for_card([i as f32 / 255.0; 3])[0]).collect();
        assert!(grays.windows(2).all(|w| w[1] > w[0] && w[1] <= 1.0 + 1e-4));
    }

    /// Within a few levels: the cell's eight bits and its dither.
    #[test]
    fn a_card_is_the_same_from_a_cell_and_from_the_file() {
        for nits in [0.2f32, 1.0, 5.0, 50.0, 200.0] {
            let y = vec![(pq_oetf(nits / 10_000.0) * 65535.0) as u16; 16];
            let c = vec![32768u16; 16];
            let planes: [&[u16]; 3] = [&y, &c, &c];
            let direct = yuv444_16_to_srgb(planes, [4; 3], 4, 4, Hdr::Pq, Primaries::Bt2020, true, true);
            let cell = pq_to_card(&yuv444_16_to_pq(planes, [4; 3], 4, 4, Hdr::Pq, Primaries::Bt2020, true));
            for (a, b) in direct.iter().zip(&cell) {
                assert!(a.abs_diff(*b) <= 4, "{nits} nits: {a} decoded, {b} from the cell");
            }
        }
    }

    #[test]
    fn pq_oetf_inverts_the_eotf() {
        for v in [0.0f32, 0.1, 0.3, 0.508_1, 0.58, 0.75, 1.0] {
            assert!((pq_oetf(pq_eotf(v)) - v).abs() < 1e-3, "{v}");
        }
    }

    /// A 203-nit gray in BT.2020 comes back as the PQ code for 203 nits on all three channels.
    #[test]
    fn pq_cells_keep_the_signal() {
        let code = pq_oetf(203.0 / 10_000.0);
        let y = vec![(code * 65535.0) as u16; 16];
        let c = vec![32768u16; 16];
        let out = yuv444_16_to_pq([&y, &c, &c], [4, 4, 4], 4, 4, Hdr::Pq, Primaries::Bt2020, true);
        let want = (code * 255.0).round() as i32;
        for px in out.chunks(3) {
            for v in px {
                assert!((*v as i32 - want).abs() <= 1, "{px:?} against {want}");
            }
        }
        // HLG's reference white (75 %) is 203 nits on a 1000-nit display.
        let hlg = vec![(0.75 * 65535.0) as u16; 16];
        let out = yuv444_16_to_pq([&hlg, &c, &c], [4, 4, 4], 4, 4, Hdr::Hlg, Primaries::Bt2020, true);
        let nits = pq_eotf(out[0] as f32 / 255.0) * 10_000.0;
        assert!((nits - 203.0).abs() < 20.0, "HLG reference white came out at {nits} nits");
    }

    #[test]
    fn crosstalk_undo_inverts_the_mix() {
        const A: f32 = 0.02;
        let mixed = |v: [f32; 3]| {
            [
                (1.0 - 2.0 * A) * v[0] + A * v[1] + A * v[2],
                A * v[0] + (1.0 - 2.0 * A) * v[1] + A * v[2],
                A * v[0] + A * v[1] + (1.0 - 2.0 * A) * v[2],
            ]
        };
        let v = [0.3f32, 0.7, 0.1];
        let back = undo_crosstalk(mixed(v));
        for i in 0..3 {
            assert!((back[i] - v[i]).abs() < 1e-4, "{back:?} vs {v:?}");
        }
    }

    /// **A dark frame comes back dark**: the exposure depends on the encoding, never on the frame.
    #[test]
    fn exposure_does_not_depend_on_the_frame() {
        let level = |nits: f32| (srgb_oetf(expose(nits / 10_000.0, DOLBY_WHITE)) * 255.0) as u8;
        // The medians of two scenes of the calibration episode: jets at dusk and a sunlit park.
        let night = level(0.45);
        let day = level(4.94);
        // Loose, and about the *relationship* rather than the level: `DOLBY_WHITE` is a
        // calibration.
        assert!(night < 40, "a night frame came back at {night}");
        assert!(day > night + 40, "day {day} is not clear of night {night}");
    }
}
