//! The shape a local file's picture will have, read from its container's header before mpv has it.
//!
//! The window is fitted to the picture's shape, and mpv knows that shape only once its decoder has
//! opened the file — after the window is on screen. A file the player was launched with opened in
//! the default (wide) window and then moved to its own shape in view: an upright phone clip most of
//! all. The header already says it, for every container this player meets: the stream's size, its
//! sample aspect ratio and its rotation. So the page asks for it here, before the window is first
//! shown, and opens the window at that shape (`window-prefs.svelte.ts` `openAtShape`).
//!
//! Read as `container_titles` reads a title (`thumbs.rs`): `avformat_open_input` *without*
//! `avformat_find_stream_info`, which would decode packets to identify streams that the header
//! already names. Only a local path is read; a link or a torrent has no header here, and the page
//! falls back to the shape it remembered for that source, or to none.
//!
//! What is answered is what mpv's `video-params/{dw,dh}` turned by `video-params/rotate` will say
//! (`window-fit.ts` `decodedShape`), so that a window opened at it is already fitted when mpv speaks
//! and does not move again. Where the two disagree — a sample aspect ratio only the bitstream
//! carries, a rotation the viewer chose — the page's ordinary fit corrects the window once the
//! decoder's word arrives, as it did for every file before.

use ffmpeg_the_third as ffmpeg;

/// `[width, height]` of the first video stream that is not a cover picture, as it will be shown;
/// `None` for a file with no such stream, one that cannot be opened, or anything but a local path.
pub fn picture_shape(path: &str) -> Option<(u32, u32)> {
    if path.contains("://") {
        return None;
    }
    let c_path = std::ffi::CString::new(path).ok()?;
    // SAFETY: `avformat_open_input` fills a null local with a context it allocates, given a
    // NUL-terminated path and no format or options; the context is closed on every path out once it
    // is open. Streams, their codec parameters and their side data belong to the context and are
    // read before it closes; a side-data payload is read only when its size covers the matrix.
    unsafe {
        let mut ctx: *mut ffmpeg::sys::AVFormatContext = std::ptr::null_mut();
        if ffmpeg::sys::avformat_open_input(&mut ctx, c_path.as_ptr(), std::ptr::null_mut(), std::ptr::null_mut()) < 0 {
            return None;
        }
        let mut found = None;
        let n = (*ctx).nb_streams as usize;
        for i in 0..n {
            let st = *(*ctx).streams.add(i);
            // Widened on both sides: bindgen types the flag as the platform's C headers do.
            if st.is_null() || i64::from((*st).disposition) & i64::from(ffmpeg::sys::AV_DISPOSITION_ATTACHED_PIC) != 0 {
                continue;
            }
            let par = (*st).codecpar;
            if par.is_null() || (*par).codec_type != ffmpeg::sys::AVMediaType::VIDEO {
                continue;
            }
            let (w, h) = ((*par).width, (*par).height);
            if w <= 0 || h <= 0 {
                continue;
            }
            // mpv's demuxer takes the stream's ratio first and the codec parameters' after it.
            let sar = if (*st).sample_aspect_ratio.num > 0 && (*st).sample_aspect_ratio.den > 0 {
                (*st).sample_aspect_ratio
            } else {
                (*par).sample_aspect_ratio
            };
            let rotate = display_rotation(par).unwrap_or(0);
            found = shown_size(w as u32, h as u32, sar.num, sar.den, rotate);
            break;
        }
        ffmpeg::sys::avformat_close_input(&mut ctx);
        found
    }
}

/// The stream's rotation in whole quarter turns' degrees (0, 90, 180, 270), from its display
/// matrix, as mpv reads it: `av_display_rotation_get`, its sign turned, wrapped into 0..360.
///
/// # Safety
/// `par` is a live `AVCodecParameters`.
unsafe fn display_rotation(par: *const ffmpeg::sys::AVCodecParameters) -> Option<i32> {
    // SAFETY: the caller's; `coded_side_data` is an array of `nb_coded_side_data` entries, each
    // payload `size` bytes long, checked against the nine `i32` of a matrix before it is read
    // (unaligned, as the payload is a byte buffer).
    unsafe {
        let list = (*par).coded_side_data;
        let n = (*par).nb_coded_side_data;
        if list.is_null() || n <= 0 {
            return None;
        }
        for i in 0..n as usize {
            let sd = &*list.add(i);
            if sd.type_ != ffmpeg::sys::AVPacketSideDataType::DISPLAYMATRIX {
                continue;
            }
            if sd.data.is_null() || sd.size < 9 * std::mem::size_of::<i32>() {
                return None;
            }
            let m: [i32; 9] = std::ptr::read_unaligned(sd.data as *const [i32; 9]);
            return rotation_of(&m);
        }
        None
    }
}

/// `av_display_rotation_get` (libavutil/display.c) with mpv's turn of its sign, rounded to the
/// nearest quarter turn: mpv's output turns a picture only by those.
fn rotation_of(m: &[i32; 9]) -> Option<i32> {
    let fp = |v: i32| v as f64 / 65536.0;
    let s0 = fp(m[0]).hypot(fp(m[3]));
    let s1 = fp(m[1]).hypot(fp(m[4]));
    if s0 == 0.0 || s1 == 0.0 {
        return None;
    }
    let deg = -(fp(m[1]) / s1).atan2(fp(m[0]) / s0).to_degrees();
    if !deg.is_finite() {
        return None;
    }
    let quarter = ((-deg / 90.0).round() as i64).rem_euclid(4) as i32;
    Some(quarter * 90)
}

/// mpv's `mp_image_params_get_dsize`: the side the sample aspect ratio stretches grows, the other
/// stays; then a quarter turn swaps the two.
fn shown_size(w: u32, h: u32, sar_num: i32, sar_den: i32, rotate: i32) -> Option<(u32, u32)> {
    if w == 0 || h == 0 {
        return None;
    }
    let (mut dw, mut dh) = (w as u64, h as u64);
    if sar_num > 0 && sar_den > 0 {
        let (n, d) = (sar_num as u64, sar_den as u64);
        if n > d {
            dw = (dw * n / d).max(1);
        } else if d > n {
            dh = (dh * d / n).max(1);
        }
    }
    let (dw, dh) = (u32::try_from(dw).ok()?, u32::try_from(dh).ok()?);
    Some(if rotate % 180 == 90 { (dh, dw) } else { (dw, dh) })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A display matrix for `angle` degrees, in the layout `av_display_rotation_set` writes.
    fn matrix(angle: f64) -> [i32; 9] {
        let r = angle.to_radians();
        let (c, s) = (r.cos(), r.sin());
        let q = |v: f64| (v * 65536.0).round() as i32;
        [q(c), q(-s), 0, q(s), q(c), 0, 0, 0, 1 << 30]
    }

    /// Only whether a quarter turn swaps the sides decides a shape, so the tests hold that and not
    /// the direction of the turn.
    #[test]
    fn rotation_is_a_quarter_turn() {
        let turn = |a: f64| rotation_of(&matrix(a));
        assert_eq!(turn(-90.0).map(|r| r % 180), Some(90));
        assert_eq!(turn(90.0).map(|r| r % 180), Some(90));
        assert_eq!(turn(-89.7).map(|r| r % 180), Some(90));
        assert_eq!(turn(180.0), Some(180));
        assert_eq!(turn(0.0), Some(0));
        assert_eq!(turn(90.0).map(|r| (r + turn(-90.0).unwrap()) % 360), Some(0));
        assert_eq!(rotation_of(&[0; 9]), None);
    }

    #[test]
    fn shown_size_is_mpvs_display_size() {
        assert_eq!(shown_size(1920, 1080, 0, 1, 0), Some((1920, 1080)));
        assert_eq!(shown_size(1920, 1080, 1, 1, 90), Some((1080, 1920)));
        // An anamorphic DVD: 720x576 at 64:45 widens, 8:9 heightens.
        assert_eq!(shown_size(720, 576, 64, 45, 0), Some((1024, 576)));
        assert_eq!(shown_size(720, 480, 8, 9, 0), Some((720, 540)));
        assert_eq!(shown_size(1080, 1920, 1, 1, 180), Some((1080, 1920)));
        assert_eq!(shown_size(0, 1080, 1, 1, 0), None);
    }

    #[test]
    fn a_link_is_not_read() {
        assert_eq!(picture_shape("https://example.com/film.mp4"), None);
        assert_eq!(picture_shape("/no/such/file.mkv"), None);
    }
}

/// `FP_SHAPE_FILES=a.mp4:b.mkv cargo test picture_shape_files -- --ignored --nocapture`: the shape and
/// the time of each read, against real files.
#[cfg(test)]
#[test]
#[ignore]
fn picture_shape_files() {
    let files = std::env::var("FP_SHAPE_FILES").unwrap_or_default();
    for f in files.split(':').filter(|f| !f.is_empty()) {
        let t = std::time::Instant::now();
        let shape = picture_shape(f);
        println!("{f}: {shape:?} in {:.2} ms", t.elapsed().as_secs_f64() * 1000.0);
    }
}
