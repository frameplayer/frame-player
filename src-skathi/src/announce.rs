//! The announcement feed: one signed file on the update host that tells the
//! player what to announce (shared/announce/README.md is the contract).
//!
//! This side does what must not be left to a web page: it fetches the file,
//! verifies the Ed25519 signature over its exact bytes **before** parsing it,
//! refuses a serial lower than the highest it has verified, keeps the verified
//! copy on disk, and decides which entries are for this player — the player,
//! the platform, the version, the dates, the rollout share drawn on this
//! device, and whether Frame Player 2 is already here. The frontend gets only
//! the entries that apply and decides *when* to draw them.
//!
//! Version 2's copy of version 1's `announce.rs`, this crate's own
//! since: the same contract, read as `player: "v2"`. The calls are
//! `native:catalog`'s (`catalog_module.rs`), started and answered by its `done`
//! event like every other request to a server there.
//!
//! **Privacy.** One GET, with the same `FramePlayer/<version>` user agent the
//! catalog's request carries and nothing else: no cookie, no identifier, no
//! query. The rollout number is drawn here and never leaves. With the setting
//! "News and invitations" off the page never calls `announce_fetch`, so no
//! request is made at all (docs/rules/sources-and-privacy.md).
//!
//! **With no feed on the host** (every release before the first publish) the
//! answer is a 404: nothing is drawn, nothing is cached, and one line goes to
//! stderr in a debug build or with the verbose log on.

use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Beside `catalog.json` on the update host.
const FEED_URL: &str = "https://updates.frameplayer.app/announce/feed.json";
/// The public keys, live and test — one file both players and the tools read.
const KEYS_JSON: &str = include_str!("../../shared/announce/keys.json");
/// A feed is a few kilobytes; anything near this is not one.
const MAX_FEED: usize = 256 * 1024;
/// An image, a poster or a subtitle file. Video is not fetched here: the page
/// plays it by range requests straight from the host.
const MAX_MEDIA: usize = 16 * 1024 * 1024;
/// A signature file is 88 characters of base64 and a line end.
const MAX_SIG: usize = 1024;
/// What `read_capped` answers for a body over its limit.
const TOO_LARGE: &str = "too large";
const TIMEOUT: Duration = Duration::from_secs(10);
const STATE_DIR: &str = "announce";

/// What the frontend receives: the entries for this player, and what it needs
/// to resolve their relative media paths.
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Announcements {
    pub serial: u64,
    /// The address the feed was read from; relative media resolve against it.
    pub base: String,
    pub entries: Vec<Value>,
    /// Debug builds pointed at a local server: that origin is allowed for media
    /// too. Always `None` in a release build.
    pub dev_origin: Option<String>,
    /// The pair was read and refused. Publishing writes the signature and the
    /// feed one after the other, so a read between the two is refused for a
    /// few seconds; the frontend asks once more a few minutes later rather
    /// than drawing nothing for six hours.
    pub refused: bool,
}

// ---- Keys and signatures ----------------------------------------------------

#[derive(Deserialize)]
struct KeyFile {
    live: Vec<String>,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    test: String,
}

fn decode_key(b64: &str) -> Option<[u8; 32]> {
    base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .ok()?
        .try_into()
        .ok()
}

/// The keys this build accepts: the live ones always, the test key only in a
/// debug build — a release can never be talked into trusting it.
fn trusted_keys() -> Vec<[u8; 32]> {
    let Ok(file) = serde_json::from_str::<KeyFile>(KEYS_JSON) else {
        return Vec::new();
    };
    #[allow(unused_mut)]
    let mut keys: Vec<[u8; 32]> = file.live.iter().filter_map(|k| decode_key(k)).collect();
    #[cfg(debug_assertions)]
    keys.extend(decode_key(&file.test));
    keys
}

/// Ed25519 over the exact bytes served. `sig` is the `.sig` file: base64, one
/// line, surrounding whitespace ignored.
pub fn verify(body: &[u8], sig: &str, keys: &[[u8; 32]]) -> bool {
    let Ok(sig) = base64::engine::general_purpose::STANDARD.decode(sig.trim()) else {
        return false;
    };
    if sig.len() != 64 {
        return false;
    }
    keys.iter().any(|key| {
        ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key)
            .verify(body, &sig)
            .is_ok()
    })
}

/// What a fetched or cached pair of files amounts to.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    /// Verified, format 1, not older than what was seen: use it.
    Accept { serial: u64, feed: Value },
    /// Verified, but older than a feed already verified from this address.
    Rollback { serial: u64, highest: u64 },
    /// A bad signature, an unknown format, a body that is not a feed.
    Refuse(&'static str),
}

pub fn judge(body: &[u8], sig: &str, keys: &[[u8; 32]], highest: Option<u64>) -> Verdict {
    if body.len() > MAX_FEED {
        return Verdict::Refuse("too large");
    }
    if !verify(body, sig, keys) {
        return Verdict::Refuse("signature");
    }
    let Ok(feed) = serde_json::from_slice::<Value>(body) else {
        return Verdict::Refuse("not json");
    };
    if feed.get("format").and_then(Value::as_u64) != Some(1) {
        return Verdict::Refuse("format");
    }
    let Some(serial) = feed.get("serial").and_then(Value::as_u64).filter(|s| *s > 0) else {
        return Verdict::Refuse("serial");
    };
    if !feed.get("entries").is_some_and(Value::is_array) {
        return Verdict::Refuse("entries");
    }
    match highest {
        Some(highest) if serial < highest => Verdict::Rollback { serial, highest },
        _ => Verdict::Accept { serial, feed },
    }
}

// ---- Targeting --------------------------------------------------------------

/// Everything an entry's `for` is compared against.
#[derive(Debug, Clone)]
pub struct Target {
    pub player: &'static str,
    pub platform: &'static str,
    pub version: String,
    /// Unix seconds.
    pub now: i64,
    /// This device's draw, in [0, 100).
    pub draw: f64,
    pub v2_installed: bool,
}

/// Whether an entry is for this player. Anything malformed in `for` means no:
/// an entry a player cannot read is an entry it does not show.
pub fn applies(entry: &Value, t: &Target) -> bool {
    let Some(id) = entry.get("id").and_then(Value::as_str) else {
        return false;
    };
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return false;
    }
    let Some(f) = entry.get("for").and_then(Value::as_object) else {
        return false;
    };
    let listed = |key: &str, want: &str, required: bool| match f.get(key) {
        None => !required,
        Some(Value::Array(items)) => items.iter().any(|v| v.as_str() == Some(want)),
        Some(_) => false,
    };
    if !listed("player", t.player, true) || !listed("platform", t.platform, false) {
        return false;
    }
    let version = |key: &str| f.get(key).map(|v| v.as_str().and_then(parse_version));
    match version("minVersion") {
        Some(None) => return false,
        Some(Some(min)) if cmp_version(&parse_version(&t.version).unwrap_or_default(), &min).is_lt() => return false,
        _ => {}
    }
    match version("maxVersion") {
        Some(None) => return false,
        Some(Some(max)) if cmp_version(&parse_version(&t.version).unwrap_or_default(), &max).is_gt() => return false,
        _ => {}
    }
    let time = |key: &str| f.get(key).map(|v| v.as_str().and_then(parse_time));
    match time("from") {
        Some(None) => return false,
        Some(Some(from)) if t.now < from => return false,
        _ => {}
    }
    match time("until") {
        Some(None) => return false,
        Some(Some(until)) if t.now >= until => return false,
        _ => {}
    }
    match f.get("rollout") {
        None => {}
        Some(v) => match v.as_f64() {
            Some(share) if (0.0..=100.0).contains(&share) => {
                if t.draw >= share {
                    return false;
                }
            }
            _ => return false,
        },
    }
    match f.get("notIfInstalled") {
        None => {}
        Some(v) if v.as_str() == Some("frameplayer2") => {
            if t.v2_installed {
                return false;
            }
        }
        // A product this build does not know how to look for: better silent
        // than an invitation to install something already installed.
        Some(_) => return false,
    }
    true
}

/// `x.y.z` with an optional pre-release; build metadata ignored.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Version {
    core: [u64; 3],
    pre: Vec<String>,
}

pub fn parse_version(s: &str) -> Option<Version> {
    let s = s.split('+').next()?;
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, p.split('.').map(str::to_owned).collect()),
        None => (s, Vec::new()),
    };
    let mut parts = core.split('.');
    let mut out = [0u64; 3];
    for slot in &mut out {
        *slot = parts.next()?.parse().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(Version { core: out, pre })
}

/// Semver precedence: a pre-release is lower than its release, numeric
/// identifiers compare as numbers and below alphanumeric ones.
pub fn cmp_version(a: &Version, b: &Version) -> std::cmp::Ordering {
    use std::cmp::Ordering::*;
    match a.core.cmp(&b.core) {
        Equal => {}
        o => return o,
    }
    match (a.pre.is_empty(), b.pre.is_empty()) {
        (true, true) => return Equal,
        (true, false) => return Greater,
        (false, true) => return Less,
        _ => {}
    }
    for (x, y) in a.pre.iter().zip(&b.pre) {
        let o = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(x), Ok(y)) => x.cmp(&y),
            (Ok(_), Err(_)) => Less,
            (Err(_), Ok(_)) => Greater,
            _ => x.cmp(y),
        };
        if o != Equal {
            return o;
        }
    }
    a.pre.len().cmp(&b.pre.len())
}

/// RFC 3339 / ISO 8601 with a zone (`Z` or `±hh:mm`), to Unix seconds.
/// Fractions are accepted and dropped. A time without a zone is refused: an
/// announcement that starts "at nine" starts at nine *somewhere*.
pub fn parse_time(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> { s.get(r)?.parse().ok() };
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, se) = (num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&mo) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    // The day against its month: `02-31` is not March 3rd, it is not a date.
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days_in_month = match mo {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if !(1..=days_in_month).contains(&d) {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        rest = &frac[digits..];
    }
    let offset = match rest {
        "Z" | "z" => 0,
        _ => {
            let sign = match rest.as_bytes().first()? {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let r = &rest[1..];
            if r.len() != 5 || r.as_bytes()[2] != b':' {
                return None;
            }
            let oh: i64 = r[0..2].parse().ok()?;
            let om: i64 = r[3..5].parse().ok()?;
            sign * (oh * 3600 + om * 60)
        }
    };
    // Howard Hinnant's days-from-civil.
    let (yy, m) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * m + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + se - offset)
}

// ---- Hosts ------------------------------------------------------------------

/// Media (images, posters, subtitles) come only from the product's own domain,
/// over https. Compiled in; a feed cannot widen it.
///
/// Decided on the address as the HTTP client parses it, not on its text: what is checked is what
/// is requested (a backslash, an encoded character or a userinfo trick cannot make the two differ).
pub fn media_allowed(url: &str, dev_origin: Option<&str>) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    // No userinfo, no port: neither has a reason to be in a link of ours.
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    if let Some(origin) = dev_origin.and_then(|o| reqwest::Url::parse(o).ok()) {
        if parsed.scheme() == "http" && parsed.origin() == origin.origin() {
            return true;
        }
    }
    if parsed.scheme() != "https" || parsed.port().is_some() {
        return false;
    }
    // Lowercased and in punycode by the parser; an address is never one of these names.
    let Some(host) = parsed.host_str() else {
        return false;
    };
    host == "frameplayer.app" || host.ends_with(".frameplayer.app")
}

// ---- State on disk ----------------------------------------------------------

#[derive(Serialize, Deserialize, Default)]
struct State {
    /// The highest serial verified, per feed address — a developer build read
    /// from a test address must not lock out the live one, or the other way.
    #[serde(default)]
    serials: std::collections::BTreeMap<String, u64>,
    /// This device's rollout draw, in [0, 100). Drawn once, never sent.
    #[serde(default)]
    draw: Option<f64>,
    /// Which address the cached pair came from.
    #[serde(default)]
    cached_from: Option<String>,
}

/// `announce/` in the data folder: the verified pair and `state.json`. Not the
/// cache folder — the highest serial seen must outlive a cleaned cache, or an
/// old signed feed could be served again after one.
fn state_dir() -> Option<PathBuf> {
    let dir = crate::commands::data_dir().join(STATE_DIR);
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn load_state(dir: &std::path::Path) -> State {
    std::fs::read(dir.join("state.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Whether the state reached the disk. A serial floor that was not kept is not a floor: the caller
/// that advances it draws nothing rather than accept a feed whose successor it could forget.
fn save_state(dir: &std::path::Path, state: &State) -> bool {
    let Ok(bytes) = serde_json::to_vec(state) else {
        return false;
    };
    use std::io::Write;
    let tmp = dir.join("state.json.tmp");
    // On the disk, not only in the system's cache, before the rename makes it the floor.
    let written = std::fs::File::create(&tmp).and_then(|mut f| {
        f.write_all(&bytes)?;
        f.sync_all()
    });
    written.is_ok() && std::fs::rename(&tmp, dir.join("state.json")).is_ok()
}

/// The read that started last, numbered when it starts (`fetch_now`).
static STARTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Held around every read-compare-write of `state.json`. In the process, a mutex over the number of
/// the newest read that changed the disk: an older read that answers later (a 404 still in flight
/// when a newer read stored a feed, or the other way round) changes nothing. Between processes (a
/// second copy started with `SK_SINGLE_INSTANCE=0`, a development build beside the installed one,
/// both on one data folder), a lock on `announce/lock`, so neither compares against a floor the
/// other has already raised.
static DISK: std::sync::Mutex<u64> = std::sync::Mutex::new(0);

struct Held {
    newest: std::sync::MutexGuard<'static, u64>,
    _file: std::fs::File,
}

/// `None` when the lock between processes cannot be had (a read-only `lock` in a writable folder):
/// then nothing reads or writes the state, rather than comparing against a floor unguarded.
fn disk(dir: &std::path::Path) -> Option<Held> {
    let newest = DISK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("lock"));
    match file.map_err(|e| e.to_string()).and_then(|f| f.lock().map(|()| f).map_err(|e| e.to_string())) {
        Ok(f) => Some(Held { newest, _file: f }),
        Err(e) => {
            say(&format!("the state lock could not be taken ({e}); nothing is read or kept"));
            None
        }
    }
}

fn draw(dir: &std::path::Path, state: &mut State) -> f64 {
    if let Some(d) = state.draw.filter(|d| (0.0..100.0).contains(d)) {
        return d;
    }
    let d = rand::random::<f64>() * 100.0;
    state.draw = Some(d);
    let _ = save_state(dir, state);
    d
}

fn drop_cache(dir: &std::path::Path, state: &mut State) {
    let _ = std::fs::remove_file(dir.join("feed.json"));
    let _ = std::fs::remove_file(dir.join("feed.json.sig"));
    state.cached_from = None;
    let _ = save_state(dir, state);
}

// ---- The address ------------------------------------------------------------

/// The feed's address. `FP_ANNOUNCE_URL` points a debug build at a test feed
/// (or a local server); a release build has no override, exactly like the
/// update endpoint.
fn feed_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("FP_ANNOUNCE_URL") {
        if url.starts_with("https://") || url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost") {
            return url;
        }
    }
    FEED_URL.to_owned()
}

/// The loopback origin a debug build was pointed at, which media may also come
/// from. `None` for the real host and always in a release build.
fn dev_origin(url: &str) -> Option<String> {
    if !cfg!(debug_assertions) || !url.starts_with("http://") {
        return None;
    }
    let rest = &url["http://".len()..];
    let host = rest.split('/').next()?;
    Some(format!("http://{host}"))
}

fn say(line: &str) {
    if cfg!(debug_assertions) || crate::logs::verbose() {
        eprintln!("[announce] {line}");
    }
}

// ---- Putting it together ----------------------------------------------------

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else {
        "windows"
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The entries of a verified feed that are for this player, highest priority
/// first (a stable sort: equal priorities keep the feed's order).
pub fn select(feed: &Value, target: &Target) -> Vec<Value> {
    let mut entries: Vec<Value> = feed
        .get("entries")
        .and_then(Value::as_array)
        .map(|a| a.iter().take(16).filter(|e| applies(e, target)).cloned().collect())
        .unwrap_or_default();
    entries.sort_by_key(|e| std::cmp::Reverse(e.get("priority").and_then(Value::as_i64).unwrap_or(0)));
    entries
}

/// `version` is the payload's, which the page reads (`getVersion`): the
/// crate's own is `2.0.0-dev` in every build.
fn answer(feed: &Value, serial: u64, url: &str, draw: f64, version: &str) -> Announcements {
    let target = Target {
        player: "v2",
        platform: platform(),
        version: version.to_owned(),
        now: now(),
        draw,
        // This is Frame Player 2: an entry inviting to it is never for here.
        v2_installed: true,
    };
    Announcements {
        serial,
        base: url.to_owned(),
        entries: select(feed, &target),
        dev_origin: dev_origin(url),
        refused: false,
    }
}

/// The verified copy on disk, re-verified (a file on disk is not trusted more
/// than the host). Empty when there is none or it came from another address.
fn from_cache(dir: &std::path::Path, state: &mut State, url: &str, version: &str) -> Announcements {
    if state.cached_from.as_deref() != Some(url) {
        return Announcements::default();
    }
    let (Ok(body), Ok(sig)) = (std::fs::read(dir.join("feed.json")), std::fs::read_to_string(dir.join("feed.json.sig"))) else {
        return Announcements::default();
    };
    match judge(&body, &sig, &trusted_keys(), state.serials.get(url).copied()) {
        Verdict::Accept { serial, feed } => {
            let d = draw(dir, state);
            answer(&feed, serial, url, d, version)
        }
        _ => {
            drop_cache(dir, state);
            Announcements::default()
        }
    }
}

/// What the cache holds, without a request: what the start screen draws before
/// the launch's first read. Disk only, so it runs on the blocking pool.
pub async fn cached(version: String) -> Result<Announcements, String> {
    let url = feed_url();
    crate::net_runtime::spawn_blocking(move || {
        let Some(dir) = state_dir() else {
            return Announcements::default();
        };
        let Some(_held) = disk(&dir) else {
            return Announcements::default();
        };
        let mut state = load_state(&dir);
        from_cache(&dir, &mut state, &url, &version)
    })
    .await
    .map_err(|e| e.to_string())
}

enum Fetched {
    Pair(Vec<u8>, String),
    Missing,
    Offline(String),
}

/// No redirect is followed: the allow-list is checked on the address asked, and a hop elsewhere
/// would reach a host the contract excludes. A 3xx is an answer that is not a success.
fn client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())
}

/// The body, read a chunk at a time and given up on as soon as it passes `limit`: a response
/// without `Content-Length` (or one that lies) never grows past it in memory.
async fn read_capped(mut r: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if r.content_length().is_some_and(|n| n > limit as u64) {
        return Err(TOO_LARGE.to_owned());
    }
    let mut out = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|e| e.to_string())? {
        if out.len() + chunk.len() > limit {
            return Err(TOO_LARGE.to_owned());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

async fn fetch(url: &str) -> Fetched {
    let client = match client(TIMEOUT) {
        Ok(c) => c,
        Err(e) => return Fetched::Offline(e),
    };
    let get = |u: String, limit: usize| {
        let client = client.clone();
        async move {
            let r = client.get(&u).send().await.map_err(|e| e.to_string())?;
            let status = r.status();
            if status == reqwest::StatusCode::NOT_FOUND {
                return Ok(None);
            }
            if !status.is_success() {
                return Err(format!("HTTP {status}"));
            }
            read_capped(r, limit).await.map(Some)
        }
    };
    let (body, sig) = tokio::join!(get(url.to_owned(), MAX_FEED), get(format!("{url}.sig"), MAX_SIG));
    match (body, sig) {
        (Ok(Some(body)), Ok(Some(sig))) => Fetched::Pair(body, String::from_utf8_lossy(&sig).into_owned()),
        // A feed with no signature is as good as a bad one; no feed is no feed.
        (Ok(None), _) => Fetched::Missing,
        (Ok(Some(_)), Ok(None)) => Fetched::Pair(Vec::new(), String::new()),
        // The host answered, with more than a feed or a signature can be: refused, as a bad
        // signature is (the cache goes and the read is tried once more), not "offline".
        (Err(e), _) | (_, Err(e)) if e == TOO_LARGE => Fetched::Pair(Vec::new(), String::new()),
        (Err(e), _) | (_, Err(e)) => Fetched::Offline(e),
    }
}

/// Read the feed from the host, verify it, keep it, and answer with what is
/// for this player. Only ever called while "News and invitations" is on.
pub async fn fetch_now(version: String) -> Result<Announcements, String> {
    let url = feed_url();
    let seq = STARTED.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let fetched = fetch(&url).await;
    crate::net_runtime::spawn_blocking(move || {
        let Some(dir) = state_dir() else {
            return Announcements::default();
        };
        let Some(mut held) = disk(&dir) else {
            return Announcements::default();
        };
        let mut state = load_state(&dir);
        if !matches!(fetched, Fetched::Offline(_)) {
            if seq < *held.newest {
                say("a newer read answered first; this one changes nothing");
                return from_cache(&dir, &mut state, &url, &version);
            }
            *held.newest = seq;
        }
        match fetched {
            Fetched::Offline(e) => {
                say(&format!("not reached ({e}); using what was verified before"));
                from_cache(&dir, &mut state, &url, &version)
            }
            Fetched::Missing => {
                say("no feed published");
                drop_cache(&dir, &mut state);
                Announcements::default()
            }
            Fetched::Pair(body, sig) => match judge(&body, &sig, &trusted_keys(), state.serials.get(&url).copied()) {
                Verdict::Accept { serial, feed } => {
                    // The floor first, and on disk before anything is drawn from this feed.
                    state.serials.insert(url.clone(), serial);
                    state.cached_from = None;
                    if !save_state(&dir, &state) {
                        say(&format!("serial {serial} could not be kept; nothing is drawn"));
                        return Announcements::default();
                    }
                    let written = std::fs::write(dir.join("feed.json"), &body).is_ok()
                        && std::fs::write(dir.join("feed.json.sig"), sig.trim()).is_ok();
                    state.cached_from = written.then(|| url.clone());
                    let _ = save_state(&dir, &state);
                    let d = draw(&dir, &mut state);
                    answer(&feed, serial, &url, d, &version)
                }
                Verdict::Rollback { serial, highest } => {
                    say(&format!("refused serial {serial}: {highest} was verified before"));
                    from_cache(&dir, &mut state, &url, &version)
                }
                Verdict::Refuse(why) => {
                    say(&format!("refused ({why}); nothing is drawn"));
                    drop_cache(&dir, &mut state);
                    Announcements { refused: true, ..Default::default() }
                }
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// An image, a poster or a subtitle file named by a verified entry, fetched by
/// the host so the page needs no network of its own. Only from the allowed
/// hosts, only an address and digest that a media block of the verified cached feed names, and the
/// bytes must match the digest. Answered as base64, because
/// the module's `done` event is JSON; the page makes a blob URL of it.
pub async fn media(url: String, sha256: String) -> Result<String, String> {
    let dev = dev_origin(&feed_url());
    if !media_allowed(&url, dev.as_deref()) {
        return Err("host not allowed".into());
    }
    // Only what the feed this build verified names, with the digest it names it with: the cache is
    // judged as a launch judges it (this build's keys, the address it reads, the serial floor), so
    // the bridge fetches the feed's pictures, not any path on an allowed host.
    let (u, s) = (url.clone(), sha256.clone());
    let named = crate::net_runtime::spawn_blocking(move || {
        let Some(dir) = state_dir() else { return false };
        let Some(_held) = disk(&dir) else { return false };
        let feed_at = feed_url();
        let state = load_state(&dir);
        if state.cached_from.as_deref() != Some(feed_at.as_str()) {
            return false;
        }
        let (Ok(body), Ok(sig)) = (std::fs::read(dir.join("feed.json")), std::fs::read_to_string(dir.join("feed.json.sig"))) else {
            return false;
        };
        match judge(&body, &sig, &trusted_keys(), state.serials.get(&feed_at).copied()) {
            Verdict::Accept { feed, .. } => names_media(&feed, &feed_at, &u, &s),
            _ => false,
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    if !named {
        return Err("not in the verified feed".into());
    }
    let r = client(Duration::from_secs(30))?.get(&url).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status()));
    }
    let bytes = read_capped(r, MAX_MEDIA).await?;
    if !checksum_matches(&bytes, &sha256) {
        return Err("checksum".into());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

/// Whether a media block of the feed names this address with this digest: an image's `src` and
/// `sha256`, a video's `poster` and `posterSha256`, a relative address resolved against the feed's
/// as the page resolves it.
fn names_media(v: &Value, feed_at: &str, url: &str, sha256: &str) -> bool {
    let Ok(base) = reqwest::Url::parse(feed_at) else { return false };
    let want = reqwest::Url::parse(url).ok();
    let field = |m: &serde_json::Map<String, Value>, k: &str| m.get(k).and_then(Value::as_str).map(str::to_owned);
    fn walk(v: &Value, f: &mut dyn FnMut(&serde_json::Map<String, Value>) -> bool) -> bool {
        match v {
            Value::Object(m) => f(m) || m.values().any(|x| walk(x, f)),
            Value::Array(a) => a.iter().any(|x| walk(x, f)),
            _ => false,
        }
    }
    walk(v, &mut |m| {
        let (src, sum) = match m.get("type").and_then(Value::as_str) {
            Some("image") => (field(m, "src"), field(m, "sha256")),
            Some("video") => (field(m, "poster"), field(m, "posterSha256")),
            _ => return false,
        };
        let (Some(src), Some(sum)) = (src, sum) else { return false };
        sum == sha256 && want.is_some() && base.join(&src).ok() == want
    })
}

fn checksum_matches(bytes: &[u8], want: &str) -> bool {
    let got: String = ring::digest::digest(&ring::digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    got.eq_ignore_ascii_case(want.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    const VECTORS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../shared/announce/vectors");

    fn vector(name: &str) -> (Vec<u8>, String) {
        let body = std::fs::read(format!("{VECTORS}/{name}.json")).unwrap();
        let sig = std::fs::read_to_string(format!("{VECTORS}/{name}.json.sig")).unwrap();
        (body, sig)
    }

    #[test]
    fn media_is_fetched_only_as_the_feed_names_it() {
        let feed = serde_json::json!({ "entries": [{ "post": { "blocks": [
            { "type": "image", "src": "https://updates.frameplayer.app/a.webp", "sha256": "aa" },
            { "type": "video", "poster": "https://updates.frameplayer.app/p.webp", "posterSha256": "bb" },
        ] } }] });
        let at = "https://updates.frameplayer.app/announce/feed.json";
        assert!(names_media(&feed, at, "https://updates.frameplayer.app/a.webp", "aa"));
        assert!(names_media(&feed, at, "https://updates.frameplayer.app/p.webp", "bb"));
        assert!(!names_media(&feed, at, "https://updates.frameplayer.app/a.webp", "bb"), "digest of another block");
        assert!(!names_media(&feed, at, "https://updates.frameplayer.app/other.webp", "aa"));
        let relative = serde_json::json!({ "blocks": [{ "type": "image", "src": "media/r.webp", "sha256": "cc" }] });
        assert!(names_media(&relative, at, "https://updates.frameplayer.app/announce/media/r.webp", "cc"));
        let untyped = serde_json::json!({ "x": { "a": "https://updates.frameplayer.app/a.webp", "b": "aa" } });
        assert!(!names_media(&untyped, at, "https://updates.frameplayer.app/a.webp", "aa"), "not a media block");
    }

    fn expect() -> Value {
        serde_json::from_slice(&std::fs::read(format!("{VECTORS}/expect.json")).unwrap()).unwrap()
    }

    fn test_key() -> Vec<[u8; 32]> {
        let file: KeyFile = serde_json::from_str(KEYS_JSON).unwrap();
        vec![decode_key(&file.test).unwrap()]
    }

    fn target() -> Target {
        let e = expect();
        let t = &e["target"];
        Target {
            player: "v1",
            platform: if t["platform"] == "windows" { "windows" } else { "macos" },
            version: t["version"].as_str().unwrap().to_owned(),
            now: parse_time(t["now"].as_str().unwrap()).unwrap(),
            draw: t["draw"].as_f64().unwrap(),
            v2_installed: false,
        }
    }

    #[test]
    fn valid_feed_verifies_and_selects() {
        let (body, sig) = vector("valid");
        let e = expect();
        let Verdict::Accept { serial, feed } = judge(&body, &sig, &test_key(), None) else {
            panic!("valid feed refused");
        };
        assert_eq!(serial, e["valid"]["serial"].as_u64().unwrap());
        let ids: Vec<String> = select(&feed, &target())
            .iter()
            .map(|x| x["id"].as_str().unwrap().to_owned())
            .collect();
        let want: Vec<String> = serde_json::from_value(e["valid"]["selected"].clone()).unwrap();
        assert_eq!(ids, want);
    }

    #[test]
    fn version_2_selects_its_own() {
        // The same signed vector, read as this player: the entries that name v2,
        // and never the invitation to install it (`notIfInstalled`).
        let (body, sig) = vector("valid");
        let Verdict::Accept { feed, .. } = judge(&body, &sig, &test_key(), None) else { panic!() };
        let t = Target { player: "v2", version: "2.0.0-beta.92".into(), v2_installed: true, ..target() };
        let ids: Vec<String> = select(&feed, &t).iter().map(|x| x["id"].as_str().unwrap().to_owned()).collect();
        assert_eq!(ids, ["whats-next", "v2-only"]);
    }

    /// One raw HTTP answer on loopback, then the connection closed: no `Content-Length`.
    async fn serve_once(answer: Vec<u8>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = sock.read(&mut buf).await;
            let _ = sock.write_all(&answer).await;
            let _ = sock.shutdown().await;
        });
        format!("http://{addr}/feed.json")
    }

    #[tokio::test]
    async fn a_body_without_length_stops_at_the_limit() {
        let mut answer = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        answer.extend(std::iter::repeat_n(b'x', 64 * 1024));
        let url = serve_once(answer).await;
        let r = client(TIMEOUT).unwrap().get(&url).send().await.unwrap();
        assert_eq!(read_capped(r, 1024).await, Err("too large".to_owned()));
    }

    #[tokio::test]
    async fn a_redirect_is_not_followed() {
        let url = serve_once(b"HTTP/1.1 302 Found\r\nLocation: http://192.0.2.1/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()).await;
        let r = client(TIMEOUT).unwrap().get(&url).send().await.unwrap();
        assert_eq!(r.status(), reqwest::StatusCode::FOUND);
    }

    #[test]
    fn checksums() {
        let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        assert!(checksum_matches(b"", empty));
        assert!(checksum_matches(b"", &empty.to_uppercase()));
        assert!(!checksum_matches(b"x", empty));
    }

    #[test]
    fn tampered_feed_is_refused() {
        let (body, sig) = vector("tampered");
        assert_eq!(judge(&body, &sig, &test_key(), None), Verdict::Refuse("signature"));
    }

    #[test]
    fn no_key_no_feed() {
        let (body, sig) = vector("valid");
        assert_eq!(judge(&body, &sig, &[], None), Verdict::Refuse("signature"));
        assert_eq!(judge(&body, "not base64!", &test_key(), None), Verdict::Refuse("signature"));
    }

    #[test]
    fn lower_serial_is_refused_after_a_higher_one() {
        let (body, sig) = vector("valid");
        let Verdict::Accept { serial: high, .. } = judge(&body, &sig, &test_key(), None) else { panic!() };
        let (body, sig) = vector("lower-serial");
        assert!(matches!(judge(&body, &sig, &test_key(), None), Verdict::Accept { .. }));
        assert_eq!(
            judge(&body, &sig, &test_key(), Some(high)),
            Verdict::Rollback { serial: high - 1, highest: high }
        );
        // The same serial again is the same feed read twice, not a rollback.
        let (body, sig) = vector("valid");
        assert!(matches!(judge(&body, &sig, &test_key(), Some(high)), Verdict::Accept { .. }));
    }

    #[test]
    fn unknown_format_draws_nothing() {
        let (body, sig) = vector("unknown-format");
        assert_eq!(judge(&body, &sig, &test_key(), None), Verdict::Refuse("format"));
    }

    #[test]
    fn unknown_block_passes_verification() {
        // Skipping the block is the frontend's (feed.test.ts); here the entry
        // must survive intact.
        let (body, sig) = vector("unknown-block");
        let Verdict::Accept { feed, .. } = judge(&body, &sig, &test_key(), None) else { panic!() };
        assert_eq!(select(&feed, &target()).len(), 1);
    }

    #[test]
    fn release_keys_never_include_the_test_key() {
        let file: KeyFile = serde_json::from_str(KEYS_JSON).unwrap();
        assert!(file.live.len() <= 2, "at most two live keys");
        assert!(!file.live.contains(&file.test), "the test key is never a live key");
    }

    fn entry(f: Value) -> Value {
        serde_json::json!({ "id": "x", "for": f })
    }

    #[test]
    fn targeting() {
        let t = target();
        assert!(applies(&entry(serde_json::json!({ "player": ["v1"] })), &t));
        assert!(!applies(&entry(serde_json::json!({ "player": ["v2"] })), &t));
        assert!(!applies(&entry(serde_json::json!({})), &t), "the player is required");
        assert!(!applies(&entry(serde_json::json!({ "player": ["v1"], "platform": ["linux"] })), &t));
        let v = |min: &str| entry(serde_json::json!({ "player": ["v1"], "minVersion": min }));
        assert!(applies(&v(&t.version), &t));
        assert!(!applies(&v("99.0.0"), &t));
        assert!(!applies(&v("not a version"), &t));
        let max = entry(serde_json::json!({ "player": ["v1"], "maxVersion": "1.0.0" }));
        assert!(!applies(&max, &t));
        let dated = |from: &str, until: &str| entry(serde_json::json!({ "player": ["v1"], "from": from, "until": until }));
        assert!(applies(&dated("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z"), &t));
        assert!(!applies(&dated("2100-01-01T00:00:00Z", "2101-01-01T00:00:00Z"), &t));
        assert!(!applies(&dated("2000-01-01T00:00:00Z", "2001-01-01T00:00:00Z"), &t));
        assert!(!applies(&dated("2000-01-01", "2100-01-01T00:00:00Z"), &t), "a date with no time and zone");
        let share = |r: f64| entry(serde_json::json!({ "player": ["v1"], "rollout": r }));
        assert!(applies(&share(t.draw + 0.1), &t));
        assert!(!applies(&share(t.draw), &t));
        assert!(!applies(&share(0.0), &t));
        assert!(applies(&share(100.0), &t));
        let v2 = entry(serde_json::json!({ "player": ["v1"], "notIfInstalled": "frameplayer2" }));
        assert!(applies(&v2, &t));
        assert!(!applies(&v2, &Target { v2_installed: true, ..t.clone() }));
        let other = entry(serde_json::json!({ "player": ["v1"], "notIfInstalled": "something-else" }));
        assert!(!applies(&other, &t));
        let bad_id = serde_json::json!({ "id": "Bad Id", "for": { "player": ["v1"] } });
        assert!(!applies(&bad_id, &t));
    }

    #[test]
    fn versions() {
        let p = |s| parse_version(s).unwrap();
        assert!(cmp_version(&p("1.51.0"), &p("1.52.0")).is_lt());
        assert!(cmp_version(&p("2.0.0-beta.2"), &p("2.0.0-beta.10")).is_lt());
        assert!(cmp_version(&p("2.0.0-beta.13"), &p("2.0.0")).is_lt());
        assert!(cmp_version(&p("2.0.0-alpha"), &p("2.0.0-alpha.1")).is_lt());
        assert!(cmp_version(&p("1.0.0+build"), &p("1.0.0")).is_eq());
        assert!(parse_version("1.2").is_none());
        assert!(parse_version("1.2.3.4").is_none());
    }

    #[test]
    fn times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-12-10T09:00:00Z"), Some(1_796_893_200));
        assert_eq!(parse_time("2026-12-10T12:00:00+03:00"), Some(1_796_893_200));
        assert_eq!(parse_time("2026-12-10T09:00:00.250Z"), Some(1_796_893_200));
        assert_eq!(parse_time("2026-12-10T09:00:00"), None);
        assert_eq!(parse_time("2026-13-10T09:00:00Z"), None);
        assert_eq!(parse_time("2026-02-31T00:00:00Z"), None, "not March 3rd");
        assert_eq!(parse_time("2026-04-31T00:00:00Z"), None);
        assert_eq!(parse_time("2026-02-29T00:00:00Z"), None, "2026 is not a leap year");
        assert!(parse_time("2028-02-29T00:00:00Z").is_some());
        assert!(parse_time("2000-02-29T00:00:00Z").is_some());
        assert_eq!(parse_time("2100-02-29T00:00:00Z"), None);
    }

    #[test]
    fn hosts() {
        assert!(media_allowed("https://updates.frameplayer.app/announce/media/a.webp", None));
        assert!(media_allowed("https://frameplayer.app/x", None));
        assert!(!media_allowed("http://updates.frameplayer.app/x", None));
        assert!(!media_allowed("https://frameplayer.app.evil.example/x", None));
        assert!(!media_allowed("https://evilframeplayer.app/x", None));
        assert!(!media_allowed("https://user@frameplayer.app/x", None));
        assert!(!media_allowed("https://frameplayer.app:8443/x", None));
        assert!(media_allowed("http://127.0.0.1:8787/media/a.webp", Some("http://127.0.0.1:8787")));
        assert!(!media_allowed("http://127.0.0.1:9999/a", Some("http://127.0.0.1:8787")));
        // What is checked is what the client requests, not the text.
        assert!(!media_allowed("https://evil.example\\@frameplayer.app/x", None));
        assert!(!media_allowed("https://evil.example\\.frameplayer.app/x", None));
        assert!(!media_allowed("https://evil.example%2f.frameplayer.app/x", None));
        assert!(media_allowed("https://UPDATES.FramePlayer.app/announce/a.webp", None));
        assert!(!media_allowed("https://frameplayer.app:443@evil.example/x", None));
    }
}
