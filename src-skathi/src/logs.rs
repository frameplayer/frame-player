//! The host's half of the issue report:
//! - The verbose switch, and `remember`: a television's own name, learned where discovery reads it,
//!   for the page's redaction (a name is not a pattern).
//! - mpv's log, `logs/mpv.log` in the cache folder. The report reads the file the running mpv was
//!   started with ([`mpv_log_opened`]) and no other.
//! - The host's own log, stderr in `frameplayer.log` (`velo.rs`), and libraries' `log` lines
//!   ([`install_logger`]).
//!
//! Nothing here filters: the redaction is the page's, over the assembled report (`redact.ts`).
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

pub fn verbose() -> bool {
    crate::commands::verbose()
}

static SECRETS: Mutex<Vec<(&'static str, String)>> = Mutex::new(Vec::new());
const SECRETS_MAX: usize = 512;

/// Remember something a report has to replace wherever it appears. The one kind here is `device`.
pub fn remember(kind: &'static str, value: &str) {
    let value = value.trim();
    // Too short to replace safely: three letters are part of every other word.
    if value.chars().count() < 3 {
        return;
    }
    let mut all = SECRETS.lock().unwrap_or_else(|p| p.into_inner());
    if all.len() < SECRETS_MAX && !all.iter().any(|(k, v)| *k == kind && v == value) {
        all.push((kind, value.to_string()));
    }
}

/// What has been remembered, as `{kind, value}` for the page's redaction.
pub fn secrets() -> Vec<serde_json::Value> {
    let all = SECRETS.lock().unwrap_or_else(|p| p.into_inner());
    all.iter().map(|(kind, value)| serde_json::json!({ "kind": kind, "value": value })).collect()
}

// ---- Libraries' `log` lines

struct HostLog {
    installed: bool,
}

/// Crates whose debug lines are kept out even with the verbose log on: the style engine writes one
/// for every selector it tries, 13 000 a second while a window is redrawn, which took the page from
/// 8 ms frames to 44 ms.
const NOT_VERBOSE: &[&str] = &["parcel_selectors", "selectors", "lightningcss", "cssparser"];

fn quiet_at_debug(target: &str) -> bool {
    NOT_VERBOSE.iter().any(|c| target == *c || target.strip_prefix(c).is_some_and(|rest| rest.starts_with("::")))
}

impl log::Log for HostLog {
    fn enabled(&self, m: &log::Metadata) -> bool {
        if self.installed && m.target().starts_with("velopack") {
            return true;
        }
        m.level() <= log::Level::Warn || (verbose() && m.level() <= log::Level::Debug && !quiet_at_debug(m.target()))
    }

    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        if self.installed && r.target().starts_with("velopack") {
            crate::velo::log(&format!("velopack {} {}", r.level(), r.args()));
        } else {
            eprintln!("{} [{}] {} {}", clock(), r.target(), r.level(), r.args());
        }
    }

    fn flush(&self) {}
}

static LOGGER: std::sync::OnceLock<HostLog> = std::sync::OnceLock::new();

/// The process's one `log` logger, installed in every copy (`velo::startup`, before anything logs).
/// The level is let through to Debug and filtered per line, because the verbose switch is live.
pub fn install_logger(installed: bool) {
    let logger = LOGGER.get_or_init(|| HostLog { installed });
    if log::set_logger(logger).is_ok() {
        log::set_max_level(log::LevelFilter::Debug);
    }
}

/// `HH:MM:SS.mmm` in UTC, as the page's console ring stamps its lines.
fn clock() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let s = t.as_secs() % 86_400;
    format!("{:02}:{:02}:{:02}.{:03}", s / 3600, s / 60 % 60, s % 60, t.subsec_millis())
}

// ---- mpv's log

fn mpv_log_dir() -> PathBuf {
    crate::commands::cache_dir().join("logs")
}

static ROTATED: std::sync::Once = std::sync::Once::new();

/// What the last run left readable of a plugin's film, because it was ended before its own last
/// blanking, is blanked, before anything of this run is written to the log: asked for at every start (the
/// first list of the plugins), and again until it is done or the log is put away. Whether it is done.
pub fn blank_last_run() -> bool {
    let mut done = LAST_RUN_DONE.lock().unwrap_or_else(|p| p.into_inner());
    *done = *done || close_in(&mpv_log_dir());
    *done
}

static LAST_RUN_DONE: Mutex<bool> = Mutex::new(false);

/// The last run's log is kept as `mpv.prev.log`, or goes when it could not be blanked.
fn rotate_in(dir: &Path, blanked: bool) {
    let path = dir.join("mpv.log");
    if blanked {
        let _ = std::fs::rename(&path, dir.join("mpv.prev.log"));
    } else {
        let _ = std::fs::remove_file(&path);
    }
}

/// Where mpv writes its log this session. The first call of a process keeps last session's file as
/// `mpv.prev.log` (mpv truncates the file it opens); a later one leaves it alone.
pub fn mpv_log_path() -> Result<String, String> {
    let dir = mpv_log_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let path = dir.join("mpv.log");
    ROTATED.call_once(|| {
        rotate_in(&dir, blank_last_run());
        // From here on the log and its mark are this run's.
        *LAST_RUN_DONE.lock().unwrap_or_else(|p| p.into_inner()) = true;
    });
    Ok(path.to_string_lossy().into_owned())
}

/// The log file mpv opened at its start; `None` before a start or when it writes none.
static MPV_LOG: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Right after `mpv_initialize`: mpv's `log-file` as its own `expand-path` gives it, empty when
/// there is none. The answer can be relative: with `config=no` mpv opens `~~/x.log` in the
/// process's working folder. Made absolute here, against that folder.
pub fn mpv_log_opened(expanded: Option<String>) {
    let path = expanded.filter(|p| !p.is_empty()).map(PathBuf::from).map(|p| match std::env::current_dir() {
        Ok(cwd) if p.is_relative() => cwd.join(p),
        _ => p,
    });
    *MPV_LOG.lock().unwrap_or_else(|p| p.into_inner()) = path;
    // mpv has emptied the file: a mark in what it was says nothing of this one. With a plugin's film
    // opened there is one: the first film of a run starts mpv, so it was marked before the last run's went.
    let mark = mpv_log_dir().join(PRIVATE_FROM);
    if PLUGIN_FILMS.load(Ordering::Relaxed) || mark.exists() {
        let _ = std::fs::write(mark, "0");
    }
}

/// mpv is gone (the start screen's unload), and the next one truncates the file: this one's stays as `mpv.prev.log`,
/// blanked first ([`mpv_log_closed`]), and is not kept when it could not be. A viewer's own `log-file` is not touched.
#[cfg(target_os = "macos")]
pub fn mpv_log_unloaded() {
    if !close_in(&mpv_log_dir()) {
        eprintln!("[logs] mpv.log could not be blanked after a plugin's film: it is not kept as mpv.prev.log");
        return;
    }
    let mut recorded = MPV_LOG.lock().unwrap_or_else(|p| p.into_inner());
    let ours = mpv_log_dir().join("mpv.log");
    if recorded.as_deref() == Some(ours.as_path()) {
        let kept = mpv_log_dir().join("mpv.prev.log");
        match std::fs::rename(&ours, &kept) {
            Ok(()) => *recorded = Some(kept),
            Err(e) => eprintln!("[logs] mpv.log was not kept as mpv.prev.log, the next mpv begins it anew: {e}"),
        }
    }
}

/// The recorded file and whose it is: `player` for ours, `mpv.conf` for anything else (a `log-file`
/// of the viewer's, which wins over ours as every line of theirs does).
fn mpv_log_in_force(recorded: Option<&Path>, ours: &Path) -> Option<(PathBuf, &'static str)> {
    let path = recorded?;
    Some((path.to_path_buf(), if path == ours || path == ours.with_file_name("mpv.prev.log") { "player" } else { "mpv.conf" }))
}

/// The end of a file: at most `want` bytes, from a whole line. `(text, total, shown)`.
fn tail(path: &Path, want: u64) -> Option<(String, u64, u64)> {
    tail_of(std::fs::File::open(path).ok()?, want)
}

fn tail_of(mut file: std::fs::File, want: u64) -> Option<(String, u64, u64)> {
    let total = file.metadata().ok()?.len();
    let start = total.saturating_sub(want);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(want).read_to_end(&mut bytes).ok()?;
    Some(tail_text(&bytes, start, total))
}

/// The end of a text already read whole.
fn tail_of_bytes(all: &[u8], want: u64) -> (String, u64, u64) {
    let total = all.len() as u64;
    let start = total.saturating_sub(want);
    tail_text(&all[start as usize..], start, total)
}

fn tail_text(bytes: &[u8], start: u64, total: u64) -> (String, u64, u64) {
    let mut text = String::from_utf8_lossy(bytes).into_owned();
    if start > 0 {
        match text.find('\n') {
            Some(nl) => drop(text.drain(..=nl)),
            None => text.clear(),
        }
    }
    let shown = text.len() as u64;
    (text, total, shown)
}

/// 256 KiB is the last few minutes of a debug-level log.
fn want() -> u64 {
    if verbose() {
        1 << 20
    } else {
        256 << 10
    }
}

/// `{ source, tail, total, shown }` of mpv's log, or null when there is no file to read. Once a
/// plugin's film was opened it is blanked first; a log of the viewer's own (`mpv.conf`) is not
/// blanked, so it is not read then.
pub fn diag_mpv_tail() -> Value {
    // Opened under the lock: the unload renames the file under the same one (`mpv_log_unloaded`).
    let recorded = MPV_LOG.lock().unwrap_or_else(|p| p.into_inner());
    let Some((path, source)) = mpv_log_in_force(recorded.as_deref(), &mpv_log_dir().join("mpv.log")) else {
        return Value::Null;
    };
    let dir = mpv_log_dir();
    if dir.join(PRIVATE_FROM).exists() {
        if source != "player" {
            return json!({ "source": source, "tail": "", "total": 0, "shown": 0, "withheld": "a plugin's film was opened: a log of the viewer's own is not read" });
        }
        // The tail is of the very bytes that were blanked: read again, the file may have more that were not.
        if path == dir.join("mpv.log") {
            return match blank_in(&dir, &[]) {
                Ok(Some(text)) => {
                    let (text, total, shown) = tail_of_bytes(&text, want());
                    json!({ "source": source, "tail": text, "total": total, "shown": shown })
                }
                _ => Value::Null,
            };
        }
    }
    let file = std::fs::File::open(&path);
    drop(recorded);
    match file.ok().and_then(|f| tail_of(f, want())) {
        Some((text, total, shown)) => json!({ "source": source, "tail": text, "total": total, "shown": shown }),
        None => Value::Null,
    }
}

/// Beside mpv's log, from a plugin's first film of the session to the session's end: the length the log
/// had then. A file, so that a run that was ended half way is blanked by the next one.
const PRIVATE_FROM: &str = "mpv.private-from";

/// A plugin's film is about to be opened: every address mpv writes from here on is blanked, other
/// films' included, since a line does not tell whose it is. A mark that cannot be written is an
/// error, and the film is not opened: the next start would not know what the log holds.
pub fn plugin_film_opens() -> Result<(), String> {
    PLUGIN_FILMS.store(true, Ordering::Relaxed);
    // Before the mark of this run: mpv is started for its first film after this, and the last run's mark goes then.
    blank_last_run();
    mark_in(&mpv_log_dir())
}

static PLUGIN_FILMS: AtomicBool = AtomicBool::new(false);

fn mark_in(dir: &Path) -> Result<(), String> {
    let _ = std::fs::create_dir_all(dir);
    let mark = dir.join(PRIVATE_FROM);
    if !mark.exists() {
        let from = std::fs::metadata(dir.join("mpv.log")).map_or(0, |m| m.len());
        std::fs::write(&mark, from.to_string()).map_err(|e| format!("cannot mark mpv's log as private: {e}"))?;
    }
    Ok(())
}

/// mpv is gone and its log complete: what it wrote after the last film was left is blanked too.
pub fn mpv_log_closed() {
    close_in(&mpv_log_dir());
}

/// Whether nothing is left to blank.
fn close_in(dir: &Path) -> bool {
    let mark = dir.join(PRIVATE_FROM);
    !mark.exists() || (blank_in(dir, &[]).is_ok() && std::fs::remove_file(mark).is_ok())
}

/// What a plugin's film carries that can be told without knowing it, each to the end of its line:
/// an address, the cookies (a `hex:` address, and FFmpeg's `name=value; path=…`) and the headers.
const PRIVATE: [&[u8]; 6] = [b"http://", b"https://", b"hex://", b"; path=", b"http-header-fields", HEADERS];
const HEADERS: &[u8] = b"AVOption headers";

/// Where `values` stand in `text`, and what is private of itself ([`PRIVATE`]) from `from` on, as byte ranges.
fn private_ranges(text: &[u8], values: &[String], from: usize) -> Vec<std::ops::Range<usize>> {
    let mut found = Vec::new();
    // A word this short is in any log.
    for needle in values.iter().map(String::as_bytes).filter(|n| n.len() >= 4) {
        let mut at = 0;
        while let Some(next) = text[at..].windows(needle.len()).position(|w| w == needle) {
            found.push(at + next..at + next + needle.len());
            at += next + needle.len();
        }
    }
    let starts = |at: usize, word: &[u8]| text[at..].get(..word.len()).is_some_and(|w| w.eq_ignore_ascii_case(word));
    let mut at = from.min(text.len());
    while at < text.len() {
        if PRIVATE.iter().any(|word| starts(at, word)) {
            let end = text[at..].iter().position(|b| matches!(b, b'\r' | b'\n')).map_or(text.len(), |n| at + n);
            let headers = starts(at, HEADERS);
            // A cookie's name and value stand before its path. The headers' own words stay: a pass that
            // runs before their last line is written leaves the next pass what tells it those lines apart.
            let start = if text[at] == b';' {
                text[from..at].iter().rposition(|b| b.is_ascii_whitespace()).map_or(from, |n| from + n + 1)
            } else if headers {
                at + HEADERS.len()
            } else {
                at
            };
            found.push(start..end);
            at = end;
            // The headers but the first have a line each, and the last of them a line with the quote alone.
            while headers && at < text.len() {
                let line = at + 1..text[at + 1..].iter().position(|b| *b == b'\n').map_or(text.len(), |n| at + 1 + n);
                if text[line.clone()].trim_ascii_end().ends_with(b"] '") {
                    break;
                }
                at = line.end;
                found.push(line);
            }
        }
        at += 1;
    }
    found
}

/// Writes `*` over `values` and over every address since [`plugin_film_opens`] in the log mpv is
/// writing. In place and byte for byte: mpv goes on writing at its own offset. A log of the
/// viewer's own is left alone.
pub fn blank_in_mpv_log(values: &[String]) -> Result<(), String> {
    let dir = mpv_log_dir();
    let recorded = MPV_LOG.lock().unwrap_or_else(|p| p.into_inner()).clone();
    if recorded.as_deref() != Some(&dir.join("mpv.log")) {
        return Ok(());
    }
    blank_in(&dir, values).map(drop).map_err(|e| format!("mpv's log: {e}"))
}

/// The text as it is now on disk, blanked; `None` when there is no log.
fn blank_in(dir: &Path, values: &[String]) -> std::io::Result<Option<Vec<u8>>> {
    let path = dir.join("mpv.log");
    // No mark, or one that is not a number: the whole file.
    let from = std::fs::read_to_string(dir.join(PRIVATE_FROM)).ok().and_then(|at| at.parse().ok()).unwrap_or(0);
    let mut text = match std::fs::read(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        text => text?,
    };
    let mut file = std::fs::OpenOptions::new().write(true).open(path)?;
    for range in private_ranges(&text, values, from) {
        file.seek(SeekFrom::Start(range.start as u64))?;
        std::io::Write::write_all(&mut file, &vec![b'*'; range.len()])?;
        text[range].fill(b'*');
    }
    Ok(Some(text))
}

// ---- The host's own log

const NATIVE_LOG: &str = "frameplayer.log";

/// `{ lines, dropped, capture }`: the tail of `frameplayer.log` when stderr went there, or no lines
/// and why. `dropped` is 0: the lines before the tail are in the file, not lost.
pub fn diag_native_tail() -> Value {
    let Some(path) = crate::velo::log_file() else {
        return json!({ "lines": [], "dropped": 0, "capture": "not collected: stderr is a terminal or a pipe in this run" });
    };
    let lines: Vec<String> = match tail(path, want()) {
        Some((text, _, _)) => text.lines().map(str::to_string).collect(),
        None => return json!({ "lines": [], "dropped": 0, "capture": format!("file {NATIVE_LOG} could not be read") }),
    };
    json!({ "lines": lines, "dropped": 0, "capture": format!("file {NATIVE_LOG}") })
}

/// The file "Open log folder" shows: the host's log when there is one, otherwise mpv's.
pub fn diag_log_file() -> Option<String> {
    let path = match crate::velo::log_file() {
        Some(p) => p.to_path_buf(),
        None => {
            let ours = mpv_log_dir().join("mpv.log");
            // After the start screen's unload the player's own log is `mpv.prev.log`.
            let recorded = MPV_LOG.lock().unwrap_or_else(|p| p.into_inner());
            match mpv_log_in_force(recorded.as_deref(), &ours) {
                Some((path, "player")) => path,
                _ => ours,
            }
        }
    };
    path.exists().then(|| path.to_string_lossy().into_owned())
}

/// How this copy was installed (and whether it is a portable one), and the FFmpeg the previews decode with (not mpv's).
pub fn diag_build() -> Value {
    let av = ffmpeg_the_third::codec::version();
    json!({
        "installed": crate::commands::installed(),
        "portable": crate::commands::portable_root().is_some(),
        "ffmpeg": format!("libavcodec {}.{}.{}", av >> 16, (av >> 8) & 0xff, av & 0xff),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_address_of_a_plugins_film_stays_readable_on_whatever_server() {
        let dir = scratch("blank");
        let log = dir.join("mpv.log");
        let before = "[cplayer] Opening https://own.example.com/holiday.mkv\n";
        std::fs::write(&log, before).unwrap();
        mark_in(&dir).unwrap();
        let film = [
            "Run command: loadfile, args: [url=\"https://films.example.com/a?key=1\", options=\"http-proxy=%12%http://film:t@h\"]",
            "Set property: 'authorization: Bearer abcd'",
            "[ffmpeg/demuxer] hls: HLS request for url 'http://cdn.example.net/seg ment/0.ts?token=SIGNED', offset 0, playlist 0",
            "[ffmpeg] tcp: Starting connection attempt to 192.0.2.1 port 8977",
            "Opening HTTPS://other.example.org/it's/1.ts?token=SIGNED",
            "Opening done",
        ]
        .join("\n");
        std::fs::write(&log, format!("{before}{film}")).unwrap();
        // A second film of the session: the mark stays where the first one began.
        mark_in(&dir).unwrap();
        blank_in(&dir, &["Bearer abcd".into(), "no".into()]).unwrap();
        let after = std::fs::read_to_string(&log).unwrap();
        assert_eq!(after.len(), before.len() + film.len());
        for gone in ["abcd", "films.example.com", "key=1", "film:t", "cdn.example.net", "SIGNED", "other.example"] {
            assert!(!after.contains(gone), "{gone}: {after}");
        }
        assert!(after.starts_with(before) && after.contains("hls: HLS request for url '*") && after.contains("192.0.2.1 port 8977\n") && after.ends_with("\nOpening done"), "{after}");
    }

    /// A blanking that runs between the headers' first line and their last leaves the next one what it needs.
    #[test]
    fn headers_written_after_a_blanking_are_blanked_by_the_next() {
        let dir = scratch("headers");
        let log = dir.join("mpv.log");
        std::fs::write(&log, "").unwrap();
        mark_in(&dir).unwrap();
        let first = "[lavf] AVOption headers 'X-One: firstsecret\n";
        std::fs::write(&log, first).unwrap();
        blank_in(&dir, &[]).unwrap();
        let rest = "[lavf] X-Two: latersecret\n[lavf] '\nOpening done\n";
        let mut text = std::fs::read_to_string(&log).unwrap();
        text.push_str(rest);
        std::fs::write(&log, &text).unwrap();
        blank_in(&dir, &[]).unwrap();
        let after = std::fs::read_to_string(&log).unwrap();
        assert!(!after.contains("firstsecret") && !after.contains("latersecret") && after.ends_with("Opening done\n"), "{after}");
    }

    #[test]
    fn a_log_that_could_not_be_blanked_is_not_kept() {
        let dir = scratch("unblanked");
        let (log, prev) = (dir.join("mpv.log"), dir.join("mpv.prev.log"));
        // A folder in its place: nothing can be read or written there.
        std::fs::create_dir_all(&log).unwrap();
        std::fs::write(dir.join(PRIVATE_FROM), "0").unwrap();
        assert!(!close_in(&dir) && dir.join(PRIVATE_FROM).exists(), "it is tried again");
        std::fs::remove_dir(&log).unwrap();
        std::fs::write(&log, "Opening https://films.example.com/a\n").unwrap();
        rotate_in(&dir, false);
        assert!(!log.exists() && !prev.exists());
        std::fs::write(&log, "Opening https://films.example.com/a\n").unwrap();
        let blanked = close_in(&dir);
        rotate_in(&dir, blanked);
        assert!(blanked && !std::fs::read_to_string(prev).unwrap().contains("films.example.com"));
    }

    #[test]
    fn a_film_is_not_opened_when_the_log_cannot_be_marked() {
        let dir = scratch("unmarked");
        // A file where the folder should be: nothing can be written under it.
        let blocked = dir.join("blocked");
        std::fs::write(&blocked, "").unwrap();
        assert!(mark_in(&blocked).is_err());
        assert!(mark_in(&dir).is_ok() && dir.join(PRIVATE_FROM).exists());
    }

    #[test]
    fn what_mpv_wrote_after_the_last_blanking_goes_when_it_ends_or_at_the_next_start() {
        let dir = scratch("closed");
        let log = dir.join("mpv.log");
        std::fs::write(&log, "Opening https://own.example.com/a\n").unwrap();
        close_in(&dir);
        assert!(std::fs::read_to_string(&log).unwrap().contains("own.example.com"), "no plugin's film in this session");
        mark_in(&dir).unwrap();
        let mut text = std::fs::read_to_string(&log).unwrap();
        text.push_str("Opening https://films.example.com/last.ts\n");
        // Ended before the first blanking, nobody knows the values any more.
        text.push_str("Setting option 'http-header-fields' = 'X-Token: abcd' (flags = 16)\nSetting option 'cookies-file' = 'hex://61626364' (flags = 16)\nCould not set AVOption cookies='sid=dcba; path=/; domain=a.org\n[lavf] sid=dcba; path=/; domain=b.org\n[lavf] Could not set AVOption headers='X-A: dcba\r\n[lavf] X-B: 'dcba'\r\n[lavf] '\nOpening done\n");
        std::fs::write(&log, text).unwrap();
        close_in(&dir);
        let after = std::fs::read_to_string(&log).unwrap();
        assert!(after.contains("own.example.com") && after.ends_with("\nOpening done\n") && !dir.join(PRIVATE_FROM).exists(), "{after}");
        for gone in ["last.ts", "abcd", "61626364", "dcba"] {
            assert!(!after.contains(gone), "{gone}: {after}");
        }
    }

    #[test]
    fn the_style_engine_stays_out_of_the_verbose_log() {
        assert!(quiet_at_debug("parcel_selectors::matching"));
        assert!(quiet_at_debug("parcel_selectors"));
        assert!(!quiet_at_debug("parcel_selectors_extra"));
        assert!(!quiet_at_debug("frameplayer_v2::cast"));
        assert!(!quiet_at_debug("reqwest::connect"));
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp2-logs-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_short_file_is_read_whole() {
        let p = scratch("short").join("a.log");
        std::fs::write(&p, "one\ntwo\n").unwrap();
        assert_eq!(tail(&p, 1 << 10), Some(("one\ntwo\n".to_string(), 8, 8)));
    }

    #[test]
    fn a_tail_starts_on_a_whole_line_and_stays_under_its_cap() {
        let p = scratch("long").join("a.log");
        let text: String = (0..1000).map(|i| format!("line {i:04}\n")).collect();
        std::fs::write(&p, &text).unwrap();
        let (tail_text, total, shown) = tail(&p, 105).unwrap();
        assert_eq!(total, text.len() as u64);
        assert!(shown <= 105);
        assert!(tail_text.starts_with("line "), "{tail_text:?}");
        assert!(tail_text.ends_with("line 0999\n"));
        assert_eq!(shown, tail_text.len() as u64);
        // 105 bytes is ten lines and a half: the half is dropped.
        assert_eq!(tail_text.lines().count(), 10);
    }

    #[test]
    fn a_tail_inside_one_line_is_empty_rather_than_half_a_line() {
        let p = scratch("one").join("a.log");
        std::fs::write(&p, "x".repeat(500)).unwrap();
        assert_eq!(tail(&p, 100), Some((String::new(), 500, 0)));
    }

    #[test]
    fn the_caps_follow_the_verbose_switch() {
        crate::commands::debug_log_set(false);
        assert_eq!(want(), 256 << 10);
        crate::commands::debug_log_set(true);
        assert_eq!(want(), 1 << 20);
        crate::commands::debug_log_set(false);
    }

    #[test]
    fn a_missing_file_is_no_tail() {
        assert_eq!(tail(&scratch("none").join("absent.log"), 100), None);
    }

    #[test]
    fn the_report_reads_the_file_mpv_started_with() {
        let ours = Path::new("/cache/logs/mpv.log");
        assert_eq!(mpv_log_in_force(None, ours), None);
        assert_eq!(mpv_log_in_force(Some(ours), ours), Some((ours.to_path_buf(), "player")));
        // A `log-file` of the viewer's, `~~/` already expanded by mpv.
        let theirs = Path::new("/home/anna/.config/mpv/mpv.log");
        let kept = ours.with_file_name("mpv.prev.log");
        assert_eq!(mpv_log_in_force(Some(&kept), ours), Some((kept.clone(), "player")));
        assert_eq!(mpv_log_in_force(Some(theirs), ours), Some((theirs.to_path_buf(), "mpv.conf")));
    }

    #[test]
    fn the_recorded_file_is_what_the_tail_reads() {
        let p = scratch("opened").join("theirs.log");
        std::fs::write(&p, "[cplayer] v: hello\n").unwrap();
        mpv_log_opened(Some(p.to_string_lossy().into_owned()));
        let v = diag_mpv_tail();
        assert_eq!(v["source"], "mpv.conf");
        assert_eq!(v["tail"], "[cplayer] v: hello\n");
        // A relative answer (no config folder) is the working folder's file, recorded whole.
        mpv_log_opened(Some("rel.log".into()));
        assert_eq!(*MPV_LOG.lock().unwrap(), Some(std::env::current_dir().unwrap().join("rel.log")));
        // No log file: nothing to read, whatever mpv.conf says now.
        mpv_log_opened(Some(String::new()));
        assert_eq!(diag_mpv_tail(), Value::Null);
        mpv_log_opened(None);
        assert_eq!(diag_mpv_tail(), Value::Null);
    }
}
