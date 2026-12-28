//! Thumbnails for the seekbar preview, and the start screen's posters: an FFmpeg session of its own
//! that decodes in software, and a background storyboard kept on disk (keyed by path + size +
//! mtime).
//!
//! After the seek a frame is refined by decoding forward to the exact position, but only when the
//! keyframe would repeat the neighboring cell (`frame_at`): on a long film that would be decoding
//! the whole file.
//!
//! An HDR file's cells carry a second picture, PQ in BT.2020 (`color::yuv444_16_to_pq`), drawn by
//! the host on the preview layer (`thumb_get_pq`). The rules: docs/rules/thumbnails.md.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::color;
use crate::crop;
use crate::power;
use ffmpeg::media;
use ffmpeg::software::scaling;
use ffmpeg::util::frame::video::Video;
use ffmpeg_the_third as ffmpeg;

const THUMB_WIDTH: u32 = 320;
/// The widest a poster is ever filed or decoded: a saved poster is kept at this size and every card
/// is served from it, scaled to the box the card asks for (`poster_box`).
const POSTER_WIDE: u32 = 960;
/// The narrowest box a card may ask for.
const POSTER_MIN: u32 = 64;
const JPEG_QUALITY: u8 = 78;
const MAX_BUCKETS: usize = 1000;
/// Grid cells wanted per file, before the step is clamped to [MIN_INTERVAL, MAX_INTERVAL].
const TARGET_BUCKETS: f64 = 240.0;
const MIN_INTERVAL: f64 = 0.25;
const MAX_INTERVAL: f64 = 10.0;
/// The most frames decoded forward to the exact position, for files with a pathologically long GOP.
const MAX_FORWARD_FRAMES: u32 = 900;
/// The decoder's thread ceiling. Scaled by core count it took three cores on 4K60 from playback.
const DECODE_THREADS: usize = 3;
/// Duty cycle of the background storyboard: after each cell it rests for 1/YIELD_RATIO of the time
/// that cell took, never longer than MAX_YIELD_MS. Needed even with lowered QoS.
const YIELD_RATIO: u32 = 3;
const MAX_YIELD_MS: u64 = 120;
/// On battery the storyboard rests twice as long as it works. The ceiling is raised with the ratio:
/// an expensive cell (4K HEVC) takes ~1.3 s, so on mains the 120 ms ceiling, not the ratio, sets
/// the rate, and a longer ratio alone would change nothing on the files where it matters.
const BATTERY_YIELD_MULT: u32 = 2;
const BATTERY_MAX_YIELD_MS: u64 = 2000;
/// Past this distance, decoding forward is certainly costlier than a new seek.
const MAX_CONTINUE_SECS: f64 = 6.0;
/// The same, for the exact hover preview: a keyframe seek is at most one GOP behind the target, so
/// going on forward pays off only over less than a typical GOP.
const MAX_EXACT_CONTINUE_SECS: f64 = 1.0;
const PTS_EPS: f64 = 1e-4;
/// "KTB7". The cache is keyed by the file, not by how it was decoded, so any change to how a frame
/// becomes a picture needs a bump, or old files keep the old pictures. A cache of another version
/// is not read and is made again. The header holds the source's path, by which excluding a folder
/// finds its storyboards.
const CACHE_MAGIC: u32 = 0x4B54_4237;

// ---- A budget for every read outside playback -----------------------------
//
// libavformat bounds nothing one call reads: a Matroska seek that lands in a hole of an incomplete
// download (a sparse file) resyncs byte by byte to the end, ~10.7 GiB at a full core for ~22 s.
// Every session here is opened with an interrupt callback (`ReadGuard`) that ends such a read.

/// What a session may read without one packet, for the storyboard, the hover and the black bars:
/// more than a healthy seek reads (~100 MB for a Matroska file without cues at 80 Mbit/s), while
/// zeros go by at ~500 MiB/s. Bytes, not time, so a slow disk does not cut a hover.
const STALL_BYTES: i64 = 256 << 20;
/// The same for a poster, which reads one keyframe: healthy files up to an 80 Mbit/s UHD remux read
/// 0.9–12 MB in all (`poster_smoke`).
const POSTER_STALL_BYTES: i64 = 64 << 20;
/// A poster's decode, open to frame: 19–197 ms on an NVMe disk for the same files. One past it is
/// not remembered as a failure (`poster_outcome`).
const POSTER_DEADLINE: std::time::Duration = std::time::Duration::from_millis(1500);

/// Why a guarded read was stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Trip {
    No,
    /// Too many bytes read without a packet: what a hole of zeros looks like (`STALL_BYTES`).
    Stalled,
    /// Past the deadline (`POSTER_DEADLINE`): a slow or sleeping disk as much as a bad file.
    Late,
}

/// `read`: bytes since the last packet.
fn read_budget(read: i64, stall: i64, now: std::time::Instant, deadline: Option<std::time::Instant>) -> Trip {
    if read > stall {
        Trip::Stalled
    } else if deadline.is_some_and(|d| now >= d) {
        Trip::Late
    } else {
        Trip::No
    }
}

/// The budget of one session's reads, consulted by its interrupt callback at every read of the file
/// (about every 32 KB). Once tripped it stays tripped, so the call under way unwinds.
struct ReadGuard {
    /// The context being read, null until `open_input` has allocated it.
    ctx: std::sync::atomic::AtomicPtr<ffmpeg::ffi::AVFormatContext>,
    /// `bytes_read` of the context's I/O at the last packet.
    mark: std::sync::atomic::AtomicI64,
    stall: i64,
    deadline: Option<std::time::Instant>,
    tripped: std::sync::atomic::AtomicU8,
}

impl ReadGuard {
    fn new(stall: i64, deadline: Option<std::time::Duration>) -> Arc<Self> {
        Arc::new(ReadGuard {
            ctx: std::sync::atomic::AtomicPtr::new(std::ptr::null_mut()),
            mark: std::sync::atomic::AtomicI64::new(0),
            stall,
            deadline: deadline.map(|d| std::time::Instant::now() + d),
            tripped: std::sync::atomic::AtomicU8::new(0),
        })
    }

    /// How many bytes the context's I/O has read in all; 0 before it has one.
    fn bytes_read(&self) -> i64 {
        let ctx = self.ctx.load(Ordering::Relaxed);
        if ctx.is_null() {
            return 0;
        }
        // SAFETY: `ctx` is the context this guard was installed in, set by `open_input` right after
        // allocating it and read only while it is open: by its own interrupt callback (FFmpeg's thread
        // reading it) and by its session, which owns it, between calls into it.
        unsafe {
            let pb = (*ctx).pb;
            if pb.is_null() { 0 } else { (*pb).bytes_read }
        }
    }

    /// The demuxer handed over a packet: what was read up to here was data.
    fn progress(&self) {
        self.mark.store(self.bytes_read(), Ordering::Relaxed);
    }

    /// Bytes read since the last packet.
    fn unproductive(&self) -> i64 {
        self.bytes_read() - self.mark.load(Ordering::Relaxed)
    }

    fn tripped(&self) -> Trip {
        match self.tripped.load(Ordering::Relaxed) {
            0 => Trip::No,
            1 => Trip::Stalled,
            _ => Trip::Late,
        }
    }

    /// The callback's body: true stops the read under way, and every one after it.
    fn interrupt(&self) -> bool {
        if self.tripped() != Trip::No {
            return true;
        }
        match read_budget(self.unproductive(), self.stall, std::time::Instant::now(), self.deadline) {
            Trip::No => false,
            trip => {
                self.tripped.store(if trip == Trip::Stalled { 1 } else { 2 }, Ordering::Relaxed);
                true
            }
        }
    }
}

extern "C" fn guard_interrupt(opaque: *mut std::ffi::c_void) -> std::ffi::c_int {
    // SAFETY: `opaque` is the `ReadGuard` `open_input` installed, which the session keeps alive (an
    // `Arc` dropped after the context). It does not panic, and a panic must not cross into C anyway.
    let guard = unsafe { &*(opaque as *const ReadGuard) };
    std::ffi::c_int::from(guard.interrupt())
}

/// `ffmpeg::format::input` with `guard` as the context's interrupt callback from before the file is
/// opened, so probing and reading the header are under it too. The caller keeps `guard` alive for as
/// long as the context (`ThumbSession::guard`; a local outliving the context in `keyframe_gap`).
fn open_input(path: &str, guard: &Arc<ReadGuard>) -> Result<ffmpeg::format::context::Input, ffmpeg::Error> {
    let cpath = std::ffi::CString::new(path).map_err(|_| ffmpeg::Error::InvalidData)?;
    // SAFETY: the context is allocated here and either handed to `Input`, which closes it, or freed by
    // `avformat_open_input` on failure (or closed below when the stream info fails). The callback's
    // opaque pointer stays valid as long as `guard` does (the caller's promise above).
    unsafe {
        let mut ps = ffmpeg::ffi::avformat_alloc_context();
        if ps.is_null() {
            return Err(ffmpeg::Error::Unknown);
        }
        (*ps).interrupt_callback = ffmpeg::ffi::AVIOInterruptCB {
            callback: Some(guard_interrupt),
            opaque: Arc::as_ptr(guard) as *mut std::ffi::c_void,
        };
        guard.ctx.store(ps, Ordering::Relaxed);
        let r = ffmpeg::ffi::avformat_open_input(&mut ps, cpath.as_ptr(), std::ptr::null(), std::ptr::null_mut());
        if r < 0 {
            guard.ctx.store(std::ptr::null_mut(), Ordering::Relaxed);
            return Err(ffmpeg::Error::from(r));
        }
        let r = ffmpeg::ffi::avformat_find_stream_info(ps, std::ptr::null_mut());
        if r < 0 {
            guard.ctx.store(std::ptr::null_mut(), Ordering::Relaxed);
            ffmpeg::ffi::avformat_close_input(&mut ps);
            return Err(ffmpeg::Error::from(r));
        }
        guard.progress();
        Ok(ffmpeg::format::context::Input::wrap(ps))
    }
}

struct ThumbSession {
    ictx: ffmpeg::format::context::Input,
    decoder: ffmpeg::decoder::Video,
    /// The last successfully decoded frame and its position in seconds.
    frame: Video,
    /// Receiver for `avcodec_receive_frame`, which unrefs its frame before any check: decoding
    /// straight into `frame` would lose it at EOF.
    scratch: Video,
    has_frame: bool,
    cur_pts: Option<f64>,
    /// `send_eof` has been sent — no new packets may follow (reset by a seek).
    eof_sent: bool,
    /// The file's GOP is longer than the grid step, so the storyboard decodes linearly instead of
    /// seeking to the same GOP for every cell.
    refine_mode: bool,
    scaler: Option<(ffmpeg::format::Pixel, u32, u32, scaling::Context)>,
    /// How this file's color is encoded, when swscale cannot be trusted with
    /// it. `None` is the ordinary SDR case and the fast path; see `color.rs`.
    hdr: Option<color::Hdr>,
    stream_index: usize,
    time_base: f64,
    start_offset: f64,
    out_w: u32,
    out_h: u32,
    /// A session of the storyboard's or of a hover's: an HDR frame is also made into a PQ cell.
    cells: bool,
    /// The frame is for a start-screen card (`for_card`): an HDR one is brightened.
    card: bool,
    /// The PQ cell of the last frame encoded, when `cells` and the file is HDR: taken by the caller.
    pq: Option<Vec<u8>>,
    pq_rgb: Option<Vec<u8>>,
    /// The budget of this session's reads (`ReadGuard`): the interrupt callback of `ictx` points
    /// into it, so it is declared after `ictx` and dropped after the context is closed.
    guard: Arc<ReadGuard>,
    /// The last error of a packet read other than the end of the file (`poster_read_error`).
    read_error: Option<ffmpeg::Error>,
    /// What `ictx` reads through when that is not a file of its own (`Stretch`): declared after it, so
    /// dropped after it.
    _keep: Option<crate::torrent::present::Keep>,
    /// The picture's keyframes, time and byte, for a transport stream (`Stretch`): FFmpeg's seek by time lands on any
    /// packet there, and what is decoded is the next keyframe, or in a short stretch nothing.
    keys: Vec<(f64, i64)>,
}

// SAFETY: the FFmpeg contexts inside hold raw pointers, which is all that
// keeps them from being `Send`; FFmpeg ties none of them to a thread (no
// thread-local state), and every use goes through the `Mutex` in
// `ThumbInner`, so a session moves between threads but is never used from
// two at once.
unsafe impl Send for ThumbSession {}

impl Drop for ThumbSession {
    /// The guard may outlive the context (the poster's caller reads why it tripped), so it must not
    /// point into a closed one. Runs before the fields drop, while `ictx` is open.
    fn drop(&mut self) {
        self.guard.ctx.store(std::ptr::null_mut(), Ordering::Relaxed);
    }
}

impl ThumbSession {
    fn open(path: &str) -> Result<Self, String> {
        Self::open_width(path, THUMB_WIDTH)
    }

    fn open_width(path: &str, width: u32) -> Result<Self, String> {
        Self::open_fit(path, width, u32::MAX)
    }

    /// A session whose frames fit inside `max_w` × `max_h`, keeping the picture's shape, under the
    /// storyboard's and the hover's budget (`STALL_BYTES`, no deadline).
    fn open_fit(path: &str, max_w: u32, max_h: u32) -> Result<Self, String> {
        let guard = ReadGuard::new(STALL_BYTES, None);
        let ictx = open_input(path, &guard).map_err(|e| format!("open: {e}"))?;
        Self::from_input(ictx, max_w, max_h, &guard)
    }

    /// `guard` is borrowed, and cloned into the session only once it is made: on an early error
    /// `ictx` closes here while the caller's guard is still alive.
    fn from_input(ictx: ffmpeg::format::context::Input, max_w: u32, max_h: u32, guard: &Arc<ReadGuard>) -> Result<Self, String> {
        let stream = ictx
            .streams()
            .best(media::Type::Video)
            .ok_or("no video stream")?;
        let stream_index = stream.index();
        let tb = stream.time_base();
        let time_base = tb.numerator() as f64 / tb.denominator() as f64;
        let start_offset = {
            let st = stream.start_time();
            if st == i64::MIN {
                0.0
            } else {
                st as f64 * time_base
            }
        };
        let mut dec_ctx = ffmpeg::codec::context::Context::from_parameters(stream.parameters())
            .map_err(|e| format!("codec ctx: {e}"))?;
        // Refining can decode a whole GOP, so threads pay off, but strictly bounded.
        dec_ctx.set_threading(ffmpeg::codec::threading::Config {
            kind: ffmpeg::codec::threading::Type::Frame,
            count: DECODE_THREADS,
        });
        let decoder = dec_ctx
            .decoder()
            .video()
            .map_err(|e| format!("decoder: {e}"))?;
        let (vw, vh) = (decoder.width().max(1), decoder.height().max(1));
        // An anamorphic stream (SAR != 1:1) is measured by its display width.
        let sar = decoder.aspect_ratio();
        let disp_w = if sar.numerator() > 0 && sar.denominator() > 0 {
            vw as f64 * sar.numerator() as f64 / sar.denominator() as f64
        } else {
            vw as f64
        };
        let (out_w, out_h) = fit_even(disp_w, vh as f64, max_w, max_h);
        let hdr = Self::detect_hdr(&stream, &decoder);
        Ok(ThumbSession {
            ictx,
            decoder,
            frame: Video::empty(),
            scratch: Video::empty(),
            has_frame: false,
            cur_pts: None,
            eof_sent: false,
            refine_mode: false,
            scaler: None,
            hdr,
            stream_index,
            time_base,
            start_offset,
            out_w,
            out_h,
            cells: false,
            card: false,
            pq: None,
            pq_rgb: None,
            guard: Arc::clone(guard),
            read_error: None,
            _keep: None,
            keys: Vec::new(),
        })
    }

    /// A start-screen card's session: an HDR frame is made as bright as a captured one (`color::CARD_GAIN`).
    fn for_card(mut self) -> Self {
        self.card = true;
        self
    }

    /// The storyboard's and the hover's session: HDR frames get their PQ cell too.
    fn with_cells(mut self) -> Self {
        self.cells = true;
        self
    }

    /// The color path in `color.rs`, or `None` for swscale. Dolby Vision is asked first: a profile
    /// 5 stream carries no color tags at all. Only profiles 5 and 4 are IPT; 7 and 8 have an HDR10
    /// base layer, which its transfer characteristic answers for.
    fn detect_hdr(
        stream: &ffmpeg::format::stream::Stream,
        decoder: &ffmpeg::decoder::Video,
    ) -> Option<color::Hdr> {
        if matches!(dolby_profile(stream), Some(4) | Some(5)) {
            return Some(color::Hdr::Dolby5);
        }
        use ffmpeg::util::color::TransferCharacteristic as Trc;
        match decoder.color_transfer_characteristic() {
            Trc::SMPTE2084 => Some(color::Hdr::Pq),
            Trc::ARIB_STD_B67 => Some(color::Hdr::Hlg),
            _ => None,
        }
    }

    fn next_video_packet(&mut self) -> Option<ffmpeg::Packet> {
        for res in self.ictx.packets() {
            let (stream, packet) = match res {
                Ok(read) => read,
                Err(e) => {
                    self.read_error = Some(e);
                    return None;
                }
            };
            // A packet of any stream is the demuxer making progress (`ReadGuard`).
            self.guard.progress();
            if stream.index() == self.stream_index {
                return Some(packet);
            }
        }
        None
    }

    fn seek_to_keyframe(&mut self, pos: f64) -> Result<(), String> {
        let at = pos + self.start_offset;
        if let Some((_, byte)) = self.keys.iter().rev().find(|(t, _)| *t <= at + PTS_EPS).or(self.keys.first()) {
            // SAFETY: the open context of this session; the seek drops what it had read ahead.
            let done = unsafe { ffmpeg::ffi::av_seek_frame(self.ictx.as_mut_ptr(), -1, *byte, ffmpeg::ffi::AVSEEK_FLAG_BYTE as std::ffi::c_int) };
            if done < 0 {
                return Err(format!("seek: {}", ffmpeg::Error::from(done)));
            }
            self.decoder.flush();
            self.eof_sent = false;
            self.cur_pts = None;
            return Ok(());
        }
        let ts = (at.max(0.0) * ffmpeg::ffi::AV_TIME_BASE as f64) as i64;
        // Inclusive: with `..ts` avformat_seek_file refuses the call with EPERM. A failed seek's
        // error is kept too, to tell a failing disk from a file that cannot be sought
        // (`poster_read_error`).
        self.ictx.seek(ts, ..=ts).map_err(|e| keep_read_error(&mut self.read_error, e, "seek"))?;
        self.decoder.flush();
        self.eof_sent = false;
        self.cur_pts = None;
        Ok(())
    }

    /// Decodes the next frame into `self.frame` (false means the stream ended).
    fn decode_next(&mut self) -> Result<bool, String> {
        loop {
            if self.decoder.receive_frame(&mut self.scratch).is_ok() {
                std::mem::swap(&mut self.frame, &mut self.scratch);
                self.has_frame = true;
                // Without PTS (broken or raw streams) there is nothing to refine by, and the
                // thumbnail stays a keyframe.
                self.cur_pts = self
                    .frame
                    .timestamp()
                    .or(self.frame.pts())
                    .map(|ts| ts as f64 * self.time_base - self.start_offset);
                return Ok(true);
            }
            if self.eof_sent {
                return Ok(false);
            }
            match self.next_video_packet() {
                Some(packet) => self
                    .decoder
                    .send_packet(&packet)
                    .map_err(|e| format!("send_packet: {e}"))?,
                None => {
                    // Threaded decoding lags by thread_count frames, still to be drained.
                    let _ = self.decoder.send_eof();
                    self.eof_sent = true;
                }
            }
        }
    }

    /// The frame at `target` (`interval` is the thumbnail grid step): (pts, JPEG).
    fn frame_at(&mut self, target: f64, interval: f64) -> Result<(f64, Vec<u8>), String> {
        // The storyboard runs forward: in a long GOP a little behind the target, decoding on is
        // cheaper than a seek that decodes the same GOP from its start.
        let continue_forward = self.refine_mode
            && self.cur_pts.is_some_and(|cur| {
                target >= cur - PTS_EPS && target - cur <= interval.min(MAX_CONTINUE_SECS) + PTS_EPS
            });

        let mut refine = true;
        if !continue_forward {
            self.seek_to_keyframe(target)?;
            if !self.decode_next()? {
                return Err("no frame decoded".into());
            }
            // A keyframe nearer than the grid step is already this cell's alone; on a long film the
            // 10 s step is usually longer than the GOP.
            refine = target - self.cur_pts.unwrap_or(0.0) >= interval - PTS_EPS;
            self.refine_mode = refine;
        }
        if refine {
            let mut budget = MAX_FORWARD_FRAMES;
            while budget > 0 && self.cur_pts.is_some_and(|p| p < target - PTS_EPS) {
                budget -= 1;
                // A frame is already in hand: an error or EOF means stop, not lose it.
                if !self.decode_next().unwrap_or(false) {
                    break;
                }
            }
        }
        let jpeg = self.encode_current()?;
        Ok((self.cur_pts.unwrap_or(0.0), jpeg))
    }

    /// The frame at exactly `pos`, for a cursor at rest: the cell's frame is up to half a step away
    /// and often of another scene (docs/rules/thumbnails.md). It must not touch `refine_mode`, or a
    /// hover would push the whole background pass into linear decoding.
    fn frame_exact_at(&mut self, pos: f64) -> Result<(f64, Vec<u8>), String> {
        self.land_exact(pos)?;
        let jpeg = self.encode_current()?;
        Ok((self.cur_pts.unwrap_or(0.0), jpeg))
    }

    /// Decodes up to the first frame at or past `pos`, and no further.
    fn land_exact(&mut self, pos: f64) -> Result<(), String> {
        let pos = pos.max(0.0);
        let can_continue = self
            .cur_pts
            .is_some_and(|cur| pos >= cur - PTS_EPS && pos - cur <= MAX_EXACT_CONTINUE_SECS);
        if !can_continue {
            self.seek_to_keyframe(pos)?;
            if !self.decode_next()? {
                return Err("no frame decoded".into());
            }
        }
        let mut budget = MAX_FORWARD_FRAMES;
        while budget > 0 && self.cur_pts.is_some_and(|p| p < pos - PTS_EPS) {
            budget -= 1;
            if !self.decode_next().unwrap_or(false) {
                break;
            }
        }
        Ok(())
    }

    /// The current frame at the thumbnail size, packed tight (the scaler's rows are padded).
    fn scaled_rgb(&mut self) -> Result<Vec<u8>, String> {
        if !self.has_frame {
            return Err("no frame decoded".into());
        }
        let fmt = self.frame.format();
        let (fw, fh) = (self.frame.width(), self.frame.height());
        // For HDR swscale only resizes: 16-bit planar YUV involves no matrix, and `color.rs` does
        // the rest.
        let target = match self.hdr {
            Some(_) => ffmpeg::format::Pixel::YUV444P16LE,
            None => ffmpeg::format::Pixel::RGB24,
        };
        let rebuild = match &self.scaler {
            Some((sf, sw, sh, _)) => *sf != fmt || *sw != fw || *sh != fh,
            None => true,
        };
        if rebuild {
            let mut ctx = scaling::Context::get(
                fmt,
                fw,
                fh,
                target,
                self.out_w,
                self.out_h,
                // heavy downscale (4K -> 320px): FAST_BILINEAR is far cheaper
                scaling::Flags::FAST_BILINEAR,
            )
            .map_err(|e| format!("scaler: {e}"))?;
            if self.hdr.is_none() {
                set_sdr_colorspace(&mut ctx, &self.frame);
            }
            self.scaler = Some((fmt, fw, fh, ctx));
        }
        let mut out = Video::empty();
        self.scaler
            .as_mut()
            .unwrap()
            .3
            .run(&self.frame, &mut out)
            .map_err(|e| format!("scale: {e}"))?;

        let (w, h) = (self.out_w as usize, self.out_h as usize);
        if let Some(kind) = self.hdr {
            // The planes are 16-bit samples, and `data()` and the stride are in bytes.
            let plane = |i: usize| -> (&[u16], usize) {
                let bytes = out.data(i);
                let s = out.stride(i) / 2;
                let n = s * h;
                // SAFETY: the plane's own bytes, borrowed from `out` for as long
                // as the slice lives; FFmpeg aligns every plane to far more
                // than two bytes, and the length is clamped to the whole
                // samples the plane holds.
                let words =
                    unsafe { std::slice::from_raw_parts(bytes.as_ptr() as *const u16, n.min(bytes.len() / 2)) };
                (words, s)
            };
            let (y, sy) = plane(0);
            let (u, su) = plane(1);
            let (v, sv) = plane(2);
            let primaries = match self.frame.color_primaries() {
                ffmpeg::util::color::Primaries::BT709 => color::Primaries::Bt709,
                _ => color::Primaries::Bt2020,
            };
            let full = self.frame.color_range() == ffmpeg::util::color::Range::JPEG;
            self.pq_rgb = self.cells.then(|| color::yuv444_16_to_pq([y, u, v], [sy, su, sv], w, h, kind, primaries, full));
            return Ok(color::yuv444_16_to_srgb(
                [y, u, v],
                [sy, su, sv],
                w,
                h,
                kind,
                primaries,
                full,
                self.card,
            ));
        }
        let stride = out.stride(0);
        let row = w * 3;
        let data = out.data(0);
        let mut tight = Vec::with_capacity(row * h);
        for y in 0..h {
            tight.extend_from_slice(&data[y * stride..y * stride + row]);
        }
        Ok(tight)
    }

    fn encode_current(&mut self) -> Result<Vec<u8>, String> {
        self.pq_rgb = None;
        let tight = self.scaled_rgb()?;
        let jpeg = jpeg_of(&tight, self.out_w, self.out_h)?;
        self.pq = match self.pq_rgb.take() {
            Some(rgb) => Some(jpeg_of(&rgb, self.out_w, self.out_h)?),
            None => None,
        };
        Ok(jpeg)
    }
}

/// A frame's brightness at `TINY_W` × `TINY_H`.
pub(crate) type Tiny = Vec<u8>;
const TINY_W: u32 = 48;
const TINY_H: u32 = 27;

/// The filmstrip's own session (filmstrip.rs).
pub(crate) struct StripSession {
    session: ThumbSession,
    tiny: Option<(ffmpeg::format::Pixel, u32, u32, scaling::Context)>,
}

// SAFETY: as for `ThumbSession`: a raw pointer FFmpeg ties to no thread (the scaler's), used only through the
// `Mutex` in filmstrip.rs.
unsafe impl Send for StripSession {}

impl StripSession {
    pub(crate) fn open(path: &str) -> Result<Self, String> {
        Ok(StripSession { session: ThumbSession::open(path)?, tiny: None })
    }

    /// Its reads ran out of budget: the input refuses every read from then on.
    pub(crate) fn spent(&self) -> bool {
        self.session.guard.tripped() != Trip::No
    }

    /// The time of the frame decoded last.
    pub(crate) fn at(&self) -> Option<f64> {
        self.session.cur_pts
    }

    pub(crate) fn frame(&mut self, pos: f64) -> Result<Vec<u8>, String> {
        let (pts, jpeg) = self.session.frame_exact_at(pos)?;
        Ok(respond(pts, &jpeg))
    }

    /// The first frame at or past `pos`, to compare the next ones with; `None` past the film's last.
    pub(crate) fn start(&mut self, pos: f64) -> Result<Option<(f64, Tiny)>, String> {
        self.session.land_exact(pos)?;
        if self.session.cur_pts.is_some_and(|at| at < pos - PTS_EPS) {
            // The end, or a keyframe too far back for `MAX_FORWARD_FRAMES`: decoding on from there would be the
            // whole way again for each piece.
            return if self.session.decode_next()? { Err("the piece is too far from its keyframe".into()) } else { self.ended() };
        }
        self.read().map(Some)
    }

    /// The frame after it; `None` at the film's end.
    pub(crate) fn next(&mut self) -> Result<Option<(f64, Tiny)>, String> {
        if !self.session.decode_next()? {
            return self.ended();
        }
        self.read().map(Some)
    }

    /// No more frames: the film's end, unless its reads were stopped or failed.
    fn ended<T>(&mut self) -> Result<Option<T>, String> {
        if self.spent() {
            return Err("the film's reads ran out of budget".into());
        }
        self.session.read_error.take().map_or(Ok(None), |e| Err(format!("read: {e}")))
    }

    fn read(&mut self) -> Result<(f64, Tiny), String> {
        let at = self.session.cur_pts.ok_or("a frame with no time")?;
        let frame = &self.session.frame;
        let (fmt, w, h) = (frame.format(), frame.width(), frame.height());
        if !self.tiny.as_ref().is_some_and(|(f, tw, th, _)| *f == fmt && *tw == w && *th == h) {
            let ctx = scaling::Context::get(fmt, w, h, ffmpeg::format::Pixel::GRAY8, TINY_W, TINY_H, scaling::Flags::FAST_BILINEAR)
                .map_err(|e| format!("scaler: {e}"))?;
            self.tiny = Some((fmt, w, h, ctx));
        }
        let mut out = Video::empty();
        let (_, _, _, ctx) = self.tiny.as_mut().ok_or("no scaler")?;
        ctx.run(frame, &mut out).map_err(|e| format!("scale: {e}"))?;
        let (stride, row) = (out.stride(0), TINY_W as usize);
        let data = out.data(0);
        let tiny = (0..TINY_H as usize).flat_map(|y| data[y * stride..y * stride + row].iter().copied()).collect();
        Ok((at, tiny))
    }
}

/// A PQ cell is a JPEG too: its bytes are PQ code values, which only the preview layer reads.
fn jpeg_of(rgb: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode(rgb, w, h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("jpeg: {e}"))?;
    Ok(jpeg)
}

/// The Dolby Vision profile this stream declares, if any. FFmpeg 8 keeps stream side data on the
/// codec parameters (`coded_side_data`); the crate's `Stream::side_data` reads the old field and
/// finds nothing. The payload is an `AVDOVIDecoderConfigurationRecord`, not the raw box.
fn dolby_profile(stream: &ffmpeg::format::stream::Stream) -> Option<u8> {
    /// `dovi_meta.h` is outside the sys crate's bindings. The order is fixed by the Dolby
    /// specification; the size check below keeps the read safe if FFmpeg grows the struct.
    #[repr(C)]
    struct DoviRecord {
        version_major: u8,
        version_minor: u8,
        profile: u8,
        level: u8,
        rpu_present: u8,
        el_present: u8,
        bl_present: u8,
        bl_signal_compatibility_id: u8,
        md_compression: u8,
    }
    // SAFETY: the stream's codec parameters, alive while `stream` is borrowed;
    // `coded_side_data` is an array of `nb_coded_side_data` entries, each
    // payload `size` bytes long — checked against the record before it is
    // read, and the record is all `u8`, so any alignment does.
    unsafe {
        let par = stream.parameters();
        let par = par.as_ptr();
        if par.is_null() {
            return None;
        }
        let list = (*par).coded_side_data;
        let n = (*par).nb_coded_side_data;
        if list.is_null() || n <= 0 {
            return None;
        }
        for i in 0..n as isize {
            let sd = &*list.offset(i);
            if sd.type_ != ffmpeg::sys::AVPacketSideDataType::DOVI_CONF {
                continue;
            }
            if sd.data.is_null() || sd.size < std::mem::size_of::<DoviRecord>() {
                return None;
            }
            return Some((*(sd.data as *const DoviRecord)).profile);
        }
        None
    }
}

/// Tell swscale the frame's color: by default it takes BT.601 for everything, up to 32/255 out in
/// green on a BT.2020 frame. The destination is RGB, so full range; a failure leaves the default
/// and is not reported.
fn set_sdr_colorspace(ctx: &mut scaling::Context, frame: &Video) {
    use ffmpeg::util::color::{Range, Space};
    let src = match frame.color_space() {
        Space::BT709 => ffmpeg::sys::SWS_CS_ITU709,
        Space::BT2020NCL | Space::BT2020CL => ffmpeg::sys::SWS_CS_BT2020,
        Space::SMPTE240M => ffmpeg::sys::SWS_CS_SMPTE240M,
        Space::FCC => ffmpeg::sys::SWS_CS_FCC,
        Space::BT470BG | Space::SMPTE170M => ffmpeg::sys::SWS_CS_ITU601,
        // Unspecified: common for SD and anything hand-muxed, and BT.709 is the likelier guess.
        _ => ffmpeg::sys::SWS_CS_ITU709,
    };
    let full = i32::from(frame.color_range() == Range::JPEG);
    // SAFETY: a live scaler context borrowed mutably for the call, and the
    // coefficient tables `sws_getCoefficients` returns, static in libswscale.
    unsafe {
        let coeff = ffmpeg::sys::sws_getCoefficients(src);
        let dst = ffmpeg::sys::sws_getCoefficients(ffmpeg::sys::SWS_CS_ITU709);
        ffmpeg::sys::sws_setColorspaceDetails(
            ctx.as_mut_ptr(),
            coeff,
            full,
            dst,
            1,
            0,
            1 << 16,
            1 << 16,
        );
    }
}

struct ThumbInner {
    path: String,
    session: Option<ThumbSession>,
    interval: f64,
    /// 0 until `thumb_start` has run; keeps rounding from addressing a cell past the end.
    duration: f64,
    /// bucket -> (pts, jpeg)
    thumbs: HashMap<u32, (f64, Vec<u8>)>,
    /// bucket -> the cell's PQ picture, for an HDR file only (`color::yuv444_16_to_pq`).
    pq: HashMap<u32, Vec<u8>>,
    cache_file: Option<PathBuf>,
    /// `cache_epoch()` when `cache_file` was chosen: a clear of the cache since
    /// then revokes saving this storyboard (`commit_cache_write`).
    epoch: u64,
    dirty: bool,
    /// Which opening of a link the cells are of (`link_grid`); 0 for a file.
    link: u64,
}

impl Default for ThumbInner {
    fn default() -> Self {
        ThumbInner {
            path: String::new(),
            session: None,
            interval: 5.0,
            duration: 0.0,
            thumbs: HashMap::new(),
            pq: HashMap::new(),
            cache_file: None,
            epoch: 0,
            dirty: false,
            link: 0,
        }
    }
}

#[derive(Default)]
pub struct ThumbState {
    inner: Arc<Mutex<ThumbInner>>,
    generation: Arc<AtomicU64>,
    /// Number of pending hover requests: background generation yields to them.
    pending: Arc<AtomicU64>,
}

/// How far apart `path`'s keyframes are, s, from the container's index, without decoding. The one
/// seek to the middle makes Matroska read its cues. `None` for a file with no index (a raw stream,
/// a transport stream): the preview's Auto takes it as ordinary.
pub fn keyframe_gap(path: &str) -> Option<f64> {
    // Declared before the context, so dropped after it (`open_input`).
    let guard = ReadGuard::new(STALL_BYTES, None);
    let mut ictx = open_input(path, &guard).ok()?;
    let (index, time_base) = {
        let stream = ictx.streams().best(media::Type::Video)?;
        let tb = stream.time_base();
        (stream.index(), tb.numerator() as f64 / tb.denominator().max(1) as f64)
    };
    let middle = ictx.duration().max(0) / 2;
    // ..=ts (inclusive), as every seek here: an exclusive bound is refused with EPERM.
    let _ = ictx.seek(middle, ..=middle);
    let mut times = Vec::new();
    // SAFETY: the stream belongs to `ictx`, alive for the whole block, and each entry is read before
    // the next call that takes the stream.
    unsafe {
        let st = *(*ictx.as_ptr()).streams.add(index);
        for i in 0..ffmpeg::ffi::avformat_index_get_entries_count(st) {
            let e = ffmpeg::ffi::avformat_index_get_entry(st, i);
            if !e.is_null() && (*e).flags() & ffmpeg::ffi::AVINDEX_KEYFRAME != 0 {
                times.push((*e).timestamp as f64 * time_base);
            }
        }
    }
    if std::env::var_os("FPUI_PREVIEW_LOG").is_some() {
        eprintln!("[fpui preview] keyframes in the index of stream {index}: {} (first {:?})", times.len(), times.iter().take(6).collect::<Vec<_>>());
    }
    crate::preview_verdict::keyframe_gap(&mut times)
}

static STATE: std::sync::OnceLock<ThumbState> = std::sync::OnceLock::new();

/// One per process.
pub fn state() -> &'static ThumbState {
    STATE.get_or_init(ThumbState::default)
}

/// On macOS the log level caps mpv's libav messages too: it is the same dylib
/// (docs/rules/thumbnails.md).
pub fn init() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = ffmpeg::init();
        ffmpeg::util::log::set_level(ffmpeg::util::log::Level::Error);
        sweep_leftovers();
    });
}

fn cache_dir() -> PathBuf {
    crate::commands::cache_dir()
}

fn lock(arc: &Arc<Mutex<ThumbInner>>) -> MutexGuard<'_, ThumbInner> {
    arc.lock().unwrap_or_else(|p| p.into_inner())
}

// ---- Private paths --------------------------------------------------------
// Folders inside which the player leaves no traces on disk. A static, since the check is needed
// deep in the cache layer.

#[derive(Default, Clone)]
pub(crate) struct PrivacyState {
    /// History is off entirely — everything is private, folders are not consulted.
    pub(crate) all: bool,
    /// The excluded folders.
    pub(crate) roots: Vec<String>,
    /// The allowed folders: empty is no whitelist. With one, only what is inside them is kept.
    pub(crate) allowed: Vec<String>,
    /// With a whitelist: links, which are in no folder, are kept too.
    pub(crate) links: bool,
    /// Where torrents are downloaded to, by which a torrent is judged under a whitelist; empty
    /// while the page does not know it.
    pub(crate) torrent_root: String,
}

static PRIVACY: std::sync::OnceLock<Mutex<PrivacyState>> = std::sync::OnceLock::new();

fn privacy() -> &'static Mutex<PrivacyState> {
    PRIVACY.get_or_init(|| Mutex::new(PrivacyState::default()))
}

/// Whether nothing may be kept about `path`: `decide`, the mirror of `isPrivateUnder` in the page's
/// privacy.ts. `src-skathi/shared/privacy-decision.txt` holds the two to one another.
pub fn is_private(path: &str) -> bool {
    let state = privacy().lock().unwrap_or_else(|e| e.into_inner());
    decide(path, &state)
}

#[derive(Debug, PartialEq, Eq)]
enum SourceKind {
    File,
    Torrent,
    Link,
    Other,
}

/// The torrent server's stream: `http(s)://127.0.0.1:<port>/t/<40 hex>/<index>`, then `/` or the end.
fn is_torrent_stream(s: &str) -> bool {
    let rest = s
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| s.strip_prefix("https://127.0.0.1:"));
    let Some(rest) = rest else { return false };
    let port_len = rest.bytes().take_while(u8::is_ascii_digit).count();
    let Some(rest) = rest.get(port_len..).filter(|_| port_len > 0).and_then(|r| r.strip_prefix("/t/")) else {
        return false;
    };
    // `get`, not slicing: a byte 40 in the middle of a character is not a hash, and must not panic.
    let Some(hash) = rest.get(..40).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit())) else {
        return false;
    };
    let Some(rest) = rest[hash.len()..].strip_prefix('/') else { return false };
    let index_len = rest.bytes().take_while(u8::is_ascii_digit).count();
    index_len > 0 && (rest.len() == index_len || rest.as_bytes()[index_len] == b'/')
}

/// What kind of source this is, for the privacy decision. Mirror of `sourceKind` in privacy.ts.
fn source_kind(src: &str) -> SourceKind {
    let s = src.trim();
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("torrent:") || lower.starts_with("magnet:") || is_torrent_stream(&lower) {
        return SourceKind::Torrent;
    }
    let b = s.as_bytes();
    let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/');
    if lower.starts_with("file:") || s.starts_with('/') || s.starts_with('\\') || drive {
        return SourceKind::File;
    }
    let scheme_len = b
        .iter()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'.' | b'-'))
        .count();
    if scheme_len > 0 && b[0].is_ascii_alphabetic() && b.get(scheme_len) == Some(&b':') {
        return SourceKind::Link;
    }
    SourceKind::Other
}

/// Whether `src` is a torrent: its id, its loopback stream, a magnet.
pub(crate) fn is_torrent(src: &str) -> bool {
    source_kind(src) == SourceKind::Torrent
}

/// Whether the torrents' folder is inside an excluded one, or not known while any folder is
/// excluded. Stricter than `decide`, which asks about that folder only under a whitelist: nothing
/// in an excluded folder may be named to the metadata service (covers.rs).
pub(crate) fn torrent_root_excluded() -> bool {
    let state = privacy().lock().unwrap_or_else(|e| e.into_inner());
    let roots: Vec<&String> = state.roots.iter().filter(|r| !r.trim().is_empty()).collect();
    !roots.is_empty() && (state.torrent_root.trim().is_empty() || roots.iter().any(|root| path_under(&state.torrent_root, root)))
}

/// Whether any folder rule is in force, excluded or allowed: the cover lookup then names a torrent
/// only once its own folder is known to pass them (covers.rs).
pub(crate) fn folder_rules_on() -> bool {
    let state = privacy().lock().unwrap_or_else(|e| e.into_inner());
    state.roots.iter().chain(&state.allowed).any(|root| !root.trim().is_empty())
}

/// The two kinds whose name the cover lookup may send (covers.rs): a link is the site's own, and
/// anything else cannot be placed.
pub(crate) fn is_file_or_torrent(src: &str) -> bool {
    matches!(source_kind(src), SourceKind::File | SourceKind::Torrent)
}

/// `/` (or `\\`): the root of the file system, which `path_under` reads as no folder at all — right
/// for an excluded one, and for an allowed one it would refuse everything. Mirror of `isFsRoot`.
fn is_fs_root(root: &str) -> bool {
    let root = root.trim();
    !root.is_empty() && root.chars().all(|c| c == '/' || c == '\\')
}

/// A `.` or `..` segment, which `path_under` does not resolve: under a whitelist such a path is
/// refused rather than read as inside the folder it names first. Mirror of `hasDotSegment`.
fn has_dot_segment(path: &str) -> bool {
    path.replace('\\', "/").split('/').any(|segment| segment == "." || segment == "..")
}

/// Outside every allowed folder, or inside an excluded one. A `file:` URL is refused outright: a
/// percent-encoded `..` in one would pass `has_dot_segment`.
fn folder_refused(path: &str, state: &PrivacyState) -> bool {
    if has_dot_segment(path) || path.trim().get(..5).is_some_and(|scheme| scheme.eq_ignore_ascii_case("file:")) {
        return true;
    }
    let allowed = state
        .allowed
        .iter()
        .any(|root| if is_fs_root(root) { source_kind(path) == SourceKind::File } else { path_under(path, root) });
    !allowed || state.roots.iter().any(|root| path_under(path, root))
}

/// Whether nothing may be kept about `src`. Every branch that cannot decide refuses: under a
/// whitelist, an unknown spelling is a video not remembered rather than a leak.
pub(crate) fn decide(src: &str, state: &PrivacyState) -> bool {
    if state.all {
        return true;
    }
    if state.roots.iter().any(|root| path_under(src, root)) {
        return true;
    }
    // An empty root matches nothing, so a list of them is no whitelist at all.
    if !state.allowed.iter().any(|root| !root.trim().is_empty()) {
        return false;
    }
    match source_kind(src) {
        SourceKind::File => folder_refused(src, state),
        SourceKind::Torrent => state.torrent_root.trim().is_empty() || folder_refused(&state.torrent_root, state),
        SourceKind::Link => !state.links,
        SourceKind::Other => true,
    }
}

/// Whether a purge deletes what is kept about `src` now: `decide`, except that under a whitelist
/// a torrent waits for the torrents' folder, which may yet be allowed — private meanwhile, but
/// kept. Mirrors `doomedNow` in privacy.ts.
pub(crate) fn doomed_now(src: &str, state: &PrivacyState) -> bool {
    decide(src, state) && !waits_for_torrent_root(src, state)
}

pub(crate) fn waits_for_torrent_root(src: &str, state: &PrivacyState) -> bool {
    !state.all
        && state.allowed.iter().any(|root| !root.trim().is_empty())
        && state.torrent_root.trim().is_empty()
        && matches!(source_kind(src), SourceKind::Torrent)
        && !state.roots.iter().any(|root| path_under(src, root))
}

/// Is `path` inside `root`? On a component boundary ("/Movies" is not "/Movies2") and
/// case-insensitive, as macOS and Windows file systems are by default. Mirrored in JS
/// (`pathUnder`), held by `shared/path-under.txt`.
pub(crate) fn path_under(path: &str, root: &str) -> bool {
    // Both sides are normalized: a folder from the OS dialog and mpv's `path` disagree about the
    // slash on Windows, and a privacy root that does not match is a leak.
    let root = normalize_path(root);
    let root = root.trim_end_matches('/');
    if root.is_empty() {
        return false;
    }
    let p = normalize_path(path);
    p == root || p.starts_with(&format!("{root}/"))
}

/// One spelling of a path, for comparing two; `normalizePath` in the page's format.ts, step by step.
fn normalize_path(path: &str) -> String {
    let p = file_url_path(path).unwrap_or_else(|| path.to_string()).to_lowercase().replace('\\', "/");
    // Windows' long forms: `\\?\E:\…` and `\\.\E:\…` are `E:\…`, `\\?\UNC\host\share` is `\\host\share`.
    let long = p.strip_prefix("//?/").or_else(|| p.strip_prefix("//./"));
    let p = match long {
        Some(rest) if rest.starts_with("unc/") => format!("//{}", &rest["unc/".len()..]),
        Some(rest) if starts_with_drive(rest) => rest.to_string(),
        _ => p,
    };
    // A doubled separator inside a path is one; the two that open a network path are not.
    let (head, tail) = p.split_at(p.char_indices().nth(2).map_or(p.len(), |(i, _)| i));
    let mut out = head.to_string();
    let mut after_slash = false;
    for c in tail.chars() {
        if c != '/' || !after_slash {
            out.push(c);
        }
        after_slash = c == '/';
    }
    out
}

fn starts_with_drive(s: &str) -> bool {
    matches!(s.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
}

/// The path a `file://` URL names, decoded; `None` for anything else.
fn file_url_path(src: &str) -> Option<String> {
    // `get`, not slicing: byte 7 may be in the middle of a character.
    src.get(..7).filter(|scheme| scheme.eq_ignore_ascii_case("file://"))?;
    let after = &src[7..];
    let (host, rest) = after.split_at(after.find('/').unwrap_or(after.len()));
    let local = percent_decoded(rest.split(['?', '#']).next().unwrap_or_default());
    if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
        return Some(format!("//{host}{local}"));
    }
    Some(match local.strip_prefix('/') {
        Some(drive) if starts_with_drive(drive) => drive.to_string(),
        _ => local,
    })
}

/// `%XX` decoded, and the whole string as it came where one is not, as the page's `decodeMaybe`:
/// a lone `%` is legal in a file name.
fn percent_decoded(s: &str) -> String {
    let mut out = Vec::with_capacity(s.len());
    let mut bytes = s.bytes();
    let digit = |b: Option<u8>| b.and_then(|b| char::from(b).to_digit(16));
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let (Some(high), Some(low)) = (digit(bytes.next()), digit(bytes.next())) else { return s.to_string() };
        out.push((high * 16 + low) as u8);
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// Held by every purge of the disk caches and around every commit of a write to them, so that a
/// write prepared before a purge cannot land after it (`commit_cache_write`).
static CACHE_GATE: Mutex<Purges> = Mutex::new(Purges { count: 0, cleared: 0, forgotten: None });

/// The purges, counted: a commit is refused if a purge that covers its source came after the count
/// its writer started at (`cache_epoch`).
struct Purges {
    count: u64,
    /// The count at the last clear of the caches.
    cleared: u64,
    /// The count at which each path (a folder: everything in it) was last forgotten; emptied by a
    /// clear, which revokes everything older.
    forgotten: Option<HashMap<String, u64>>,
}

fn cache_gate() -> MutexGuard<'static, Purges> {
    CACHE_GATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// `Purges::count`, read without the gate, which a purge holds while it deletes files: the page
/// reads it on its own thread (`host/thumbs.ts`). Written only under the gate and before anything
/// is deleted, so a writer that read the old count is refused at its commit.
static PURGE_COUNT: AtomicU64 = AtomicU64::new(0);

/// One more purge, under the gate: the count it is known by.
fn bump(gate: &mut Purges) -> u64 {
    gate.count += 1;
    PURGE_COUNT.store(gate.count, Ordering::SeqCst);
    gate.count
}

/// What a writer notes when it starts making something for the disk caches.
pub(crate) fn cache_epoch() -> u64 {
    PURGE_COUNT.load(Ordering::SeqCst)
}

/// The purge count a page request carried; `None` for anything that is not a whole count.
pub fn request_epoch(at: f64) -> Option<u64> {
    (at.is_finite() && at >= 0.0 && at.fract() == 0.0).then_some(at as u64)
}

/// Runs `commit` (the rename that puts a finished file in place) under the gate, only if `source`
/// is still not private and was neither cleared nor forgotten since `epoch`. The page sets the
/// private folders before it purges one, so a write lands before the purge or not at all.
pub(crate) fn commit_cache_write(source: &str, epoch: u64, commit: impl FnOnce() -> bool) -> bool {
    commit_write(source, None, epoch, commit)
}

/// `commit_cache_write` for a saved poster or its failure mark: refused as well when that entry's
/// poster was forgotten since `epoch` (`forget_poster`), or, for what came over the network, when
/// those posters were purged (`purge_link_posters`).
fn commit_write(source: &str, id: Option<&str>, epoch: u64, commit: impl FnOnce() -> bool) -> bool {
    let gate = cache_gate();
    let forgotten = gate.forgotten.iter().flatten().any(|(what, at)| *at > epoch && path_under(source, what));
    let revoked = |key: &str| gate.forgotten.as_ref().and_then(|f| f.get(key)).is_some_and(|at| *at > epoch);
    let entry_forgotten = id.is_some_and(|id| revoked(&poster_revocation(id)) || (came_over_the_network(source) && revoked(NETWORK_POSTERS)));
    if is_private(source) || gate.cleared > epoch || forgotten || entry_forgotten {
        return false;
    }
    commit()
}

/// The key `purge_link_posters` revokes the posters of everything that came over the network by.
const NETWORK_POSTERS: &str = "\0network";

/// The key `forget_poster` revokes an entry's poster writes by, in the same table as the paths: no
/// path starts with a NUL, so `path_under` never matches it against a source.
fn poster_revocation(id: &str) -> String {
    format!("\0poster:{id}")
}

/// A cache write's temporary file holds what the finished one would, so every purge takes it too.
fn is_tmp(path: &Path) -> bool {
    path.extension().and_then(|s| s.to_str()) == Some("tmp")
}

/// A hash of the source's path alone: what both caches' temporary files (and the fingerprints'
/// names) start with, so a file is forgotten with nothing to read, even when it is gone.
pub(crate) fn path_hash(path: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut h);
    h.finish()
}

/// `<path hash>.<pid>-<n>.tmp`: the source it holds, the process writing it.
pub(crate) fn tmp_name(source: &str) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!("{:016x}.{}-{}.tmp", path_hash(source), std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Removes `dir`'s temporary files: those of `source`, or with none those of every other process,
/// which an interrupted write left.
pub(crate) fn remove_tmps(dir: &Path, source: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let ours = format!(".{}-", std::process::id());
    let prefix = source.map(|s| format!("{:016x}.", path_hash(s)));
    for entry in entries.flatten() {
        let file = entry.path();
        if !is_tmp(&file) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let doomed = match &prefix {
            Some(prefix) => name.starts_with(prefix.as_str()),
            None => !name.contains(&ours),
        };
        if doomed {
            let _ = std::fs::remove_file(&file);
        }
    }
}

/// What a write interrupted in an earlier run left in the caches, removed once per run.
fn sweep_leftovers() {
    std::thread::spawn(|| {
        if let Some(dir) = thumbs_dir() {
            remove_tmps(&dir, None);
        }
        if let Some(dir) = posters_dir() {
            remove_tmps(&dir, None);
        }
        crate::intro::disk::sweep_leftovers();
    });
}

/// Delete everything the disk caches keep about files inside a folder, called when it is added to
/// the exclusions. An entry with no readable source cannot be attributed, so it goes too.
pub fn forget_thumbs_under(folder: String) -> usize {
    let mut gate = cache_gate();
    // A write already under way is revoked; it commits only if it started after this.
    revoke(&mut gate, &folder);
    // After the revocation and under the gate: a poster's commit (`file_poster`) either landed
    // before this and is removed here, or is refused.
    purge_posters(&folder);
    crate::intro::disk::forget_under(&folder);
    let Some(dir) = thumbs_dir() else {
        return 0;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let file = entry.path();
        // Not the temporary files: one may be another video's save under way, and a save of a file
        // in this folder is revoked above and drops its own.
        if file.extension().and_then(|s| s.to_str()) != Some("ktb") {
            continue;
        }
        let doomed = match load_cache(&file) {
            Some((source, ..)) => path_under(&source, &folder),
            None => true,
        };
        if doomed && std::fs::remove_file(&file).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// A torrent's folder whose data the player is deleting or moving away: the openings' fingerprints
/// go now, since they are named by hashes of paths that will no longer exist.
pub fn forget_deleted_folder(dir: &Path) {
    let dir = dir.to_string_lossy();
    let mut gate = cache_gate();
    revoke(&mut gate, &dir);
    crate::intro::disk::forget_under(&dir);
}

/// `all`: history is off entirely. A flag, because a `/` root is trimmed to nothing and would match
/// nothing. `allowed`, `links` and `torrent_root` are the whitelist (`decide`).
pub fn set_private_paths(paths: Vec<String>, all: bool, allowed: Vec<String>, links: bool, torrent_root: String) {
    let mut state = privacy().lock().unwrap_or_else(|e| e.into_inner());
    state.all = all;
    state.roots = paths;
    state.allowed = allowed;
    state.links = links;
    state.torrent_root = torrent_root;
}

/// Delete what the disk caches hold about every source private now: called when the whitelist
/// narrows, after the page has set the new rules, so each entry's own source is asked. Entries that
/// cannot be attributed go.
///
/// The history switch is left out: switching it off stops writing and deletes nothing.
pub fn forget_private_thumbs() -> usize {
    let rules = PrivacyState { all: false, ..privacy().lock().unwrap_or_else(|e| e.into_inner()).clone() };
    // A torrent waits for the torrents' folder (`doomed_now`); the page runs the purge again then.
    let is_private = |source: &str| doomed_now(source, &rules);
    let _gate = cache_gate();
    remove_posters_where(|source| source.is_none_or(is_private));
    crate::intro::disk::forget_where(is_private);
    forget_plugin_pictures(&rules, crate::plugins::kept_on_disk::player());
    let Some(dir) = thumbs_dir() else {
        return 0;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let file = entry.path();
        if file.extension().and_then(|s| s.to_str()) != Some("ktb") {
            continue;
        }
        let doomed = match load_cache(&file) {
            Some((source, ..)) => is_private(&source),
            None => true,
        };
        if doomed && std::fs::remove_file(&file).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// The pictures of plugins' pages (`plugins::kept_on_disk`), all of them, once links are private: a file says nothing
/// of its address, so none can be judged by its own. Under the gate.
fn forget_plugin_pictures(rules: &PrivacyState, pictures: &crate::plugins::kept_on_disk::Place) {
    // Asked of a link that names no place: the rule is the same for every link.
    if !doomed_now("https://", rules) {
        return;
    }
    if let Err(e) = pictures.clear() {
        eprintln!("[plugins] the pictures kept for plugins' pages are not all deleted: {e}");
    }
}

fn thumbs_dir() -> Option<PathBuf> {
    let dir = cache_dir().join("thumbs");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// A write already under way for `what` (a file, or anything in a folder) is revoked: its commit
/// sees this (`commit_cache_write`).
fn revoke(gate: &mut Purges, what: &str) {
    let at = bump(gate);
    gate.forgotten.get_or_insert_with(HashMap::new).insert(what.to_string(), at);
}

/// Forget one file: its storyboard and its opening's fingerprint. Makes no folder.
pub fn forget_thumbs(path: String) {
    let dir = cache_dir().join("thumbs");
    // Named by size and mtime, so asked while the file is still there: before `trash_file`.
    let storyboard = std::fs::metadata(&path)
        .ok()
        .map(|meta| dir.join(format!("{:016x}.ktb", source_hash(&path, meta.len(), meta.modified().ok()))));
    let mut gate = cache_gate();
    revoke(&mut gate, &path);
    if let Some(file) = storyboard {
        let _ = std::fs::remove_file(file);
    }
    remove_tmps(&dir, Some(&path));
    crate::intro::disk::forget(&path);
}

/// Delete the whole thumbnail disk cache (the "clear history" action).
pub fn clear_thumb_cache() {
    // Every frame the player kept: saved posters, and what mpv wrote and nothing filed yet.
    sweep_poster_frames();
    let mut gate = cache_gate();
    gate.cleared = bump(&mut gate);
    gate.forgotten = None;
    crate::intro::disk::clear();
    // The pictures of plugins' pages: under the gate, so a write of one under way finds the caches cleared.
    if let Err(e) = crate::plugins::kept_on_disk::player().clear() {
        eprintln!("[plugins] the pictures kept for plugins' pages are not all deleted: {e}");
    }
    if let Some(posters) = posters_dir() {
        if let Ok(entries) = std::fs::read_dir(posters) {
            for e in entries.flatten() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let Some(dir) = thumbs_dir() else { return };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|s| s.to_str()) == Some("ktb") || is_tmp(&p) {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn cache_path_for(path: &str) -> Option<PathBuf> {
    // Without a cache file a private file's thumbnails live only in the session's memory.
    if is_private(path) {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    let hash = source_hash(path, meta.len(), meta.modified().ok());
    Some(thumbs_dir()?.join(format!("{hash:016x}.ktb")))
}

/// A storyboard's name: the file's path, size and mtime (to the second).
fn source_hash(path: &str, len: u64, modified: Option<std::time::SystemTime>) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut h);
    len.hash(&mut h);
    if let Some(d) = modified.and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()) {
        d.as_secs().hash(&mut h);
    }
    h.finish()
}

/// Poster frame for the start screen: [f64 pts LE][JPEG], from the storyboard if it has one, else
/// one keyframe decoded in a session of its own (the shared one would be reset for every file).
///
/// `id` is the start screen's entry, empty for any other caller (the queue, the stills): with one,
/// a decoded poster is filed and a file that gives none is remembered (`poster_decode`).
pub fn poster_frame(path: String, pos: f64, id: String, epoch: Option<u64>) -> Result<Vec<u8>, String> {
    init();
    {
        if !std::path::Path::new(&path).exists() {
            return Err("file is gone".to_string());
        }
        if let Some(cf) = cache_path_for(&path) {
            if let Some((_, interval, map, pq)) = load_cache(&cf) {
                // No duration here, and none needed: a miss falls through to decoding.
                let bucket = bucket_for(pos, interval, 0.0);
                if let Some((pts, jpeg)) = map.get(&bucket) {
                    return Ok(respond(*pts, &storyboard_poster(jpeg, pq.get(&bucket), !id.is_empty())?));
                }
            }
        }
        poster_decode(&id, &path, pos, None, epoch)
    }
}

/// `poster_frame` for a large card, decoded to fit its box in device pixels (`width`, 0 for the
/// widest; `poster_box`). The storyboard is not asked: its frames are a hover preview's size.
pub fn poster_frame_wide(path: String, pos: f64, width: u32, id: String, epoch: Option<u64>) -> Result<Vec<u8>, String> {
    init();
    if !std::path::Path::new(&path).exists() {
        return Err("file is gone".to_string());
    }
    poster_decode(&id, &path, pos, Some(width), epoch)
}

/// What became of a poster's decode, for `poster_decode` to act on (pure: `poster_outcome`).
#[derive(Debug, PartialEq, Eq)]
enum PosterOutcome {
    Frame,
    /// None, and none will come from this file as it is: remembered (`FAILED_EXT`).
    Never,
    /// None this time (a budget run out, an error reading the disk): asked again at the next launch.
    NotNow,
}

/// `decoded`: a frame came out; `opened`: `Err(true)` when the error says the file is no video
/// FFmpeg can read, `Err(false)` when it may be the disk's.
///
/// A frame decoded while the reads stalled is not kept: it may be a picture of a hole of zeros. Nor
/// is the stall remembered: a long seek through a complete Matroska file without cues can exceed
/// `POSTER_STALL_BYTES` too. A frame decoded before the deadline ran out is kept.
fn poster_outcome(decoded: bool, trip: Trip, opened: Result<(), bool>) -> PosterOutcome {
    match (decoded, trip, opened) {
        (_, Trip::Stalled, _) => PosterOutcome::NotNow,
        (true, _, _) => PosterOutcome::Frame,
        (false, Trip::Late, _) => PosterOutcome::NotNow,
        (false, Trip::No, Err(false)) => PosterOutcome::NotNow,
        (false, Trip::No, _) => PosterOutcome::Never,
    }
}

fn keep_read_error(slot: &mut Option<ffmpeg::Error>, error: ffmpeg::Error, what: &str) -> String {
    *slot = Some(error);
    format!("{what}: {error}")
}

/// `poster_outcome`'s `opened` for a read that ended with `error` after the open: a disk that
/// stopped answering is not the file's fault. The guard's own stop (`Exit`) is the trip's to tell.
fn poster_read_error(error: Option<&ffmpeg::Error>) -> Result<(), bool> {
    match error {
        Some(e) if *e != ffmpeg::Error::Exit && !open_error_is_the_file(e) => Err(false),
        _ => Ok(()),
    }
}

/// Whether an open error says what the file is, which holds until the file changes. Anything else
/// may be the disk's (a file held open by another program, a drive asleep).
fn open_error_is_the_file(e: &ffmpeg::Error) -> bool {
    matches!(
        e,
        ffmpeg::Error::InvalidData
            | ffmpeg::Error::StreamNotFound
            | ffmpeg::Error::DecoderNotFound
            | ffmpeg::Error::DemuxerNotFound
            | ffmpeg::Error::PatchWelcome
    )
}

/// A poster decoded under a budget: `POSTER_STALL_BYTES` without a packet, `POSTER_DEADLINE` from
/// the open on. `card`: the large card's width (`poster_box`), `None` for a small one.
///
/// With an `id` the frame is decoded at the filed width, filed (`file_poster`) and answered fitted
/// to the card, and a file that gives none is remembered until it changes (`FailMark`). One that
/// ran out of its budget is remembered only for this run (`POSTER_LATE`), so a small card's retry
/// does not spend the budget twice. Without an `id` nothing is remembered.
///
/// The deadline is cooperative: FFmpeg asks between reads, so a read the system never returns from
/// (a dead network share) holds this worker, and the cards after it, until the system gives up.
fn poster_decode(id: &str, path: &str, pos: f64, card: Option<u32>, asked: Option<u64>) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("file is gone: {e}"))?;
    let mark = FailMark::of(path, &meta);
    let remember = !id.is_empty();
    if remember && late_this_run(&mark) {
        return Err("no poster: this file ran out of its read budget earlier in this run".into());
    }
    if remember && failed_before(id, &mark) {
        return Err("no poster: this file gave none before".into());
    }
    // The page's count from when it asked (`request_epoch`), else now: a purge, a clear or the entry's
    // removal after it refuses the filing, even one that came while this task waited for a worker.
    let epoch = asked.map_or_else(cache_epoch, |at| at.min(cache_epoch()));
    let started = std::time::Instant::now();
    // Only for the start screen, whose card may be any frame. The queue's and the stills' posters
    // ask for one position, which may be on disk while other parts are not.
    if remember && incomplete_on_disk(path, &meta) {
        eprintln!("[poster] {}: an incomplete download (holes in the file), not decoded", log_name(path));
        remember_failure(id, path, &mark, epoch);
        return Err("no poster: the file is still being downloaded".into());
    }
    let (max_w, max_h) = if remember {
        poster_box(0)
    } else {
        match card {
            Some(width) => poster_box(width),
            None => (THUMB_WIDTH, u32::MAX),
        }
    };
    let guard = ReadGuard::new(POSTER_STALL_BYTES, Some(POSTER_DEADLINE));
    // Bytes read since the last packet, for the log: taken while the session is open.
    let mut read = 0;
    let (frame, opened) = match open_input(path, &guard) {
        Err(e) => (Err(format!("open: {e}")), Err(open_error_is_the_file(&e))),
        Ok(ictx) => {
            let mut read_error = None;
            let frame = ThumbSession::from_input(ictx, max_w, max_h, &guard).and_then(|s| {
                let mut s = if remember { s.for_card() } else { s };
                let r = s.frame_at(pos.max(0.0), MAX_INTERVAL);
                read = s.guard.unproductive();
                read_error = s.read_error.take();
                r
            });
            (frame, poster_read_error(read_error.as_ref()))
        }
    };
    let trip = guard.tripped();
    let outcome = poster_outcome(frame.is_ok(), trip, opened);
    if std::env::var_os("FPUI_POSTER_LOG").is_some() || outcome != PosterOutcome::Frame {
        eprintln!(
            "[poster] {}: {:?} in {} ms ({:?}; {:.1} MB read since the last packet) {}",
            log_name(path),
            outcome,
            started.elapsed().as_millis(),
            trip,
            read as f64 / 1e6,
            frame.as_ref().err().map(String::as_str).unwrap_or("")
        );
    }
    match outcome {
        PosterOutcome::Frame => {
            let (pts, jpeg) = frame?;
            if remember {
                file_decoded_poster(id, path, epoch, &jpeg);
            }
            let fitted = if remember { fit_jpeg(&jpeg, card.unwrap_or(THUMB_WIDTH))?.into_owned() } else { jpeg };
            Ok(respond(pts, &fitted))
        }
        PosterOutcome::Never => {
            if remember {
                remember_failure(id, path, &mark, epoch);
            }
            Err(frame.err().unwrap_or_else(|| "no poster: the reads found no picture".into()))
        }
        PosterOutcome::NotNow => {
            if remember && trip != Trip::No {
                POSTER_LATE.lock().unwrap_or_else(|e| e.into_inner()).insert(mark);
            }
            Err(frame.err().unwrap_or_else(|| "no poster this time".into()))
        }
    }
}

/// The file's name, never its folder, and nothing for a private file: the log is a file on disk.
fn log_name(path: &str) -> &str {
    if is_private(path) {
        return "(a private file)";
    }
    Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path)
}

/// Files a frame the start screen decoded, unless it is degenerate (`poster_usable`). It only fills
/// a gap: a capture filed meanwhile stays (`file_cache`). An old failure mark goes.
fn file_decoded_poster(id: &str, source: &str, epoch: u64, jpeg: &[u8]) {
    let usable = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)
        .map(|img| poster_usable(img.to_rgb8().as_raw()))
        .unwrap_or(false);
    if !usable {
        return;
    }
    let Some(file) = poster_file(id) else { return };
    match file_cache(&file, source, Some(id), epoch, &poster_bytes(source, jpeg), false) {
        Ok(true) => {
            if let Some(mark) = fail_file(id) {
                let _ = std::fs::remove_file(mark);
            }
        }
        Ok(false) => {}
        Err(e) => eprintln!("[poster] filing a decoded poster failed: {e}"),
    }
}

/// Files whose decode ran out of its budget this run: not opened again until the next launch.
static POSTER_LATE: Mutex<std::collections::BTreeSet<FailMark>> = Mutex::new(std::collections::BTreeSet::new());

fn late_this_run(mark: &FailMark) -> bool {
    POSTER_LATE.lock().unwrap_or_else(|e| e.into_inner()).contains(mark)
}

/// A file as it was when it gave no poster. One rewritten, or a download that went on, is a
/// different mark and is tried again.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct FailMark {
    path: String,
    len: u64,
    /// Nanoseconds from the Unix epoch, negative before it; `None` where the file system keeps none,
    /// and then the size alone tells a change.
    mtime: Option<i128>,
}

impl FailMark {
    fn of(path: &str, meta: &std::fs::Metadata) -> Self {
        let mtime = meta.modified().ok().map(|m| match m.duration_since(std::time::UNIX_EPOCH) {
            Ok(after) => after.as_nanos() as i128,
            Err(before) => -(before.duration().as_nanos() as i128),
        });
        FailMark { path: path.to_string(), len: meta.len(), mtime }
    }

    /// The stored form: `FAILED_MAGIC`, the path as a poster's source (`poster_bytes`), then the size,
    /// whether there is an mtime, and the mtime, little-endian.
    fn bytes(&self) -> Vec<u8> {
        let mut out = stored_bytes(FAILED_MAGIC, &self.path, &[]);
        out.extend_from_slice(&self.len.to_le_bytes());
        out.push(u8::from(self.mtime.is_some()));
        out.extend_from_slice(&self.mtime.unwrap_or(0).to_le_bytes());
        out
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        let (rest, path) = stored_parse(bytes, FAILED_MAGIC)?;
        if rest.len() != 8 + 1 + 16 {
            return None;
        }
        let len = u64::from_le_bytes(rest[..8].try_into().ok()?);
        let mtime = match rest[8] {
            0 => None,
            1 => Some(i128::from_le_bytes(rest[9..].try_into().ok()?)),
            _ => return None,
        };
        Some(FailMark { path, len, mtime })
    }
}

/// "No poster from this file", beside the posters under the entry's hash, so that whatever removes
/// the entry's poster removes it too.
const FAILED_MAGIC: &[u8; 4] = b"FPX1";
const FAILED_EXT: &str = "fpx";

fn fail_file(id: &str) -> Option<PathBuf> {
    Some(poster_file(id)?.with_extension(FAILED_EXT))
}

fn failed_before(id: &str, mark: &FailMark) -> bool {
    fail_file(id)
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| FailMark::parse(&b))
        .is_some_and(|stored| stored == *mark)
}

/// Put in place as a poster is (`file_poster`), and refused for the same reasons.
fn remember_failure(id: &str, path: &str, mark: &FailMark, epoch: u64) {
    let Some(file) = fail_file(id) else { return };
    if let Err(e) = file_poster(&file, path, Some(id), epoch, &mark.bytes()) {
        eprintln!("[poster] remembering a file without a poster failed: {e}");
    }
}

/// Whether the file has holes, which read back as zeros: a download preallocated as a sparse file.
/// Windows only; elsewhere the read budget covers it. A complete file may keep the sparse
/// attribute, so its allocated size is compared too.
#[cfg(windows)]
fn incomplete_on_disk(path: &str, meta: &std::fs::Metadata) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{GetCompressedFileSizeW, FILE_ATTRIBUTE_SPARSE_FILE, INVALID_FILE_SIZE};
    if meta.file_attributes() & FILE_ATTRIBUTE_SPARSE_FILE == 0 {
        return false;
    }
    let wide: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().chain(Some(0)).collect();
    let mut high = 0u32;
    // SAFETY: `wide` is a NUL-terminated UTF-16 path and `high` a valid out pointer.
    let low = unsafe { GetCompressedFileSizeW(wide.as_ptr(), &mut high) };
    if low == INVALID_FILE_SIZE && std::io::Error::last_os_error().raw_os_error() != Some(0) {
        return false;
    }
    has_holes(meta.len(), (u64::from(high) << 32) | u64::from(low))
}

#[cfg(not(windows))]
fn incomplete_on_disk(_path: &str, _meta: &std::fs::Metadata) -> bool {
    false
}

/// More than 1 % of the file's length is not on the disk.
#[cfg_attr(not(windows), allow(dead_code))]
fn has_holes(len: u64, allocated: u64) -> bool {
    allocated < len - len / 100
}

/// Frames `crop_detect` looks at, over 10–90 % of the file: about a second on 4K HEVC in software,
/// and enough that one scene cannot decide the answer (crop.rs).
const CROP_SAMPLES: usize = 8;

/// The black bars baked into the picture, as the rectangle to keep; `None` when there are none
/// worth removing. Keyframes only: samples need only be far apart.
pub fn crop_detect(path: String, positions: Option<Vec<f64>>) -> Result<Option<crop::Rect>, String> {
    init();
    detect_crop(&path, positions)
}

/// `positions`: where to look, s, when an even spread will not do: a torrent still arriving, where
/// a seek into a hole decodes nothing worth measuring.
fn detect_crop(path: &str, positions: Option<Vec<f64>>) -> Result<Option<crop::Rect>, String> {
    let mut session = ThumbSession::open(path)?;
    let duration = {
        let d = session.ictx.duration();
        if d > 0 { d as f64 / ffmpeg::ffi::AV_TIME_BASE as f64 } else { 0.0 }
    };
    let positions: Vec<f64> = if let Some(p) = positions.filter(|p| !p.is_empty()) {
        p.into_iter().take(CROP_SAMPLES * 2).collect()
    } else if duration > 1.0 {
        (0..CROP_SAMPLES)
            .map(|i| duration * (0.1 + 0.8 * i as f64 / (CROP_SAMPLES - 1) as f64))
            .collect()
    } else {
        vec![0.0]
    };
    let mut frames = Vec::new();
    let mut size = None;
    for pos in positions {
        if session.seek_to_keyframe(pos).is_err() || !session.decode_next().unwrap_or(false) {
            continue;
        }
        let Some(luma) = luma_of(&session.frame) else {
            return Err(format!("unsupported pixel format {:?}", session.frame.format()));
        };
        size = Some((luma.width, luma.height));
        if let Some(bars) = crop::frame_bars(&luma) {
            frames.push(bars);
        }
    }
    let Some((w, h)) = size else {
        return Err("no frame decoded".into());
    };
    let rect = crop::combine(&frames, w, h);
    eprintln!("[crop] {} frames measured, {w}x{h} -> {rect:?}", frames.len());
    Ok(rect)
}

/// `None` for a layout luma cannot be read from: RGB, big-endian, or a sample wider than two bytes.
fn luma_of(frame: &Video) -> Option<crop::Luma<'_>> {
    let desc = frame.format().descriptor()?;
    // SAFETY: a descriptor pointer from FFmpeg's static table, valid for the
    // life of the process.
    let d = unsafe { &*desc.as_ptr() };
    let refused = ffmpeg::ffi::AV_PIX_FMT_FLAG_RGB as u64
        | ffmpeg::ffi::AV_PIX_FMT_FLAG_BE as u64
        | ffmpeg::ffi::AV_PIX_FMT_FLAG_HWACCEL as u64;
    if d.flags & refused != 0 {
        return None;
    }
    let c = d.comp[0];
    if c.plane != 0 || !(1..=2).contains(&c.step) || c.offset != 0 {
        return None;
    }
    Some(crop::Luma {
        data: frame.data(0),
        stride: frame.stride(0),
        width: frame.width() as usize,
        height: frame.height() as usize,
        bytes: c.step as usize,
        shift: c.shift as u32,
        depth: c.depth as u32,
        full_range: frame.color_range() == ffmpeg::util::color::Range::JPEG,
    })
}

/// The largest even size of a `w` × `h` picture that fits inside `max_w` × `max_h`, never enlarged.
fn fit_even(w: f64, h: f64, max_w: u32, max_h: u32) -> (u32, u32) {
    let (w, h) = (w.max(1.0), h.max(1.0));
    let scale = (f64::from(max_w) / w).min(f64::from(max_h) / h).min(1.0);
    // Rounding either side can step past its bound (720×3840 into 640×360 gives 68×362).
    let out_w = (((w * scale).round().max(2.0) as u32).min(max_w).max(2)) & !1;
    let out_h = (((out_w as f64 * h / w).round().max(2.0) as u32).min(max_h).max(2)) & !1;
    (out_w, out_h)
}

/// The box of a card `width` device pixels wide: that width by 16:9 of it, an upright picture
/// standing whole inside; 0 asks for the widest. A poster is decoded at the size it is drawn,
/// because Skathi keeps the pixels of every `<img>` beside its texture, and a second, smaller copy
/// of one drawn below 0.8 of its size.
fn poster_box(width: u32) -> (u32, u32) {
    let w = if width == 0 { POSTER_WIDE } else { width.clamp(POSTER_MIN, POSTER_WIDE) };
    (w, (w * 9).div_ceil(16))
}

fn respond(pts: f64, jpeg: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + jpeg.len());
    out.extend_from_slice(&pts.to_le_bytes());
    out.extend_from_slice(jpeg);
    out
}

/// A cache file's frames: position key → (time, JPEG).
type CachedFrames = HashMap<u32, (f64, Vec<u8>)>;
/// A cache file's PQ cells (an HDR file's): position key → JPEG of PQ code values.
type CachedPq = HashMap<u32, Vec<u8>>;

/// `(source path, interval, frames, PQ cells)`.
fn load_cache(file: &PathBuf) -> Option<(String, f64, CachedFrames, CachedPq)> {
    let mut f = std::fs::File::open(file).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let mut off = 0usize;
    let take = |off: &mut usize, n: usize| -> Option<&[u8]> {
        let s = buf.get(*off..*off + n)?;
        *off += n;
        Some(s)
    };
    let magic = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?);
    if magic != CACHE_MAGIC {
        return None;
    }
    let source_len = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?) as usize;
    let source = String::from_utf8(take(&mut off, source_len)?.to_vec()).ok()?;
    let count = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?);
    let interval = f64::from_le_bytes(take(&mut off, 8)?.try_into().ok()?);
    let mut map = HashMap::new();
    let mut pq = HashMap::new();
    for _ in 0..count {
        let bucket = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?);
        let pts = f64::from_le_bytes(take(&mut off, 8)?.try_into().ok()?);
        let len = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?) as usize;
        let data = take(&mut off, len)?.to_vec();
        map.insert(bucket, (pts, data));
        let len = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?) as usize;
        if len > 0 {
            pq.insert(bucket, take(&mut off, len)?.to_vec());
        }
    }
    Some((source, interval, map, pq))
}

/// Disk cache ceiling for thumbnails: one or two hundred films at a few megabytes each.
const CACHE_BUDGET_BYTES: u64 = 256 * 1024 * 1024;

/// A file overwritten or renamed leaves an orphan behind, so the folder never shrinks by itself.
fn prune_cache(dir: &std::path::Path, keep: &std::path::Path) {
    prune_dir(dir, "ktb", CACHE_BUDGET_BYTES, keep);
}

/// How old a temporary file of a cache write must be to be a leftover.
const STALE_TMP: std::time::Duration = std::time::Duration::from_secs(600);

/// `prune_cache` for any folder of files with extension `ext`: the oldest by
/// mtime are removed until the rest fit in `budget`, never `keep`.
pub(crate) fn prune_dir(dir: &std::path::Path, ext: &str, budget: u64, keep: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .filter_map(|e| {
            let e = e.ok()?;
            let path = e.path();
            let meta = e.metadata().ok()?;
            // A temporary file of a write that never finished goes once it is older than any write
            // takes.
            if is_tmp(&path) {
                let stale = meta.modified().ok().and_then(|m| m.elapsed().ok()).is_some_and(|age| age > STALE_TMP);
                if stale {
                    let _ = std::fs::remove_file(&path);
                }
                return None;
            }
            if path.extension().and_then(|s| s.to_str()) != Some(ext) {
                return None;
            }
            Some((
                meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                meta.len(),
                path,
            ))
        })
        .collect();

    let mut total: u64 = files.iter().map(|(_, len, _)| *len).sum();
    if total <= budget {
        return;
    }
    // Oldest first.
    files.sort_by_key(|(mtime, _, _)| *mtime);
    for (_, len, path) in files {
        if total <= budget {
            break;
        }
        // The storyboard is writing to it right now.
        if path == keep {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

/// `true` when the storyboard is on disk; `false` leaves it dirty, so the next save tries again.
fn save_cache(file: &PathBuf, source: &str, epoch: u64, interval: f64, thumbs: &HashMap<u32, (f64, Vec<u8>)>, pq: &HashMap<u32, Vec<u8>>) -> bool {
    let mut out = Vec::new();
    out.extend_from_slice(&CACHE_MAGIC.to_le_bytes());
    // Read only to tell which folder the entry belongs to.
    let named = source.as_bytes();
    out.extend_from_slice(&(named.len() as u32).to_le_bytes());
    out.extend_from_slice(named);
    out.extend_from_slice(&(thumbs.len() as u32).to_le_bytes());
    out.extend_from_slice(&interval.to_le_bytes());
    for (bucket, (pts, jpeg)) in thumbs {
        out.extend_from_slice(&bucket.to_le_bytes());
        out.extend_from_slice(&pts.to_le_bytes());
        out.extend_from_slice(&(jpeg.len() as u32).to_le_bytes());
        out.extend_from_slice(jpeg);
        let cell = pq.get(bucket).map_or(&[][..], |v| &v[..]);
        out.extend_from_slice(&(cell.len() as u32).to_le_bytes());
        out.extend_from_slice(cell);
    }
    // Written aside and renamed, so a reader sees the old storyboard or the new one, never half.
    let Some(tmp) = file.parent().map(|dir| dir.join(tmp_name(source))) else { return false };
    let written = std::fs::File::create(&tmp).and_then(|mut f| f.write_all(&out));
    // Refused for a file that became private, or a cache cleared, meanwhile.
    if written.is_err() || !commit_cache_write(source, epoch, || std::fs::rename(&tmp, file).is_ok()) {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if let Some(dir) = file.parent() {
        prune_cache(dir, file);
    }
    true
}

/// Resets the state for a new file. What the old one's storyboard had not saved is saved on a
/// thread of its own, but not when the old file is being let go of (`path` empty): it is about to
/// leave the disk.
fn ensure_path(inner: &mut ThumbInner, path: &str) {
    if inner.path != path {
        if !path.is_empty() && inner.dirty {
            if let Some(file) = inner.cache_file.take() {
                let source = std::mem::take(&mut inner.path);
                let interval = inner.interval;
                let epoch = inner.epoch;
                let thumbs = std::mem::take(&mut inner.thumbs);
                let pq = std::mem::take(&mut inner.pq);
                std::thread::spawn(move || {
                    // Nothing to keep dirty here: the next open of the file
                    // makes again what this could not save.
                    let _ = save_cache(&file, &source, epoch, interval, &thumbs, &pq);
                });
            }
        }
        inner.path = path.to_string();
        inner.session = None;
        inner.duration = 0.0;
        inner.thumbs.clear();
        inner.pq.clear();
        inner.cache_file = None;
        inner.dirty = false;
        inner.link = 0;
    }
}

/// Let go of a file about to leave the disk (`trash_file`): the session holds it open, and the
/// background pass would write its storyboard back. The new generation stops the pass at its next
/// cell.
pub fn release_file(state: &ThumbState, path: &str) {
    crate::filmstrip::release_file(path);
    state.generation.fetch_add(1, Ordering::SeqCst);
    let mut inner = lock(&state.inner);
    if inner.path == path {
        ensure_path(&mut inner, "");
    }
}

/// Let go of the file if it is under `dir`: a torrent's folder about to be deleted, pruned or
/// renamed. On Windows FFmpeg opens without `FILE_SHARE_DELETE`, so the session's handle, which
/// outlives the film, fails the deletion with os error 32. Taking the lock waits out a cell being
/// decoded; the handle is closed before this returns.
pub fn release_under(state: &ThumbState, dir: &Path) {
    crate::filmstrip::release_under(dir);
    let mut inner = lock(&state.inner);
    if !inner.path.is_empty() && Path::new(&inner.path).starts_with(dir) {
        state.generation.fetch_add(1, Ordering::SeqCst);
        ensure_path(&mut inner, "");
    }
}

fn bucket_count(duration: f64, interval: f64) -> usize {
    ((duration / interval).ceil() as usize).clamp(1, MAX_BUCKETS)
}

/// The nearest cell to a position, not the one containing it: truncated, the preview is up to a
/// whole step earlier than the exact seek of a click (docs/rules/thumbnails.md). Cell N holds the
/// frame at `N*interval`.
fn bucket_for(pos: f64, interval: f64, duration: f64) -> u32 {
    let bucket = (pos.max(0.0) / interval + 0.5) as u32;
    if duration > 0.0 {
        // Rounding up near the end would address a cell the storyboard never makes.
        bucket.min(bucket_count(duration, interval).saturating_sub(1) as u32)
    } else {
        bucket
    }
}

fn thumb_at(inner: &mut ThumbInner, pos: f64) -> Result<(u32, Vec<u8>), String> {
    let interval = inner.interval;
    let bucket = bucket_for(pos, interval, inner.duration);
    if let Some((_pts, jpeg)) = inner.thumbs.get(&bucket) {
        return Ok((bucket, jpeg.clone()));
    }
    open_session(inner)?;
    let target = bucket as f64 * interval;
    let session = inner.session.as_mut().unwrap();
    let (pts, jpeg) = session.frame_at(target, interval)?;
    if let Some(pq) = session.pq.take() {
        inner.pq.insert(bucket, pq);
    }
    inner.thumbs.insert(bucket, (pts, jpeg.clone()));
    inner.dirty = true;
    Ok((bucket, jpeg))
}

/// Cells decoded, and cells in all for a file this long. The selftests wait on it, so that what
/// they time next does not share the decoder with the pass.
pub fn storyboard_progress(duration: f64) -> (usize, usize) {
    (lock(&state().inner).thumbs.len(), bucket_count(duration, interval_for(duration)))
}

/// ~TARGET_BUCKETS per file, within MIN_INTERVAL..MAX_INTERVAL and no more than MAX_BUCKETS.
fn interval_for(duration: f64) -> f64 {
    (duration / TARGET_BUCKETS)
        .clamp(MIN_INTERVAL, MAX_INTERVAL)
        .max(duration / MAX_BUCKETS as f64)
}

/// Lowers the service class of the current thread for good; a thread that is kept and reused takes
/// [`background_qos_scoped`].
///
/// macOS: UTILITY, which ffmpeg's decoding threads inherit. Not BACKGROUND, which pins to
/// efficiency cores: a three-minute 4K60 storyboard then took minutes.
///
/// Windows: the thread's background mode lowers its CPU, disk and memory priority, so its reads do
/// not queue ahead of mpv's. ffmpeg's threads do not inherit it, but the reading is done here.
pub(crate) fn background_qos() {
    lower_thread();
}

/// `true` when this call entered Windows' background mode, which must be left again.
fn lower_thread() -> bool {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: sets the calling thread's own class; plain values, no memory.
        unsafe {
            libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0);
        }
        false
    }
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
        // SAFETY: the calling thread's pseudo-handle and a plain value. Fails
        // (ERROR_THREAD_MODE_ALREADY_BACKGROUND) when the thread is in the mode
        // already, and then it is not ours to leave.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) }.is_ok()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        false
    }
}

/// `background_qos` for one job on a thread that is not ours: Skathi's task workers are reused, and
/// whatever runs there next (a preview frame) must not stay lowered.
pub(crate) struct QosGuard {
    #[cfg(target_os = "macos")]
    previous: Option<(libc::qos_class_t, libc::c_int)>,
    #[cfg(windows)]
    background: bool,
}

pub(crate) fn background_qos_scoped() -> QosGuard {
    #[cfg(target_os = "macos")]
    {
        let mut class = libc::qos_class_t::QOS_CLASS_UNSPECIFIED;
        let mut priority: libc::c_int = 0;
        // SAFETY: reads the calling thread's own class into two locals.
        let read = unsafe { libc::pthread_get_qos_class_np(libc::pthread_self(), &mut class, &mut priority) };
        lower_thread();
        QosGuard { previous: (read == 0).then_some((class, priority)) }
    }
    #[cfg(windows)]
    {
        QosGuard { background: lower_thread() }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        lower_thread();
        QosGuard {}
    }
}

impl Drop for QosGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        if let Some((class, priority)) = self.previous {
            // SAFETY: sets the calling thread's own class back; plain values.
            unsafe {
                libc::pthread_set_qos_class_self_np(class, priority);
            }
        }
        #[cfg(windows)]
        if self.background {
            use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_END};
            // SAFETY: the calling thread's pseudo-handle and a plain value. The
            // guard is a local of the job it lowers, so this is the thread that
            // entered the mode.
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END) };
        }
    }
}

/// The storyboard's first save while it is being made, and the longest wait
/// between two later ones (each doubles the last).
const SAVE_FIRST: std::time::Duration = std::time::Duration::from_secs(15);
const SAVE_MOST: std::time::Duration = std::time::Duration::from_secs(60);

/// Ends the background pass at its next cell: the file turned out to have no picture. No lock and no path, so it
/// answers at once and is called on the page's thread, which keeps it before the start of whatever opens next.
pub fn thumb_stop() {
    state().generation.fetch_add(1, Ordering::SeqCst);
}

/// A link's grid (stream_cells.rs): its step, and the cells it has. Made anew for another opening of the same address,
/// which may hold another film; nothing of it is saved. `None` while the service is busy with a frame: asked on the
/// page's thread, which does not wait for a decoder.
pub(crate) fn link_grid(path: &str, duration: f64, opening: u64) -> Option<(f64, Vec<u32>)> {
    let arc = &state().inner;
    let mut inner = match arc.try_lock() {
        Ok(inner) => inner,
        Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return None,
    };
    let interval = interval_for(duration);
    if inner.path != path || inner.link != opening {
        state().generation.fetch_add(1, Ordering::SeqCst);
        // Only for the same address: another path's storyboard is saved on its way out.
        if inner.path == path {
            ensure_path(&mut inner, "");
        }
        ensure_path(&mut inner, path);
        hdr_forget(path);
        inner.link = opening;
    }
    if (inner.interval - interval).abs() > 1e-9 {
        inner.thumbs.clear();
        inner.pq.clear();
    }
    inner.interval = interval;
    inner.duration = duration;
    Some((interval, inner.thumbs.keys().copied().collect()))
}

/// The cells of that opening go, if they are still the ones here. Waits for a frame being decoded.
pub(crate) fn link_forget(opening: u64) {
    let mut inner = lock(&state().inner);
    if inner.link == opening && opening != 0 {
        hdr_forget(&inner.path);
        ensure_path(&mut inner, "");
    }
}

/// `link_grid`'s grid as it is, with how many cells it is to have: `None` once it is another opening's.
pub(crate) fn link_cells(opening: u64) -> Option<(f64, u32, Vec<u32>)> {
    let inner = lock(&state().inner);
    (inner.link == opening && inner.duration > 0.0)
        .then(|| (inner.interval, bucket_count(inner.duration, inner.interval) as u32, inner.thumbs.keys().copied().collect()))
}

/// A stretch of a film held in memory as a file of its own, whose frames become a link's cells.
pub(crate) struct Stretch {
    session: ThumbSession,
    /// The film's time at the stretch's timestamp zero (a transport stream's timestamps begin later than that).
    base: f64,
}

impl Stretch {
    /// `end`: the film's time the stretch was cut at. mpv writes each stream up to its first keyframe at or past it,
    /// for sound the next packet, so the end of the last sound packet is the one point whose time in the film is known.
    /// Hence no cells without sound.
    pub(crate) fn open(bytes: Vec<u8>, container: &str, end: f64) -> Result<Self, String> {
        init();
        let (keep, mut ictx) = crate::torrent::present::open_bytes(bytes, &format!("stretch.{container}"))?.split();
        let sound = ictx.streams().best(media::Type::Audio).map(|s| {
            let tb = s.time_base();
            (s.index(), tb.numerator() as f64 / tb.denominator().max(1) as f64)
        });
        let (index, unit) = sound.ok_or("the stretch has no sound to place it by")?;
        let picture = ictx.streams().best(media::Type::Video).map(|s| {
            let tb = s.time_base();
            (s.index(), tb.numerator() as f64 / tb.denominator().max(1) as f64)
        });
        let by_byte = container == "ts";
        let mut keys = Vec::new();
        // Read once to its end, which also builds the index a seek needs: a file written to a socket has none.
        let mut last = None::<f64>;
        for read in ictx.packets() {
            // Not the end: a stretch cut short would be placed by the wrong packet.
            let (stream, packet) = read.map_err(|e| format!("the stretch broke off: {e}"))?;
            if let (true, Some((_, unit)), Some(pts)) = (by_byte && packet.is_key(), picture.filter(|(i, _)| *i == stream.index()), packet.pts()) {
                let byte = packet.position();
                if byte >= 0 {
                    keys.push((pts as f64 * unit, byte as i64));
                }
            }
            if stream.index() == index {
                if let Some(pts) = packet.pts() {
                    let to = (pts + packet.duration().max(0)) as f64 * unit;
                    last = Some(last.map_or(to, |l| l.max(to)));
                }
            }
        }
        let base = end - last.ok_or("the stretch has no sound to place it by")?;
        let guard = ReadGuard::new(STALL_BYTES, None);
        let mut session = ThumbSession::from_input(ictx, THUMB_WIDTH, u32::MAX, &guard)?.with_cells();
        session._keep = Some(keep);
        session.keys = keys;
        Ok(Stretch { session, base })
    }

    pub(crate) fn base(&self) -> f64 {
        self.base
    }

    /// The cell `bucket`, filed for that opening of a link; `false` when the grid is another's now.
    pub(crate) fn file(&mut self, opening: u64, bucket: u32, interval: f64) -> Result<bool, String> {
        let target = bucket as f64 * interval;
        // A session counts from its picture's first frame, the stretch from its first packet of any stream.
        let at = (target - self.base - self.session.start_offset).max(0.0);
        let (pts, jpeg) = self.session.frame_at(at, interval)?;
        let pq = self.session.pq.take();
        let mut inner = lock(&state().inner);
        if inner.link != opening || (inner.interval - interval).abs() > 1e-9 {
            return Ok(false);
        }
        hdr_source(&inner.path, self.session.hdr.is_some());
        if let Some(pq) = pq {
            inner.pq.insert(bucket, pq);
        }
        inner.thumbs.insert(bucket, (pts + self.base + self.session.start_offset, jpeg));
        Ok(true)
    }
}

pub fn thumb_start(path: String, duration: f64) {
    init();
    let state = state();
    let gen = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let inner_arc = state.inner.clone();
    let gen_arc = state.generation.clone();
    let pending_arc = state.pending.clone();

    {
        let mut inner = lock(&inner_arc);
        ensure_path(&mut inner, &path);
        let new_interval = interval_for(duration);
        // Early hover thumbnails may have been stored at the default interval —
        // with a new interval their bucket numbers mean different positions.
        if (inner.interval - new_interval).abs() > 1e-9 && !inner.thumbs.is_empty() {
            inner.thumbs.clear();
            inner.pq.clear();
        }
        inner.interval = new_interval;
        inner.duration = duration;
        inner.cache_file = cache_path_for(&path);
        inner.epoch = cache_epoch();
        if let Some(cf) = inner.cache_file.clone() {
            if let Some((_, interval, map, pq)) = load_cache(&cf) {
                inner.interval = interval;
                inner.thumbs = map;
                if !pq.is_empty() {
                    hdr_source(&path, true);
                }
                inner.pq = pq;
                inner.dirty = false;
            }
        }
    }

    std::thread::spawn(move || {
        background_qos();
        let (interval, buckets) = {
            let inner = lock(&inner_arc);
            (inner.interval, bucket_count(duration, inner.interval))
        };
        // Each save rewrites the whole file, so the wait between them grows (`SAVE_FIRST`,
        // `SAVE_MOST`); a crash loses at most the last minute of cells. A new pass over the same
        // file keeps what this one made in memory.
        let mut last_save = std::time::Instant::now();
        let mut save_every = SAVE_FIRST;
        for b in 0..buckets as u32 {
            if gen_arc.load(Ordering::SeqCst) != gen {
                return;
            }
            let mut waited = 0u32;
            while pending_arc.load(Ordering::SeqCst) > 0 && waited < 1000 {
                std::thread::sleep(std::time::Duration::from_millis(5));
                waited += 5;
            }
            let started = std::time::Instant::now();
            {
                let mut inner = lock(&inner_arc);
                if inner.path != path {
                    return;
                }
                if !inner.thumbs.contains_key(&b) {
                    let _ = thumb_at(&mut inner, b as f64 * interval);
                }
                if inner.dirty && last_save.elapsed() >= save_every {
                    if let Some(cf) = inner.cache_file.clone() {
                        if save_cache(&cf, &inner.path, inner.epoch, inner.interval, &inner.thumbs, &inner.pq) {
                            inner.dirty = false;
                        }
                    }
                    last_save = std::time::Instant::now();
                    save_every = (save_every * 2).min(SAVE_MOST);
                }
            }
            // The duty cycle, with the mutex released so hover requests skip the queue. The supply
            // is asked per cell, so unplugging is noticed at once. A hover request decodes at full
            // speed on either.
            let spent = started.elapsed();
            let rest = if power::on_battery() {
                (spent * BATTERY_YIELD_MULT)
                    .min(std::time::Duration::from_millis(BATTERY_MAX_YIELD_MS))
            } else {
                (spent / YIELD_RATIO).min(std::time::Duration::from_millis(MAX_YIELD_MS))
            };
            std::thread::sleep(rest.max(std::time::Duration::from_millis(5)));
        }
        let mut inner = lock(&inner_arc);
        if inner.path == path && inner.dirty {
            if let Some(cf) = inner.cache_file.clone() {
                if save_cache(&cf, &inner.path, inner.epoch, inner.interval, &inner.thumbs, &inner.pq) {
                    inner.dirty = false;
                }
            }
        }
    });
}

// Where version 1's thumb_service.rs has its tests; the items after it keep that file's order.
#[allow(clippy::items_after_test_module)]
#[cfg(test)]
mod tests {
    /// `FP_TEST_POSTERS=<file>|<file>…` (`FP_TEST_POSTER_AT`: a fraction of the duration, 0.3):
    /// times a poster's decode at the filed width with no deadline, for setting `POSTER_DEADLINE`
    /// and `POSTER_STALL_BYTES`: `cargo test --release poster_smoke -- --nocapture`.
    /// `FP_TEST_DUMP=<folder>` keeps the pictures; `FP_TEST_POSTER_BUDGET=1` decodes under the real
    /// budget and says what stopped it.
    #[test]
    fn poster_smoke() {
        use super::{open_input, poster_box, ReadGuard, ThumbSession, MAX_INTERVAL, POSTER_DEADLINE, POSTER_STALL_BYTES};
        let Ok(list) = std::env::var("FP_TEST_POSTERS") else {
            return;
        };
        let _ = ffmpeg::init();
        let at: f64 = std::env::var("FP_TEST_POSTER_AT").ok().and_then(|v| v.parse().ok()).unwrap_or(0.3);
        let budget = std::env::var_os("FP_TEST_POSTER_BUDGET").is_some();
        for path in list.split('|').filter(|p| !p.is_empty()) {
            let started = std::time::Instant::now();
            let guard = if budget { ReadGuard::new(POSTER_STALL_BYTES, Some(POSTER_DEADLINE)) } else { ReadGuard::new(i64::MAX, None) };
            let name = std::path::Path::new(path).file_name().unwrap().to_string_lossy().into_owned();
            let ictx = match open_input(path, &guard) {
                Ok(ictx) => ictx,
                Err(e) => {
                    println!("{name}: open failed in {} ms: {e} ({:?})", started.elapsed().as_millis(), guard.tripped());
                    continue;
                }
            };
            let opened = started.elapsed();
            let duration = ictx.duration() as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE);
            let (w, h) = poster_box(0);
            let mut s = ThumbSession::from_input(ictx, w, h, &guard).expect("session").for_card();
            let r = s.frame_at(duration * at, MAX_INTERVAL);
            if let (Ok(dir), Ok((_, jpeg))) = (std::env::var("FP_TEST_DUMP"), &r) {
                std::fs::write(std::path::Path::new(&dir).join(format!("{name}-{at}.jpg")), jpeg).unwrap();
            }
            let total = guard.bytes_read();
            drop(s);
            println!(
                "{name}: open {} ms, poster {} ms, {:.1} MB read in all, {:?}, {}",
                opened.as_millis(),
                started.elapsed().as_millis(),
                total as f64 / 1e6,
                guard.tripped(),
                r.map(|(pts, jpeg)| format!("frame at {pts:.1} s, {} B", jpeg.len())).unwrap_or_else(|e| e)
            );
        }
    }

    /// The read budget: bytes without a packet first, then the clock; nothing before either limit.
    #[test]
    fn the_read_budget_stops_a_stall_and_a_late_read() {
        use super::{read_budget, Trip};
        use std::time::{Duration, Instant};
        let now = Instant::now();
        let later = now + Duration::from_millis(1500);
        assert_eq!(read_budget(0, 64 << 20, now, None), Trip::No);
        assert_eq!(read_budget(64 << 20, 64 << 20, now, Some(later)), Trip::No);
        assert_eq!(read_budget((64 << 20) + 1, 64 << 20, now, Some(later)), Trip::Stalled);
        assert_eq!(read_budget(1, 64 << 20, later, Some(later)), Trip::Late);
        // Both: the stall is what the file is, the clock may be the disk, so the stall is named.
        assert_eq!(read_budget(i64::MAX, 64 << 20, later, Some(later)), Trip::Stalled);
        // No deadline (the storyboard, the hover): never late, however slow.
        assert_eq!(read_budget(0, 256 << 20, now + Duration::from_secs(3600), None), Trip::No);
    }

    #[test]
    fn a_poster_outcome_remembers_only_what_the_file_is() {
        use super::{poster_outcome, PosterOutcome::*, Trip};
        // A frame, in time or with the deadline passed during the decode forward: kept.
        assert_eq!(poster_outcome(true, Trip::No, Ok(())), Frame);
        assert_eq!(poster_outcome(true, Trip::Late, Ok(())), Frame);
        // Reads that stalled: maybe a hole of zeros, so no frame is kept, whether it opened or not;
        // and not proof of one (a long seek through a file without cues), so not remembered.
        assert_eq!(poster_outcome(true, Trip::Stalled, Ok(())), NotNow);
        assert_eq!(poster_outcome(false, Trip::Stalled, Ok(())), NotNow);
        assert_eq!(poster_outcome(false, Trip::Stalled, Err(false)), NotNow);
        // Out of time without a frame: maybe the disk, tried again next launch.
        assert_eq!(poster_outcome(false, Trip::Late, Ok(())), NotNow);
        assert_eq!(poster_outcome(false, Trip::Late, Err(true)), NotNow);
        // No frame from a file that opened, or one FFmpeg says it cannot read: remembered.
        assert_eq!(poster_outcome(false, Trip::No, Ok(())), Never);
        assert_eq!(poster_outcome(false, Trip::No, Err(true)), Never);
        // A disk error on open: not the file's fault.
        assert_eq!(poster_outcome(false, Trip::No, Err(false)), NotNow);
    }

    /// A read that failed after the file opened: the disk's error is tried again, the file's is not.
    #[test]
    fn a_read_error_after_the_open_is_told_by_whose_it_is() {
        use super::poster_read_error;
        assert_eq!(poster_read_error(None), Ok(()));
        assert_eq!(poster_read_error(Some(&ffmpeg::Error::InvalidData)), Ok(()));
        // The guard's stop is the trip's to tell.
        assert_eq!(poster_read_error(Some(&ffmpeg::Error::Exit)), Ok(()));
        assert_eq!(poster_read_error(Some(&ffmpeg::Error::Other { errno: 5 })), Err(false));
        // A failed seek keeps its error the same way, so a disk error under it is not the file's.
        let mut slot = None;
        let words = super::keep_read_error(&mut slot, ffmpeg::Error::Other { errno: 5 }, "seek");
        assert!(words.starts_with("seek: "));
        assert_eq!(poster_read_error(slot.as_ref()), Err(false));
        let mut slot = None;
        super::keep_read_error(&mut slot, ffmpeg::Error::InvalidData, "seek");
        assert_eq!(poster_read_error(slot.as_ref()), Ok(()));
    }

    /// It fills a gap only: one captured during playback and filed while it decoded stays.
    #[test]
    fn a_decoded_poster_never_replaces_a_filed_one() {
        use super::{cache_epoch, file_cache, poster_bytes};
        let dir = std::env::temp_dir().join(format!("fp-poster-fill-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let source = format!("/fp-test-{}-fill/film.mkv", std::process::id());
        let epoch = cache_epoch();
        let (captured, decoded) = (poster_bytes(&source, b"captured"), poster_bytes(&source, b"decoded"));
        assert!(file_cache(&file, &source, None, epoch, &captured, true).unwrap());
        assert!(!file_cache(&file, &source, None, epoch, &decoded, false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), captured);
        // Nothing left over from the refused write.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_file(&file).unwrap();
        assert!(file_cache(&file, &source, None, epoch, &decoded, false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), decoded);
        std::fs::write(&file, b"FPP?garbage").unwrap();
        assert!(file_cache(&file, &source, None, epoch, &decoded, false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), decoded);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The page reads the purge count while a purge holds the gate (a clear deleting files) without
    /// waiting for it, and reads the purge's own count: a write that noted it is not refused by it.
    #[test]
    fn the_purge_count_is_read_while_a_purge_holds_the_gate() {
        use super::{bump, cache_epoch, cache_gate};
        let mut gate = cache_gate();
        let at = bump(&mut gate);
        // With the gate's mutex behind it, this read would wait for the guard held just above.
        assert!(cache_epoch() >= at);
        drop(gate);
    }

    /// The filing is held to the count the page read when it asked, however late the task started.
    #[test]
    fn a_poster_asked_before_its_entry_left_is_not_filed() {
        use super::{cache_epoch, file_cache, forget_poster, request_epoch};
        let dir = std::env::temp_dir().join(format!("fp-poster-asked-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let source = format!("/fp-test-{}-asked/film.mkv", std::process::id());
        let id = format!("fp-test-asked-{}", std::process::id());
        let asked = request_epoch(cache_epoch() as f64).unwrap();
        forget_poster(id.clone());
        // The task takes its own count only now, after the removal: the asked one still governs.
        let at_task = cache_epoch();
        assert!(at_task > asked);
        assert!(!file_cache(&file, &source, Some(&id), asked.min(at_task), b"decoded", false).unwrap());
        assert!(!file.exists());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(request_epoch(-1.0), None);
        assert_eq!(request_epoch(f64::NAN), None);
        assert_eq!(request_epoch(2.5), None);
        assert_eq!(request_epoch(7.0), Some(7));
    }

    #[test]
    fn a_failure_mark_holds_until_the_file_changes() {
        use super::{stored_parse, FailMark, FAILED_MAGIC, POSTER_MAGIC};
        let mark = FailMark { path: "/films/incomplete.mkv".into(), len: 7_939_000_000, mtime: Some(1_786_000_000_123_456_789) };
        let bytes = mark.bytes();
        assert_eq!(FailMark::parse(&bytes), Some(mark.clone()));
        // The purges read its source as they read a poster's.
        assert_eq!(stored_parse(&bytes, FAILED_MAGIC).map(|(_, s)| s).as_deref(), Some("/films/incomplete.mkv"));
        assert!(stored_parse(&bytes, POSTER_MAGIC).is_none());
        assert_ne!(FailMark { len: mark.len + (1 << 20), ..mark.clone() }, mark);
        // Rewritten within the same second: still a change.
        assert_ne!(FailMark { mtime: Some(1_786_000_000_623_456_789), ..mark.clone() }, mark);
        // Before the epoch, and with no mtime at all: kept as they are.
        for mtime in [Some(-1_000_000_007), None] {
            let other = FailMark { mtime, ..mark.clone() };
            assert_eq!(FailMark::parse(&other.bytes()), Some(other.clone()));
            assert_ne!(other, mark);
        }
        // A truncated or foreign file is no mark.
        assert_eq!(FailMark::parse(&bytes[..bytes.len() - 1]), None);
        assert_eq!(FailMark::parse(b"FPP3\0\0jpeg"), None);
    }

    /// Holes: more than 1 % of the length not allocated. A complete sparse file is not incomplete.
    #[test]
    fn a_file_with_holes_is_told_from_a_complete_sparse_one() {
        use super::has_holes;
        let len = 7_939_000_000;
        assert!(has_holes(len, 43_000_000));
        assert!(!has_holes(len, len));
        assert!(!has_holes(len, len + 4096));
        assert!(!has_holes(len, len - len / 200));
        assert!(!has_holes(0, 0));
    }

    /// One begun after the entry was forgotten is let in, as is any write for another entry.
    #[test]
    fn a_poster_write_is_refused_after_its_entry_is_forgotten() {
        use super::{cache_epoch, cache_gate, file_poster, poster_revocation, revoke};
        let dir = std::env::temp_dir().join(format!("fp-poster-entry-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let source = format!("/fp-test-{}-entry/film.mkv", std::process::id());
        let id = format!("torrent:{}/0", std::process::id());
        let epoch = cache_epoch();
        revoke(&mut cache_gate(), &poster_revocation(&id));
        assert!(!file_poster(&file, &source, Some(&id), epoch, b"refused").unwrap());
        assert!(!file.exists());
        assert!(file_poster(&file, &source, Some("another entry"), epoch, b"other").unwrap());
        assert!(file_poster(&file, &source, Some(&id), cache_epoch(), b"kept").unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), b"kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Refused for a link and a plugin's film, never for a file.
    #[test]
    fn a_capture_from_before_the_links_were_purged_is_not_filed() {
        use super::{poster_file, poster_frame_path, poster_from_frame, purge_link_posters};
        let picture = image::RgbImage::from_fn(64, 36, |x, y| image::Rgb([(x * 4) as u8, (y * 7) as u8, 90]));
        let id = format!("fp-test-network-{}", std::process::id());
        let captured = |source: &str, purged: bool| {
            let frame = poster_frame_path(false);
            picture.save(&frame).unwrap();
            if purged {
                purge_link_posters();
            }
            poster_from_frame(id.clone(), source.into()).unwrap()
        };
        let file = format!("/fp-test-{}-network/film.mkv", std::process::id());
        for source in ["plugin://org.example.shelf/_/1", "https://media.example.com/a.mkv"] {
            assert!(!captured(source, true), "{source}");
            assert!(!poster_file(&id).unwrap().exists());
            assert!(captured(source, false), "{source}: asked for after the purge");
            std::fs::remove_file(poster_file(&id).unwrap()).unwrap();
        }
        assert!(captured(&file, true));
        let _ = std::fs::remove_file(poster_file(&id).unwrap());
    }

    /// A frame captured while the film was on screen as HDR is filed brighter, any other as mpv drew it.
    #[test]
    fn only_a_frame_shown_as_hdr_is_brightened() {
        use super::{poster_file, poster_parse, save_frame_poster};
        let picture = image::RgbImage::from_fn(1920, 1080, |x, y| image::Rgb([(x / 16) as u8, (y / 9) as u8, 60]));
        let mut frame = std::io::Cursor::new(Vec::new());
        picture.write_to(&mut frame, image::ImageFormat::Jpeg).unwrap();
        let id = format!("fp-test-hdr-{}", std::process::id());
        let source = format!("/fp-test-{}-hdr/film.mkv", std::process::id());
        let mean = |hdr: bool| {
            assert!(save_frame_poster(&id, &source, super::cache_epoch(), hdr, frame.get_ref()).unwrap());
            let bytes = std::fs::read(poster_file(&id).unwrap()).unwrap();
            let poster = image::load_from_memory(poster_parse(&bytes).unwrap().0).unwrap().to_rgb8();
            assert_eq!(poster.dimensions(), (960, 540));
            poster.as_raw().iter().map(|v| f64::from(*v)).sum::<f64>() / poster.as_raw().len() as f64
        };
        let (plain, brighter) = (mean(false), mean(true));
        let _ = std::fs::remove_file(poster_file(&id).unwrap());
        assert!(brighter > plain * 1.2, "{plain} as drawn, {brighter} brightened");
    }

    /// The queue's and the stills' (no card) and an SDR film's (no PQ cell) stay the hover's bytes.
    #[test]
    fn a_storyboard_frame_is_brightened_for_an_hdr_card_alone() {
        use super::{jpeg_of, storyboard_poster};
        let hover = jpeg_of(&[40; 16 * 16 * 3], 16, 16).unwrap();
        let cell = jpeg_of(&[90; 16 * 16 * 3], 16, 16).unwrap();
        assert_eq!(*storyboard_poster(&hover, Some(&cell), false).unwrap(), hover[..]);
        assert_eq!(*storyboard_poster(&hover, None, true).unwrap(), hover[..]);
        assert_ne!(*storyboard_poster(&hover, Some(&cell), true).unwrap(), hover[..]);
    }

    #[test]
    fn averaging_keeps_the_levels() {
        use super::averaged;
        let gray = averaged(&image::RgbImage::from_pixel(1003, 407, image::Rgb([51; 3])), 200, 100);
        assert_eq!(gray.dimensions(), (251, 102));
        assert!(gray.pixels().all(|p| p.0.iter().all(|v| (v - 0.2).abs() < 1e-5)));
        assert_eq!(averaged(&image::RgbImage::new(64, 36), 1920, 1080).dimensions(), (64, 36));
    }

    /// Those files do not say their addresses, so links made private take all of them.
    #[test]
    fn links_made_private_take_the_pictures_of_plugins_pages() {
        use super::{forget_plugin_pictures, PrivacyState};
        use crate::plugins::kept_on_disk::{Place, Rules};
        let root = std::env::temp_dir().join(format!("fp-test-plugin-pictures-{}", std::process::id()));
        let place = Place::at(root.clone(), Rules { keeps: |_| true, epoch: || 0, commit: |_, _, commit| commit() });
        let picture = place.keep_any(7, "https://media.example.test/poster.png");
        let whitelist = |links: bool| PrivacyState { allowed: vec!["/Films".into()], links, ..PrivacyState::default() };
        for (rules, what) in [(PrivacyState::default(), "no whitelist"), (whitelist(true), "links kept")] {
            forget_plugin_pictures(&rules, &place);
            assert!(picture.exists(), "{what}");
        }
        forget_plugin_pictures(&whitelist(false), &place);
        assert!(!picture.exists() && !picture.parent().unwrap().exists());
        let _ = std::fs::remove_dir_all(root);
    }

    /// An upright picture stands whole in the box, and nothing is enlarged.
    #[test]
    fn a_poster_fits_its_cards_box() {
        use super::{fit_even, poster_box};
        assert_eq!(poster_box(640), (640, 360));
        assert_eq!(poster_box(0), (960, 540));
        assert_eq!(poster_box(4000), (960, 540));
        assert_eq!(poster_box(10), (64, 36));
        // A 4K frame into the large card's box, a phone's upright one into it, a small file left as it is.
        assert_eq!(fit_even(3840.0, 2160.0, 640, 360), (640, 360));
        assert_eq!(fit_even(1080.0, 1920.0, 640, 360), (202, 358));
        assert_eq!(fit_even(720.0, 3840.0, 640, 360), (68, 360));
        assert_eq!(fit_even(480.0, 270.0, 640, 360), (480, 270));
        // The storyboard's width alone, as before: only the width is bounded.
        assert_eq!(fit_even(1920.0, 800.0, 320, u32::MAX), (320, 132));
    }

    /// Refused, nothing is left under either name.
    #[test]
    fn a_frame_poster_is_in_place_only_once_let_in() {
        use super::{cache_epoch, cache_gate, file_poster, revoke};
        let dir = std::env::temp_dir().join(format!("fp-poster-commit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let listing = || -> Vec<String> {
            let mut names: Vec<String> =
                std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        let root = format!("/fp-test-{}-poster-commit", std::process::id());
        let source = format!("{root}/film.mkv");
        // Refused: its folder forgotten after the write began.
        let epoch = cache_epoch();
        revoke(&mut cache_gate(), &root);
        assert!(!file_poster(&file, &source, None, epoch, b"refused").unwrap());
        assert!(listing().is_empty(), "{:?}", listing());
        // Let in: only the poster's own name, with the bytes written.
        assert!(file_poster(&file, &source, None, cache_epoch(), b"kept").unwrap());
        assert_eq!(listing(), vec!["poster.fpp".to_string()]);
        assert_eq!(std::fs::read(&file).unwrap(), b"kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A saved poster is scaled down to the card that asks, and handed over untouched when it fits.
    #[test]
    fn a_saved_poster_is_fitted_to_the_card() {
        use super::fit_jpeg;
        let (w, h) = (960u32, 540u32);
        let rgb: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, (i / w % 256) as u8, 90]).collect();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 78)
            .encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
            .unwrap();
        let size = |bytes: &[u8]| image::load_from_memory(bytes).map(|i| (i.width(), i.height())).unwrap();
        assert_eq!(size(&fit_jpeg(&jpeg, 640).unwrap()), (640, 360));
        assert_eq!(size(&fit_jpeg(&jpeg, 384).unwrap()), (384, 216));
        assert!(matches!(fit_jpeg(&jpeg, 960).unwrap(), std::borrow::Cow::Borrowed(_)));
        assert!(matches!(fit_jpeg(&jpeg, 0).unwrap(), std::borrow::Cow::Borrowed(_)));
    }

    #[test]
    fn release_under_lets_go_of_a_file_in_the_folder() {
        use super::{lock, release_under, ThumbState};
        use std::path::Path;
        let root = std::env::temp_dir().join("torrents");
        let film = root.join("Film [08ada5a7a6183aae1e09d831df6748d566095a10]");
        let state = ThumbState::default();
        lock(&state.inner).path = film.join("Season 1").join("e01.mkv").to_string_lossy().into_owned();
        release_under(&state, &root.join("Other [0123456789abcdef0123456789abcdef01234567]"));
        assert!(!lock(&state.inner).path.is_empty(), "a file in another folder was let go");
        // A sibling whose name merely starts the same is another folder.
        release_under(&state, Path::new(&format!("{}x", film.display())));
        assert!(!lock(&state.inner).path.is_empty(), "a prefix of the name was taken for the folder");
        release_under(&state, &film);
        assert!(lock(&state.inner).path.is_empty());
    }

    /// `FP_TEST_VIDEO=<abs path> cargo test --lib crop_smoke -- --nocapture`.
    /// Prints what the detector found; asserts only that it ran.
    #[test]
    fn crop_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            eprintln!("FP_TEST_VIDEO not set, skipping");
            return;
        };
        let t = std::time::Instant::now();
        let positions = std::env::var("FP_TEST_POS").ok().map(|p| {
            p.split(',').filter_map(|x| x.trim().parse::<f64>().ok()).collect::<Vec<_>>()
        });
        let rect = super::detect_crop(&path, positions).expect("detect");
        eprintln!("crop: {rect:?} in {:?}", t.elapsed());
    }

    use super::*;

    /// `shared/path-under.txt` is the contract between `path_under` and `pathUnder` in the page's
    /// format.ts: a disagreement is a leak nothing shows.
    #[test]
    fn path_under_agrees_with_the_shared_vectors() {
        let vectors = include_str!("../../shared/path-under.txt");
        let mut checked = 0;
        for (n, line) in vectors.lines().enumerate() {
            let line = line.trim_end_matches(['\r', '\n']);
            if line.trim().is_empty() || line.starts_with('#') {
                continue;
            }
            let mut parts = line.split('\t');
            let (Some(path), Some(root), Some(want), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                panic!("line {}: expected <path> TAB <root> TAB yes|no, got {line:?}", n + 1);
            };
            let want = match want.trim() {
                "yes" => true,
                "no" => false,
                other => panic!("line {}: expected yes|no, got {other:?}", n + 1),
            };
            assert_eq!(
                path_under(path, root),
                want,
                "line {}: path_under({path:?}, {root:?})",
                n + 1,
            );
            checked += 1;
        }
        // A floor, so that a file moved or reformatted cannot pass in silence.
        assert!(checked >= 15, "only {checked} vectors parsed — did the file move?");
    }

    #[test]
    fn a_name_that_cannot_be_decoded_or_cut_at_a_byte_is_still_compared() {
        // Byte 7 is inside a letter.
        assert!(path_under("/ab фильм/a.mkv", "/AB Фильм"));
        assert!(path_under("file:///Movies/100%/a.mkv", "/Movies/100%"));
        assert!(path_under("file:///%D0%A4/a.mkv", "/ф"));
    }

    /// `src-skathi/shared/privacy-decision.txt` is the contract between `decide` and
    /// `isPrivateUnder` in the page's privacy.ts; this side decides whether anything lands on disk.
    #[test]
    fn decide_agrees_with_the_shared_vectors() {
        let vectors = include_str!("../shared/privacy-decision.txt");
        let list = |field: &str| -> Vec<String> {
            if field == "-" {
                Vec::new()
            } else {
                field.split('|').map(str::to_string).collect()
            }
        };
        let flag = |field: &str, n: usize| match field {
            "yes" => true,
            "no" => false,
            other => panic!("line {n}: expected yes|no, got {other:?}"),
        };
        let mut checked = 0;
        for (i, line) in vectors.lines().enumerate() {
            let n = i + 1;
            let line = line.trim_end_matches('\r');
            if line.trim().is_empty() || line.starts_with('#') {
                continue;
            }
            let fields: Vec<&str> = line.split('\t').collect();
            let [src, all, excluded, allowed, links, root, want] = fields[..] else {
                panic!("line {n}: expected 7 tab-separated fields, got {line:?}");
            };
            let state = PrivacyState {
                all: flag(all, n),
                roots: list(excluded),
                allowed: list(allowed),
                links: flag(links, n),
                torrent_root: if root == "-" { String::new() } else { root.to_string() },
            };
            let want = match want {
                "private" => true,
                "kept" => false,
                other => panic!("line {n}: expected private|kept, got {other:?}"),
            };
            assert_eq!(decide(src, &state), want, "line {n}: {line:?}");
            checked += 1;
        }
        assert!(checked >= 30, "only {checked} vectors parsed — did the file move?");
    }

    /// Not in the shared vectors: the page decodes a `file:` URL and judges the file it names.
    #[test]
    fn a_file_url_is_refused_under_a_whitelist_on_this_side() {
        let state = PrivacyState { allowed: vec!["/".into()], roots: vec!["/Movies/Private".into()], ..Default::default() };
        assert!(decide("file:///Movies/Private/a.mkv", &state));
        assert!(decide("FILE:///Other/a.mkv", &state));
        assert!(!decide("/Other/a.mkv", &state));
        let none = PrivacyState::default();
        assert!(!decide("file:///Other/a.mkv", &none));
    }

    #[test]
    fn a_torrent_stream_is_told_from_a_link_by_its_whole_shape() {
        let hash = "0123456789abcdef0123456789abcdef01234567";
        assert!(is_torrent_stream(&format!("http://127.0.0.1:5/t/{hash}/0")));
        assert!(is_torrent_stream(&format!("http://127.0.0.1:5/t/{hash}/12/a.mkv")));
        assert!(!is_torrent_stream(&format!("http://127.0.0.1:/t/{hash}/0")));
        assert!(!is_torrent_stream(&format!("http://127.0.0.1:5/t/{hash}/")));
        assert!(!is_torrent_stream(&format!("http://127.0.0.1:5/t/{hash}/1x")));
        assert!(!is_torrent_stream(&format!("http://127.0.0.1:5/t/{}/0", &hash[1..])));
        assert!(!is_torrent_stream("http://127.0.0.1:5/t/"));
    }

    /// FP_TEST_VIDEO=<path> cargo test container_title_smoke -- --nocapture
    ///
    /// Prints the value rather than asserting one: most files carry no title tag.
    #[test]
    fn container_title_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        for _ in 0..3 {
            let t = std::time::Instant::now();
            let title = container_title(&path);
            println!("container_title {:?} -> {title:?}", t.elapsed());
        }
    }

    /// FP_TEST_VIDEO=<path> cargo test thumb_smoke -- --nocapture
    ///
    /// `FP_TEST_POS=2100,2400` picks the positions, and `FP_TEST_DUMP=<dir>` writes the JPEGs out:
    /// a wrong color passes every assertion, so it has to be looked at.
    #[test]
    fn thumb_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        let mut s = ThumbSession::open(&path).expect("open session");
        println!("hdr = {:?}", s.hdr);
        let positions: Vec<f64> = match std::env::var("FP_TEST_POS") {
            Ok(v) => v.split(',').filter_map(|p| p.trim().parse().ok()).collect(),
            Err(_) => vec![0.0, 5.0, 30.0, 59.0],
        };
        let dump = std::env::var("FP_TEST_DUMP").ok();
        for pos in positions {
            let (pts, jpeg) = s.frame_at(pos, 10.0).expect("frame_at");
            println!("pos={pos} -> pts={pts:.3} jpeg={} bytes", jpeg.len());
            assert!(jpeg.len() > 500);
            if let Some(dir) = &dump {
                let file = std::path::Path::new(dir).join(format!("thumb-{pos}.jpg"));
                std::fs::write(&file, &jpeg).expect("write dump");
                println!("  wrote {}", file.display());
            }
        }
    }

    /// A black frame is refused, a dark but real scene is not.
    #[test]
    fn black_frames_are_refused() {
        let black = vec![0u8; 320 * 180 * 3];
        let mut noisy = Vec::with_capacity(320 * 180 * 3);
        for i in 0..320 * 180 {
            let v = if i % 2 == 0 { 90 } else { 170 };
            noisy.extend_from_slice(&[v, v, v]);
        }
        assert!(!poster_usable(&black));
        assert!(poster_usable(&noisy));
        // A dark but real scene — the case an absolute threshold got wrong.
        let dark: Vec<u8> = (0..320 * 180)
            .flat_map(|i| {
                let v = if i % 3 == 0 { 8u8 } else { 26 };
                [v, v, v]
            })
            .collect();
        assert!(poster_usable(&dark));
    }

    #[test]
    fn bucket_rounding() {
        // The nearest cell, not the containing one: 7 s is 3 s from cell 1 and 7 s from cell 0.
        assert_eq!(bucket_for(7.0, 10.0, 0.0), 1);
        assert_eq!(bucket_for(4.9, 10.0, 0.0), 0);
        assert_eq!(bucket_for(0.0, 10.0, 0.0), 0);
        // Worst case is now half a step instead of a whole one.
        for pos in [0.3, 12.7, 99.9, 355.5] {
            let cell = bucket_for(pos, 10.0, 0.0) as f64 * 10.0;
            assert!(
                (cell - pos).abs() <= 5.0 + 1e-9,
                "pos {pos} -> cell {cell}: further than half a step"
            );
        }
        let last = bucket_count(100.0, 10.0) as u32 - 1;
        assert_eq!(bucket_for(100.0, 10.0, 100.0), last);
        assert!((last as f64 * 10.0) <= 100.0);
        assert_eq!(
            bucket_for(105.0, 10.0, 105.0),
            bucket_count(105.0, 10.0) as u32 - 1
        );
    }

    /// It must land on the position asked for, not on the keyframe before it.
    /// FP_TEST_VIDEO=<path> cargo test thumb_exact_lands -- --nocapture
    #[test]
    fn thumb_exact_lands() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        let mut s = ThumbSession::open(&path).expect("open session");
        for pos in [3.7, 17.3, 41.9, 52.4] {
            let (pts, jpeg) = s.frame_exact_at(pos).expect("frame_exact_at");
            println!("pos={pos} -> pts={pts:.3} jpeg={} bytes", jpeg.len());
            assert!(jpeg.len() > 500);
            // One frame of slack: the decoder stops at the first frame at or
            // past the target, exactly as mpv's hr-seek does.
            assert!(
                pts >= pos - 0.1 && pts - pos < 0.5,
                "pos {pos}: landed on {pts:.3}, not the frame asked for"
            );
        }
        // The storyboard's verdict for the file must survive a hover request.
        assert!(!s.refine_mode, "frame_exact_at must not set refine_mode");
    }

    /// Neighboring cells are different frames, even when the GOP is longer than the step.
    /// FP_TEST_VIDEO=<path> cargo test thumb_grid_distinct -- --nocapture
    #[test]
    fn thumb_grid_distinct() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        let mut s = ThumbSession::open(&path).expect("open session");
        let interval = interval_for(60.0);
        let mut prev: Option<(f64, Vec<u8>)> = None;
        for b in 0..40u32 {
            let target = b as f64 * interval;
            let (pts, jpeg) = s.frame_at(target, interval).expect("frame_at");
            assert!(
                (pts - target).abs() <= interval,
                "bucket {b}: target={target:.3} -> pts={pts:.3}, missed by more than one step"
            );
            if let Some((ppts, pjpeg)) = &prev {
                assert!(
                    pts > *ppts,
                    "bucket {b}: pts is not increasing ({ppts:.3} -> {pts:.3})"
                );
                assert!(
                    *pjpeg != jpeg,
                    "bucket {b}: same image as the previous cell"
                );
            }
            prev = Some((pts, jpeg));
        }
        println!("step {interval:.3} s, 40 cells — every frame distinct");
    }

    /// A source longer than the header's `u16` is cut on a character boundary.
    #[test]
    fn poster_header_cuts_long_sources_on_a_char_boundary() {
        // Two-byte characters only: byte 65535 is the middle of one.
        let source = "é".repeat(40_000);
        let bytes = poster_bytes(&source, b"jpeg");
        let (jpeg, kept) = poster_parse(&bytes).expect("parses");
        assert_eq!(jpeg, b"jpeg");
        assert_eq!(kept.len(), 65_534);
        assert!(source.starts_with(&kept));
        let short = poster_bytes("https://example.com/v", b"x");
        assert_eq!(poster_parse(&short).unwrap().1, "https://example.com/v");
    }

    #[test]
    fn link_posters_are_told_from_file_posters_by_their_source() {
        for url in ["https://example.com/v", "HTTP://x", " rtsp://cam", "magnet:?xt=urn"] {
            assert!(is_network_source(url), "{url}");
        }
        for path in ["/Users/me/Movies/a.mkv", r"C:\Films\a.mkv", "file:///a.mkv", "httpx://a", "edl://a"] {
            assert!(!is_network_source(path), "{path}");
        }
        // Not a link by its scheme, and still a frame of something that came over the network.
        assert!(!is_network_source("plugin://org.example.shelf/item-1"));
        assert!(came_over_the_network("plugin://org.example.shelf/item-1"));
        assert!(came_over_the_network("https://media.example.com/a.mkv"));
        assert!(!came_over_the_network("/Users/anna/Movies/plugin.mkv"));
    }
}

/// Thumbnail for a position: [f64 key LE][JPEG].
///
/// `exact = false` (the cursor is moving) answers from the grid; the key is the cell's index, since
/// some containers carry no PTS. `exact = true` (at rest) decodes the frame at that position; the
/// key is its PTS, and the frame is not stored in `thumbs`, which is the grid that goes to disk.
/// The two key spaces overlap, so the caller keeps them in separate maps.
pub fn thumb_get(path: String, pos: f64, exact: bool) -> Result<Vec<u8>, String> {
    init();
    let state = state();
    let arc = state.inner.clone();
    let pending = state.pending.clone();
    pending.fetch_add(1, Ordering::SeqCst);
    let res = (move || {
        let mut inner = lock(&arc);
        ensure_path(&mut inner, &path);
        let (key, jpeg) = if exact {
            open_session(&mut inner)?;
            inner.session.as_mut().unwrap().frame_exact_at(pos)?
        } else {
            let (bucket, jpeg) = thumb_at(&mut inner, pos)?;
            (bucket as f64, jpeg)
        };
        let mut out = Vec::with_capacity(8 + jpeg.len());
        out.extend_from_slice(&key.to_le_bytes());
        out.extend_from_slice(&jpeg);
        Ok(out)
    })();
    pending.fetch_sub(1, Ordering::SeqCst);
    res
}

/// The storyboard's and the hover's session for the file of `inner`, opened on first use; whether the
/// file is HDR is known from here on (`hdr_source`).
fn open_session(inner: &mut ThumbInner) -> Result<(), String> {
    // A link's cells come from what playback has loaded (stream_cells.rs) and from nowhere else: opened here it
    // would be pulled a second time.
    if crate::preview_link::is_link(&inner.path) {
        return Err("a link is not opened for a frame".into());
    }
    // A session whose reads ran out of budget has an input that refuses every read from then on: the
    // next request opens the file again (a hover elsewhere in a download may well land on data).
    if inner.session.as_ref().is_some_and(|s| s.guard.tripped() != Trip::No) {
        inner.session = None;
    }
    if inner.session.is_none() {
        let session = ThumbSession::open(&inner.path)?.with_cells();
        hdr_source(&inner.path, session.hdr.is_some());
        inner.session = Some(session);
    }
    Ok(())
}

/// The file whose storyboard is known to be HDR or not. A lock of its own, never held while
/// decoding: the page's thread asks at every hover (`has_pq_cells`).
static HDR_SOURCE: Mutex<Option<(String, bool)>> = Mutex::new(None);

fn hdr_source(path: &str, hdr: bool) {
    *HDR_SOURCE.lock().unwrap_or_else(|p| p.into_inner()) = Some((path.to_string(), hdr));
}

/// What `path` was is no longer known: another film may be at the same address.
fn hdr_forget(path: &str) {
    let mut source = HDR_SOURCE.lock().unwrap_or_else(|p| p.into_inner());
    source.take_if(|(p, _)| p == path);
}

/// Whether `path`'s storyboard has PQ cells (it is an HDR file): the page then shows its cells on the
/// preview layer, where the host shows HDR. `false` while that is not known yet.
pub fn has_pq_cells(path: &str) -> bool {
    HDR_SOURCE.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|(p, hdr)| p == path && *hdr)
}

/// `thumb_get` with the PQ picture of the same frame, for the preview layer; the key is the same.
/// An error for a file that is not HDR.
pub fn thumb_get_pq(path: &str, pos: f64, exact: bool) -> Result<(f64, Vec<u8>), String> {
    init();
    let state = state();
    let pending = state.pending.clone();
    pending.fetch_add(1, Ordering::SeqCst);
    let res = (|| {
        let mut inner = lock(&state.inner);
        ensure_path(&mut inner, path);
        if exact {
            open_session(&mut inner)?;
            let session = inner.session.as_mut().unwrap();
            let (pts, _) = session.frame_exact_at(pos)?;
            return session.pq.take().map(|pq| (pts, pq)).ok_or_else(|| "not an HDR file".to_string());
        }
        let (bucket, _) = thumb_at(&mut inner, pos)?;
        inner.pq.get(&bucket).map(|pq| (bucket as f64, pq.clone())).ok_or_else(|| "not an HDR file".to_string())
    })();
    pending.fetch_sub(1, Ordering::SeqCst);
    res
}

/// `FPUI_PREVIEW_DUMP=<dir>`: a PQ picture the layer was given, as its JPEG there (the preview core's
/// frames go there as PNGs, preview.rs `dump`), to set the two side by side. Never a link's.
pub fn dump_pq_cell(path: &str, jpeg: &[u8], name: &str) {
    if crate::preview_link::is_link(path) {
        return;
    }
    if let Some(dir) = std::env::var_os("FPUI_PREVIEW_DUMP") {
        let _ = std::fs::write(Path::new(&dir).join(name), jpeg);
    }
}

/// A PQ cell as the preview layer takes it, with its width and height: 10-bit words with two bits
/// of alpha, `bgr` for Metal's `BGR10A2Unorm`, else D3D's `R10G10B10A2_UNORM`, cut to `crop` (x, y,
/// w, h as fractions of the frame).
pub fn pq_cell_words(jpeg: &[u8], crop: [f64; 4], bgr: bool) -> Result<(Vec<u32>, u32, u32), String> {
    let img = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg).map_err(|e| format!("the PQ cell: {e}"))?.into_rgb8();
    let (fw, fh) = (img.width() as f64, img.height() as f64);
    let [cx, cy, cw, ch] = crop.map(|v| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 });
    let (cw, ch) = if cw <= 0.0 || ch <= 0.0 { (1.0, 1.0) } else { (cw, ch) };
    let x0 = (cx * fw).round().clamp(0.0, fw - 1.0) as u32;
    let y0 = (cy * fh).round().clamp(0.0, fh - 1.0) as u32;
    let w = ((cw * fw).round() as u32).clamp(1, img.width() - x0);
    let h = ((ch * fh).round() as u32).clamp(1, img.height() - y0);
    // Eight bits to ten: the top bits repeated, so 255 is 1023.
    let ten = |v: u8| ((v as u32) << 2) | ((v as u32) >> 6);
    let mut out = Vec::with_capacity((w * h) as usize);
    for y in y0..y0 + h {
        for x in x0..x0 + w {
            let [r, g, b] = img.get_pixel(x, y).0;
            let (lo, hi) = if bgr { (ten(b), ten(r)) } else { (ten(r), ten(b)) };
            out.push((3 << 30) | (hi << 20) | (ten(g) << 10) | lo);
        }
    }
    Ok((out, w, h))
}

/// Container titles for local files, in the order given; `None` for a file with no title tag. Opens
/// without `avformat_find_stream_info`, which a title does not need: 0.10 ms a file against 0.27 ms
/// (MKV, warm).
pub fn container_titles(paths: Vec<String>) -> Vec<Option<String>> {
    init();
    paths.iter().map(|p| container_title(p)).collect()
}

fn container_title(path: &str) -> Option<String> {
    let c_path = std::ffi::CString::new(path).ok()?;
    let key = std::ffi::CString::new("title").ok()?;
    // SAFETY: `avformat_open_input` fills a null local with a context it
    // allocates, given a NUL-terminated path and no format or options; the
    // context is closed on every path out once it is open. The dictionary
    // entry and its value belong to the context and are copied out before it
    // closes.
    unsafe {
        let mut ctx: *mut ffmpeg::sys::AVFormatContext = std::ptr::null_mut();
        if ffmpeg::sys::avformat_open_input(
            &mut ctx,
            c_path.as_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) < 0
        {
            return None;
        }
        let entry =
            ffmpeg::sys::av_dict_get((*ctx).metadata, key.as_ptr(), std::ptr::null(), 0);
        let title = if entry.is_null() {
            None
        } else {
            let value = std::ffi::CStr::from_ptr((*entry).value)
                .to_string_lossy()
                .trim()
                .to_string();
            (!value.is_empty()).then_some(value)
        };
        ffmpeg::sys::avformat_close_input(&mut ctx);
        title
    }
}

// ---- Saved posters ---------------------------------------------------------
//
// A frame captured while the film plays: the data is on disk then (a torrent's holes read back as
// zeros), and the picture outlives the file. The source path is written into the file, by which an
// excluded folder finds it.

/// Bumped when the conversion of colors changes: a poster is captured once and then kept.
const POSTER_MAGIC: &[u8; 4] = b"FPP3";

/// Mean luma and its mean absolute deviation, on a packed RGB buffer.
fn rgb_stats(rgb: &[u8]) -> (f64, f64) {
    if rgb.is_empty() {
        return (0.0, 0.0);
    }
    let luma: Vec<f64> = rgb
        .as_chunks::<3>()
        .0
        .iter()
        .map(|p| 0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64)
        .collect();
    let mean = luma.iter().sum::<f64>() / luma.len() as f64;
    let spread = luma.iter().map(|v| (v - mean).abs()).sum::<f64>() / luma.len() as f64;
    (mean, spread)
}

/// Only the degenerate frame is refused (a black one, a white flash, a flat card), never a dark or
/// a dull one: a legible scene of a 4K HDR release had a luma spread of 2.7, so a threshold set on
/// SDR content would refuse most of an HDR film.
fn poster_usable(rgb: &[u8]) -> bool {
    let (mean, spread) = rgb_stats(rgb);
    mean >= 2.0 && spread >= 2.0
}

fn posters_dir() -> Option<PathBuf> {
    let dir = cache_dir().join("posters");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn poster_file(id: &str) -> Option<PathBuf> {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut h);
    Some(posters_dir()?.join(format!("{:016x}.fpp", h.finish())))
}

/// The saved poster for `id`, fitted to a card `width` device pixels wide (`poster_box`; 0 as
/// filed), with the 8-byte header the decoded posters have. The file keeps the widest size.
pub fn poster_saved(id: String, width: u32) -> Result<Vec<u8>, String> {
    let file = poster_file(&id).ok_or("no cache directory")?;
    let bytes = std::fs::read(file).map_err(|_| "no saved poster".to_string())?;
    let (jpeg, _) = poster_parse(&bytes).ok_or("unreadable poster")?;
    Ok(respond(0.0, &fit_jpeg(jpeg, width)?))
}

/// A JPEG fitted to a card's box (`poster_box`); the same bytes when it already fits.
fn fit_jpeg(jpeg: &[u8], width: u32) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    use std::borrow::Cow;
    if width == 0 {
        return Ok(Cow::Borrowed(jpeg));
    }
    let (max_w, max_h) = poster_box(width);
    let decoder = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(jpeg)).map_err(|e| e.to_string())?;
    let (w, h) = image::ImageDecoder::dimensions(&decoder);
    if w <= max_w && h <= max_h {
        return Ok(Cow::Borrowed(jpeg));
    }
    let decoded = image::DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?.to_rgb8();
    let (out_w, out_h) = fit_even(f64::from(w), f64::from(h), max_w, max_h);
    // Catmull-Rom keeps the edges the filing's triangle filter has already softened once.
    let small = image::imageops::resize(&decoded, out_w, out_h, image::imageops::FilterType::CatmullRom);
    let mut out = Vec::new();
    // Above the filing's quality: this is a second encoding of the same picture.
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, POSTER_REFIT_QUALITY)
        .encode(small.as_raw(), out_w, out_h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("jpeg: {e}"))?;
    Ok(Cow::Owned(out))
}

/// The quality of a saved poster scaled down for a card (`fit_jpeg`).
const POSTER_REFIT_QUALITY: u8 = 88;

/// `(jpeg, source path)` out of a stored poster.
fn poster_parse(bytes: &[u8]) -> Option<(&[u8], String)> {
    stored_parse(bytes, POSTER_MAGIC)
}

/// `(what follows, source path)` out of a file of the posters' folder that starts with `magic`.
fn stored_parse<'a>(bytes: &'a [u8], magic: &[u8; 4]) -> Option<(&'a [u8], String)> {
    if bytes.len() < 6 || &bytes[..4] != magic {
        return None;
    }
    let n = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let path = String::from_utf8(bytes.get(6..6 + n)?.to_vec()).ok()?;
    Some((bytes.get(6 + n..)?, path))
}

/// The posters' half of `forget_thumbs_under`.
pub fn purge_posters(root: &str) {
    // Unreadable or from an older format: cannot be attributed, so it goes.
    remove_posters_where(|source| source.is_none_or(|src| path_under(src, root)));
}

// ---- A poster from the frame on screen -------------------------------------
//
// The start screen's poster of every source is the frame playback shows, tone-mapped by its
// renderer: decoded here it would be other colors and, for a link, the stream pulled a second time.
// mpv writes it (`screenshot-to-file … video`, `async`, frame-poster.ts); `poster_from_frame` files
// it.

/// The frame mpv is writing for the capture under way: ours rather than passed in, since it is read
/// and deleted. With it, `cache_epoch` at the request, which the filing is held to, and whether the
/// picture was on screen as HDR then (`lifted`).
///
/// A new name for every capture: mpv may write the file after `wait_for_frame` has given up, and
/// under a fixed name that would be taken for the next capture's frame. Swept by
/// `sweep_poster_frames`.
static INCOMING_FRAME: Mutex<Option<(PathBuf, u64, bool)>> = Mutex::new(None);
static FRAME_SEQ: AtomicU64 = AtomicU64::new(0);
const FRAME_PREFIX: &str = "poster-frame";

fn incoming_frame() -> Option<(PathBuf, u64, bool)> {
    INCOMING_FRAME.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Delete every frame mpv was asked to write and nothing filed.
pub fn sweep_poster_frames() {
    let Ok(entries) = std::fs::read_dir(cache_dir()) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(FRAME_PREFIX) && name.ends_with(".jpg") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The path to hand mpv for a new capture, after sweeping what earlier ones left. `hdr`: the picture is
/// on screen as HDR. mpv's frame is SDR, darker than that picture and than the film's own SDR grade, so the
/// card is brightened; a film tone-mapped on screen is left as it is, since its card already matches.
pub fn poster_frame_path(hdr: bool) -> String {
    let _ = std::fs::create_dir_all(cache_dir());
    sweep_poster_frames();
    let n = FRAME_SEQ.fetch_add(1, Ordering::Relaxed);
    let path = cache_dir().join(format!("{FRAME_PREFIX}-{}-{n}.jpg", std::process::id()));
    *INCOMING_FRAME.lock().unwrap_or_else(|e| e.into_inner()) = Some((path.clone(), cache_epoch(), hdr));
    path.to_string_lossy().into_owned()
}

/// Whether mpv has finished writing the frame. Every way out of a capture asks this first, so that
/// nothing is deleted under mpv's hands; the page then checks that the file has not changed.
pub fn poster_frame_ready() -> bool {
    incoming_frame().is_some_and(|(frame, ..)| wait_for_frame(&frame).is_ok())
}

/// The frame once it is a whole JPEG (it ends with the end-of-image marker): with `async` the
/// command answers before the file is written.
fn wait_for_frame(frame: &Path) -> Result<Vec<u8>, String> {
    let started = std::time::Instant::now();
    loop {
        if let Ok(bytes) = std::fs::read(frame) {
            if bytes.len() > 4 && bytes.ends_with(&[0xFF, 0xD9]) {
                return Ok(bytes);
            }
        }
        if started.elapsed() > std::time::Duration::from_secs(5) {
            return Err("mpv wrote no frame".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// Files the frame mpv wrote as the entry's poster. The frame is deleted whatever happens.
pub fn poster_from_frame(id: String, source: String) -> Result<bool, String> {
    let (frame, epoch, hdr) = incoming_frame().ok_or("no frame asked for")?;
    // Before the privacy refusal too: a delete before mpv has written the file is undone by mpv.
    let saved = wait_for_frame(&frame).and_then(|bytes| save_frame_poster(&id, &source, epoch, hdr, &bytes));
    let _ = std::fs::remove_file(&frame);
    saved
}

fn save_frame_poster(id: &str, source: &str, epoch: u64, hdr: bool, frame: &[u8]) -> Result<bool, String> {
    // History off is private wholesale, which `is_private` answers for a URL too.
    if is_private(source) {
        return Ok(false);
    }
    let file = poster_file(id).ok_or("no cache directory")?;
    let decoded = image::load_from_memory_with_format(frame, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?
        .to_rgb8();
    let (w, h) = decoded.dimensions();
    if w < 2 || h < 2 {
        return Ok(false);
    }
    // The wide cards' size: a saved poster is read before anything is decoded, for them too.
    let out_w = (POSTER_WIDE.min(w)).max(2) & !1;
    let out_h = ((f64::from(h) * f64::from(out_w) / f64::from(w)).round() as u32).max(2) & !1;
    let (plain, brighter) = if hdr {
        let (plain, brighter) = lifted(&decoded, out_w, out_h);
        (plain, Some(brighter))
    } else {
        (image::imageops::resize(&decoded, out_w, out_h, image::imageops::FilterType::Triangle).into_raw(), None)
    };
    // The frame as mpv drew it is what is judged: the limits were set on such frames.
    if !poster_usable(&plain) {
        eprintln!("[poster] {id}: frame from mpv is degenerate");
        return Ok(false);
    }
    let jpeg = jpeg_of(brighter.as_ref().unwrap_or(&plain), out_w, out_h)?;
    if !file_poster(&file, source, Some(id), epoch, &poster_bytes(source, &jpeg))? {
        return Ok(false);
    }
    eprintln!("[poster] {id}: saved from the frame on screen");
    Ok(true)
}

/// mpv's SDR frame of an HDR film at `w` x `h`: as it is, and brightened for a card (`color::lift_for_card`).
/// Scaled in floating point, since the gain would turn the steps of an 8-bit dark scene into bands.
fn lifted(frame: &image::RgbImage, w: u32, h: u32) -> (Vec<u8>, Vec<u8>) {
    let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let fine = image::imageops::resize(&averaged(frame, w * 2, h * 2), w, h, image::imageops::FilterType::Triangle);
    let brighter = fine.pixels().flat_map(|p| color::lift_for_card(p.0)).map(byte).collect();
    (fine.into_raw().into_iter().map(byte).collect(), brighter)
}

/// `frame` averaged over whole blocks of pixels in floating point, to no less than `w` x `h`: what is left
/// for the resize is a small picture, where the whole frame in floats is 95 MiB at 4K and 380 at 8K.
fn averaged(frame: &image::RgbImage, w: u32, h: u32) -> image::Rgb32FImage {
    let (fw, fh) = frame.dimensions();
    let n = (fw / w.max(1)).min(fh / h.max(1)).max(1);
    // Over the block's own size, which at the far edges may be cut short.
    image::ImageBuffer::from_fn(fw.div_ceil(n), fh.div_ceil(n), |x, y| {
        let mut sum = [0u32; 3];
        let mut count = 0;
        for py in y * n..((y + 1) * n).min(fh) {
            for px in x * n..((x + 1) * n).min(fw) {
                for (s, v) in sum.iter_mut().zip(frame.get_pixel(px, py).0) {
                    *s += u32::from(v);
                }
                count += 1;
            }
        }
        image::Rgb(sum.map(|s| s as f32 / (count as f32 * 255.0)))
    })
}

/// A storyboard's frame as a poster: for a start-screen card (`card`) of an HDR film made of its PQ cell,
/// as bright as a decoded card (`color::pq_to_card`); for anything else the hover's own picture.
fn storyboard_poster<'a>(jpeg: &'a [u8], pq: Option<&Vec<u8>>, card: bool) -> Result<std::borrow::Cow<'a, [u8]>, String> {
    let Some(pq) = pq.filter(|_| card) else { return Ok(jpeg.into()) };
    let cell = image::load_from_memory_with_format(pq, image::ImageFormat::Jpeg).map_err(|e| e.to_string())?.to_rgb8();
    let (w, h) = cell.dimensions();
    Ok(jpeg_of(&color::pq_to_card(cell.as_raw()), w, h)?.into())
}

/// Puts a poster in place at `file`: written under a temporary name, then renamed under the gate
/// (`commit_write`), so a read (`poster_saved`) never sees one that was not let in. False when
/// refused. `id`: the entry it is filed for. Failure marks go the same way.
fn file_poster(file: &Path, source: &str, id: Option<&str>, epoch: u64, bytes: &[u8]) -> Result<bool, String> {
    file_cache(file, source, id, epoch, bytes, true)
}

/// `file_poster`, and with `replace` false only into a gap: a decoded poster never replaces one
/// captured during playback. A file there that is no poster is a gap too, or its card would be
/// decoded at every launch.
fn file_cache(file: &Path, source: &str, id: Option<&str>, epoch: u64, bytes: &[u8], replace: bool) -> Result<bool, String> {
    let dir = file.parent().ok_or("no poster folder")?;
    let tmp = dir.join(tmp_name(source));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    let gap = || std::fs::read(file).ok().and_then(|b| poster_parse(&b).map(|_| ())).is_none();
    if !commit_write(source, id, epoch, || (replace || gap()) && std::fs::rename(&tmp, file).is_ok()) {
        let _ = std::fs::remove_file(&tmp);
        return Ok(false);
    }
    Ok(true)
}

/// The frame of a capture that files nothing. Called after `poster_frame_ready`, so mpv is done
/// with it, or gave up past the wait, and then the next sweep takes what it writes late.
pub fn discard_poster_frame() {
    if let Some((frame, ..)) = incoming_frame() {
        let _ = std::fs::remove_file(frame);
    }
}

/// Drops the saved poster and the failure mark of one entry, and revokes one still being made for
/// it (`commit_write`). `forget_thumbs` does not reach these: they are addressed by source id, not
/// path.
pub fn forget_poster(id: String) {
    let mut gate = cache_gate();
    revoke(&mut gate, &poster_revocation(&id));
    if let Some(file) = poster_file(&id) {
        let _ = std::fs::remove_file(file.with_extension(FAILED_EXT));
        let _ = std::fs::remove_file(file);
    }
}

/// Drops every saved poster that came over the network, when the switch for links' posters goes
/// off: each holds a frame of the film and its address. A torrent's names a file on this disk and
/// stays; an unreadable one goes. One being made is refused (`commit_write`).
pub fn purge_link_posters() -> usize {
    let mut gate = cache_gate();
    revoke(&mut gate, NETWORK_POSTERS);
    remove_posters_where(|source| source.is_none_or(came_over_the_network))
}

/// A link, or a film a plugin opened, filed under its reference (`plugin://<plugin>/<key>`).
fn came_over_the_network(source: &str) -> bool {
    is_network_source(source) || source.trim_start().starts_with("plugin://")
}

/// Drops every saved poster whose entry the page no longer holds (`keep`): the history deletes
/// entries without knowing of posters, and nothing else bounds `posters/`.
pub fn prune_posters(keep: Vec<String>) -> usize {
    let Some(dir) = posters_dir() else { return 0 };
    let kept: std::collections::HashSet<PathBuf> = keep.iter().filter_map(|id| poster_file(id)).collect();
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        let p = entry.path();
        // A failure mark is named as its entry's poster is (`fail_file`), and goes when it would.
        let ext = p.extension().and_then(|s| s.to_str());
        let named = if ext == Some(FAILED_EXT) { p.with_extension("fpp") } else { p.clone() };
        if matches!(ext, Some("fpp") | Some(FAILED_EXT)) && !kept.contains(&named) && std::fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Delete the saved posters whose stored source (`None`: unreadable) matches.
fn remove_posters_where(doomed: impl Fn(Option<&str>) -> bool) -> usize {
    let Some(dir) = posters_dir() else { return 0 };
    let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        let p = entry.path();
        let bytes = std::fs::read(&p).ok();
        let source = bytes.as_deref().and_then(|b| stored_parse(b, POSTER_MAGIC).or_else(|| stored_parse(b, FAILED_MAGIC))).map(|(_, src)| src);
        if doomed(source.as_deref()) && std::fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// The Rust half of `isNetworkSource` (the page's player/files.ts), same schemes.
fn is_network_source(source: &str) -> bool {
    const SCHEMES: [&str; 10] = ["http", "https", "rtmp", "rtmps", "rtsp", "srt", "udp", "mms", "mmsh", "magnet"];
    source
        .trim_start()
        .split_once(':')
        .is_some_and(|(scheme, _)| SCHEMES.iter().any(|k| scheme.eq_ignore_ascii_case(k)))
}

/// A stored poster: magic, the source's length and bytes, the JPEG. The length is a `u16`; a longer
/// source is cut on a character boundary, or `poster_parse` would refuse it as invalid UTF-8.
fn poster_bytes(source: &str, jpeg: &[u8]) -> Vec<u8> {
    stored_bytes(POSTER_MAGIC, source, jpeg)
}

/// A file of the posters' folder: `magic`, the source as `poster_bytes` stores it, then `rest`.
fn stored_bytes(magic: &[u8; 4], source: &str, rest: &[u8]) -> Vec<u8> {
    let mut n = source.len().min(u16::MAX as usize);
    while !source.is_char_boundary(n) {
        n -= 1;
    }
    let mut out = Vec::with_capacity(4 + 2 + n + rest.len());
    out.extend_from_slice(magic);
    out.extend_from_slice(&(n as u16).to_le_bytes());
    out.extend_from_slice(&source.as_bytes()[..n]);
    out.extend_from_slice(rest);
    out
}

/// `fpui --thumb-selftest OUT_DIR FILE…`: the commands the interface calls, on real files and with
/// no window, timed. Each file's cache entry is removed first, so the storyboard is built from
/// scratch; then it is read back from disk the way a reopen would. JPEGs land in OUT_DIR.
pub fn selftest(args: &[String]) -> i32 {
    use std::time::{Duration, Instant};
    let Some((out, files)) = args.split_first() else {
        eprintln!("usage: fpui --thumb-selftest OUT_DIR FILE…");
        return 2;
    };
    let out = PathBuf::from(out);
    let _ = std::fs::create_dir_all(&out);
    init();
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    let mut failed = false;
    for (n, file) in files.iter().enumerate() {
        let path = std::fs::canonicalize(file).map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string()).unwrap_or(file.clone());
        let tag = format!("f{n}");
        let Ok(ictx) = ffmpeg::format::input(&path) else {
            eprintln!("{path}: cannot open");
            failed = true;
            continue;
        };
        let duration = ictx.duration() as f64 / ffmpeg::ffi::AV_TIME_BASE as f64;
        drop(ictx);
        let s = ThumbSession::open(&path);
        let (w, h, hdr) = s.as_ref().map(|s| (s.out_w, s.out_h, s.hdr)).unwrap_or((0, 0, None));
        drop(s);
        let interval = interval_for(duration);
        let cells = bucket_count(duration, interval);
        println!("== {path}\n   duration {duration:.2} s, grid {interval:.3} s x {cells} cells, thumb {w}x{h}, hdr {hdr:?}");
        println!("   cache file {:?}", cache_path_for(&path));
        forget_thumbs(path.clone());
        release_file(state(), "");

        let t0 = Instant::now();
        thumb_start(path.clone(), duration);
        let mut during = Vec::new();
        for (i, f) in [0.37, 0.71].iter().enumerate() {
            std::thread::sleep(Duration::from_millis(150 * (i as u64 + 1)));
            let t = Instant::now();
            match thumb_get(path.clone(), duration * f, false) {
                Ok(b) => during.push(format!("{:.1} ms ({} B)", ms(t.elapsed()), b.len() - 8)),
                Err(e) => during.push(format!("error {e}")),
            }
        }
        loop {
            let done = lock(&state().inner).thumbs.len();
            if done >= cells {
                break;
            }
            if t0.elapsed() > Duration::from_secs(600) {
                eprintln!("   storyboard: timed out at {done}/{cells}");
                failed = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let built = t0.elapsed();
        // The pass saves at its end; give it the moment it takes.
        let cf = cache_path_for(&path);
        let saved_at = Instant::now();
        while cf.as_ref().is_some_and(|f| !f.exists()) && saved_at.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(10));
        }
        let size = cf.as_ref().and_then(|f| std::fs::metadata(f).ok()).map(|m| m.len()).unwrap_or(0);
        let jpegs: Vec<usize> = lock(&state().inner).thumbs.values().map(|(_, j)| j.len()).collect();
        let avg = jpegs.iter().sum::<usize>() as f64 / jpegs.len().max(1) as f64;
        println!(
            "   storyboard: {cells} cells in {:.0} ms ({:.1} ms/cell, duty cycle included); JPEG avg {avg:.0} B, min {} B, max {} B; cache file {size} B",
            ms(built),
            ms(built) / cells as f64,
            jpegs.iter().min().unwrap_or(&0),
            jpegs.iter().max().unwrap_or(&0),
        );
        println!("   thumb_get grid while the storyboard ran: {}", during.join(", "));

        for f in [0.1, 0.5, 0.9, 0.1371, 0.5129, 0.8713] {
            let pos = duration * f;
            let t = Instant::now();
            let b = thumb_get(path.clone(), pos, false);
            let tg = t.elapsed();
            let t = Instant::now();
            let e = thumb_get(path.clone(), pos, true);
            let te = t.elapsed();
            match (b, e) {
                (Ok(b), Ok(e)) => {
                    let key = f64::from_le_bytes(b[..8].try_into().unwrap());
                    let pts = f64::from_le_bytes(e[..8].try_into().unwrap());
                    let _ = std::fs::write(out.join(format!("{tag}-grid-{pos:.2}.jpg")), &b[8..]);
                    let _ = std::fs::write(out.join(format!("{tag}-exact-{pos:.2}.jpg")), &e[8..]);
                    println!(
                        "   pos {pos:7.2}: grid cell {key} ({:.2} ms, {} B) | exact pts {pts:.3} ({:.1} ms, {} B)",
                        ms(tg),
                        b.len() - 8,
                        ms(te),
                        e.len() - 8
                    );
                }
                (b, e) => {
                    println!("   pos {pos:.2}: grid {:?} exact {:?}", b.err(), e.err());
                    failed = true;
                }
            }
        }

        // An HDR file's PQ cells, and what a hover adds to the JPEG it already had.
        let pq: Vec<usize> = lock(&state().inner).pq.values().map(Vec::len).collect();
        if !pq.is_empty() {
            println!(
                "   PQ cells: {} of {cells}, avg {:.0} B, in memory {} B in all",
                pq.len(),
                pq.iter().sum::<usize>() as f64 / pq.len() as f64,
                pq.iter().sum::<usize>()
            );
            for f in [0.1, 0.5, 0.9] {
                let pos = duration * f;
                for exact in [false, true] {
                    let t = Instant::now();
                    match thumb_get_pq(&path, pos, exact) {
                        Ok((key, jpeg)) => {
                            let got = t.elapsed();
                            let t = Instant::now();
                            let words = pq_cell_words(&jpeg, [0.0, 0.0, 1.0, 1.0], true);
                            let _ = std::fs::write(out.join(format!("{tag}-pq-{}-{pos:.2}.jpg", if exact { "exact" } else { "grid" })), &jpeg);
                            println!(
                                "   pos {pos:7.2}: PQ {} {key:.3} in {:.2} ms, words {:?} in {:.2} ms",
                                if exact { "exact" } else { "cell" },
                                ms(got),
                                words.map(|(_, w, h)| (w, h)).ok(),
                                ms(t.elapsed())
                            );
                        }
                        Err(e) => println!("   pos {pos:.2}: PQ {e}"),
                    }
                }
            }
        }

        release_file(state(), &path);
        let t = Instant::now();
        thumb_start(path.clone(), duration);
        let loaded = lock(&state().inner).thumbs.len();
        let tl = t.elapsed();
        let t = Instant::now();
        let first = thumb_get(path.clone(), duration * 0.5, false).map(|b| b.len()).unwrap_or(0);
        println!("   reopen: {loaded} cells from disk in {:.1} ms; first grid hover {:.2} ms ({first} B)", ms(tl), ms(t.elapsed()));
        release_file(state(), &path);

        let t = Instant::now();
        let poster = poster_frame(path.clone(), duration * 0.3, String::new(), None).map(|b| b.len());
        let tp = t.elapsed();
        let t = Instant::now();
        let rect = crop_detect(path.clone(), None);
        let tc = t.elapsed();
        let titles = container_titles(vec![path.clone()]);
        println!("   poster_frame {poster:?} in {:.1} ms; crop_detect {rect:?} in {:.0} ms; container_titles {titles:?}", ms(tp), ms(tc));
    }
    i32::from(failed)
}
