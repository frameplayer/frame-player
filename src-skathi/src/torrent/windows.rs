//! The minutes of a torrent's file the Skip button listens to, fetched before the rest of it.
//!
//! The opening is found in a file's first `intro::HEAD_SECONDS` and the ending song in its last
//! `intro::TAIL_SECONDS` (`intro.rs`), so a season's next episode needs only those bytes, not all of them, for its
//! opening to be known before it plays. `window_spans` says which bytes they are, from the file's length and the
//! length of the episode playing (episodes of a season are about as long as each other); `pull` asks the swarm
//! for them first, the way playback asks for what it reads next (a stream of librqbit's placed at the first
//! missing piece, moved on as pieces arrive); and `present` answers whether every piece under them has arrived.
//!
//! **A hole is never read.** librqbit makes every file at full length, sparse, and reading a stretch that has
//! not arrived returns zeros rather than failing: a fingerprint of zeros finds nothing, or worse. So nothing is
//! decoded until the pieces under the spans are verified (`first_missing`), and the decoding reads through
//! `torrent::present`, which refuses any byte outside them: an estimate that fell short ends that fingerprint,
//! it does not read the hole.
//!
//! One search at a time, the newest winning: an earlier one's pulls stop at their next look (`PULLS`). A search
//! takes its turn once (`take_turn`) and keeps it across its pulls, so an older search never takes it back.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::TorrentService;
use crate::intro::{Part, HEAD_SECONDS, TAIL_SECONDS};

/// The estimate of where a window ends in bytes is a file's average rate, and a scene can be denser than it.
const MARGIN: f64 = 1.25;
/// Always taken at both ends: a container's header and its index (MP4's `moov`, Matroska's cues), which FFmpeg
/// reads to open a file and to seek in it.
const EDGE: u64 = 8 * 1024 * 1024;
/// How often a pull looks at what has arrived.
const LOOK: Duration = Duration::from_secs(1);

static PULLS: AtomicU64 = AtomicU64::new(0);

/// A search's turn: every pull it makes is made under it, and a newer search's ends them.
pub(crate) fn take_turn() -> u64 {
    PULLS.fetch_add(1, Ordering::SeqCst) + 1
}

fn has_turn(turn: u64) -> bool {
    PULLS.load(Ordering::SeqCst) == turn
}

/// A file of a torrent as the page names it.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    pub info_hash: String,
    pub index: usize,
}

/// A torrent's file on disk and the stretches of it that may be read, every piece under them verified.
#[derive(Debug, Clone)]
pub struct Present {
    pub path: String,
    pub len: u64,
    /// Byte ranges of the file, `[from, to)`, in order and apart.
    pub spans: Vec<(u64, u64)>,
}

/// The bytes of a file of `len` bytes that hold `parts`, for an episode about `duration` seconds long: sorted,
/// merged, within the file. Empty when nothing can be said (no length, no duration).
pub(crate) fn window_spans(len: u64, duration: f64, parts: &[Part]) -> Vec<(u64, u64)> {
    if len == 0 || !duration.is_finite() || duration <= 0.0 {
        return Vec::new();
    }
    let rate = len as f64 / duration;
    let bytes = |seconds: f64| ((rate * seconds * MARGIN).ceil() as u64).saturating_add(EDGE).min(len);
    let mut spans = vec![(0, EDGE.min(len)), (len.saturating_sub(EDGE), len)];
    for part in parts {
        match part {
            Part::Head => spans.push((0, bytes(HEAD_SECONDS))),
            Part::Tail => spans.push((len - bytes(TAIL_SECONDS), len)),
        }
    }
    merge(spans)
}

fn merge(mut spans: Vec<(u64, u64)>) -> Vec<(u64, u64)> {
    spans.retain(|(from, to)| to > from);
    spans.sort_unstable();
    let mut out: Vec<(u64, u64)> = Vec::with_capacity(spans.len());
    for (from, to) in spans {
        match out.last_mut() {
            Some(last) if from <= last.1 => last.1 = last.1.max(to),
            _ => out.push((from, to)),
        }
    }
    out
}

/// The first byte of the file (from its start) whose piece is missing under `spans`, or `None` when every piece
/// under them is there. `have` is the torrent's piece map, the file at `offset` in the torrent.
pub(crate) fn first_missing(have: &[bool], piece_len: u64, offset: u64, spans: &[(u64, u64)]) -> Option<u64> {
    if piece_len == 0 {
        return spans.first().map(|s| s.0);
    }
    for &(from, to) in spans {
        let first = (offset + from) / piece_len;
        let last = (offset + to - 1) / piece_len;
        for piece in first..=last {
            if !usize::try_from(piece).ok().and_then(|p| have.get(p).copied()).unwrap_or(false) {
                // Where the piece starts, in the file; the part of a shared first piece before the file is not
                // the file's.
                return Some((piece * piece_len).saturating_sub(offset).max(from));
            }
        }
    }
    None
}

/// How many of `want` bytes from `at` lie inside one of `spans`: what may be read there, 0 outside.
pub(crate) fn readable(spans: &[(u64, u64)], at: u64, want: usize) -> usize {
    spans
        .iter()
        .find(|(from, to)| (*from..*to).contains(&at))
        .map_or(0, |(_, to)| usize::try_from(to - at).unwrap_or(usize::MAX).min(want))
}

impl TorrentService {
    /// The piece map, the piece length, the file's offset and length, and where it lies on disk.
    async fn pieces(&self, info_hash: &str, index: usize) -> Option<(Vec<bool>, u64, u64, u64, String)> {
        let info_hash = info_hash.to_ascii_lowercase();
        let (session, handle) = {
            let inner = self.inner.lock().await;
            (inner.session.clone()?, inner.torrents.get(&info_hash)?.handle.clone())
        };
        let (bits, pieces) = librqbit::Api::new(session, None)
            .api_dump_haves(librqbit::api::TorrentIdOrHash::Id(handle.id()))
            .ok()?;
        let have: Vec<bool> = bits.iter().take(pieces as usize).map(|b| *b).collect();
        let (piece_len, offset, len, rel) = handle
            .with_metadata(|m| {
                let f = m.file_infos.get(index)?;
                Some((u64::from(m.lengths().default_piece_length()), f.offset_in_torrent, f.len, f.relative_filename.clone()))
            })
            .ok()
            .flatten()?;
        // Where this torrent writes, not where a fresh lookup would find a folder of the same hash: the download
        // root may have changed under a running torrent, and the piece map is of the handle's own copy.
        let path = handle.output_folder().join(rel);
        Some((have, piece_len, offset, len, path.to_string_lossy().into_owned()))
    }

    /// The file's windows for `parts`, when every piece under them is on disk; `None` while one is missing, or
    /// for a file the session does not hold.
    pub async fn present(&self, file: &FileRef, duration: f64, parts: &[Part]) -> Option<Present> {
        let (have, piece_len, offset, len, path) = self.pieces(&file.info_hash, file.index).await?;
        let spans = window_spans(len, duration, parts);
        if spans.is_empty() || first_missing(&have, piece_len, offset, &spans).is_some() {
            return None;
        }
        std::path::Path::new(&path).is_file().then_some(Present { path, len, spans })
    }

    /// The file's windows for `parts`, asked of the swarm before anything else of it and waited for until
    /// `deadline`, under the search's `turn` (`take_turn`). `None` when the time ran out, or a newer search took over.
    pub async fn pull(self: &Arc<Self>, file: &FileRef, duration: f64, parts: &[Part], deadline: Instant, turn: u64) -> Result<Option<Present>, String> {
        if !has_turn(turn) {
            return Ok(None);
        }
        if let Some(present) = self.present(file, duration, parts).await {
            return Ok(has_turn(turn).then_some(present));
        }
        // Selects the file and starts the torrent, as a prefetch does.
        let info_hash = file.info_hash.to_ascii_lowercase();
        let handle = self.select(&info_hash, file.index).await?;
        let mut stream = handle.clone().stream(file.index).await.map_err(|e| format!("stream: {e:#}"))?;
        loop {
            if !has_turn(turn) || Instant::now() >= deadline {
                return Ok(None);
            }
            let Some((have, piece_len, offset, len, path)) = self.pieces(&info_hash, file.index).await else { return Ok(None) };
            // Asked again after the wait for the map: a newer search neither gets this window nor has its stream moved.
            if !has_turn(turn) {
                return Ok(None);
            }
            let spans = window_spans(len, duration, parts);
            match first_missing(&have, piece_len, offset, &spans) {
                None => return Ok(Some(Present { path, len, spans })),
                Some(at) => {
                    // librqbit fetches what a stream will read next before anything else; a stream that is
                    // never read only moves where that is.
                    use tokio::io::AsyncSeekExt;
                    stream.seek(std::io::SeekFrom::Start(at)).await.map_err(|e| format!("seek: {e}"))?;
                }
            }
            tokio::time::sleep(LOOK).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    #[test]
    fn a_window_is_the_minutes_it_needs_and_both_ends() {
        // 1 GiB over 45 minutes: 10 minutes of head is about 228 MiB, a quarter more for a denser scene.
        let len = 1024 * MIB;
        let spans = window_spans(len, 2700.0, &[Part::Head]);
        assert_eq!(spans.len(), 2, "{spans:?}");
        assert_eq!(spans[0].0, 0);
        let head = spans[0].1;
        assert!(head > 280 * MIB && head < 300 * MIB, "{head}");
        // The index at the end comes with it.
        assert_eq!(spans[1], (len - EDGE, len));

        let spans = window_spans(len, 2700.0, &[Part::Tail]);
        assert_eq!(spans[0], (0, EDGE), "the header comes with the tail");
        assert_eq!(spans[1].1, len);
        assert!(len - spans[1].0 > 160 * MIB && len - spans[1].0 < 180 * MIB, "{spans:?}");

        // Both windows of a short file meet: one span, the whole file.
        assert_eq!(window_spans(100 * MIB, 900.0, &[Part::Head, Part::Tail]), vec![(0, 100 * MIB)]);
        // Nothing to say without a length or a duration.
        assert!(window_spans(len, 0.0, &[Part::Head]).is_empty());
        assert!(window_spans(len, f64::NAN, &[Part::Head]).is_empty());
        assert!(window_spans(0, 2700.0, &[Part::Head]).is_empty());
        // A file smaller than the edges.
        assert_eq!(window_spans(MIB, 2700.0, &[Part::Head]), vec![(0, MIB)]);
    }

    #[test]
    fn a_window_is_ready_only_when_every_piece_under_it_is() {
        // 10-byte pieces, the file at 15..75 of the torrent: its byte 0 is in piece 1, its last in piece 7.
        let (piece, offset) = (10, 15);
        let spans = [(0, 10), (50, 60)];
        // Piece 1 (bytes 15..20 of the torrent) and 2 cover the file's 0..10; piece 6 and 7 its 50..60.
        let mut have = vec![false; 8];
        assert_eq!(first_missing(&have, piece, offset, &spans), Some(0));
        have[1] = true;
        assert_eq!(first_missing(&have, piece, offset, &spans), Some(5), "piece 2 starts at the file's byte 5");
        have[2] = true;
        assert_eq!(first_missing(&have, piece, offset, &spans), Some(50), "piece 6 starts before the span: the span's start");
        have[6] = true;
        assert_eq!(first_missing(&have, piece, offset, &spans), Some(55));
        have[7] = true;
        assert_eq!(first_missing(&have, piece, offset, &spans), None);
        // Pieces between the windows are not asked for.
        assert!(!have[3] && !have[4] && !have[5]);
        // A map shorter than the torrent is a missing piece, never a present one.
        assert_eq!(first_missing(&have[..7], piece, offset, &spans), Some(55));
    }

    #[test]
    fn only_bytes_inside_a_window_are_readable() {
        let spans = [(0, 10), (50, 60)];
        assert_eq!(readable(&spans, 0, 4), 4);
        assert_eq!(readable(&spans, 8, 4), 2, "cut at the span's end");
        assert_eq!(readable(&spans, 10, 4), 0, "the hole after it");
        assert_eq!(readable(&spans, 30, 4), 0);
        assert_eq!(readable(&spans, 55, 100), 5);
        assert_eq!(readable(&spans, 60, 1), 0);
    }
}
