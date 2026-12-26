//! The update: the check → download → restart the page drives (`update*` of `native:mpv`,
//! `app/src/host/updater.ts`). The platform halves are `{macos,windows}/velo.rs`; the rules:
//! docs/v2-beta-release.md.
//!
//! The feed is Velopack's `releases.<channel>.json` under [`FEED_BASE`], signed (ed25519 over
//! [`signed_message`]; keys in `../update-keys.txt`, signed by `scripts/feed-sign.mjs`), since
//! whoever writes it can ship code. A package comes from its GitHub release or the bucket, held to
//! the feed's size and SHA-256 either way.
//!
//! For tests: `FPUI_UPDATE_FEED` (an http(s) URL, or a local folder, which is not verified) and
//! `FPUI_UPDATE_KEY` (a public key, hex).

use std::path::Path;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use velopack::bundle::Manifest;
use velopack::sources::{FileSource, UpdateSource};
use velopack::{Error, UpdateCheck, UpdateInfo, UpdateManager, VelopackAsset, VelopackAssetFeed};

/// Where installed copies look, without the platform's folder. The bucket's public address
/// (docs/v2-beta-release.md, "Hosting").
pub const FEED_BASE: &str = "https://updates-v2.frameplayer.app";

/// Where each version's packages are attached as release assets, by tag (`v<version>`).
pub const RELEASES_BASE: &str = "https://github.com/frameplayer/frame-player/releases/download";

/// `{"first":"github"}` or `{"first":"bucket"}`, by the request's country.
pub const HINT_URL: &str = "https://frameplayer.app/api/update-source";

/// What the hint may take, connection included: the check waits for it. Never asked by the site's
/// mirror, which would answer by the mirror's country.
const HINT_TIMEOUT: Duration = Duration::from_millis(2500);

/// An answer larger than this is not the hint.
const HINT_LIMIT: u64 = 1024;

/// The platform's folder in the bucket, and the first half of its channel name.
pub const PLATFORM: &str = if cfg!(target_os = "macos") { "osx-arm64" } else { "win-x64" };

/// The public keys a feed may be signed with: `../update-keys.txt`, one 32-byte key in hex per line.
const KEYS: &str = include_str!("../update-keys.txt");

/// What the signature covers before the feed's own bytes.
const DOMAIN: &[u8] = b"FramePlayer2 feed v1\n";

/// A feed is small (a few hundred bytes per release); anything larger is not ours.
const FEED_LIMIT: u64 = 1 << 20;

/// The variable's feed when set, else the built-in one for an installed copy, else none.
pub fn feed_url(env: Option<&str>, installed: bool) -> Option<String> {
    match env.map(str::trim) {
        Some(v) if !v.is_empty() => Some(v.to_string()),
        _ if installed => Some(format!("{FEED_BASE}/{PLATFORM}")),
        _ => None,
    }
}

/// The keys of `text` (`update-keys.txt`'s format): blank lines and `#` comments skipped, anything
/// else must be 64 hex digits.
pub fn parse_keys(text: &str) -> Result<Vec<[u8; 32]>, String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| {
            let bytes = hex(l).ok_or_else(|| format!("not a key: {l:?}"))?;
            <[u8; 32]>::try_from(bytes.as_slice()).map_err(|_| format!("a key is 32 bytes, not {}: {l:?}", bytes.len()))
        })
        .collect()
}

fn hex(s: &str) -> Option<Vec<u8>> {
    let s = s.trim();
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

/// The keys this copy trusts: `FPUI_UPDATE_KEY` alone when it is set, else the compiled-in ones.
fn trusted_keys() -> Result<Vec<[u8; 32]>, String> {
    match std::env::var("FPUI_UPDATE_KEY") {
        Ok(k) if !k.trim().is_empty() => parse_keys(&k),
        _ => parse_keys(KEYS),
    }
}

/// What is signed: the domain, the channel and a newline, then the feed exactly as served.
pub fn signed_message(channel: &str, feed: &[u8]) -> Vec<u8> {
    let mut m = Vec::with_capacity(DOMAIN.len() + channel.len() + 1 + feed.len());
    m.extend_from_slice(DOMAIN);
    m.extend_from_slice(channel.as_bytes());
    m.push(b'\n');
    m.extend_from_slice(feed);
    m
}

/// The feed's bytes are the ones one of `keys` signed for `channel`. `sig` is the `.sig` file: 128
/// hex digits, surrounding whitespace allowed.
pub fn verify_feed(channel: &str, feed: &[u8], sig: &str, keys: &[[u8; 32]]) -> Result<(), String> {
    let sig = hex(sig).filter(|s| s.len() == 64).ok_or("the signature is not 64 bytes of hex")?;
    if keys.is_empty() {
        return Err("no key to check the signature with".into());
    }
    let message = signed_message(channel, feed);
    let ok = keys.iter().any(|k| {
        ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, k).verify(&message, &sig).is_ok()
    });
    if ok {
        Ok(())
    } else {
        Err(format!("the feed of {channel} is not signed by a key this copy trusts"))
    }
}

/// A file name a feed may name: one plain name in the feed's folder.
pub fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':', '?', '#', '%'])
        && !name.chars().any(|c| c.is_control())
}

/// The feed parsed, once its signature held: every asset's file a plain name, every asset this
/// package's.
pub fn parse_feed(feed: &[u8], package: &str) -> Result<VelopackAssetFeed, String> {
    let parsed: VelopackAssetFeed = serde_json::from_slice(feed).map_err(|e| format!("the feed is not JSON: {e}"))?;
    for a in &parsed.Assets {
        if !safe_file_name(&a.FileName) {
            return Err(format!("the feed names a file outside its folder: {:?}", a.FileName));
        }
        if !package.is_empty() && !a.PackageId.eq_ignore_ascii_case(package) {
            return Err(format!("the feed lists another package: {:?}", a.PackageId));
        }
    }
    Ok(parsed)
}

/// Where a package of `version` named `file` sits on its GitHub release, or none when the version
/// could not be a tag (it comes from the signed feed, but it becomes part of a URL).
pub fn release_url(version: &str, file: &str) -> Option<String> {
    let tag_safe = !version.is_empty()
        && version.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_'));
    (tag_safe && safe_file_name(file)).then(|| format!("{RELEASES_BASE}/v{version}/{file}"))
}

/// How long the first host may take for `size` bytes: a minute to start, plus 128 KiB/s. One that
/// crawls gives way to the other, which resumes.
pub fn release_budget_ms(size: u64) -> u64 {
    const START_MS: u64 = 60_000;
    const BYTES_PER_SECOND: u64 = 128 * 1024;
    START_MS.saturating_add(size.saturating_mul(1000) / BYTES_PER_SECOND)
}

/// Exactly the built-in feed: the only one whose packages are also on a GitHub release, and the
/// only one a hint is asked for.
pub fn is_built_in(feed: &str) -> bool {
    feed.trim_end_matches('/') == format!("{FEED_BASE}/{PLATFORM}")
}

/// Where a package is downloaded from first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    GitHub,
    Bucket,
}

/// `Some` only for a `first` of exactly `"github"` or `"bucket"`.
pub fn parse_hint(body: &[u8]) -> Option<Source> {
    let v: Value = serde_json::from_slice(body).ok()?;
    match v.get("first")?.as_str()? {
        "github" => Some(Source::GitHub),
        "bucket" => Some(Source::Bucket),
        _ => None,
    }
}

/// The hosts in order: the GitHub release first, unless the hint is exactly the bucket. The hint is
/// unsigned on purpose: a wrong one can only cost speed.
pub fn download_order(release: Option<String>, bucket: String, hint: Option<Source>) -> Vec<String> {
    match (release, hint) {
        (Some(r), Some(Source::Bucket)) => vec![bucket, r],
        (Some(r), _) => vec![r, bucket],
        (None, _) => vec![bucket],
    }
}

/// The limits of the first of two hosts: `total` for one that keeps ending transfers after a little
/// progress (the attempt count starts over whenever bytes came), `deadline` for one that keeps
/// sending slowly. The other host resumes the `.partial`.
pub fn first_limits(size: u64) -> crate::update_fetch::Limits {
    crate::update_fetch::Limits {
        attempts: 2,
        total: 6,
        deadline: Some(Duration::from_millis(release_budget_ms(size))),
        ..Default::default()
    }
}

/// The last host's, and the first one's again when it only ran out of its share. Still a bound: a
/// host that trickles would hold the only download claim.
pub fn last_limits() -> crate::update_fetch::Limits {
    crate::update_fetch::Limits { total: 20, ..Default::default() }
}

/// The hint as this check found it (none until a check of the built-in feed asked).
fn hint() -> &'static Mutex<Option<Source>> {
    static H: OnceLock<Mutex<Option<Source>>> = OnceLock::new();
    H.get_or_init(Default::default)
}

/// Asks the site which host goes first, at [`HINT_URL`] only. None on anything but a hint.
fn ask_hint(log: &dyn Fn(&str)) -> Option<Source> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(HINT_TIMEOUT))
        .user_agent(concat!("FramePlayer2/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let body = agent.get(HINT_URL).call().and_then(|mut r| r.body_mut().with_config().limit(HINT_LIMIT).read_to_vec());
    match body {
        Ok(b) => {
            let h = parse_hint(&b);
            log(&format!("hint {HINT_URL}: {h:?}"));
            h
        }
        Err(e) => {
            log(&format!("hint {HINT_URL}: {e}"));
            None
        }
    }
}

/// An http(s) feed, verified before Velopack sees it; packages go through [`crate::update_fetch`]
/// (timeouts, retries, resume), which Velopack's `HttpSource` lacks.
pub struct SignedHttpSource {
    base: String,
    keys: Vec<[u8; 32]>,
    /// Only for the built-in feed: a test feed's packages are on no release.
    with_releases: bool,
}

impl SignedHttpSource {
    pub fn new(base: &str, keys: Vec<[u8; 32]>) -> Self {
        let with_releases = is_built_in(base);
        Self { base: base.trim_end_matches('/').to_string(), keys, with_releases }
    }

    fn fetch(&self, name: &str) -> Result<Vec<u8>, Error> {
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(30))).build().into();
        let url = format!("{}/{name}", self.base);
        let mut response = agent.get(&url).call().map_err(|e| Error::Other(format!("{url}: {e}")))?;
        response
            .body_mut()
            .with_config()
            .limit(FEED_LIMIT)
            .read_to_vec()
            .map_err(|e| Error::Other(format!("{url}: {e}")))
    }
}

impl UpdateSource for SignedHttpSource {
    fn get_release_feed(&self, channel: &str, app: &Manifest, _staged_user_id: &str) -> Result<VelopackAssetFeed, Error> {
        let name = format!("releases.{channel}.json");
        let feed = self.fetch(&name)?;
        let sig = self.fetch(&format!("{name}.sig"))?;
        let sig = String::from_utf8(sig).map_err(|_| Error::Other("the signature is not text".into()))?;
        verify_feed(channel, &feed, &sig, &self.keys).map_err(Error::Other)?;
        let parsed = parse_feed(&feed, &app.id).map_err(Error::Other)?;
        *last_feed().lock().unwrap() = Some(parsed.Assets.clone());
        Ok(parsed)
    }

    /// Velopack's progress sender is not used: it reports nothing for deltas until 70 %, so the
    /// bytes go into the state directly.
    fn download_release_entry(&self, asset: &VelopackAsset, local_file: &Path, _progress: Option<Sender<i16>>) -> Result<(), Error> {
        if !safe_file_name(&asset.FileName) {
            return Err(Error::Other(format!("refused to download {:?}", asset.FileName)));
        }
        if asset.Type.eq_ignore_ascii_case("Delta") {
            // The patcher writes the full package into its `.partial`, which ends any resume.
            if let (Some(dir), Some(full)) = (local_file.parent(), planned_full()) {
                crate::update_fetch::discard(&dir.join(full).with_extension("partial"));
            }
        }
        file_started(asset);
        let expect = crate::update_fetch::Expect { size: asset.Size, sha256: asset.SHA256.clone() };
        let release = if self.with_releases { release_url(&asset.Version, &asset.FileName) } else { None };
        let hosts = download_order(release, format!("{}/{}", self.base, asset.FileName), *hint().lock().unwrap());
        let fetch = |url: &str, limits| crate::update_fetch::fetch_or_ran_out(url, local_file, &expect, &limits, &|n| file_bytes(n));
        let last = hosts.len() - 1;
        // It ran out of its share, rather than answering with something final (a refusal, a
        // mismatch).
        let mut first_was_moving = false;
        for (i, url) in hosts.iter().enumerate() {
            let limits = if i < last { first_limits(asset.Size) } else { last_limits() };
            match fetch(url, limits) {
                Ok(()) => break,
                Err((e, ran_out)) if i < last => {
                    first_was_moving = ran_out;
                    eprintln!("[update] {e}; trying {}", hosts[i + 1]);
                }
                // So the order can cost time, never an update the other order delivers.
                Err((e, _)) if first_was_moving => {
                    eprintln!("[update] {e}; resuming {}", hosts[0]);
                    fetch(&hosts[0], last_limits()).map_err(|(e, _)| Error::Other(e))?;
                }
                Err((e, _)) => return Err(Error::Other(e)),
            }
        }
        file_done(asset);
        Ok(())
    }
}

/// The assets of the last feed [`SignedHttpSource`] verified: what [`check`] judges a delta chain by.
fn last_feed() -> &'static Mutex<Option<Vec<VelopackAsset>>> {
    static F: OnceLock<Mutex<Option<Vec<VelopackAsset>>>> = OnceLock::new();
    F.get_or_init(Default::default)
}

/// Whether the deltas are, in order, every release of the feed after the installed version up to
/// the target, and the installed version is the base. Velopack checks none of this: it would
/// download deltas that cannot apply, then the full package anyway. A delta's base is the release
/// before it, not named in the feed.
pub fn delta_chain_ok(feed: &[VelopackAsset], installed: &str, info: &UpdateInfo) -> bool {
    let Some(base) = &info.BaseRelease else { return false };
    let (Ok(installed), Ok(base_v), Ok(target)) = (
        semver::Version::parse(installed),
        semver::Version::parse(&base.Version),
        semver::Version::parse(&info.TargetFullRelease.Version),
    ) else {
        return false;
    };
    if base_v != installed || info.DeltasToTarget.is_empty() {
        return false;
    }
    let mut releases: Vec<semver::Version> = feed
        .iter()
        .filter(|a| a.Type.eq_ignore_ascii_case("Full"))
        .filter_map(|a| semver::Version::parse(&a.Version).ok())
        .collect();
    releases.sort();
    releases.dedup();
    if !releases.contains(&installed) {
        return false;
    }
    let wanted: Vec<&semver::Version> = releases.iter().filter(|v| **v > installed && **v <= target).collect();
    let deltas: Vec<semver::Version> = info.DeltasToTarget.iter().filter_map(|d| semver::Version::parse(&d.Version).ok()).collect();
    deltas.len() == info.DeltasToTarget.len() && deltas.iter().eq(wanted)
}

/// `info` with its deltas when [`delta_chain_ok`], else the full package alone.
pub fn usable_plan(info: UpdateInfo, feed: &[VelopackAsset], installed: &str) -> UpdateInfo {
    if info.DeltasToTarget.is_empty() || delta_chain_ok(feed, installed, &info) {
        info
    } else {
        UpdateInfo { BaseRelease: None, DeltasToTarget: Vec::new(), ..info }
    }
}

/// An update manager for `feed`: verified over http(s), as it is from a local folder.
pub fn manager(feed: &str) -> Result<UpdateManager, String> {
    UpdateManager::new_boxed(source(feed)?, None, None).map_err(|e| e.to_string())
}

fn source(feed: &str) -> Result<Box<dyn UpdateSource>, String> {
    Ok(if feed.contains("://") { Box::new(SignedHttpSource::new(feed, trusted_keys()?)) } else { Box::new(FileSource::new(feed)) })
}

/// Its deltas, or the full package when there are none or they fail.
fn fetch_release(log: &dyn Fn(&str), feed: &str, info: &UpdateInfo, progress: Option<Sender<i16>>) -> Result<(), String> {
    let um = manager(feed)?;
    // Velopack starts its patcher in a way that turns the viewer's cursor busy (windows/delta.rs).
    #[cfg(windows)]
    if info.BaseRelease.is_some() && !info.DeltasToTarget.is_empty() {
        let Err(e) = crate::delta::download(log, &*source(feed)?, info, progress.as_ref()) else { return Ok(()) };
        log(&format!("the deltas failed: {e}; the full package instead"));
        let full = UpdateInfo { BaseRelease: None, DeltasToTarget: Vec::new(), ..info.clone() };
        return um.download_updates(&full, progress).map_err(|e| e.to_string());
    }
    #[cfg(not(windows))]
    let _ = log;
    um.download_updates(info, progress).map_err(|e| e.to_string())
}

/// This copy's feed (`FPUI_UPDATE_FEED`, else the built-in one when installed).
pub fn this_feed() -> Option<String> {
    feed_url(std::env::var("FPUI_UPDATE_FEED").ok().as_deref(), crate::commands::installed())
}

// ---- The state the page reads (`updateState`) ----

/// Where the update stands. The page polls it while a download runs.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Phase {
    /// Nothing found yet, or nothing newer.
    #[default]
    Idle,
    Checking,
    /// A newer release is in the feed.
    Available,
    /// Being downloaded; whole percent, never less than it was in this download.
    Downloading(u8),
    /// Every byte is here; Velopack is patching or checking, and reports no percent.
    Preparing,
    /// Downloaded and verified; applied when the player restarts for it.
    Ready,
    /// The last step failed; the text is for the console.
    Failed(String),
}

#[derive(Default)]
struct State {
    phase: Phase,
    info: Option<UpdateInfo>,
    plan: Plan,
    /// Velopack's updater has been started for the download (the restart, or the quit).
    applied: bool,
    /// Windows: a portable copy (Velopack's `Portable.zip`), which the page does not update in the
    /// background. Velopack calls every macOS copy portable, so there it is always false.
    portable: bool,
    /// The version whose deltas failed in this run of the player: its downloads take the full package.
    full_only: Option<String>,
}

/// Bytes of the download under way, across its files.
#[derive(Default)]
struct Plan {
    /// By name, with sizes; the full package joins when a patch fails.
    files: Vec<(String, u64)>,
    /// Bytes of the files finished.
    finished: u64,
    /// The files finished, by name.
    done: Vec<String>,
    /// The full package's name, whose `.partial` the patcher writes.
    full: Option<String>,
    /// The highest percent shown: the percent never goes back, not even when a fallback adds a file.
    shown: u8,
}

impl Plan {
    fn new(info: &UpdateInfo) -> Self {
        let files = if info.DeltasToTarget.is_empty() {
            vec![(info.TargetFullRelease.FileName.clone(), info.TargetFullRelease.Size)]
        } else {
            info.DeltasToTarget.iter().map(|d| (d.FileName.clone(), d.Size)).collect()
        };
        Self { files, finished: 0, done: Vec::new(), full: Some(info.TargetFullRelease.FileName.clone()), shown: 0 }
    }

    fn total(&self) -> u64 {
        self.files.iter().map(|f| f.1).sum()
    }

    /// A file starts. One outside the plan is the full package after a delta failed: the deltas not
    /// finished leave the plan.
    fn start(&mut self, name: &str, size: u64) {
        if self.files.iter().any(|f| f.0 == name) {
            return;
        }
        let done = &self.done;
        self.files.retain(|f| done.contains(&f.0));
        self.files.push((name.to_string(), size));
    }

    fn finish(&mut self, name: &str, size: u64) {
        if !self.done.iter().any(|d| d == name) {
            self.done.push(name.to_string());
            self.finished += size;
        }
    }

    /// The percent for `current` bytes of the file under way: at most 99, never below the last.
    fn percent(&mut self, current: u64) -> u8 {
        let total = self.total();
        let p = ((self.finished + current) * 100).checked_div(total).unwrap_or(0).min(99) as u8;
        self.shown = self.shown.max(p);
        self.shown
    }
}

fn planned_full() -> Option<String> {
    state().lock().unwrap().plan.full.clone()
}

/// A file starts, and the phase is downloading again.
fn file_started(asset: &VelopackAsset) {
    let mut s = state().lock().unwrap();
    if asset.Type.eq_ignore_ascii_case("Full") && !s.plan.files.iter().any(|f| f.0 == asset.FileName) {
        // The deltas failed: a retry goes to the full package directly and resumes its `.partial`.
        // For this run only; after a restart the deltas are tried again.
        s.full_only = Some(asset.Version.clone());
    }
    s.plan.start(&asset.FileName, asset.Size);
    let p = s.plan.percent(0);
    s.phase = Phase::Downloading(p);
}

/// Once the plan's last byte is in, the phase is preparing (the SHA-256, then the patch). A check
/// that fails starts the file over at the percent it had.
fn file_bytes(n: u64) {
    let mut s = state().lock().unwrap();
    if matches!(s.phase, Phase::Downloading(_) | Phase::Preparing) {
        let total = s.plan.total();
        s.phase = if total > 0 && s.plan.finished + n >= total {
            Phase::Preparing
        } else {
            Phase::Downloading(s.plan.percent(n))
        };
    }
}

/// A file is whole. After the last one Velopack patches and checks: [`Phase::Preparing`].
fn file_done(asset: &VelopackAsset) {
    let mut s = state().lock().unwrap();
    s.plan.finish(&asset.FileName, asset.Size);
    if s.plan.finished >= s.plan.total() {
        s.phase = Phase::Preparing;
    }
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn set_phase(phase: Phase) {
    state().lock().unwrap().phase = phase;
}

/// The state as the page reads it: `{ phase, version, notes, percent, error, portable }`.
pub fn snapshot() -> Value {
    let s = state().lock().unwrap();
    let (version, notes) = match &s.info {
        Some(i) => (Some(i.TargetFullRelease.Version.clone()), Some(i.TargetFullRelease.NotesMarkdown.clone()).filter(|n| !n.is_empty())),
        None => (None, None),
    };
    let (phase, percent, error) = match &s.phase {
        Phase::Idle => ("idle", None, None),
        Phase::Checking => ("checking", None, None),
        Phase::Available => ("available", None, None),
        Phase::Downloading(p) => ("downloading", Some(*p), None),
        Phase::Preparing => ("preparing", None, None),
        Phase::Ready => ("ready", Some(100), None),
        Phase::Failed(e) => ("failed", None, Some(e.clone())),
    };
    json!({ "phase": phase, "version": version, "notes": notes, "percent": percent, "error": error, "portable": s.portable })
}

/// A copy that has an update downloaded reports it ready rather than downloading it twice.
pub fn check(log: &dyn Fn(&str)) -> Value {
    let Some(feed) = this_feed() else {
        return snapshot();
    };
    {
        // The test and the claim in one lock: a download claimed between them would be overwritten.
        let mut s = state().lock().unwrap();
        if matches!(s.phase, Phase::Downloading(_) | Phase::Preparing | Phase::Ready | Phase::Checking) {
            return drop_then_snapshot(s);
        }
        s.phase = Phase::Checking;
    }
    // Once per check, for the downloads this check's answer leads to; never for another feed.
    let h = if is_built_in(&feed) { ask_hint(log) } else { None };
    *hint().lock().unwrap() = h;
    let result = (|| -> Result<Option<UpdateInfo>, String> {
        let um = manager(&feed)?;
        let current = um.get_current_version_as_string();
        log(&format!("check {feed}: current {current}"));
        state().lock().unwrap().portable = cfg!(windows) && um.get_is_portable();
        *last_feed().lock().unwrap() = None;
        match um.check_for_updates().map_err(|e| e.to_string())? {
            UpdateCheck::UpdateAvailable(info) => {
                // The feed the check just read (a local folder's is read again: it is a file).
                let assets = match last_feed().lock().unwrap().take() {
                    Some(a) => a,
                    None => um.get_release_feed().map(|f| f.Assets).unwrap_or_default(),
                };
                let deltas = info.DeltasToTarget.len();
                let plan = usable_plan(*info, &assets, &current);
                if deltas > 0 && plan.DeltasToTarget.is_empty() {
                    log(&format!("check: {deltas} deltas do not lead from {current}; the full package instead"));
                }
                Ok(Some(plan))
            }
            UpdateCheck::NoUpdateAvailable | UpdateCheck::RemoteIsEmpty => Ok(None),
        }
    })();
    let mut s = state().lock().unwrap();
    if s.phase != Phase::Checking {
        // Something else took the state meanwhile; this check's answer is not news to it.
        return drop_then_snapshot(s);
    }
    match result {
        Ok(Some(info)) => {
            log(&format!(
                "check: update {} ({} bytes), base {:?}, deltas {}",
                info.TargetFullRelease.Version,
                info.TargetFullRelease.Size,
                info.BaseRelease.as_ref().map(|b| b.Version.clone()),
                info.DeltasToTarget.len()
            ));
            s.info = Some(info);
            s.phase = Phase::Available;
        }
        Ok(None) => {
            log("check: nothing newer");
            s.info = None;
            s.phase = Phase::Idle;
        }
        Err(e) => {
            log(&format!("check failed: {e}"));
            s.phase = Phase::Failed(e);
        }
    }
    drop_then_snapshot(s)
}

fn drop_then_snapshot(s: std::sync::MutexGuard<'_, State>) -> Value {
    drop(s);
    snapshot()
}

/// On a thread of its own: a download takes minutes, and a Skathi worker held that long is one the
/// storyboard does not have. The page polls [`snapshot`].
pub fn start_download(log: Arc<dyn Fn(&str) + Send + Sync>) -> Value {
    let Some(info) = claim_download() else {
        return snapshot();
    };
    let spawned = std::thread::Builder::new().name("fp-update".into()).spawn(move || {
        // A panic must not leave the state downloading for good.
        let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_download(&*log, info)));
        if run.is_err() {
            log("download panicked");
            set_phase(Phase::Failed("the download stopped unexpectedly".into()));
        }
    });
    if let Err(e) = spawned {
        set_phase(Phase::Failed(format!("no thread for the download: {e}")));
    }
    snapshot()
}

/// Moves `available` (or failed) to `downloading` and hands over the release, which the download
/// keeps whatever a later check finds.
fn claim_download() -> Option<UpdateInfo> {
    let mut s = state().lock().unwrap();
    match (&s.phase, &s.info) {
        (Phase::Available | Phase::Failed(_), Some(info)) => {
            let mut info = info.clone();
            if s.full_only.as_deref() == Some(info.TargetFullRelease.Version.as_str()) {
                info = UpdateInfo { BaseRelease: None, DeltasToTarget: Vec::new(), ..info };
            }
            s.plan = Plan::new(&info);
            s.phase = Phase::Downloading(0);
            Some(info)
        }
        _ => None,
    }
}

/// Downloads the release [`check`] found; returns [`snapshot`] at the end.
pub fn download(log: &dyn Fn(&str)) -> Value {
    match claim_download() {
        Some(info) => run_download(log, info),
        None => snapshot(),
    }
}

fn run_download(log: &dyn Fn(&str), info: UpdateInfo) -> Value {
    let Some(feed) = this_feed() else {
        set_phase(Phase::Failed("no feed".into()));
        return snapshot();
    };
    let t = std::time::Instant::now();
    let result = (|| -> Result<(), String> {
        if feed.contains("://") {
            // Progress comes from the source itself (SignedHttpSource).
            return fetch_release(log, &feed, &info, None);
        }
        // A folder feed (tests) reports only through Velopack's sender, which is dropped when the
        // download returns, ending the thread.
        let (tx, rx) = std::sync::mpsc::channel::<i16>();
        let relay = std::thread::spawn(move || {
            for p in rx {
                let mut s = state().lock().unwrap();
                if let Phase::Downloading(shown) = s.phase {
                    let p = u8::try_from(p.clamp(0, 99)).unwrap_or(0);
                    s.phase = Phase::Downloading(shown.max(p));
                }
            }
        });
        let r = fetch_release(log, &feed, &info, Some(tx));
        let _ = relay.join();
        r
    })();
    match result {
        Ok(()) => {
            log(&format!("download of {} done in {} ms", info.TargetFullRelease.Version, t.elapsed().as_millis()));
            set_phase(Phase::Ready);
        }
        Err(e) => {
            log(&format!("download failed: {e}"));
            set_phase(Phase::Failed(e));
        }
    }
    snapshot()
}

/// Velopack's updater waits for this process to end, swaps the release in and starts it. The caller
/// closes the windows the ordinary way, so mpv shuts down before the files are replaced.
pub fn apply(log: &dyn Fn(&str)) -> Result<(), String> {
    let info = {
        let s = state().lock().unwrap();
        match (&s.phase, &s.info) {
            (Phase::Ready, Some(info)) => info.clone(),
            _ => return Err("nothing downloaded to apply".into()),
        }
    };
    let feed = this_feed().ok_or("no feed")?;
    let um = manager(&feed)?;
    um.wait_exit_then_apply_updates(&info.TargetFullRelease, true, true, Vec::<String>::new()).map_err(|e| e.to_string())?;
    state().lock().unwrap().applied = true;
    log(&format!("updater started for {} (silent, restart)", info.TargetFullRelease.Version));
    Ok(())
}

/// The quit with an update downloaded: swapped in without starting, or Velopack would do it at the
/// next start, a restart the viewer sees. Called after the windows are gone. `blocked`: why this
/// copy cannot replace itself (macOS: the disk image).
pub fn apply_on_quit(log: &dyn Fn(&str), blocked: Option<String>) {
    let info = {
        let s = state().lock().unwrap();
        match (&s.phase, &s.info, s.applied) {
            (Phase::Ready, Some(info), false) => info.clone(),
            _ => return,
        }
    };
    if let Some(why) = blocked {
        log(&format!("update {} not applied at quit: {why}", info.TargetFullRelease.Version));
        return;
    }
    // The test scripts' download-only run (`headless`): the package stays for them to look at.
    if std::env::var("FPUI_UPDATE_APPLY").is_ok_and(|v| v == "0") {
        log(&format!("update {} not applied at quit (FPUI_UPDATE_APPLY=0)", info.TargetFullRelease.Version));
        return;
    }
    let result = this_feed()
        .ok_or_else(|| "no feed".to_string())
        .and_then(|feed| manager(&feed))
        .and_then(|um| um.wait_exit_then_apply_updates(&info.TargetFullRelease, true, false, Vec::<String>::new()).map_err(|e| e.to_string()));
    match result {
        Ok(()) => {
            state().lock().unwrap().applied = true;
            log(&format!("updater started for {} at quit (silent, no restart)", info.TargetFullRelease.Version));
        }
        Err(e) => log(&format!("apply at quit failed: {e}")),
    }
}

/// The version Velopack restarted this process into (`on_restarted`), for the page's "what's new".
fn restarted_into() -> &'static OnceLock<String> {
    static R: OnceLock<String> = OnceLock::new();
    &R
}

/// Called from Velopack's `on_restarted` hook.
pub fn note_restarted(version: &str) {
    let _ = restarted_into().set(version.to_string());
}

/// `{ version, notes, restarted }`. The notes are in the installed package's manifest, so they need
/// no network; null for a development build.
pub fn installed_notes() -> Value {
    let manifest = velopack::locator::auto_locate_app_manifest(velopack::locator::LocationContext::FromCurrentExe)
        .ok()
        .map(|l| l.get_manifest());
    let version = manifest.as_ref().map(|m| m.version.to_string());
    let notes = manifest.map(|m| m.release_notes).filter(|n| !n.trim().is_empty());
    json!({ "version": version, "notes": notes, "restarted": restarted_into().get().is_some() })
}

/// For the test scripts: with `FPUI_UPDATE_DELAY` (seconds), one check that downloads and applies
/// by itself, then `close`.
pub fn headless(log: Arc<dyn Fn(&str) + Send + Sync>, blocked: fn() -> Option<String>, close: fn()) {
    let Some(delay) = std::env::var("FPUI_UPDATE_DELAY").ok().and_then(|v| v.parse::<u64>().ok()) else {
        return;
    };
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(delay));
        let log = &*log;
        let s = check(log);
        if s["phase"] != "available" {
            return;
        }
        let s = download(log);
        if s["phase"] != "ready" {
            return;
        }
        if std::env::var("FPUI_UPDATE_APPLY").is_ok_and(|v| v == "0") {
            log("apply skipped (FPUI_UPDATE_APPLY=0)");
            return;
        }
        if let Some(why) = blocked() {
            log(&format!("update not applied: {why}"));
            return;
        }
        match apply(log) {
            Ok(()) => close(),
            Err(e) => log(&format!("apply failed: {e}")),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn pair() -> Ed25519KeyPair {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn public(k: &Ed25519KeyPair) -> [u8; 32] {
        k.public_key().as_ref().try_into().unwrap()
    }

    fn sign(k: &Ed25519KeyPair, channel: &str, feed: &[u8]) -> String {
        k.sign(&signed_message(channel, feed)).as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    const FEED: &[u8] = br#"{"Assets":[{"PackageId":"FramePlayer2","Version":"2.0.0-beta.82","Type":"Full","FileName":"FramePlayer2-2.0.0-beta.82-osx-arm64-stable-full.nupkg","SHA1":"","SHA256":"AB","Size":10}]}"#;

    #[test]
    fn the_built_in_feed_is_for_installed_copies_and_the_variable_wins() {
        assert_eq!(feed_url(None, false), None);
        assert_eq!(feed_url(Some(""), false), None);
        assert_eq!(feed_url(Some("  "), true), Some(format!("{FEED_BASE}/{PLATFORM}")));
        assert_eq!(feed_url(None, true), Some(format!("https://updates-v2.frameplayer.app/{PLATFORM}")));
        assert_eq!(feed_url(Some("http://127.0.0.1:8000/x"), false).as_deref(), Some("http://127.0.0.1:8000/x"));
        assert!(FEED_BASE.starts_with("https://") && !FEED_BASE.ends_with('/'));
    }

    #[test]
    fn the_compiled_in_keys_parse() {
        let keys = parse_keys(KEYS).unwrap();
        assert!(!keys.is_empty());
        assert!(parse_keys("# only a comment\n\n").unwrap().is_empty());
        assert!(parse_keys("abcd").is_err());
        assert!(parse_keys(&"zz".repeat(32)).is_err());
    }

    #[test]
    fn a_signed_feed_is_accepted() {
        let k = pair();
        let sig = sign(&k, "osx-arm64-stable", FEED);
        assert_eq!(verify_feed("osx-arm64-stable", FEED, &format!("{sig}\n"), &[public(&k)]), Ok(()));
        // Any one of the trusted keys will do (a rotation).
        let other = pair();
        assert_eq!(verify_feed("osx-arm64-stable", FEED, &sig, &[public(&other), public(&k)]), Ok(()));
    }

    #[test]
    fn anything_else_is_refused() {
        let k = pair();
        let sig = sign(&k, "osx-arm64-stable", FEED);
        let keys = [public(&k)];
        // Another platform's channel: the same bytes, signed for macOS.
        assert!(verify_feed("win-x64-stable", FEED, &sig, &keys).is_err());
        // One byte of the feed changed.
        let mut changed = FEED.to_vec();
        *changed.last_mut().unwrap() = b' ';
        assert!(verify_feed("osx-arm64-stable", &changed, &sig, &keys).is_err());
        // Another key.
        assert!(verify_feed("osx-arm64-stable", FEED, &sig, &[public(&pair())]).is_err());
        // No key, a short signature, not hex.
        assert!(verify_feed("osx-arm64-stable", FEED, &sig, &[]).is_err());
        assert!(verify_feed("osx-arm64-stable", FEED, &sig[..126], &keys).is_err());
        assert!(verify_feed("osx-arm64-stable", FEED, &"g".repeat(128), &keys).is_err());
    }

    #[test]
    fn a_feed_names_only_its_own_files_and_package() {
        assert_eq!(parse_feed(FEED, "FramePlayer2").unwrap().Assets.len(), 1);
        assert!(parse_feed(FEED, "SomethingElse").is_err());
        let up = br#"{"Assets":[{"PackageId":"FramePlayer2","Version":"2.0.0","Type":"Full","FileName":"../x.nupkg","SHA256":"","Size":1}]}"#;
        assert!(parse_feed(up, "FramePlayer2").is_err());
        assert!(parse_feed(b"not json", "FramePlayer2").is_err());
        for bad in ["", ".", "..", "a/b", "a\\b", "C:x", "x?y", "a%2fb", "a\nb"] {
            assert!(!safe_file_name(bad), "{bad:?}");
        }
        assert!(safe_file_name("FramePlayer2-2.0.0-beta.82-win-x64-stable-delta.nupkg"));
        assert_eq!(
            release_url("2.0.0-beta.82", "FramePlayer2-2.0.0-beta.82-win-x64-stable-full.nupkg").as_deref(),
            Some("https://github.com/frameplayer/frame-player/releases/download/v2.0.0-beta.82/FramePlayer2-2.0.0-beta.82-win-x64-stable-full.nupkg")
        );
        assert_eq!(release_url("", "a.nupkg"), None);
        assert_eq!(release_url("2.0/../x", "a.nupkg"), None);
        assert_eq!(release_url("2.0.0", "../a.nupkg"), None);
    }

    #[test]
    fn the_release_attempt_is_bounded_by_the_package_size() {
        assert_eq!(release_budget_ms(0), 60_000);
        // 50 MiB: a minute plus 400 s at 128 KiB/s.
        assert_eq!(release_budget_ms(50 << 20), 460_000);
        assert!(release_budget_ms(u64::MAX) > 0);
    }

    #[test]
    fn only_the_built_in_feed_asks_for_a_hint() {
        assert!(is_built_in(&format!("{FEED_BASE}/{PLATFORM}")));
        assert!(is_built_in(&format!("{FEED_BASE}/{PLATFORM}//")));
        assert!(!is_built_in(&format!("{FEED_BASE}/{PLATFORM}-test")));
        assert!(!is_built_in(&format!("{FEED_BASE}/other/{PLATFORM}")));
        assert!(!is_built_in("http://127.0.0.1:8000/x"));
        assert!(!is_built_in("/tmp/feed"));
        assert!(HINT_URL.starts_with("https://frameplayer.app/"));
    }

    #[test]
    fn the_hint_is_read_exactly() {
        assert_eq!(parse_hint(br#"{"first":"bucket"}"#), Some(Source::Bucket));
        assert_eq!(parse_hint(b" {\"first\": \"github\"}\n"), Some(Source::GitHub));
        // Another field beside it is not a reason to drop the answer.
        assert_eq!(parse_hint(br#"{"first":"bucket","country":"XX"}"#), Some(Source::Bucket));
        for bad in [
            &br#"{"first":"Bucket"}"#[..],
            br#"{"first":"bucket "}"#,
            br#"{"first":"r2"}"#,
            br#"{"first":1}"#,
            br#"{"first":null}"#,
            br#"{"second":"bucket"}"#,
            br#"["bucket"]"#,
            br#""bucket""#,
            br#"{"first":"bucket""#,
            b"bucket",
            b"",
            b"<html>not found</html>",
        ] {
            assert_eq!(parse_hint(bad), None, "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn the_bucket_goes_first_only_on_a_bucket_hint() {
        let r = || Some("https://github.example/v1/a.nupkg".to_string());
        let b = || "https://bucket.example/osx-arm64/a.nupkg".to_string();
        assert_eq!(download_order(r(), b(), Some(Source::Bucket)), vec![b(), r().unwrap()]);
        assert_eq!(download_order(r(), b(), Some(Source::GitHub)), vec![r().unwrap(), b()]);
        assert_eq!(download_order(r(), b(), None), vec![r().unwrap(), b()]);
        // No release URL (a test feed, or a version that cannot be a tag): the folder alone.
        assert_eq!(download_order(None, b(), Some(Source::Bucket)), vec![b()]);
        assert_eq!(download_order(None, b(), None), vec![b()]);
        // The first host is bounded whichever it is, the last one only in failures.
        let f = first_limits(50 << 20);
        assert_eq!((f.attempts, f.total, f.deadline), (2, 6, Some(Duration::from_millis(460_000))));
        let l = last_limits();
        assert_eq!((l.total, l.deadline), (20, None));
    }

    /// A real feed (beta.81's), signed by `scripts/feed-sign.mjs` with the key of `update-keys.txt`:
    /// the two sides agree on the message and the encoding.
    #[test]
    fn a_feed_signed_by_the_release_script_verifies_with_the_compiled_in_keys() {
        let feed = include_bytes!("update-fixture/releases.osx-arm64-stable.json");
        let sig = include_str!("update-fixture/releases.osx-arm64-stable.json.sig");
        let keys = parse_keys(KEYS).unwrap();
        assert_eq!(verify_feed("osx-arm64-stable", feed, sig, &keys), Ok(()));
        assert!(verify_feed("win-x64-stable", feed, sig, &keys).is_err());
        assert_eq!(parse_feed(feed, "FramePlayer2").unwrap().Assets[0].Version, "2.0.0-beta.81");
    }

    fn asset(version: &str, kind: &str, size: u64) -> VelopackAsset {
        VelopackAsset {
            PackageId: "FramePlayer2".into(),
            Version: version.into(),
            Type: kind.into(),
            FileName: format!("FramePlayer2-{version}-osx-arm64-stable-{}.nupkg", kind.to_ascii_lowercase()),
            Size: size,
            ..Default::default()
        }
    }

    fn plan(base: &str, target: &str, deltas: &[&str]) -> UpdateInfo {
        UpdateInfo {
            TargetFullRelease: asset(target, "Full", 70),
            BaseRelease: Some(asset(base, "Full", 70)),
            DeltasToTarget: deltas.iter().map(|v| asset(v, "Delta", 5)).collect(),
            IsDowngrade: false,
        }
    }

    /// A feed as the release keeps it: the full packages of 84, 85 and 86, and the deltas of 85 and 86.
    fn feed(deltas: &[&str]) -> Vec<VelopackAsset> {
        let mut f: Vec<_> = ["2.0.0-beta.84", "2.0.0-beta.85", "2.0.0-beta.86"].iter().map(|v| asset(v, "Full", 70)).collect();
        f.extend(deltas.iter().map(|v| asset(v, "Delta", 5)));
        f
    }

    #[test]
    fn a_delta_chain_is_kept_only_when_it_leads_from_the_installed_version() {
        let (b84, b85, b86) = ("2.0.0-beta.84", "2.0.0-beta.85", "2.0.0-beta.86");
        // One version behind: the one delta.
        assert!(delta_chain_ok(&feed(&[b85, b86]), b85, &plan(b85, b86, &[b86])));
        // Two behind, both deltas in the feed: the chain.
        assert!(delta_chain_ok(&feed(&[b85, b86]), b84, &plan(b84, b86, &[b85, b86])));
        // Two behind, the feed kept only the last delta: Velopack's plan is 86's delta over 84's
        // package, which the patch cannot apply.
        assert!(!delta_chain_ok(&feed(&[b86]), b84, &plan(b84, b86, &[b86])));
        // The local package is not the installed version (a package left by an earlier update).
        assert!(!delta_chain_ok(&feed(&[b85, b86]), b85, &plan(b84, b86, &[b85, b86])));
        // The installed version is no longer in the feed: what a delta is built over is unknown.
        let pruned: Vec<_> = feed(&[b85, b86]).into_iter().filter(|a| a.Version != b84).collect();
        assert!(!delta_chain_ok(&pruned, b84, &plan(b84, b86, &[b85, b86])));
        // No base at all (a macOS copy installed from the pkg or the disk image).
        assert!(!delta_chain_ok(&feed(&[b86]), b85, &UpdateInfo { BaseRelease: None, ..plan(b85, b86, &[b86]) }));

        let full = usable_plan(plan(b84, b86, &[b86]), &feed(&[b86]), b84);
        assert!(full.BaseRelease.is_none() && full.DeltasToTarget.is_empty());
        assert_eq!(full.TargetFullRelease.Version, b86);
        assert_eq!(usable_plan(plan(b85, b86, &[b86]), &feed(&[b86]), b85).DeltasToTarget.len(), 1);
    }

    #[test]
    fn the_percent_counts_every_file_and_never_goes_back() {
        let mut p = Plan::new(&plan("2.0.0-beta.84", "2.0.0-beta.86", &["2.0.0-beta.85", "2.0.0-beta.86"]));
        assert_eq!(p.total(), 10);
        assert_eq!(p.percent(0), 0);
        assert_eq!(p.percent(5), 50);
        p.finished = 5;
        assert_eq!(p.percent(4), 90);
        p.finished = 10;
        assert_eq!(p.percent(0), 99, "never 100 before it is ready");
        // The patch failed and the full package (70) joins: the share drops, the percent does not.
        p.files.push(("full".into(), 70));
        assert_eq!(p.percent(0), 99);
        assert_eq!(p.percent(60), 99);
        // Two deltas, the first fails: the full package replaces both, and its end is the plan's end.
        let mut fb = Plan::new(&plan("2.0.0-beta.84", "2.0.0-beta.86", &["2.0.0-beta.85", "2.0.0-beta.86"]));
        fb.start("full", 70);
        assert_eq!(fb.total(), 70);
        fb.finish("full", 70);
        assert!(fb.finished >= fb.total(), "the last byte in is the plan's end: preparing");
        // One delta finished, the patch failed: that delta stays counted.
        let mut fb = Plan::new(&plan("2.0.0-beta.84", "2.0.0-beta.86", &["2.0.0-beta.85", "2.0.0-beta.86"]));
        let first = fb.files[0].0.clone();
        fb.finish(&first, 5);
        assert_eq!(fb.percent(0), 50);
        fb.start("full", 70);
        assert_eq!(fb.total(), 75);
        assert_eq!(fb.percent(0), 50, "the percent does not drop");
        let mut full = Plan::new(&UpdateInfo { BaseRelease: None, DeltasToTarget: vec![], ..plan("2.0.0-beta.85", "2.0.0-beta.86", &[]) });
        assert_eq!(full.total(), 70);
        assert_eq!(full.percent(35), 50);
    }

    #[test]
    fn the_snapshot_says_idle_before_anything() {
        let s = snapshot();
        assert!(s["phase"] == "idle" || s["phase"] == "failed");
    }
}
