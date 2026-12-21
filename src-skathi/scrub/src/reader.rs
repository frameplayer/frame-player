//! The file, read through FFmpeg's demuxers into a `Window`. No decoder of FFmpeg's is opened.

use std::ffi::CString;

use ffmpeg_the_third::ffi;

use crate::window::{is_spare, Packet, Window};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Codec {
    H264,
    Hevc,
}

pub struct Reader {
    ctx: *mut ffi::AVFormatContext,
    packet: *mut ffi::AVPacket,
    stream: i32,
    pub window: Window,
    pub codec: Codec,
    pub size: (i32, i32),
    /// The decoder's record (`avcC`, `hvcC`) as the container has it.
    pub record: Vec<u8>,
    /// How the decoder is to lay its pictures out (`layout`).
    pub layout: u32,
    length: usize,
    single_layer: bool,
    base: (i32, i32),
    start: i64,
    pub duration: f64,
}

/// The system's layout with the film's own samples in two plain planes. Left to itself the decoder keeps 10 bits in a
/// packed one, which Metal has no public format for (read as 16-bit planes, the picture came out as noise).
fn layout(bits: i32, smaller: (u8, u8), full: bool, parts: u8) -> Option<u32> {
    let name = match (bits, smaller) {
        (8, (1, 1)) => [*b"420v", *b"420f"],
        (8, (1, 0)) => [*b"422v", *b"422f"],
        (10, (1, 1)) => [*b"x420", *b"xf20"],
        (10, (1, 0)) => [*b"x422", *b"xf22"],
        _ => return None,
    };
    (parts == 3).then(|| u32::from_be_bytes(name[usize::from(full)]))
}

// SAFETY: the contexts are used by one thread at a time, the one that owns the reader.
unsafe impl Send for Reader {}

impl Reader {
    /// None for a file this engine does not take: no picture, another codec, or one whose packets carry
    /// no unit lengths (a transport stream).
    /// `track`: the picture's stream in the file; without one, FFmpeg's choice.
    pub fn open(path: &str, track: Option<i32>) -> Option<Self> {
        let path = CString::new(path).ok()?;
        // SAFETY: plain FFmpeg calls; the context and the packet are freed by `drop`, which runs on every way out
        // from here on because `reader` owns them.
        unsafe {
            let mut ctx = std::ptr::null_mut();
            if ffi::avformat_open_input(&raw mut ctx, path.as_ptr(), std::ptr::null(), std::ptr::null_mut()) < 0 {
                return None;
            }
            let mut reader = Self {
                ctx,
                packet: ffi::av_packet_alloc(),
                stream: -1,
                window: Window::default(),
                codec: Codec::H264,
                size: (0, 0),
                record: Vec::new(),
                layout: 0,
                length: 4,
                single_layer: false,
                base: (1, 1),
                start: 0,
                duration: 0.0,
            };
            if reader.packet.is_null() || ffi::avformat_find_stream_info(ctx, std::ptr::null_mut()) < 0 {
                return None;
            }
            reader.stream = ffi::av_find_best_stream(ctx, ffi::AVMediaType::VIDEO, track.unwrap_or(-1), -1, std::ptr::null_mut(), 0);
            if reader.stream < 0 {
                return None;
            }
            for i in 0..(*ctx).nb_streams as i32 {
                let s = *(*ctx).streams.add(i as usize);
                (*s).discard = if i == reader.stream { ffi::AVDiscard::DEFAULT } else { ffi::AVDiscard::ALL };
            }
            let stream = *(*ctx).streams.add(reader.stream as usize);
            let par = (*stream).codecpar;
            reader.codec = match (*par).codec_id {
                ffi::AVCodecID::H264 => Codec::H264,
                ffi::AVCodecID::HEVC => Codec::Hevc,
                _ => return None,
            };
            if (*par).extradata.is_null() || (*par).extradata_size <= 0 {
                return None;
            }
            reader.record = std::slice::from_raw_parts((*par).extradata, (*par).extradata_size as usize).to_vec();
            // Both records begin with their version, 1; a stream without a record begins with a start code.
            // The unit lengths' size and the temporal layers: ISO/IEC 14496-15, 5.3.3.1 and 8.3.3.1.
            if reader.record[0] != 1 {
                return None;
            }
            let at = if reader.codec == Codec::Hevc { 21 } else { 4 };
            let byte = *reader.record.get(at)?;
            reader.length = usize::from(byte & 3) + 1;
            reader.single_layer = byte >> 3 & 7 == 1;
            reader.size = ((*par).width, (*par).height);
            let kind = ffi::av_pix_fmt_desc_get(std::mem::transmute::<i32, ffi::AVPixelFormat>((*par).format)).as_ref()?;
            let full = (*par).color_range == ffi::AVColorRange::JPEG;
            reader.layout = layout(kind.comp[0].depth, (kind.log2_chroma_w, kind.log2_chroma_h), full, kind.nb_components)?;
            reader.window.reorder = (*par).video_delay.clamp(0, 16) as usize;
            reader.base = ((*stream).time_base.num, (*stream).time_base.den);
            if reader.base.0 <= 0 || reader.base.1 <= 0 {
                return None;
            }
            reader.duration = (*ctx).duration.max(0) as f64 / f64::from(ffi::AV_TIME_BASE);
            // mpv counts from the file's own beginning, the earliest of its streams.
            if (*ctx).start_time != ffi::AV_NOPTS_VALUE {
                reader.start = reader.units((*ctx).start_time as f64 / f64::from(ffi::AV_TIME_BASE));
            }
            Some(reader)
        }
    }

    fn units(&self, seconds: f64) -> i64 {
        (seconds * f64::from(self.base.1) / f64::from(self.base.0)).round() as i64
    }

    /// The film's time in the stream's units.
    pub fn to_pts(&self, seconds: f64) -> i64 {
        self.units(seconds) + self.start
    }

    /// Whether the way to `pts` crosses a keyframe not read yet, as far as the container's index knows. What
    /// lies between then need not be read.
    pub fn better_from_a_key(&self, pts: i64) -> bool {
        let Some(last) = self.window.last_key() else { return true };
        // SAFETY: the stream is the open context's; the entry is only read.
        unsafe {
            let stream = *(*self.ctx).streams.add(self.stream as usize);
            let i = ffi::av_index_search_timestamp(stream, pts, ffi::AVSEEK_FLAG_BACKWARD);
            let entry = ffi::avformat_index_get_entry(stream, i);
            !entry.is_null() && (*entry).timestamp > last
        }
    }

    /// Starts the window again at the last keyframe shown at or before `pts`.
    pub fn seek(&mut self, pts: i64) -> bool {
        let mut at = pts;
        // An index may count by decode time, which puts a keyframe before its picture's own time.
        for _ in 0..4 {
            self.window.clear();
            // SAFETY: the open context.
            if unsafe { ffi::av_seek_frame(self.ctx, self.stream, at, ffi::AVSEEK_FLAG_BACKWARD) } < 0 {
                return false;
            }
            while self.read() {
                if self.window.packets.last().is_some_and(|p| p.key) {
                    break;
                }
                self.window.clear();
            }
            match self.window.packets.first() {
                Some(first) if first.pts > pts => at = first.pts.min(at) - self.units(1.0).max(1),
                Some(_) => return true,
                None => return false,
            }
        }
        // The film's first picture may begin after its beginning.
        !self.window.packets.is_empty()
    }

    /// The next packet of the picture into the window. False at the end.
    pub fn read(&mut self) -> bool {
        // SAFETY: the open context and our packet; its bytes are copied before it is let go.
        unsafe {
            while ffi::av_read_frame(self.ctx, self.packet) >= 0 {
                let p = &*self.packet;
                let taken = p.stream_index == self.stream && p.pts != ffi::AV_NOPTS_VALUE && !p.data.is_null() && p.size > 0;
                if taken {
                    let data = std::slice::from_raw_parts(p.data, p.size as usize).to_vec();
                    let spare = is_spare(&data, self.codec == Codec::Hevc, self.length, self.single_layer);
                    self.window.packets.push(Packet { pts: p.pts, key: p.flags & ffi::AV_PKT_FLAG_KEY != 0, spare, data });
                }
                ffi::av_packet_unref(self.packet);
                if taken {
                    return true;
                }
            }
        }
        self.window.ended = true;
        false
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        // SAFETY: ours, and nobody uses them any more. Both calls take null.
        unsafe {
            ffi::av_packet_free(&raw mut self.packet);
            ffi::avformat_close_input(&raw mut self.ctx);
        }
    }
}
