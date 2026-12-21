//! Version 2's own copy. It began as version 1's `src-tauri/src/color.rs`; the two are
//! maintained separately since, and a fix both players need is made in both files.
//!
//! Turning a decoded frame into something a person can look at.
//!
//! The thumbnail service used to hand every frame to swscale with nothing but
//! the pixel formats — no matrix, no range, no transfer — which means swscale
//! falls back to its default coefficients (BT.601) whatever the file says. For
//! an ordinary SDR file that is a small hue error; for anything HDR it is not,
//! and for **Dolby Vision profile 5 it is the pink picture** that gets reported
//! as "the previews are broken while the video is fine".
//!
//! So there are two paths. Everything SDR stays on swscale, which is fast and
//! correct once it is told the matrix and the range (`sws_setColorspaceDetails`
//! at the call site). Everything HDR comes through here: swscale is asked for
//! `yuv444p16le` — a format change and a resize, no matrix applied — and the
//! rest is done in floating point on a 320px frame, which is some forty
//! thousand pixels and costs nothing next to decoding one.
//!
//! What this is not: a colour-managed pipeline. It is what makes a *preview*
//! recognisable — the frame the viewer is about to seek to. mpv renders the
//! real thing through libplacebo, and that stays the only correct answer for
//! anything the viewer looks at properly (which is why saving a frame goes
//! through mpv's own `screenshot-to-file` and not through here).

/// How the luminance and the colour of a frame are encoded, when it is not the
/// ordinary SDR case swscale can be trusted with.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Hdr {
    /// SMPTE ST 2084 — HDR10, and the common case for a 4K release.
    Pq,
    /// ARIB STD-B67 — HLG, mostly broadcast.
    Hlg,
    /// Dolby Vision profile 5: the picture is IPT-PQ-C2 rather than Y'CbCr, and
    /// the RPU that carries the reshaping curves is not something a plain
    /// decoder applies. See `dolby5_to_linear` for what is approximated away.
    Dolby5,
}

/// Which primaries the linear RGB coming out of the conversion is in.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Primaries {
    Bt709,
    Bt2020,
}

/// ITU reference white: what a correctly graded HDR frame puts a sheet of paper
/// at, and therefore what becomes white on an SDR thumbnail. Applies to PQ and
/// HLG, whose code values mean nits.
const DIFFUSE_WHITE: f32 = 203.0 / 10_000.0;

/// How much brighter a start-screen card of an HDR film is than the SDR picture mpv makes of it. mpv
/// (libplacebo) puts SDR white at 203 nits; a studio's SDR grade of the same film is mastered for 100, so
/// the scene below its highlights comes out about half as bright as that grade, and beside the HDR picture
/// it reads as a pale copy. Measured on five scenes of one episode released both as HDR10 and as SDR: the
/// mean difference from the SDR release falls from 5-15 levels of 255 to 2-3 with this gain. The hover
/// previews do not take it: they stand beside a picture mpv drew.
pub const CARD_GAIN: f32 = 203.0 / 100.0;

/// The black a PQ card is raised to, as light (0.05 nits): mpv lifts the shadows when it fits a film into
/// SDR's contrast, and a card decoded here without it comes out darker than a captured one. Fitted on the
/// same five scenes: 3 levels of 255 from the SDR release, 9 without it, 15 before the gain.
const CARD_BLACK: f32 = 0.05 / 10_000.0;

/// The linear level the shoulder of `lift_for_card` starts at; below it the gain is plain.
const CARD_KNEE: f32 = 0.5;

/// A pixel of mpv's SDR picture of an HDR frame (sRGB, 0-1), brightened for a card (`CARD_GAIN`). The gain
/// is taken from the largest channel and applied to all three, so the hue stays; light the gain would put
/// above the knee rolls off to white, which stays white.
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

/// The same anchor for a Dolby Vision profile 5 base layer, which is a fitted
/// number rather than a standard one: its levels only mean nits once the RPU
/// has reshaped them, and a plain decoder never does that.
///
/// Fitted against the player's own output — mpv renders these files correctly
/// through libplacebo — on four scenes of one episode spanning the range worth
/// spanning: a sunlit park, a warm interior, a dim greenhouse and a near-black
/// night exterior. Reading a profile 5 frame at 203 like PQ renders that
/// interior almost black; the robe that carries the scene measures **2.9 nits**
/// in this signal.
///
/// **60 rather than the 40 the screenshots alone gave**, which is worth
/// recording because it says what the fitting can and cannot settle: a still
/// compared side by side gets the *hue* exact and leaves half a stop of
/// brightness inside the noise, and half a stop is precisely what reads as "a
/// bit bright" once the previews are in front of somebody in the player. The
/// number is a knob, not a derivation — one constant, and raising it darkens
/// everything by the same amount, which is the point of anchoring per file
/// rather than per frame.
const DOLBY_WHITE: f32 = 60.0 / 10_000.0;

/// How far above white the roll-off reaches before it clips, in units of white.
/// Extended Reinhard: highlights compress instead of turning into flat patches,
/// which on a thumbnail is the difference between a lamp and a white blob.
const HIGHLIGHT_HEADROOM: f32 = 4.0;

/// SMPTE ST 2084 (PQ) EOTF. Input is the encoded value, output is luminance
/// with 1.0 = 10 000 nits.
pub fn pq_eotf(v: f32) -> f32 {
    const M1: f32 = 2610.0 / 16384.0;
    const M2: f32 = (2523.0 / 4096.0) * 128.0;
    const C1: f32 = 3424.0 / 4096.0;
    const C2: f32 = (2413.0 / 4096.0) * 32.0;
    const C3: f32 = (2392.0 / 4096.0) * 32.0;
    let p = v.max(0.0).powf(1.0 / M2);
    ((p - C1).max(0.0) / (C2 - C3 * p)).powf(1.0 / M1)
}

/// ARIB STD-B67 (HLG) EOTF, scene light, normalised the same way as `pq_eotf`
/// against a 1000-nit display — the reference HLG peak.
pub fn hlg_eotf(v: f32) -> f32 {
    const A: f32 = 0.17883277;
    const B: f32 = 1.0 - 4.0 * A;
    // `ln` is not const, and spelling the value out by hand is how a constant
    // stops matching the formula above it.
    let c = 0.5 - A * (4.0 * A).ln();
    let v = v.clamp(0.0, 1.0);
    let e = if v <= 0.5 {
        v * v / 3.0
    } else {
        (((v - c) / A).exp() + B) / 12.0
    };
    // System gamma for a 1000-nit reference display, then to the 10 000-nit
    // scale everything downstream works in.
    e.powf(1.2) * 0.1
}

/// IPT → LMS' (still PQ-encoded), the inverse of the Ebner–Fairchild matrix.
///
/// **This is IPT and not ICtCp, and the difference is not academic.** The two
/// are near neighbours — ICtCp is BT.2100's requantised descendant of IPT — and
/// the ICtCp inverse is the one every reference to "Dolby Vision uses ICtCp"
/// leads to. Fitting both against a frame whose colours are known (a
/// greenhouse the player renders green) settles it: over the bank of leaves,
/// the ICtCp inverse gives `r/g/b 0.53 / 0.27 / 0.20` — foliage rendered red —
/// while IPT gives `0.40 / 0.44 / 0.15`. The failure is not subtle once there
/// is something in frame whose colour is not negotiable, and it is invisible on
/// interiors and skin, which is exactly where it was first judged "plausible".
///
/// The plane order goes with it: `I, P, T`, so the **U plane is P** (the
/// red–green axis, where a Y'CbCr reader expects blue–yellow) and the V plane
/// is T. Reading them the ICtCp way — Ct then Cp — is a second, independent way
/// to get the same class of wrongness.
fn ipt_to_lms(i: f32, p: f32, t: f32) -> [f32; 3] {
    [
        i + 0.097_569 * p + 0.205_226 * t,
        i - 0.113_876 * p + 0.133_217 * t,
        i + 0.032_615 * p - 0.676_887 * t,
    ]
}

/// Undo the 2 % channel cross-talk Dolby mixes into LMS before encoding — the
/// "C2" in IPT-PQ-C2. It exists to keep saturated colours inside the container
/// gamut; leaving it in place tints everything.
/// The mix is `(1 − 3a)·I + a·J` (each row keeps its sum at 1, so neutral stays
/// neutral), and its inverse is `(I − a·J) / (1 − 3a)` — a **(1 − a)** on the
/// diagonal, not the (1 − 2a) that mirrors the forward matrix and is the shape
/// one writes by hand. The difference is 2 % of every channel: too small to see
/// on a thumbnail and exactly the kind of thing that then stays wrong for
/// years, which is what `crosstalk_undo_inverts_the_mix` is for.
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

/// Linear BT.2020 → linear BT.709. Values outside the smaller gamut go negative
/// and are clipped by the caller, which is the honest thing to do at this size:
/// a gamut mapper would cost more than the whole conversion.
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

/// Y'CbCr → R'G'B' for a normalised, range-corrected pixel.
///
/// Only two matrices are worth carrying: BT.2020 non-constant luminance, which
/// every HDR release uses, and BT.709 for the odd file that is PQ-tagged
/// without being BT.2020. Constant-luminance BT.2020 exists on paper and in
/// approximately no files.
fn ycbcr_to_rgb(y: f32, cb: f32, cr: f32, bt2020: bool) -> [f32; 3] {
    let (kr, kb) = if bt2020 { (0.2627, 0.0593) } else { (0.2126, 0.0722) };
    let kg = 1.0 - kr - kb;
    [
        y + 2.0 * (1.0 - kr) * cr,
        y - (2.0 * (kb * (1.0 - kb) * cb + kr * (1.0 - kr) * cr)) / kg,
        y + 2.0 * (1.0 - kb) * cb,
    ]
}

/// Dolby Vision profile 5, as far as it can be taken without the RPU.
///
/// **What is missing and why it is still worth doing.** The base layer is
/// reshaped: the RPU carries polynomial and MMR curves that map these codes
/// back to the mastered signal, and libavcodec does not apply them (libplacebo
/// does, which is why the picture is right in the player and wrong here). So
/// both the colour and the *level* of what comes out are approximations — the
/// colour a good one, once the matrix above is the right one, and the level a
/// calibration, which is what `DOLBY_WHITE` is.
fn dolby5_to_linear(i: f32, p: f32, t: f32) -> [f32; 3] {
    let lms = ipt_to_lms(i, p, t);
    let linear = [pq_eotf(lms[0]), pq_eotf(lms[1]), pq_eotf(lms[2])];
    lms_to_bt2020(undo_crosstalk(linear))
}

/// Where white sits for this frame.
///
/// **One number for the whole file, never the frame's own light.** Exposing
/// each frame from its own percentile was the first shape of this and it is
/// wrong in the way that gets reported: it hands every frame the same average
/// brightness, so a night scene comes back as a grey afternoon. Measured across
/// four scenes of one episode, the 99.5th percentile runs from 4.8 nits (jets
/// at dusk) to 95.8 (a sunlit park) — a factor of twenty, i.e. twenty times the
/// wrong gain — while what the viewer wants from a preview is precisely the
/// difference between those two scenes.
///
/// For PQ and HLG the encoded value means nits, so the anchor is the ITU
/// reference white of 203 and there is nothing to calibrate. A profile 5 base
/// layer means nothing until the RPU has reshaped it, so its anchor is fitted
/// instead — see `DOLBY_WHITE`.
fn white_point(kind: Hdr) -> f32 {
    match kind {
        Hdr::Dolby5 => DOLBY_WHITE,
        Hdr::Pq | Hdr::Hlg => DIFFUSE_WHITE,
    }
}

/// Everything above white rolls off towards `HIGHLIGHT_HEADROOM` instead of
/// clipping there.
fn expose(x: f32, white: f32) -> f32 {
    let y = x / white;
    const W2: f32 = HIGHLIGHT_HEADROOM * HIGHLIGHT_HEADROOM;
    (y * (1.0 + y / W2)) / (1.0 + y)
}

/// A whole frame of planar 16-bit YUV → packed sRGB bytes.
///
/// `planes` are Y, U, V as little-endian 16-bit samples with their own strides
/// in *samples* — for Dolby Vision that is I, P, T rather than luma and two
/// chroma difference signals, which is what `ipt_to_lms` is about.
/// `full_range` is the frame's own flag; `card` makes the picture of a start-screen
/// card (`CARD_GAIN`, `CARD_BLACK`). The output is `w * h * 3` bytes, tight.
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
    // Dolby Vision is signalled limited-range by the container as often as not,
    // and it is neither: the RPU decides. Full range is the better guess — it
    // is what the format specifies — and being wrong costs a little contrast
    // rather than the hue.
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

/// A PQ cell (`yuv444_16_to_pq`: packed PQ codes in BT.2020) → the picture of a start-screen card, with the
/// arithmetic of a card decoded from the file (`yuv444_16_to_srgb` with `card`), so a card made of the
/// storyboard is not darker in the shadows than its neighbours.
pub fn pq_to_card(rgb: &[u8]) -> Vec<u8> {
    let black = pq_oetf(CARD_BLACK);
    let mut out = Vec::with_capacity(rgb.len());
    for px in rgb.as_chunks::<3>().0 {
        let light = px.map(|v| expose(pq_eotf(black + f32::from(v) / 255.0 * (1.0 - black)), DIFFUSE_WHITE / CARD_GAIN));
        out.extend(bt2020_to_bt709(light).map(|v| (srgb_oetf(v.clamp(0.0, 1.0)) * 255.0).round() as u8));
    }
    out
}

/// A whole frame of planar 16-bit YUV → packed R'G'B' bytes **in PQ and BT.2020**: the signal mpv
/// writes for an HDR picture shown as HDR (`target-trc=pq`, `target-prim=bt.2020`, no tone mapping),
/// so a storyboard cell made from it goes onto the same layer as the preview core's exact frame and
/// the hand-over between the two changes neither brightness nor colour (ROADMAP-v2 V2-12, step 5).
///
/// - **PQ in BT.2020** (HDR10, and the base layer of Dolby Vision 7 and 8) is only the matrix: the
///   code values already are what the layer is tagged with, and nothing is linearised.
/// - **PQ in BT.709**, **HLG** and **Dolby Vision profile 5** go through linear light: HLG with its
///   1000-nit system gamma, as `hlg_eotf` reads it and as mpv converts it to PQ; profile 5 with the
///   same calibration as the SDR path (`DOLBY_WHITE` lands on 203 nits), so it is no more and no less
///   approximate than the SDR cell it stands in for.
///
/// Eight bits of PQ step about four times as coarsely as the ten mpv writes, so the rounding is
/// dithered (a 4x4 ordered pattern): a sky then reads as grain at this size, not as bands.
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

    /// The two ends and the reference point of the PQ curve, from ST 2084
    /// itself: these are what every later step is measured against, so an
    /// arithmetic slip here would quietly mis-expose every HDR preview.
    #[test]
    fn pq_hits_its_reference_levels() {
        assert!(pq_eotf(0.0).abs() < 1e-6);
        assert!((pq_eotf(1.0) - 1.0).abs() < 1e-3);
        // 0.5081 is the ST 2084 code for 100 nits, i.e. 0.01 of the 10 000-nit
        // scale everything here works in.
        assert!((pq_eotf(0.508_1) - 0.01).abs() < 5e-4, "{}", pq_eotf(0.508_1));
    }

    /// Neutral in must be neutral out, whatever the path: a grey frame that
    /// comes back tinted is precisely the bug this module exists to fix, and it
    /// is the one failure a person notices instantly.
    #[test]
    fn grey_stays_grey() {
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

    /// A card's brightening keeps black, white and the hue, is the plain gain in the shadows, and never
    /// folds: a brighter pixel stays the brighter one.
    #[test]
    fn a_card_is_lifted_without_clipping_or_folding() {
        assert_eq!(lift_for_card([0.0; 3]), [0.0; 3]);
        assert!(lift_for_card([1.0; 3]).iter().all(|v| (v - 1.0).abs() < 1e-3));
        let dark = lift_for_card([0.2, 0.1, 0.05]);
        for (v, from) in dark.iter().zip([0.2, 0.1, 0.05]) {
            assert!((srgb_eotf(*v) / srgb_eotf(from) - CARD_GAIN).abs() < 1e-2, "{dark:?}");
        }
        let greys: Vec<f32> = (0..=255).map(|i| lift_for_card([i as f32 / 255.0; 3])[0]).collect();
        assert!(greys.windows(2).all(|w| w[1] > w[0] && w[1] <= 1.0 + 1e-4));
    }

    /// A card made of a storyboard's PQ cell and one decoded from the file are the same picture: within a
    /// few levels, which is the cell's eight bits and its dither.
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

    /// The PQ curve and its inverse meet: a cell's code values are only as right as this round trip.
    #[test]
    fn pq_oetf_inverts_the_eotf() {
        for v in [0.0f32, 0.1, 0.3, 0.508_1, 0.58, 0.75, 1.0] {
            assert!((pq_oetf(pq_eotf(v)) - v).abs() < 1e-3, "{v}");
        }
    }

    /// An HDR10 cell is the file's own PQ signal: a 203-nit grey in BT.2020 comes back as the PQ code
    /// for 203 nits on all three channels, which is what mpv writes for it on an HDR layer.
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

    /// The cross-talk undo has to be the exact inverse of the mix, or every
    /// colour drifts by 2 % in a direction nobody would think to look for.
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

    /// **A dark frame has to come back dark.** This is the bug that shipped in
    /// the first version of this module: the white point was the frame's own
    /// 99.5th percentile, so a night exterior was scaled up until it looked
    /// like an overcast afternoon, and every scene of a film arrived at the
    /// same average brightness. The exposure now depends on the encoding and
    /// nothing else, which is what makes two scenes comparable.
    #[test]
    fn exposure_does_not_depend_on_the_frame() {
        let level = |nits: f32| (srgb_oetf(expose(nits / 10_000.0, DOLBY_WHITE)) * 255.0) as u8;
        // The medians of two real scenes of the calibration episode, in this
        // signal: jets at dusk against a sunlit park.
        let night = level(0.45);
        let day = level(4.94);
        // Deliberately loose, and about the *relationship* rather than the
        // level: `DOLBY_WHITE` is a calibration and will be nudged again, while
        // what must never come back is a night frame arriving at the same
        // brightness as a daylight one.
        assert!(night < 40, "a night frame came back at {night}");
        assert!(day > night + 40, "day {day} is not clear of night {night}");
    }
}
