//! Finding a series' opening without chapters (ROADMAP 46).
//!
//! What every episode of a season shares is its theme music, so the opening is
//! the longest stretch of sound the first minutes of this episode share with a
//! neighbour's. Both are fingerprinted with Chromaprint's algorithm
//! (`rusty-chromaprint`, a pure-Rust port, so nothing joins the bundled FFmpeg)
//! and the fingerprints are matched against each other.
//!
//! Measured on two episodes of one season (a 750 MB AVI and a 10 GB 2160p MKV):
//! 0.6–1.0 s of one core to fingerprint ten minutes of one file, under a
//! millisecond to match, 18 KB per fingerprint. The opening came back 2–3 s
//! from where the picture says it starts and up to ~10 s short at its end,
//! where a dub's voice-over over the title card no longer matches.
//!
//! **Only whole files.** A torrent's file is sparse while it downloads, and a
//! stretch that has not arrived reads back as zeros — a fingerprint of those is
//! garbage that still matches something. The caller hands over only files that
//! are complete (`torrent_local_path`, which the live session answers piece by piece).
//!
//! What it cannot do: a film, an episode with no neighbour, a cold open that
//! moves the theme.
//!
//! **The ending song the same way** (`ending_find`): the last `TAIL_SECONDS` of
//! the two episodes instead of the first ten minutes. A series whose credits run
//! over a picture, under the same song each episode, has nothing for the search
//! by the picture (`credits.rs`, text on black) to find; measured on a season of
//! one such series, the song matched in every pair of neighbours, to within a
//! second of where the picture says it starts and ends, a scene after it
//! included. Credits that change their music each episode are still left to the
//! picture.
//!
//! **A fingerprint is kept on disk** (`<cache>/intro/<hash>.fp`, ~18 KB, see
//! [`disk`]): making one reads the first ten minutes of the file, which for a
//! 4K film is gigabytes — measured 3.9 GB in ~3 s on a 2160p HEVC MKV — and
//! that was repeated on every open of every episode, the neighbour included.
//! A private file (`thumbs::is_private`) keeps its fingerprint in memory only,
//! as its storyboard does, and the store goes with the thumbnail cache: cleared
//! with it, forgotten per file and per excluded folder with it.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use ffmpeg::format::sample::Type as SampleType;
use ffmpeg::format::Sample;
use ffmpeg_the_third as ffmpeg;
use rusty_chromaprint::{match_fingerprints, Configuration, Fingerprinter};
use serde::Serialize;

/// Chromaprint's own working rate; resampling to it is part of the algorithm.
const RATE: u32 = 11025;

/// How far into an episode an opening is looked for. Cold opens run five to
/// eight minutes in the series this was measured on; ten covers them and costs
/// a second.
pub(crate) const HEAD_SECONDS: f64 = 600.0;

/// How far back from the end an ending song is looked for: the song itself and
/// a scene after it of up to about four minutes. Measured: an episode whose
/// song began 3:22 before the end.
pub(crate) const TAIL_SECONDS: f64 = 360.0;

/// An episode shorter than this is not searched for one: an opening of 20 s
/// inside a ten-minute short would be a large share of it, and a short's
/// neighbours share stings rather than openings.
const MIN_EPISODE_SECONDS: f64 = 15.0 * 60.0;

/// The shortest stretch called an opening. Matches below it are logos, stings
/// and silence — shared by every episode and not worth a button.
const MIN_INTRO_SECONDS: f64 = 20.0;

/// The longest. Anything longer shared at the start is not an opening — two
/// copies of one episode, a recap that repeats the previous episode.
const MAX_INTRO_SECONDS: f64 = 240.0;

/// Matched pieces this close are one opening broken by something that does not
/// match: a dub's voice-over, an episode title over the music.
const MERGE_GAP_SECONDS: f64 = 30.0;

/// ...as long as they keep the same alignment between the two episodes. A piece
/// that matches at a different offset is a different shared sound.
const SAME_OFFSET_SECONDS: f64 = 2.0;

/// Fingerprints kept, so going on to the next episode fingerprints one file.
const CACHE_ENTRIES: usize = 8;

/// The most one file's fingerprint may take. Ten minutes of sound decode in
/// about a second; a file that takes this long is one the demuxer is fighting
/// (a stream without timestamps, damage), and its fingerprint is not wanted at
/// that price.
const DEADLINE: std::time::Duration = std::time::Duration::from_secs(15);

/// The most a plugin's film may fetch for one window: ten minutes of a stream of about 6 Mb/s with its picture,
/// which a server that keeps sound and picture together cannot spare us. A stream whose sound is a rendition of
/// its own fetches only that.
const FILM_BUDGET_BYTES: u64 = 512 * 1024 * 1024;

/// The most one window of a plugin's film may take, the network included.
const FILM_DEADLINE: std::time::Duration = std::time::Duration::from_secs(120);

/// The fingerprints kept on disk, together. Eighteen kilobytes each, so this is
/// about nine hundred episodes; the least recently used go first.
const DISK_BUDGET_BYTES: u64 = 16 * 1024 * 1024;

/// The opening, in seconds of the file asked about.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Span {
    pub start: f64,
    pub end: f64,
}

/// One matched stretch, in seconds of each file.
#[derive(Debug, Clone, Copy)]
struct Piece {
    start1: f64,
    end1: f64,
    start2: f64,
}

impl Piece {
    fn offset(&self) -> f64 {
        self.start2 - self.start1
    }
}

/// Which minutes of an episode a fingerprint is of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Part {
    /// The first `HEAD_SECONDS`, where the opening is.
    Head,
    /// The last `TAIL_SECONDS`, where the ending song is.
    Tail,
}

#[derive(Debug, PartialEq)]
struct Fingerprint {
    items: Vec<u32>,
    /// Where the first sample fingerprinted sits in the file, in seconds.
    start: f64,
}

type Key = (String, u64, u64, Part);

fn cache() -> &'static Mutex<HashMap<Key, Arc<Fingerprint>>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<Key, Arc<Fingerprint>>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The opening of `path`, found by comparing it with `neighbour` — another
/// episode of the same season. `None` when nothing long enough is shared.
pub fn intro_find(path: String, neighbour: String) -> Result<Option<Span>, String> {
    // Noted once, when the search is taken: a clear of the caches while either
    // file is decoded revokes both writes, not only the one under way.
    shared_find(&path, &neighbour, Part::Head, crate::thumbs::cache_epoch())
}

/// The ending song of `path`, found by comparing its last minutes with
/// `neighbour`'s — another episode of the same season. `None` when nothing long
/// enough is shared. It can end before the file does: a scene after the
/// credits follows it. `epoch` is the cache's when the whole search was taken
/// (`thumbs::cache_epoch`), so a clear during it revokes the writes of every
/// neighbour tried, not only of the one under way.
pub fn ending_find(path: &str, neighbour: &str, epoch: u64) -> Result<Option<Span>, String> {
    shared_find(path, neighbour, Part::Tail, epoch)
}

fn shared_find(path: &str, neighbour: &str, part: Part, epoch: u64) -> Result<Option<Span>, String> {
    if path == neighbour {
        return Ok(None);
    }
    Ok(shared(&Source::File(path), &Source::File(neighbour), part, epoch)?.map(|(span, _)| span))
}

/// Where the sound is read from: a file on disk, or a plugin's film over the network, read only in the minutes a
/// part needs and only through the plugins' gate (`plugins::remote`).
pub(crate) enum Source<'a> {
    File(&'a str),
    Film(&'a crate::plugins::remote::Film),
    /// A torrent's file still downloading, read only where its pieces are (`torrent::present`).
    Pieces(&'a crate::torrent::Present),
}

impl Source<'_> {
    fn name(&self) -> &str {
        match self {
            Source::File(path) => path,
            Source::Film(film) => &film.reference,
            Source::Pieces(present) => &present.path,
        }
    }
}

/// What two sources share in `part`, and where the first one's fingerprint ends (for the tail, about the end of
/// the file).
fn shared(a: &Source<'_>, b: &Source<'_>, part: Part, epoch: u64) -> Result<Option<(Span, f64)>, String> {
    if a.name() == b.name() {
        return Ok(None);
    }
    crate::thumbs::init();
    let _qos = crate::thumbs::background_qos_scoped();
    let config = Configuration::preset_test2();
    let a = fingerprint(a, &config, epoch, part)?;
    let b = fingerprint(b, &config, epoch, part)?;
    let Some(a) = a else { return Ok(None) };
    let Some(b) = b else { return Ok(None) };
    let segments = match_fingerprints(&a.items, &b.items, &config).map_err(|e| format!("match: {e:?}"))?;
    let pieces: Vec<Piece> = segments
        .iter()
        .map(|s| Piece {
            start1: a.start + f64::from(s.start1(&config)),
            end1: a.start + f64::from(s.end1(&config)),
            start2: b.start + f64::from(s.start2(&config)),
        })
        .collect();
    let ends = a.start + a.items.len() as f64 * f64::from(config.item_duration_in_seconds());
    Ok(intro_from_pieces(&pieces).map(|span| (span, ends)))
}

/// The opening of `a`, by its sound shared with `b` in their first `HEAD_SECONDS`.
pub(crate) fn intro_find_sources(a: &Source<'_>, b: &Source<'_>) -> Result<Option<Span>, String> {
    Ok(shared(a, b, Part::Head, crate::thumbs::cache_epoch())?.map(|(span, _)| span))
}

/// The ending song of `a`, shared with `b` in their last `TAIL_SECONDS`, and where `a`'s sound ends.
pub(crate) fn ending_find_sources(a: &Source<'_>, b: &Source<'_>, epoch: u64) -> Result<Option<(Span, f64)>, String> {
    shared(a, b, Part::Tail, epoch)
}

/// The opening of a plugin's film, by its sound shared with `neighbour`, another episode of the same plugin.
/// Both are read over the network through the gate, the first `HEAD_SECONDS` of each and no more.
pub(crate) fn intro_find_films(film: &crate::plugins::remote::Film, neighbour: &crate::plugins::remote::Film) -> Result<Option<Span>, String> {
    intro_find_sources(&Source::Film(film), &Source::Film(neighbour))
}

/// The fingerprints kept of a plugin's films go with the plugin: in memory and on disk, by their references. A
/// reading already under way when this runs keeps nothing either (`Retired`): its write is made under the same
/// lock and checked against this removal first.
pub(crate) fn forget_references(prefix: &str) {
    let mut retired = retired().lock().unwrap_or_else(|e| e.into_inner());
    retired.count += 1;
    let count = retired.count;
    retired.prefixes.push_back((count, prefix.to_string()));
    while retired.prefixes.len() > RETIRED_KEPT {
        retired.prefixes.pop_front();
    }
    if let Ok(mut cache) = cache().lock() {
        cache.retain(|key, _| !key.0.starts_with(prefix));
    }
    too_heavy().retain(|(reference, _), _| !reference.starts_with(prefix));
    disk::forget_where(|source| source.starts_with(prefix));
}

/// The removals of plugins' fingerprints so far, the last `RETIRED_KEPT` of them by prefix: what a reading begun
/// before one of them must not keep.
struct Retired {
    count: u64,
    prefixes: std::collections::VecDeque<(u64, String)>,
}

const RETIRED_KEPT: usize = 64;

impl Retired {
    /// Whether a removal since `since` covers `reference`. A removal too old to be named any more counts as one.
    fn covers(&self, since: u64, reference: &str) -> bool {
        if self.count == since {
            return false;
        }
        let oldest = self.prefixes.front().map_or(self.count + 1, |(n, _)| *n);
        oldest > since + 1 || self.prefixes.iter().any(|(n, prefix)| *n > since && reference.starts_with(prefix.as_str()))
    }
}

fn retired() -> &'static Mutex<Retired> {
    static RETIRED: std::sync::OnceLock<Mutex<Retired>> = std::sync::OnceLock::new();
    RETIRED.get_or_init(|| Mutex::new(Retired { count: 0, prefixes: std::collections::VecDeque::new() }))
}

/// The longest piece, grown by its neighbours at the same alignment — or
/// nothing that passes for an opening (or an ending song: the same bounds hold
/// for both).
fn intro_from_pieces(pieces: &[Piece]) -> Option<Span> {
    let longest = pieces
        .iter()
        .max_by(|x, y| (x.end1 - x.start1).total_cmp(&(y.end1 - y.start1)))?;
    let mut aligned: Vec<&Piece> = pieces
        .iter()
        .filter(|p| (p.offset() - longest.offset()).abs() <= SAME_OFFSET_SECONDS)
        .collect();
    aligned.sort_by(|x, y| x.start1.total_cmp(&y.start1));
    let mut span = Span { start: longest.start1, end: longest.end1 };
    // Outward from the longest piece in both directions, stopping at the first
    // gap too wide to be the same opening.
    let at = aligned.iter().position(|p| std::ptr::eq(*p, longest))?;
    for p in aligned[..at].iter().rev() {
        if span.start - p.end1 > MERGE_GAP_SECONDS {
            break;
        }
        span.start = span.start.min(p.start1);
    }
    for p in &aligned[at + 1..] {
        if p.start1 - span.end > MERGE_GAP_SECONDS {
            break;
        }
        span.end = span.end.max(p.end1);
    }
    let length = span.end - span.start;
    (MIN_INTRO_SECONDS..=MAX_INTRO_SECONDS).contains(&length).then_some(span)
}

/// The fingerprint of `part` of the source's default audio, from memory or the
/// disk when the source has not changed. `None` for a source too short or without
/// sound.
fn fingerprint(source: &Source<'_>, config: &Configuration, epoch: u64, part: Part) -> Result<Option<Arc<Fingerprint>>, String> {
    match source {
        Source::File(path) => fingerprint_file(path, config, epoch, part),
        Source::Film(film) => fingerprint_film(film, config, epoch, part),
        Source::Pieces(present) => fingerprint_pieces(present, config, epoch, part),
    }
}

fn fingerprint_file(path: &str, config: &Configuration, epoch: u64, part: Part) -> Result<Option<Arc<Fingerprint>>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    let stamp = disk::Stamp::of(path, &meta);
    let private = crate::thumbs::is_private(path);
    kept_or_made(stamp, private, epoch, part, None, || decode(path, config, part))
}

/// From memory, from the disk (unless `private`), or made by `make` and kept in both. `since`: a plugin's film,
/// read from that count of removals on (`Retired`) — kept in neither store when its plugin was removed meanwhile.
fn kept_or_made(stamp: disk::Stamp, private: bool, epoch: u64, part: Part, since: Option<u64>, make: impl FnOnce() -> Result<Option<Fingerprint>, String>) -> Result<Option<Arc<Fingerprint>>, String> {
    let key = (stamp.path.clone(), stamp.len, stamp.mtime_ns, part);
    if let Some(hit) = cache().lock().map_err(|e| e.to_string())?.get(&key) {
        return Ok(Some(hit.clone()));
    }
    let file = if private { None } else { disk::dir().map(|dir| disk::file_in(&dir, &stamp, part)) };
    let kept = file.as_deref().and_then(|file| disk::read(file, &stamp));
    let fresh = kept.is_none();
    let made = match kept {
        Some(kept) => kept,
        None => {
            let Some(made) = make()? else { return Ok(None) };
            made
        }
    };
    // Both stores are written under the removals' lock, after asking it: a removal either comes before and is
    // seen here, or after and deletes what was written.
    let retired = since.map(|_| retired().lock().unwrap_or_else(|e| e.into_inner()));
    if let (Some(since), Some(retired)) = (since, &retired) {
        if retired.covers(since, &stamp.path) {
            return Ok(None);
        }
    }
    if fresh {
        if let Some(file) = &file {
            disk::write(file, &stamp, epoch, &made);
        }
    }
    let made = Arc::new(made);
    let mut cache = cache().lock().map_err(|e| e.to_string())?;
    if cache.len() >= CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(key, made.clone());
    Ok(Some(made))
}

/// The windows of plugins' films that did not fit the budget or the deadline (`fingerprint_film`), by the film's
/// reference, and until when they are left alone. In memory only.
static TOO_HEAVY: Mutex<BTreeMap<(String, u8), std::time::Instant>> = Mutex::new(BTreeMap::new());

/// How long a film that did not fit is not read again: half a season may be watched meanwhile, and a server that
/// was slow, or a film put up anew in its place, is tried again in the same evening.
const TIRED_FOR: std::time::Duration = std::time::Duration::from_secs(60 * 60);

fn too_heavy() -> std::sync::MutexGuard<'static, BTreeMap<(String, u8), std::time::Instant>> {
    TOO_HEAVY.lock().unwrap_or_else(|e| e.into_inner())
}

/// A plugin's film: kept under its reference (`plugin://…`, never its address) with what its server says tells
/// this content from another (the length, `ETag` or `Last-Modified`), and read only in the window `part` needs,
/// within `FILM_BUDGET_BYTES` and `FILM_DEADLINE`. One film is read at a time, whoever asks.
///
/// A film heavier than the budget, or a server slower than the deadline, is read in vain: half a gigabyte of it
/// beside the playback it competes with, and the search asks again with each neighbour. So it is left alone for
/// `TIRED_FOR`, before anything is asked of its server.
fn fingerprint_film(film: &crate::plugins::remote::Film, config: &Configuration, epoch: u64, part: Part) -> Result<Option<Arc<Fingerprint>>, String> {
    use crate::plugins::{gate, remote};
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let tired = (film.reference.clone(), part as u8);
    if too_heavy().get(&tired).is_some_and(|until| std::time::Instant::now() < *until) {
        return Ok(None);
    }
    let since = retired().lock().unwrap_or_else(|e| e.into_inner()).count;
    let store = crate::plugins::Store::of_app();
    let limits = remote::Limits { bytes: FILM_BUDGET_BYTES, deadline: std::time::Instant::now() + FILM_DEADLINE };
    let reading = remote::Reading::new(gate::film_grants(&store, &film.plugin), gate::OWN_JAR, film, limits);
    let made = read_film(film, &reading, config, epoch, part, since);
    // However it ended: at the first answer, while FFmpeg probed it, or in the middle of the sound.
    if made.as_ref().map_or(true, Option::is_none) && reading.ran_out() {
        // Not for a plugin removed meanwhile: installed again, it starts afresh (`forget_references`).
        let retired = retired().lock().unwrap_or_else(|e| e.into_inner());
        if !retired.covers(since, &film.reference) {
            too_heavy().insert(tired, std::time::Instant::now() + TIRED_FOR);
        }
    }
    made
}

fn read_film(film: &crate::plugins::remote::Film, reading: &Arc<crate::plugins::remote::Reading>, config: &Configuration, epoch: u64, part: Part, since: u64) -> Result<Option<Arc<Fingerprint>>, String> {
    let (mut input, reader) = crate::plugins::remote::open(film, reading.clone())?;
    let stamp = disk::Stamp::of_film(&film.reference, reader.ranged.then_some(reader.total).flatten(), &reader.stamp);
    let private = crate::thumbs::is_private(&film.reference);
    let made = kept_or_made(stamp, private, epoch, part, Some(since), || {
        let made = decode_input(input.get(), config, part, &|| reading.over(), true)?;
        // A reading that failed or ran out is part of a window: not a fingerprint of it.
        let failed = reading.failure.lock().map(|f| f.is_some()).unwrap_or(true);
        Ok(made.filter(|_| !failed && !reading.over()))
    });
    eprintln!("[skip] a plugin's film read for its {} in {} KiB", if part == Part::Head { "opening" } else { "ending" }, reading.spent() >> 10);
    made
}

/// A torrent's file still downloading, read only inside the windows whose pieces are verified. Kept apart from
/// the whole file's fingerprint (its name and mtime change as pieces arrive; a torrent's bytes do not): under the
/// path with a mark, and its length. A read outside the windows (an estimate that fell short) is no fingerprint.
fn fingerprint_pieces(present: &crate::torrent::Present, config: &Configuration, epoch: u64, part: Part) -> Result<Option<Arc<Fingerprint>>, String> {
    let stamp = disk::Stamp::of_film(&format!("{}#pieces", present.path), Some(present.len), "");
    let private = crate::thumbs::is_private(&present.path);
    kept_or_made(stamp, private, epoch, part, None, || {
        let deadline = std::time::Instant::now() + DEADLINE;
        let (mut input, refused) = crate::torrent::present::open(present, move || std::time::Instant::now() >= deadline)?;
        let made = decode_input(input.get(), config, part, &|| std::time::Instant::now() >= deadline, false)?;
        Ok(made.filter(|_| !refused.any()))
    })
}

fn decode(path: &str, config: &Configuration, part: Part) -> Result<Option<Fingerprint>, String> {
    // Opening and probing count against the deadline too: FFmpeg asks the
    // callback while it reads, so a file it is fighting is abandoned wherever
    // the time runs out.
    let deadline = std::time::Instant::now() + DEADLINE;
    let mut ictx = ffmpeg::format::input_with_interrupt(path, move || std::time::Instant::now() >= deadline)
        .map_err(|e| format!("open: {e}"))?;
    decode_input(&mut ictx, config, part, &|| std::time::Instant::now() >= deadline, false)
}

/// The fingerprint of `part` of an opened input. `over`: the time (or the budget) is spent. `audio_only`: every
/// other stream is discarded, which lets a segmented stream leave the picture's renditions unread (a file reads
/// the same bytes either way, measured: see below).
fn decode_input(ictx: &mut ffmpeg::format::context::Input, config: &Configuration, part: Part, over: &dyn Fn() -> bool, audio_only: bool) -> Result<Option<Fingerprint>, String> {
    let duration = ictx.duration() as f64 / 1_000_000.0;
    if duration < MIN_EPISODE_SECONDS {
        return Ok(None);
    }
    // The stretch of the file decoded, in seconds from its start.
    let (from, until) = match part {
        Part::Head => (0.0, HEAD_SECONDS),
        Part::Tail => ((duration - TAIL_SECONDS).max(0.0), f64::INFINITY),
    };
    let Some(index) = ictx.streams().best(ffmpeg::media::Type::Audio).map(|stream| stream.index()) else { return Ok(None) };
    if audio_only {
        // SAFETY: the streams of the open context, each a plain field set while `ictx` is alive.
        unsafe {
            let ctx = ictx.as_mut_ptr();
            for i in 0..(*ctx).nb_streams as usize {
                if i != index {
                    (**(*ctx).streams.add(i)).discard = ffmpeg::ffi::AVDiscard::ALL;
                }
            }
        }
    }
    let Some(stream) = ictx.stream(index) else { return Ok(None) };
    // The picture's packets are read too, and that is most of the bytes. Setting
    // the other streams to AVDISCARD_ALL was measured and saves none of them:
    // Matroska reads a cluster whole to find its blocks, and an interleaved MP4
    // was read to the same byte (300 MB for ten minutes of a 6 Mb/s file, either
    // way) — only the packets the demuxer hands out get fewer. What saves the
    // reading is the fingerprint kept on disk (`disk`).
    let tb = stream.time_base();
    let tb = f64::from(tb.numerator()) / f64::from(tb.denominator());
    // Times are counted from the start of the file (the container's start, in
    // AV_TIME_BASE units): a transport stream that begins at 900 s still has its
    // opening in its first ten minutes, and a sound track that starts 5 s after
    // the picture keeps those 5 s.
    // SAFETY: a plain field of the open context, read while `ictx` is alive.
    let file_start = unsafe { (*ictx.as_ptr()).start_time };
    let offset = if file_start == ffmpeg::ffi::AV_NOPTS_VALUE { 0.0 } else { file_start as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE) };
    let context = ffmpeg::codec::context::Context::from_parameters(stream.parameters()).map_err(|e| format!("codec: {e}"))?;
    let mut decoder = context.decoder().audio().map_err(|e| format!("decoder: {e}"))?;
    let mut resampler = ffmpeg::software::resampling::Context::get2(
        decoder.format(),
        decoder.ch_layout(),
        decoder.rate(),
        Sample::I16(SampleType::Packed),
        ffmpeg::ChannelLayout::MONO,
        RATE,
    )
    .map_err(|e| format!("resampler: {e}"))?;
    let mut printer = Fingerprinter::new(config);
    printer.start(RATE, 1).map_err(|e| format!("fingerprint: {e:?}"))?;
    let mut decoded = ffmpeg::frame::Audio::empty();
    let mut mono = ffmpeg::frame::Audio::empty();
    if from > 0.0 {
        // To the keyframe at or before it: the fingerprint's `start` is where
        // decoding really began, so an earlier landing costs only a few seconds
        // more of sound.
        let ts = ((from + offset) * 1_000_000.0) as i64;
        ictx.seek(ts, ..=ts).map_err(|e| format!("seek: {e}"))?;
    }
    let mut first: Option<f64> = None;
    // Sound decoded so far, in seconds: the clock for frames without a
    // timestamp, so that a stream without any still stops at the limit.
    let mut heard = 0.0;
    'packets: for item in ictx.packets() {
        // The end of the file ends the iterator; an error here is a read that
        // failed or was cut short by the deadline, and a fingerprint of half
        // the opening must not be cached as the whole of it.
        let Ok((s, packet)) = item else { return Ok(None) };
        if over() {
            return Ok(None);
        }
        if s.index() != index || decoder.send_packet(&packet).is_err() {
            continue;
        }
        while decoder.receive_frame(&mut decoded).is_ok() {
            let t = decoded.pts().map_or(from + heard, |pts| pts as f64 * tb - offset);
            if decoded.rate() > 0 {
                heard += decoded.samples() as f64 / f64::from(decoded.rate());
            }
            if t >= until || heard >= (duration.min(until) - from) * 2.0 {
                break 'packets;
            }
            first.get_or_insert(t.max(0.0));
            // A broken block is a gap in the fingerprint, not the end of it.
            if resampler.run(&decoded, &mut mono).is_err() {
                continue;
            }
            let samples = mono.samples();
            let bytes = mono.data(0);
            let count = samples.min(bytes.len() / 2);
            let pcm: Vec<i16> = bytes[..count * 2].as_chunks::<2>().0.iter().map(|b| i16::from_ne_bytes(*b)).collect();
            printer.consume(&pcm);
        }
    }
    // A demuxer may report a read the deadline cut short as the end of the
    // file, so the clock is asked once more before anything is cached.
    if over() {
        return Ok(None);
    }
    printer.finish();
    let items = printer.fingerprint().to_vec();
    if items.is_empty() {
        return Ok(None);
    }
    Ok(Some(Fingerprint { items, start: first.unwrap_or(0.0) }))
}

/// The fingerprints on disk: one file per source and part,
/// `<cache>/intro/<hash>.fp` for the head and `<hash>.end.fp` for the tail.
///
/// The name is a hash of the path alone (`name_for`) and the part, so a source has one file of each,
/// replaced when the source changes, and forgetting it is one removal with
/// nothing to read. The header repeats the path, the size and the mtime in
/// full, and an entry is used only when all three still agree — a hash is not
/// trusted to tell two files apart, a rewritten file is not the one that was
/// fingerprinted, and the path is what lets an excluded folder take its entries
/// with it (`forget_under`). Written to a temporary name and renamed, so a reader sees a
/// whole file or none; a file that does not parse (damaged, cut short, another
/// format version) is treated as absent and written over.
///
/// Little-endian: `FPIF`, version, path length (u32) and path, size (u64),
/// mtime in nanoseconds since 1970 (u64, 0 when unknown), start (f64), item
/// count (u32), the items (u32 each), and an FNV-1a hash of everything before it
/// (u32).
pub(crate) mod disk {
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{Fingerprint, Part, DISK_BUDGET_BYTES};

    const MAGIC: &[u8; 4] = b"FPIF";
    /// Raised whenever the layout or the fingerprint's own algorithm (its
    /// configuration, `HEAD_SECONDS`, `TAIL_SECONDS`, the decoding) changes, so that what an
    /// older build kept is made again rather than matched against.
    const VERSION: u8 = 1;
    const EXT: &str = "fp";

    /// What a kept fingerprint must still agree with.
    pub(super) struct Stamp {
        pub path: String,
        pub len: u64,
        pub mtime_ns: u64,
    }

    impl Stamp {
        pub(super) fn of(path: &str, meta: &std::fs::Metadata) -> Stamp {
            let mtime = meta.modified().ok();
            Stamp {
                path: path.to_string(),
                len: meta.len(),
                mtime_ns: mtime
                    .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |d| u64::try_from(d.as_nanos()).unwrap_or(u64::MAX)),
            }
        }
    }

    impl Stamp {
        /// A plugin's film, by its reference: its length when the server said it, and a hash of what tells its
        /// content from another (`ETag`, `Last-Modified`), 0 for nothing said.
        pub(super) fn of_film(reference: &str, len: Option<u64>, said: &str) -> Stamp {
            let hash = said.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
            Stamp { path: reference.to_string(), len: len.unwrap_or(0), mtime_ns: if said.is_empty() { 0 } else { hash } }
        }
    }

    /// The store's folder, made when missing.
    pub(super) fn dir() -> Option<PathBuf> {
        let dir = crate::commands::cache_dir().join("intro");
        std::fs::create_dir_all(&dir).ok()?;
        Some(dir)
    }

    pub(super) fn file_in(dir: &Path, stamp: &Stamp, part: Part) -> PathBuf {
        dir.join(name_for(&stamp.path, part))
    }

    /// A hash of the path alone (`thumbs::path_hash`): one file per source,
    /// replaced when the source changes (its header says what it was made
    /// from), and found without reading anything when the source is forgotten —
    /// its temporary files start with the same hash.
    /// The tail's name keeps the head's prefix, so the temporary files of
    /// both are found by the same hash.
    pub(super) fn name_for(path: &str, part: Part) -> String {
        let hash = crate::thumbs::path_hash(path);
        match part {
            Part::Head => format!("{hash:016x}.{EXT}"),
            Part::Tail => format!("{hash:016x}.end.{EXT}"),
        }
    }

    fn fnv(bytes: &[u8]) -> u32 {
        bytes.iter().fold(0x811c_9dc5_u32, |h, b| (h ^ u32::from(*b)).wrapping_mul(0x0100_0193))
    }

    pub(super) fn encode(stamp: &Stamp, print: &Fingerprint) -> Vec<u8> {
        let path = stamp.path.as_bytes();
        let mut out = Vec::with_capacity(4 + 1 + 4 + path.len() + 8 + 8 + 8 + 4 + print.items.len() * 4 + 4);
        out.extend_from_slice(MAGIC);
        out.push(VERSION);
        out.extend_from_slice(&(path.len() as u32).to_le_bytes());
        out.extend_from_slice(path);
        out.extend_from_slice(&stamp.len.to_le_bytes());
        out.extend_from_slice(&stamp.mtime_ns.to_le_bytes());
        out.extend_from_slice(&print.start.to_le_bytes());
        out.extend_from_slice(&(print.items.len() as u32).to_le_bytes());
        for item in &print.items {
            out.extend_from_slice(&item.to_le_bytes());
        }
        let sum = fnv(&out);
        out.extend_from_slice(&sum.to_le_bytes());
        out
    }

    struct Reader<'a>(&'a [u8]);

    impl<'a> Reader<'a> {
        fn take(&mut self, n: usize) -> Option<&'a [u8]> {
            if self.0.len() < n {
                return None;
            }
            let (head, rest) = self.0.split_at(n);
            self.0 = rest;
            Some(head)
        }
        fn u32(&mut self) -> Option<u32> {
            Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
        }
        fn u64(&mut self) -> Option<u64> {
            Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
        }
    }

    /// The path a kept file was made for, its size, mtime and fingerprint —
    /// or `None` for anything that is not a whole file of this version.
    pub(super) fn parse(bytes: &[u8]) -> Option<(String, u64, u64, Fingerprint)> {
        let body = bytes.len().checked_sub(4)?;
        let (body, sum) = bytes.split_at(body);
        if fnv(body) != u32::from_le_bytes(sum.try_into().ok()?) {
            return None;
        }
        let mut r = Reader(body);
        if r.take(4)? != MAGIC || r.take(1)?[0] != VERSION {
            return None;
        }
        let path_len = r.u32()? as usize;
        let path = String::from_utf8(r.take(path_len)?.to_vec()).ok()?;
        let len = r.u64()?;
        let mtime_ns = r.u64()?;
        let start = f64::from_le_bytes(r.take(8)?.try_into().ok()?);
        let count = r.u32()? as usize;
        let items = r.take(count.checked_mul(4)?)?.as_chunks::<4>().0.iter().map(|c| u32::from_le_bytes(*c)).collect();
        if !r.0.is_empty() || !start.is_finite() {
            return None;
        }
        Some((path, len, mtime_ns, Fingerprint { items, start }))
    }

    pub(super) fn decode(bytes: &[u8], stamp: &Stamp) -> Option<Fingerprint> {
        let (path, len, mtime_ns, print) = parse(bytes)?;
        (path == stamp.path && len == stamp.len && mtime_ns == stamp.mtime_ns && !print.items.is_empty()).then_some(print)
    }

    /// The fingerprint kept for `stamp`, if there is a whole one that agrees.
    /// A hit is touched, so the budget lets go of what is not reached for.
    pub(super) fn read(file: &Path, stamp: &Stamp) -> Option<Fingerprint> {
        let print = decode(&std::fs::read(file).ok()?, stamp)?;
        if let Ok(f) = std::fs::File::options().write(true).open(file) {
            let _ = f.set_modified(SystemTime::now());
        }
        Some(print)
    }

    /// Keeps `print` for `stamp` (temporary name, then a rename), then holds the
    /// folder to its budget. A failure costs only the next open a decode. The
    /// rename is committed through `thumbs::commit_cache_write`, so a file that
    /// became private, or a cache cleared since `epoch`, while the fingerprint
    /// was made leaves nothing behind.
    pub(super) fn write(file: &Path, stamp: &Stamp, epoch: u64, print: &Fingerprint) {
        let Some(tmp) = file.parent().map(|dir| dir.join(crate::thumbs::tmp_name(&stamp.path))) else { return };
        if std::fs::write(&tmp, encode(stamp, print)).is_err()
            || !crate::thumbs::commit_cache_write(&stamp.path, epoch, || std::fs::rename(&tmp, file).is_ok())
        {
            let _ = std::fs::remove_file(&tmp);
            return;
        }
        if let Some(dir) = file.parent() {
            crate::thumbs::prune_dir(dir, EXT, DISK_BUDGET_BYTES, file);
        }
    }

    /// Every kept fingerprint, and anything half-written (the thumbnail cache's
    /// "clear").
    pub fn clear() {
        let Some(dir) = dir() else { return };
        if let Ok(entries) = std::fs::read_dir(dir) {
            for e in entries.flatten() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }

    /// The ones kept for `path`: their names depend on the path alone, so this
    /// is a removal per part, whether the file is still there or not.
    pub fn forget(path: &str) {
        // Not `dir()`: a store that was never made has nothing to forget.
        let dir = crate::commands::cache_dir().join("intro");
        for part in [Part::Head, Part::Tail] {
            let _ = std::fs::remove_file(dir.join(name_for(path, part)));
        }
        crate::thumbs::remove_tmps(&dir, Some(path));
    }

    /// What interrupted writes of earlier runs left here.
    pub fn sweep_leftovers() {
        if let Some(dir) = dir() {
            crate::thumbs::remove_tmps(&dir, None);
        }
    }

    /// Every one made for a file inside `folder` — and every one that cannot say
    /// what it was made for, which is nothing a current build can read either.
    pub fn forget_under(folder: &str) -> usize {
        forget_where(|source| crate::thumbs::path_under(source, folder))
    }

    /// Delete every fingerprint whose source `doomed` names, and every one that cannot be
    /// attributed: a folder excluded (`forget_under`), or the whitelist narrowed, where each
    /// source is asked whether it is private now (`thumbs::forget_private_thumbs`).
    pub fn forget_where(doomed: impl Fn(&str) -> bool) -> usize {
        // Not `dir()`: a store that was never made has nothing to forget.
        let Ok(entries) = std::fs::read_dir(crate::commands::cache_dir().join("intro")) else { return 0 };
        let mut removed = 0;
        for entry in entries.flatten() {
            let file = entry.path();
            // Not the temporary files, for the same reason as the storyboards'
            // (`thumbs::forget_thumbs_under`).
            if file.extension().and_then(|s| s.to_str()) != Some(EXT) {
                continue;
            }
            let doomed = match std::fs::read(&file).ok().as_deref().and_then(parse) {
                Some((source, ..)) => doomed(&source),
                None => true,
            };
            if doomed && std::fs::remove_file(&file).is_ok() {
                removed += 1;
            }
        }
        removed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plugin_removed_during_a_reading_keeps_nothing_of_it() {
        let mut retired = Retired { count: 0, prefixes: std::collections::VecDeque::new() };
        assert!(!retired.covers(0, "plugin://a/_/k"), "nothing removed since");
        retired.count = 1;
        retired.prefixes.push_back((1, "plugin://a/".into()));
        assert!(retired.covers(0, "plugin://a/_/k"));
        assert!(!retired.covers(0, "plugin://b/_/k"), "another plugin's film is kept");
        assert!(!retired.covers(1, "plugin://a/_/k"), "a reading begun after the removal is the reinstall's");
        // Removals too old to be named: whatever was read across them is not kept.
        retired.count = 100;
        retired.prefixes = (37..=100).map(|n| (n, format!("plugin://x{n}/"))).collect();
        assert!(retired.covers(10, "plugin://b/_/k"));
        assert!(!retired.covers(100, "plugin://b/_/k"));
    }

    fn piece(start1: f64, end1: f64, start2: f64) -> Piece {
        Piece { start1, end1, start2 }
    }

    /// What two episodes of one season gave: the theme matched whole from
    /// 5:34, and in three short pieces before it where a dub's voice-over talks
    /// over the music — all at the same 21 s offset.
    #[test]
    fn pieces_broken_by_a_voice_over_are_one_opening() {
        let pieces = [
            piece(299.50, 303.70, 320.54),
            piece(306.06, 308.41, 327.10),
            piece(311.01, 315.71, 332.06),
            piece(334.90, 393.47, 355.95),
        ];
        assert_eq!(intro_from_pieces(&pieces), Some(Span { start: 299.50, end: 393.47 }));
    }

    #[test]
    fn a_piece_at_another_alignment_is_not_joined() {
        let pieces = [piece(10.0, 14.0, 80.0), piece(30.0, 70.0, 50.0)];
        assert_eq!(intro_from_pieces(&pieces), Some(Span { start: 30.0, end: 70.0 }));
    }

    #[test]
    fn a_sting_is_not_an_opening() {
        assert_eq!(intro_from_pieces(&[piece(0.87, 2.35, 0.0)]), None);
        assert_eq!(intro_from_pieces(&[]), None);
    }

    #[test]
    fn a_whole_shared_head_is_not_an_opening() {
        assert_eq!(intro_from_pieces(&[piece(0.0, 590.0, 0.0)]), None);
    }

    fn stamp(path: &str, len: u64, mtime_ns: u64) -> disk::Stamp {
        disk::Stamp { path: path.into(), len, mtime_ns }
    }

    fn print() -> Fingerprint {
        Fingerprint { items: vec![0xdead_beef, 7, u32::MAX, 0], start: 12.5 }
    }

    /// One name per path, whatever the file's size or mtime: forgetting a file
    /// that is gone or has changed is then one removal.
    #[test]
    fn the_name_is_the_path() {
        let dir = std::path::Path::new("/c/intro");
        let one = disk::file_in(dir, &stamp("/v/e01.mkv", 1, 1), Part::Head);
        assert_eq!(one, disk::file_in(dir, &stamp("/v/e01.mkv", 2, 3), Part::Head));
        assert_eq!(one, dir.join(disk::name_for("/v/e01.mkv", Part::Head)));
        assert_ne!(one, disk::file_in(dir, &stamp("/v/e02.mkv", 1, 1), Part::Head));
        assert!(disk::name_for("/v/e01.mkv", Part::Head).ends_with(".fp"));
        // The tail beside it: another file, the same extension and prefix.
        let tail = disk::name_for("/v/e01.mkv", Part::Tail);
        assert_ne!(one, dir.join(&tail));
        assert!(tail.ends_with(".fp"));
        assert!(tail.starts_with(&disk::name_for("/v/e01.mkv", Part::Head)[..17]));
    }

    /// Forgetting a source takes its interrupted writes and no other's; the
    /// sweep at start takes every other process's and none of this one's.
    #[test]
    fn leftovers_go_with_their_source() {
        let dir = std::env::temp_dir().join(format!("fp-intro-tmps-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mine = crate::thumbs::tmp_name("/v/e01.mkv");
        let other = crate::thumbs::tmp_name("/v/e02.mkv");
        let old = format!("{:016x}.1-0.tmp", crate::thumbs::path_hash("/v/e03.mkv"));
        let kept = disk::name_for("/v/e01.mkv", Part::Head);
        for name in [&mine, &other, &old, &kept] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let left = || {
            let mut names: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        crate::thumbs::remove_tmps(&dir, Some("/v/e01.mkv"));
        let mut want = vec![other.clone(), old.clone(), kept.clone()];
        want.sort();
        assert_eq!(left(), want);
        crate::thumbs::remove_tmps(&dir, None);
        let mut want = vec![other.clone(), kept.clone()];
        want.sort();
        assert_eq!(left(), want);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_fingerprint_survives_the_disk() {
        let dir = std::env::temp_dir().join(format!("fp-intro-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.fp");
        let s = stamp("/v/Ép 01.mkv", 10_000_000_000, 1_700_000_000_123_456_789);
        disk::write(&file, &s, crate::thumbs::cache_epoch(), &print());
        assert_eq!(disk::read(&file, &s), Some(print()));
        // Nothing half-written is left beside it.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        // Another file at that name, or this one changed, is not answered.
        assert_eq!(disk::read(&file, &stamp("/v/Ép 02.mkv", s.len, s.mtime_ns)), None);
        assert_eq!(disk::read(&file, &stamp(&s.path, s.len + 1, s.mtime_ns)), None);
        assert_eq!(disk::read(&file, &stamp(&s.path, s.len, s.mtime_ns + 1)), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_file_is_not_a_fingerprint() {
        let s = stamp("/v/e01.mkv", 5, 6);
        let whole = disk::encode(&s, &print());
        assert_eq!(disk::decode(&whole, &s), Some(print()));
        assert_eq!(disk::parse(&whole).map(|(path, ..)| path).as_deref(), Some("/v/e01.mkv"));
        // Cut short anywhere, one bit flipped anywhere, another version, empty.
        for cut in 0..whole.len() {
            assert_eq!(disk::decode(&whole[..cut], &s), None, "cut at {cut}");
        }
        for at in 0..whole.len() {
            let mut bad = whole.clone();
            bad[at] ^= 0x10;
            assert_eq!(disk::decode(&bad, &s), None, "flip at {at}");
        }
        let mut other = whole[..whole.len() - 4].to_vec();
        other[4] += 1;
        let sum = other.iter().fold(0x811c_9dc5_u32, |h, b| (h ^ u32::from(*b)).wrapping_mul(0x0100_0193));
        other.extend_from_slice(&sum.to_le_bytes());
        assert_eq!(disk::decode(&other, &s), None);
        assert_eq!(disk::decode(&disk::encode(&s, &Fingerprint { items: vec![], start: 0.0 }), &s), None);
    }

    /// Two real episodes of one season, by hand, the opening and the ending song:
    /// `FP_INTRO_A=… FP_INTRO_B=… cargo test intro::tests::real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_episodes() {
        let (Ok(a), Ok(b)) = (std::env::var("FP_INTRO_A"), std::env::var("FP_INTRO_B")) else { return };
        for (x, y) in [(&a, &b), (&b, &a)] {
            let t = std::time::Instant::now();
            let found = intro_find(x.clone(), y.clone()).expect("intro_find");
            println!("{x}: opening {found:?} in {:.2} s", t.elapsed().as_secs_f64());
            let t = std::time::Instant::now();
            let found = ending_find(x, y, crate::thumbs::cache_epoch()).expect("ending_find");
            println!("{x}: ending {found:?} in {:.2} s", t.elapsed().as_secs_f64());
        }
    }
}
