//! Small functions of the casting code: a file's name in a URL, `Range` headers, bytes on disk.

/// Percent-encode everything that is not unreserved: one file name for one URL.
pub(crate) fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The last segment of a URL for a file under a private root: the token, and the name's extension
/// when a receiver can read it (it probes the type by it). Otherwise the token alone: whatever
/// follows the last dot is then a piece of the name.
pub(crate) fn private_url_name(token: &str, name: &str) -> String {
    let ext = name
        .rsplit_once('.')
        .filter(|(stem, ext)| !stem.is_empty() && (1..=8).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric()))
        .map(|(_, ext)| ext.to_ascii_lowercase());
    match ext {
        Some(ext) => format!("{token}.{ext}"),
        None => token.to_string(),
    }
}

/// What follows `bytes=` in a `Range` header. The unit is case-insensitive (RFC 9110, 14.1).
pub(crate) fn bytes_spec(value: &str) -> Option<&str> {
    let value = value.trim();
    let (unit, spec) = value.split_once('=')?;
    unit.trim().eq_ignore_ascii_case("bytes").then_some(spec)
}

/// `Some(Some((start, end_inclusive)))` for a usable range, `Some(None)` for one that is present but
/// unsatisfiable, `None` for a header we do not understand, multi-range included (served as the whole
/// file, per RFC 9110).
pub(crate) fn parse_range(value: &str, total: u64) -> Option<Option<(u64, u64)>> {
    let spec = bytes_spec(value)?;
    if spec.contains(',') {
        return None;
    }
    let (start, end) = spec.split_once('-')?;
    let (start, end) = (start.trim(), end.trim());

    // A suffix range ("last N bytes"): a player reads a trailing index with it.
    if start.is_empty() {
        let n: u64 = end.parse().ok()?;
        if n == 0 || total == 0 {
            return Some(None);
        }
        let n = n.min(total);
        return Some(Some((total - n, total - 1)));
    }

    let start: u64 = start.parse().ok()?;
    if start >= total {
        return Some(None);
    }
    let end = if end.is_empty() { total - 1 } else { end.parse::<u64>().ok()?.min(total - 1) };
    if end < start {
        return Some(None);
    }
    Some(Some((start, end)))
}

#[cfg(unix)]
fn file_disk_size(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt as _;
    meta.blocks().saturating_mul(512)
}

#[cfg(not(unix))]
fn file_disk_size(meta: &std::fs::Metadata) -> u64 {
    meta.len()
}

/// Bytes on disk under a path. A symlink is never followed: it may point out of the cache, or loop.
pub(crate) fn dir_size(path: &std::path::Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return file_disk_size(&meta);
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    entries.flatten().map(|e| dir_size(&e.path())).sum()
}

/// What a television takes of a whole HLS rendition: one of its audio tracks (`a0_…`, `a1_…`, as
/// `airplay_hls.rs` names them), the largest, since which one plays is not known here.
pub(crate) fn rendition_size(dir: &std::path::Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut rest = 0;
    let mut tracks = std::collections::HashMap::<String, u64>::new();
    for entry in entries.flatten() {
        let size = entry.metadata().map_or(0, |m| m.len());
        let name = entry.file_name().to_string_lossy().into_owned();
        match name.split_once('_') {
            Some((track, _)) if track.strip_prefix('a').is_some_and(|k| k.parse::<u32>().is_ok()) => {
                *tracks.entry(track.to_string()).or_default() += size;
            }
            _ => rest += size,
        }
    }
    rest + tracks.into_values().max().unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rendition_counts_one_of_its_audio_tracks() {
        let dir = std::env::temp_dir().join(format!("frameplayer2-rendition-size-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, size) in [("video_00000.m4s", 1000), ("video_00001.m4s", 500), ("a0_00000.m4s", 100), ("a0_00001.m4s", 50), ("a1_00000.m4s", 120)] {
            std::fs::write(dir.join(name), vec![0u8; size]).unwrap();
        }
        assert_eq!(rendition_size(&dir), 1650);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_private_name_leaves_only_its_extension() {
        assert_eq!(private_url_name("t", "Film.MKV"), "t.mkv");
        assert_eq!(private_url_name("t", "Private Recording"), "t");
        assert_eq!(private_url_name("t", "Season 1/Episode"), "t");
        assert_eq!(private_url_name("t", "Season 1.5/Episode"), "t");
        assert_eq!(private_url_name("t", "notes.my secret plans"), "t");
        assert_eq!(private_url_name("t", ".hidden"), "t");
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some(Some((0, 99))));
        assert_eq!(parse_range("bytes=900-", 1000), Some(Some((900, 999))));
        assert_eq!(parse_range("bytes=-100", 1000), Some(Some((900, 999))));
        assert_eq!(parse_range("bytes=990-5000", 1000), Some(Some((990, 999))));
        assert_eq!(parse_range("bytes=1000-", 1000), Some(None));
        assert_eq!(parse_range("bytes=5-2", 1000), Some(None));
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        // The unit's name is case-insensitive.
        assert_eq!(parse_range("Bytes=0-1", 1000), Some(Some((0, 1))));
        assert_eq!(parse_range("BYTES=-100", 1000), Some(Some((900, 999))));
    }

    #[test]
    fn a_name_in_a_url_cannot_add_a_path_or_a_header() {
        assert_eq!(urlencode("a b/c?.mkv"), "a%20b%2Fc%3F.mkv");
        assert_eq!(urlencode("x\r\nHost: y"), "x%0D%0AHost%3A%20y");
        assert_eq!(urlencode("фильм.mp4"), "%D1%84%D0%B8%D0%BB%D1%8C%D0%BC.mp4");
    }
}
