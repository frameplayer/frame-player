//! The catalog's index: every listed plugin with the address, the size and the hash of the one version
//! that was reviewed, signed, at the site's address ([`INDEX_URL`], beside it `index.json.sig`).
//!
//! The entries are `plugins/<id>.json` in the player's repository; the site builds the index from them
//! and CI signs it (`scripts/plugin-index.mjs`), with a key of its own, never the update feed's: losing or
//! leaking one must not touch the other. The signature is the update feed's kind (ed25519 over a fixed
//! prefix and the bytes exactly as served, 128 hex digits in `index.json.sig`) with a prefix of its own,
//! [`DOMAIN`], so a feed's signature is never an index's, whichever key made it.
//!
//! **"From the catalog" is earned here and nowhere else**: a package is the catalog's when the index this
//! copy verified names its id with these very files (its hash). A link, a page or a package that says so
//! itself counts for nothing.
//!
//! An index is never older than the newest this copy has seen (`sequence`, kept in the data folder with
//! the key that signed it), so an old index with an entry since withdrawn cannot be served again in its
//! place. A floor set by a key this build no longer trusts does not bind ([`Floor::binding`]): a leaked
//! key's huge sequence goes with the key.
use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::failure::{Failure, Kind};
use super::manifest::valid_accent;
use super::state::Source;
use super::{Info, Store};
use crate::update::parse_keys;

/// Where the player reads the index. `FPUI_PLUGIN_INDEX_URL` replaces it (a test of a signed index of
/// one's own, with `FPUI_PLUGIN_INDEX_KEY`).
pub const INDEX_URL: &str = "https://frameplayer.app/plugins/index.json";

/// What the signature covers before the index's own bytes: not the update feed's (`update::DOMAIN`).
pub const DOMAIN: &[u8] = b"FramePlayer2 plugin index v1\n";

/// The public keys an index may be signed with: `../plugin-index-keys.txt`, the format of
/// `update-keys.txt`. Until the owner puts the key there, it has none, and no index verifies.
const KEYS: &str = include_str!("../../plugin-index-keys.txt");

/// An index is a few hundred bytes a plugin. The site refuses to build or sign a longer one
/// (`MAX_INDEX_BYTES`, plugins/tools/index-file.mjs, whose tests read this line).
const MAX_INDEX: u64 = 1 << 20;
const MAX_SIG: u64 = 1024;
/// An author's picture: a small square, published by the site beside the index.
const MAX_AVATAR: u64 = 64 * 1024;
/// How long a verified index is used before it is asked for again.
const FRESH: Duration = Duration::from_secs(10 * 60);
/// All of a catalog link's card, the picture included: as long as a download may take.
const CARD_TIME: Duration = Duration::from_secs(90);
/// The longest wait for another player's lock on the catalog's sequence ([`floor_lock`]).
const FLOOR_WAIT: Duration = Duration::from_secs(5);

/// One listed plugin, as the player needs it. The index carries more (the repository, the licence, the
/// commit); a field this player does not know is ignored.
///
/// What the first question of a `?catalog=` link shows comes from here and nothing else: the words are
/// the package's own (the catalog's check holds the entry to them), the pictures the site's.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Entry {
    pub id: String,
    pub version: String,
    /// The package's address in its author's release.
    pub package: String,
    pub size: u64,
    /// `sha256:<hex>`: the player's hash of its files.
    pub hash: String,
    /// The plugin API the package is written for; 0 where the index does not say.
    #[serde(default)]
    pub api: u32,
    #[serde(default)]
    pub name: String,
    /// The name in the package's languages, by language; `name` where one has none.
    #[serde(default)]
    pub names: BTreeMap<String, String>,
    /// The package's description, by language.
    #[serde(default)]
    pub description: BTreeMap<String, String>,
    #[serde(default)]
    pub author: Option<String>,
    /// The manifest's glyph: SVG path data, which the page holds to path data again before drawing it.
    #[serde(default)]
    pub glyph: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub hosts: Vec<String>,
    #[serde(default, rename = "userHosts")]
    pub user_hosts: bool,
    #[serde(default, rename = "mediaHosts")]
    pub media_hosts: Vec<String>,
    #[serde(default)]
    pub avatar: Option<Picture>,
    /// The package's own icon, as a file beside the index.
    #[serde(default)]
    pub icon: Option<Picture>,
    /// The package's own colour, `#rrggbb`.
    #[serde(default)]
    pub accent: Option<String>,
}

/// A picture beside the index: its place relative to the index's address and the hash of
/// its bytes, so the signature covers it too.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Picture {
    pub path: String,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Index {
    pub format: u32,
    /// Grows with every index the site publishes.
    pub sequence: u64,
    pub plugins: Vec<Entry>,
}

/// What is signed: [`DOMAIN`], then the index exactly as served.
pub fn signed_message(bytes: &[u8]) -> Vec<u8> {
    [DOMAIN, bytes].concat()
}

/// `text` as bytes, two hex digits each: None for anything else.
fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok()).collect()
}

/// Which of `keys` signed `bytes`, if one did; `sig` is 128 hex digits, whitespace around them allowed.
fn signer(bytes: &[u8], sig: &str, keys: &[[u8; 32]]) -> Option<[u8; 32]> {
    let sig = sig.trim();
    if sig.len() != 128 {
        return None;
    }
    let sig = unhex(sig)?;
    let message = signed_message(bytes);
    keys.iter().copied().find(|k| ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, k).verify(&message, &sig).is_ok())
}

/// The index in `bytes`, if one of `keys` signed it (`sig`) and it is not older than `seen`, with the key
/// that signed it.
pub fn read(bytes: &[u8], sig: &str, keys: &[[u8; 32]], seen: u64) -> Result<(Index, [u8; 32]), Failure> {
    let unverified = |detail: String| Failure::new(Kind::CatalogUnverified, detail);
    let Some(key) = signer(bytes, sig, keys) else {
        return Err(unverified("the catalog's index is not signed by a key this player trusts".into()));
    };
    // The format first: a later one may have none of this format's fields, and is still a later one.
    #[derive(Deserialize)]
    struct Format {
        format: u32,
    }
    let cannot_read = |e: serde_json::Error| unverified(format!("the catalog's index cannot be read: {e}"));
    let Format { format } = serde_json::from_slice(bytes).map_err(cannot_read)?;
    if format != 1 {
        return Err(Failure::new(Kind::CatalogOutdated, format!("the catalog's index is of format {format}, which this player cannot read: update the player")));
    }
    let index: Index = serde_json::from_slice(bytes).map_err(cannot_read)?;
    if index.sequence < seen {
        return Err(unverified("the catalog's index is older than one this player has seen".into()));
    }
    Ok((index, key))
}

fn keys() -> Result<Vec<[u8; 32]>, Failure> {
    match std::env::var("FPUI_PLUGIN_INDEX_KEY") {
        Ok(k) if !k.trim().is_empty() => parse_keys(&k),
        _ => parse_keys(KEYS),
    }
    .map_err(|e| Failure::new(Kind::CatalogUnverified, format!("the catalog's keys: {e}")))
}

/// What a failed download of the index (`sig`: of its signature) is to the viewer. Not there, not
/// reached, not answering, too slow: the catalog is not available now. A signature missing beside an
/// index that is there, or a file larger than an index is: there is an index, and it cannot be believed.
fn catalog_kind(failure: &Failure, sig: bool) -> Kind {
    match failure.kind {
        Kind::TooLarge { .. } => Kind::CatalogUnverified,
        Kind::Refused { status: 404 | 410, .. } if sig => Kind::CatalogUnverified,
        _ => Kind::CatalogUnavailable,
    }
}

/// The catalog does not list `id`.
pub fn not_listed(id: &str) -> Failure {
    Failure::new(Kind::NotListed { id: id.to_string() }, format!("the plugin catalog does not list {id}"))
}

fn index_url() -> String {
    std::env::var("FPUI_PLUGIN_INDEX_URL").ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| INDEX_URL.into())
}

fn seen_file() -> PathBuf {
    crate::commands::data_dir().join("plugin-index.seq")
}

/// Where the index's signature is: `.sig` after its path, the query and the fragment kept as they are.
fn signature_url(index: &Url) -> Url {
    let mut sig = index.clone();
    sig.set_path(&format!("{}.sig", index.path()));
    sig
}

/// The highest sequence this copy has taken and the key that signed its index, as `plugin-index.seq`
/// keeps them: `"<sequence> <key, 64 hex digits>"`. A bare number (written before the key was kept) has
/// no key, and binds as one still trusted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct Floor {
    sequence: u64,
    key: Option<[u8; 32]>,
}

impl Floor {
    /// The sequence an index must reach under a build that trusts `keys`: the floor's, unless the key
    /// that set it is no longer one of them. A leaked key can sign a sequence far above the site's; once
    /// a build without that key is installed, its floor stops binding and the next index taken writes
    /// its own. The window that leaves: the first index taken after may be any the new key signed, an
    /// older one too, until a later one is taken.
    fn binding(&self, keys: &[[u8; 32]]) -> u64 {
        match self.key {
            Some(key) if !keys.contains(&key) => 0,
            _ => self.sequence,
        }
    }

    fn parse(text: &str) -> Result<Floor, String> {
        let mut parts = text.split_whitespace();
        let sequence = parts.next().ok_or("empty")?.parse().map_err(|e: std::num::ParseIntError| e.to_string())?;
        let key = match parts.next() {
            None => None,
            Some(hex) if hex.len() == 64 => Some(unhex(hex).and_then(|k| k.try_into().ok()).ok_or("not a key")?),
            Some(_) => return Err("not a key".into()),
        };
        if parts.next().is_some() {
            return Err("more than a sequence and a key".into());
        }
        Ok(Floor { sequence, key })
    }

    fn text(&self) -> String {
        match self.key {
            Some(key) => format!("{} {}", self.sequence, key.iter().map(|b| format!("{b:02x}")).collect::<String>()),
            None => self.sequence.to_string(),
        }
    }
}

/// The floor in `file`: none (0) where nothing was ever written down, and an error where something was
/// and cannot be read now or is neither a number nor a number and a key. Taken for 0, a file another
/// program holds would let an index the player already left behind count again.
fn seen_at(file: &Path) -> Result<Floor, Failure> {
    let unread = |e: String| Failure::new(Kind::CatalogUnavailable, format!("the plugin catalog's last sequence cannot be read: {e}"));
    match super::disk::read(file).map_err(|e| unread(e.to_string()))? {
        None => Ok(Floor::default()),
        Some(bytes) => Floor::parse(&String::from_utf8_lossy(&bytes)).map_err(unread),
    }
}

/// Writes `floor` down whole (beside the file, then moved over it), before any index of it is used.
fn keep_seen(file: &Path, floor: Floor) -> Result<(), Failure> {
    super::disk::write(file, floor.text().as_bytes())
        .map_err(|e| Failure::new(Kind::CatalogUnavailable, format!("the plugin catalog's sequence cannot be written down: {e}")))
}

fn cached() -> MutexGuard<'static, Option<(Instant, Index)>> {
    static CACHED: Mutex<Option<(Instant, Index)>> = Mutex::new(None);
    CACHED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the index held since `at` may still be used: read in the last minutes, and not below the
/// floor in `file`. Another player on the same data folder may have taken a later index meanwhile (one
/// with an entry withdrawn) and raised the floor; the copy held here would then go on offering, and
/// calling the catalog's, what the profile has already seen withdrawn, until it went stale. A floor that
/// cannot be read is no reason to trust the copy either: the index is fetched, and refused as `take`
/// refuses it. The floor binds as `take` binds it, under the build's `keys`.
fn still_current(at: Instant, index: &Index, file: &Path, keys: &[[u8; 32]]) -> bool {
    at.elapsed() < FRESH && seen_at(file).is_ok_and(|floor| floor.binding(keys) <= index.sequence)
}

/// The index, verified: the one read in the last minutes, unless another player took a later one since,
/// or a new one.
pub async fn current() -> Result<Index, Failure> {
    let held = cached().as_ref().map(|(at, index)| (*at, index.clone()));
    if let Some((at, index)) = held {
        // Off the runtime: a read of the plugins folder tries again for a while (`disk::read`).
        let file = seen_file();
        if let Ok(keys) = keys() {
            if let Ok(Some(index)) = tokio::task::spawn_blocking(move || still_current(at, &index, &file, &keys).then_some(index)).await {
                return Ok(index);
            }
        }
    }
    fn address(e: impl std::fmt::Display) -> Failure {
        Failure::new(Kind::CatalogUnavailable, format!("the catalog's address: {e}"))
    }
    let url = Url::parse(&index_url()).map_err(address)?;
    let sig_url = signature_url(&url);
    let unread = |sig: bool| {
        move |f: Failure| {
            let kind = catalog_kind(&f, sig);
            f.with_kind(kind).within("the plugin catalog cannot be read")
        }
    };
    let bytes = super::fetch::get_within(&url, MAX_INDEX, on_the_site).await.map_err(unread(false))?;
    let sig = super::fetch::get_within(&sig_url, MAX_SIG, on_the_site).await.map_err(unread(true))?;
    // One at a time from the floor's reading to the cache: two reads that overlap would otherwise each
    // check against the same floor, and the older could write its sequence and its index over the newer's.
    static TAKING: Mutex<()> = Mutex::new(());
    let (sig, keys, file) = (String::from_utf8_lossy(&sig).into_owned(), keys()?, seen_file());
    // Off the runtime: the wait for another player's lock is a blocking one, and a caller's deadline
    // (`card`'s) must be able to give up on it rather than stand behind it. A wait given up on ends by
    // itself within `FLOOR_WAIT`, and what it then writes is a verified index's.
    tokio::task::spawn_blocking(move || {
        let _taking = TAKING.lock().unwrap_or_else(|e| e.into_inner());
        let index = take(&file, &bytes, &sig, &keys)?;
        *cached() = Some((Instant::now(), index.clone()));
        Ok(index)
    })
    .await
    .map_err(|e| Failure::new(Kind::CatalogUnavailable, format!("the plugin catalog's sequence: {e}")))?
}

/// Reads the index against the floor kept in `file` and raises the floor to it, under a lock of the
/// file's (`plugin-index.lock` beside it) that other processes respect too: two players on one data
/// folder (a development build beside the installed one, a second copy the single instance did not
/// catch: `SK_SINGLE_INSTANCE=0`, `open -n`) would otherwise both read the same floor, and the slower
/// would write its lower sequence over the higher one the other had taken.
///
/// The floor is the one that binds under `keys` ([`Floor::binding`]); the record is rewritten whenever
/// the index is above it or was signed by another key than the record names, so a retired key's floor
/// is replaced by the first index taken after it, and a record without a key gains one.
fn take(file: &Path, bytes: &[u8], sig: &str, keys: &[[u8; 32]]) -> Result<Index, Failure> {
    let _held = floor_lock(file)?;
    let floor = seen_at(file)?;
    let seen = floor.binding(keys);
    let (index, key) = read(bytes, sig, keys, seen)?;
    // Written down before it is used: an index taken and not written down would let the one before it
    // count again once the cache or the player is gone.
    if index.sequence > seen || floor.key != Some(key) {
        keep_seen(file, Floor { sequence: index.sequence, key: Some(key) })?;
    }
    Ok(index)
}

/// The lock between processes over the floor in `file`, held while the file is open. One that cannot be
/// had refuses the catalog, as a floor that cannot be read does: unguarded, the floor could go down.
/// Another player holds it for a read and a write of a few bytes; one that has held it for
/// [`FLOOR_WAIT`] is stopped, and the catalog is refused well inside the viewer's deadline
/// ([`CARD_TIME`], the download's) instead of waiting for it to go on.
fn floor_lock(file: &Path) -> Result<std::fs::File, Failure> {
    let path = file.with_extension("lock");
    let unlocked = |e: String| Failure::new(Kind::CatalogUnavailable, format!("the plugin catalog's sequence cannot be locked: {e}"));
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| unlocked(e.to_string()))?;
    }
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).map_err(|e| unlocked(e.to_string()))?;
    super::disk::lock_within(&lock, FLOOR_WAIT).map_err(|e| unlocked(e.to_string()))?;
    Ok(lock)
}

/// The listed version of the plugin `id`; None for one the catalog does not list.
pub async fn entry(id: &str) -> Result<Option<Entry>, Failure> {
    Ok(current().await?.plugins.into_iter().find(|e| e.id == id))
}

/// A listed release later than the one installed, for the settings' list. Only the page's: the press, or the
/// automatic update, goes on as a catalog download bound to `hash` and `package` (`fetch::Ask::Catalog`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Update {
    pub id: String,
    pub version: String,
    /// The version it would replace: the page drops the offer when another is installed.
    pub installed: String,
    pub package: String,
    pub hash: String,
}

/// The installed plugins the index lists a later release of. The whole signed index is read, the same
/// request from everybody, and compared here: the site is never told which plugins a viewer has.
pub async fn updates(store: &Store) -> Result<Vec<Update>, String> {
    let index = current().await?;
    let store = store.clone();
    tokio::task::spawn_blocking(move || Ok(later(&index.plugins, &store.list()?))).await.map_err(|e| format!("internal error: {e}"))?
}

/// Not a developer's folder, which no download replaces; not a folder that cannot run, whose version is not
/// known; and not a release for a later player. A listed version no later than the installed one is nothing new,
/// whatever its files.
fn later(listed: &[Entry], installed: &[Info]) -> Vec<Update> {
    let newer = |have: &Info, entry: &Entry| match (semver::Version::parse(&have.version), semver::Version::parse(&entry.version)) {
        (Ok(have), Ok(new)) => new.cmp_precedence(&have).is_gt(),
        _ => false,
    };
    installed
        .iter()
        .filter(|have| have.error.is_none() && !matches!(have.source, Some(Source::Dev { .. })))
        .filter_map(|have| Some((have, listed.iter().find(|e| e.id == have.id)?)))
        .filter(|(have, entry)| entry.api <= super::manifest::API && newer(have, entry))
        .map(|(have, entry)| Update {
            id: entry.id.clone(),
            version: entry.version.clone(),
            installed: have.version.clone(),
            package: entry.package.clone(),
            hash: entry.hash.clone(),
        })
        .collect()
}

/// The first question of a `?catalog=<id>` link: what the signed index says of the plugin, and its
/// icon and its author's picture from beside the index when they have the index's hashes. Nothing is asked of the
/// plugin's author or of anybody but the site before the viewer presses.
pub async fn card(id: &str) -> Result<Value, Failure> {
    // One deadline for the card, the viewer waiting on a question that is not up yet: the index and its
    // signature, then both pictures at once in whatever time is left, and without one that is late.
    let deadline = tokio::time::Instant::now() + CARD_TIME;
    let late = || Failure::new(Kind::CatalogUnavailable, "the plugin catalog took too long to answer");
    let Some(entry) = tokio::time::timeout_at(deadline, entry(id)).await.map_err(|_| late())?? else {
        return Err(not_listed(id));
    };
    let (icon, avatar) = tokio::join!(in_time(deadline, entry.icon.as_ref().map(icon)), in_time(deadline, entry.avatar.as_ref().map(avatar)));
    Ok(json!({
        "id": entry.id,
        "version": entry.version,
        // The release shown, which the press that follows is bound to (`fetch::Ask::Catalog`).
        "package": entry.package,
        "hash": entry.hash,
        "name": entry.name,
        "names": entry.names,
        "description": entry.description,
        "author": entry.author,
        "glyph": entry.glyph,
        "icon": icon,
        "accent": entry.accent.filter(|a| valid_accent(a)).map(|a| a.to_ascii_lowercase()),
        "category": entry.category,
        "hosts": entry.hosts,
        "userHosts": entry.user_hosts,
        "mediaHosts": entry.media_hosts,
        "avatar": avatar,
    }))
}

/// A picture of the card, if it has one and it came before the deadline: the card is shown without one.
async fn in_time(deadline: tokio::time::Instant, picture: Option<impl Future<Output = Result<Value, String>>>) -> Option<Value> {
    tokio::time::timeout_at(deadline, picture?).await.ok()?.ok()
}

/// The author's picture, as `{mime, data}` (base64), if it has `hash` and is a PNG or
/// a WebP of at most [`MAX_AVATAR`].
async fn avatar(a: &Picture) -> Result<Value, String> {
    avatar_of(&fetched(a, MAX_AVATAR).await?, &a.hash)
}

/// The package's icon, as `{mime, data}` (base64), if it has `hash` and is what a package may carry
/// (`icon.rs`).
async fn icon(a: &Picture) -> Result<Value, String> {
    icon_of(&fetched(a, super::icon::MAX_ICON as u64).await?, &a.hash)
}

/// The bytes at `path` beside the index.
async fn fetched(a: &Picture, max: u64) -> Result<Vec<u8>, String> {
    let index = Url::parse(&index_url()).map_err(|e| e.to_string())?;
    let url = beside(&index, &a.path)?;
    super::fetch::get_within(&url, max, on_the_site).await.map_err(|f| f.detail)
}

/// What is asked before the viewer presses (the index, its signature, the plugin's icon and its author's
/// picture, whose paths name the plugin and its owner) reaches the catalog's own site and nobody else: a redirect to any other
/// origin is refused before it is followed.
fn on_the_site(url: &Url) -> Result<(), Failure> {
    super::fetch::checked_address(url)?;
    let site = Url::parse(&index_url()).map_err(|e| Failure::new(Kind::BadAddress, e.to_string()))?;
    within(&site, url)
}

fn within(site: &Url, url: &Url) -> Result<(), Failure> {
    if url.origin() == site.origin() {
        return Ok(());
    }
    let host = url.host_str().unwrap_or_default().to_string();
    Err(Failure::new(Kind::BadRedirect { host: host.clone() }, format!("a request to the catalog would go to {host}, away from the catalog's site")))
}

/// `path` under the index's own folder, never anywhere else.
fn beside(index: &Url, path: &str) -> Result<Url, String> {
    if path.is_empty() || path.starts_with('/') || path.contains("..") || path.contains(':') || path.contains('?') || path.contains('#') || path.contains('\\') {
        return Err("not a picture beside the index".into());
    }
    let url = index.join(path).map_err(|e| e.to_string())?;
    let folder = index.join(".").map_err(|e| e.to_string())?;
    if url.origin() != index.origin() || !url.path().starts_with(folder.path()) {
        return Err("not a picture beside the index".into());
    }
    Ok(url)
}

/// Whether `bytes` have `hash`, `sha256:<hex>`.
fn named(bytes: &[u8], hash: &str) -> Result<(), String> {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    let hex: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    if hash != format!("sha256:{hex}") {
        return Err("the picture is not the one the index names".into());
    }
    Ok(())
}

fn picture(mime: &str, bytes: &[u8]) -> Value {
    json!({ "mime": mime, "data": base64::engine::general_purpose::STANDARD.encode(bytes) })
}

fn icon_of(bytes: &[u8], hash: &str) -> Result<Value, String> {
    named(bytes, hash)?;
    super::icon::check_png(bytes)?;
    Ok(picture("image/png", bytes))
}

fn avatar_of(bytes: &[u8], hash: &str) -> Result<Value, String> {
    named(bytes, hash)?;
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return Err("the picture is not a PNG or a WebP".into());
    };
    Ok(picture(mime, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    /// A key for the tests alone, made from a fixed seed: never one an installed copy trusts.
    fn test_key() -> Ed25519KeyPair {
        Ed25519KeyPair::from_seed_unchecked(&[7u8; 32]).unwrap()
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn sign(key: &Ed25519KeyPair, bytes: &[u8]) -> String {
        hex(key.sign(&signed_message(bytes)).as_ref())
    }

    fn public(key: &Ed25519KeyPair) -> [u8; 32] {
        key.public_key().as_ref().try_into().unwrap()
    }

    const INDEX: &str = r#"{"format":1,"sequence":5,"generated":"2026-12-15T00:00:00Z","plugins":[{"id":"org.example.shelf","name":"Shelf","version":"1.2.0","package":"https://plugins.example.com/org.example.shelf-1.2.0.fpplugin","size":4096,"hash":"sha256:00","category":"tool"}]}"#;

    #[test]
    fn the_signature_is_beside_the_path() {
        let at = |s: &str| signature_url(&Url::parse(s).unwrap()).to_string();
        assert_eq!(at("https://catalog.example/plugins/index.json"), "https://catalog.example/plugins/index.json.sig");
        assert_eq!(at("https://catalog.example/index.json?channel=test"), "https://catalog.example/index.json.sig?channel=test");
    }

    #[test]
    fn an_index_counts_only_with_its_own_signature() {
        let key = test_key();
        let keys = [public(&key)];
        let (index, signer) = read(INDEX.as_bytes(), &sign(&key, INDEX.as_bytes()), &keys, 0).unwrap();
        assert_eq!(signer, public(&key), "the key that verified it is said");
        assert_eq!(index.plugins[0].id, "org.example.shelf");
        assert_eq!(index.plugins[0].size, 4096);
        // The update feed's signature over the same bytes, by the same key, is not an index's.
        let feed = hex(key.sign(&crate::update::signed_message("osx-arm64-stable", INDEX.as_bytes())).as_ref());
        assert!(read(INDEX.as_bytes(), &feed, &keys, 0).is_err());
        assert!(read(INDEX.as_bytes(), &format!("  {}\n", sign(&key, INDEX.as_bytes())), &keys, 0).is_ok(), "the file's newline");
        // One byte changed.
        let changed = INDEX.replace("1.2.0\",\"package", "1.1.0\",\"package");
        assert!(read(changed.as_bytes(), &sign(&key, INDEX.as_bytes()), &keys, 0).is_err());
        // Another key.
        let other = Ed25519KeyPair::from_seed_unchecked(&[8u8; 32]).unwrap();
        assert!(read(INDEX.as_bytes(), &sign(&other, INDEX.as_bytes()), &keys, 0).is_err());
        // No key at all.
        assert!(read(INDEX.as_bytes(), &sign(&key, INDEX.as_bytes()), &[], 0).is_err());
    }

    #[test]
    fn a_picture_is_taken_only_from_beside_the_index_and_by_its_hash() {
        let index = Url::parse("https://frameplayer.app/plugins/index.json").unwrap();
        assert_eq!(beside(&index, "avatars/example.webp").unwrap().as_str(), "https://frameplayer.app/plugins/avatars/example.webp");
        for path in ["/avatars/x.webp", "../x.webp", "https://elsewhere.example/x.webp", "//elsewhere.example/x.webp", "avatars/x.webp?x", ""] {
            assert!(beside(&index, path).is_err(), "{path}");
        }
        let png = b"\x89PNG\r\n\x1a\nrest";
        let hash = |b: &[u8]| format!("sha256:{}", ring::digest::digest(&ring::digest::SHA256, b).as_ref().iter().map(|b| format!("{b:02x}")).collect::<String>());
        assert_eq!(avatar_of(png, &hash(png)).unwrap()["mime"], "image/png");
        assert!(avatar_of(png, &hash(b"other")).is_err());
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'/>";
        assert!(avatar_of(svg, &hash(svg)).is_err(), "only PNG and WebP");
        // The plugin's icon: by its hash too, and no picture a package could not carry.
        let icon = super::super::icon::tests::png(128, 128);
        assert_eq!(icon_of(&icon, &hash(&icon)).unwrap()["mime"], "image/png");
        assert!(icon_of(&icon, &hash(png)).is_err());
        assert!(icon_of(png, &hash(png)).is_err(), "a PNG an avatar may be and an icon may not");
    }

    #[test]
    fn an_entry_without_the_cards_words_is_still_an_entry() {
        let old = r#"{"id":"org.example.a","version":"1.0.0","package":"https://github.com/e/a/releases/download/v1/a.fpplugin","size":1,"hash":"sha256:00"}"#;
        let entry: Entry = serde_json::from_str(old).unwrap();
        assert!(entry.names.is_empty() && entry.avatar.is_none() && entry.icon.is_none() && entry.accent.is_none() && !entry.user_hosts);
    }

    #[test]
    fn an_update_is_a_later_listed_release_this_player_runs() {
        let entry = |id: &str, version: &str, api: u32| -> Entry {
            serde_json::from_value(json!({ "id": id, "version": version, "api": api, "package": "https://plugins.example.com/a.fpplugin", "size": 1, "hash": "sha256:aa" })).unwrap()
        };
        let have = |id: &str, version: &str| Info { id: id.into(), version: version.into(), ..Info::default() };
        let found = |listed: Entry, installed: Info| later(&[listed], &[installed]).into_iter().map(|u| (u.installed, u.version)).collect::<Vec<_>>();
        assert_eq!(found(entry("org.example.a", "1.10.0", 1), have("org.example.a", "1.9.0")), [("1.9.0".to_string(), "1.10.0".to_string())]);
        assert!(found(entry("org.example.a", "1.9.0", 1), have("org.example.a", "1.9.0")).is_empty());
        assert!(found(entry("org.example.a", "1.9.0+b", 1), have("org.example.a", "1.9.0+a")).is_empty(), "build metadata is not a later version");
        assert!(found(entry("org.example.a", "1.8.0", 1), have("org.example.a", "1.9.0")).is_empty());
        assert!(found(entry("org.example.b", "2.0.0", 1), have("org.example.a", "1.9.0")).is_empty(), "another plugin");
        assert!(found(entry("org.example.a", "2.0.0", super::super::manifest::API + 1), have("org.example.a", "1.9.0")).is_empty(), "for a later player");
        let dev = Info { source: Some(Source::Dev { path: "/plugins/a".into() }), ..have("org.example.a", "1.9.0") };
        assert!(found(entry("org.example.a", "2.0.0", 1), dev).is_empty(), "a developer's folder");
        let broken = Info { error: Some("x".into()), ..have("org.example.a", "1.9.0") };
        assert!(found(entry("org.example.a", "2.0.0", 1), broken).is_empty());
    }

    #[test]
    fn the_players_are_built_with_a_key() {
        assert!(!parse_keys(KEYS).unwrap().is_empty(), "plugin-index-keys.txt has no key: no index would verify");
    }

    #[test]
    fn an_older_index_is_not_taken_again() {
        let key = test_key();
        let sig = sign(&key, INDEX.as_bytes());
        assert!(read(INDEX.as_bytes(), &sig, &[public(&key)], 5).is_ok());
        let older = read(INDEX.as_bytes(), &sig, &[public(&key)], 6).unwrap_err();
        assert_eq!(older.kind, Kind::CatalogUnverified);
        assert!(older.detail.contains("older"), "{}", older.detail);
    }

    #[test]
    fn the_last_sequence_is_never_taken_for_less_than_it_was() {
        let dir = crate::plugins::package::tests::temp_dir("seq");
        let file = dir.join("plugin-index.seq");
        assert_eq!(seen_at(&file), Ok(Floor::default()), "nothing written down yet");
        let six = Floor { sequence: 6, key: Some(public(&test_key())) };
        keep_seen(&file, six).unwrap();
        assert_eq!(seen_at(&file), Ok(six));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), format!("6 {}", hex(&public(&test_key()))));
        std::fs::write(&file, "six").unwrap();
        assert!(seen_at(&file).is_err(), "a sequence that is not a number is not 0");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_held_index_goes_once_another_player_took_a_later_one() {
        let dir = crate::plugins::package::tests::temp_dir("seq-held");
        let file = dir.join("plugin-index.seq");
        let key = test_key();
        let keys = [public(&key)];
        let (index, _) = read(INDEX.as_bytes(), &sign(&key, INDEX.as_bytes()), &keys, 0).unwrap();
        let floor = |sequence| Floor { sequence, key: Some(public(&key)) };
        let now = Instant::now();
        assert!(still_current(now, &index, &file, &keys), "no floor written yet");
        keep_seen(&file, floor(5)).unwrap();
        assert!(still_current(now, &index, &file, &keys), "the floor this copy wrote");
        // Another player on the same data folder took sequence 6, with an entry withdrawn.
        keep_seen(&file, floor(6)).unwrap();
        assert!(!still_current(now, &index, &file, &keys), "held below the profile's floor");
        std::fs::write(&file, "six").unwrap();
        assert!(!still_current(now, &index, &file, &keys), "a floor that cannot be read");
        let retired = Ed25519KeyPair::from_seed_unchecked(&[9u8; 32]).unwrap();
        keep_seen(&file, Floor { sequence: u64::MAX, key: Some(public(&retired)) }).unwrap();
        assert!(still_current(now, &index, &file, &keys), "a floor set by a key this build does not trust");
        keep_seen(&file, floor(5)).unwrap();
        if let Some(old) = now.checked_sub(FRESH) {
            assert!(!still_current(old, &index, &file, &keys), "stale");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn another_process_taking_a_later_index_is_waited_for_and_never_written_under() {
        let dir = crate::plugins::package::tests::temp_dir("seq-lock");
        let file = dir.join("plugin-index.seq");
        let key = test_key();
        let sig = sign(&key, INDEX.as_bytes());
        let keys = [public(&key)];
        // Another player on the same data folder is taking an index of sequence 9: it holds the lock, by
        // a handle of its own, from its reading of the floor (0) to its writing of 9.
        let other = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(file.with_extension("lock")).unwrap();
        other.lock().unwrap();
        let ours = {
            let file = file.clone();
            std::thread::spawn(move || take(&file, INDEX.as_bytes(), &sig, &keys))
        };
        std::thread::sleep(Duration::from_millis(300));
        keep_seen(&file, Floor { sequence: 9, key: Some(public(&key)) }).unwrap();
        drop(other);
        // Ours (sequence 5) read the floor only once the other had written 9: it is older, and 9 stands.
        let taken = ours.join().unwrap();
        assert_eq!(taken.map(|i| i.sequence).map_err(|f| f.kind), Err(Kind::CatalogUnverified));
        assert_eq!(seen_at(&file).map(|f| f.sequence), Ok(9), "the floor never goes down");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_picture_that_fails_or_is_late_leaves_the_card_without_it_and_the_other_alone() {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(30);
        let (late, came) = tokio::join!(in_time(deadline, Some(std::future::pending())), in_time(deadline, Some(async { Ok(json!(1)) })));
        assert_eq!((late, came), (None, Some(json!(1))));
        assert_eq!(in_time(deadline, Some(async { Err("no such file".into()) })).await, None);
        assert_eq!(in_time(deadline, None::<std::future::Ready<Result<Value, String>>>).await, None);
    }

    #[test]
    fn another_process_stopped_while_it_holds_the_lock_refuses_the_catalog_in_time() {
        let dir = crate::plugins::package::tests::temp_dir("seq-stopped");
        let file = dir.join("plugin-index.seq");
        let key = test_key();
        let sig = sign(&key, INDEX.as_bytes());
        let keys = [public(&key)];
        keep_seen(&file, Floor { sequence: 3, key: Some(public(&key)) }).unwrap();
        // Another player stopped (a debugger, a suspended copy) between its reading and its writing.
        let stopped = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(file.with_extension("lock")).unwrap();
        stopped.lock().unwrap();
        let (done, answer) = std::sync::mpsc::channel();
        {
            let file = file.clone();
            std::thread::spawn(move || {
                let _ = done.send(take(&file, INDEX.as_bytes(), &sig, &keys).map(|i| i.sequence).map_err(|f| f.kind));
            });
        }
        let taken = answer.recv_timeout(FLOOR_WAIT * 3).expect("the wait for the lock ends after FLOOR_WAIT");
        assert_eq!(taken, Err(Kind::CatalogUnavailable));
        assert_eq!(seen_at(&file).map(|f| f.sequence), Ok(3), "nothing written without the lock");
        drop(stopped);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// An index of `sequence`, signed by `key`.
    fn index_of(key: &Ed25519KeyPair, sequence: u64) -> (String, String) {
        let text = INDEX.replace("\"sequence\":5", &format!("\"sequence\":{sequence}"));
        let sig = sign(key, text.as_bytes());
        (text, sig)
    }

    #[test]
    fn a_retired_keys_floor_does_not_bind_and_the_next_index_takes_its_place() {
        let dir = crate::plugins::package::tests::temp_dir("seq-retired");
        let file = dir.join("plugin-index.seq");
        let (leaked, rotated) = (test_key(), Ed25519KeyPair::from_seed_unchecked(&[8u8; 32]).unwrap());
        // A leaked key signed the largest sequence there is, and this profile took it.
        keep_seen(&file, Floor { sequence: u64::MAX, key: Some(public(&leaked)) }).unwrap();
        // The build that follows trusts only the new key: the leaked key's floor goes with it.
        let (text, sig) = index_of(&rotated, 2_000_000_100);
        let taken = take(&file, text.as_bytes(), &sig, &[public(&rotated)]).unwrap();
        assert_eq!(taken.sequence, 2_000_000_100);
        assert_eq!(seen_at(&file), Ok(Floor { sequence: 2_000_000_100, key: Some(public(&rotated)) }), "rewritten with the new key");
        // And the new key's floor binds from then on.
        let (older, older_sig) = index_of(&rotated, 2_000_000_099);
        assert_eq!(take(&file, older.as_bytes(), &older_sig, &[public(&rotated)]).unwrap_err().kind, Kind::CatalogUnverified);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_floor_still_trusted_binds_whichever_trusted_key_signs() {
        let dir = crate::plugins::package::tests::temp_dir("seq-overlap");
        let file = dir.join("plugin-index.seq");
        let (old, new) = (test_key(), Ed25519KeyPair::from_seed_unchecked(&[8u8; 32]).unwrap());
        let both = [public(&old), public(&new)];
        keep_seen(&file, Floor { sequence: 50, key: Some(public(&old)) }).unwrap();
        let (text, sig) = index_of(&new, 49);
        assert_eq!(take(&file, text.as_bytes(), &sig, &both).unwrap_err().kind, Kind::CatalogUnverified);
        assert_eq!(seen_at(&file), Ok(Floor { sequence: 50, key: Some(public(&old)) }), "untouched");
        let (text, sig) = index_of(&new, 51);
        assert_eq!(take(&file, text.as_bytes(), &sig, &both).unwrap().sequence, 51);
        assert_eq!(seen_at(&file), Ok(Floor { sequence: 51, key: Some(public(&new)) }));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_floor_without_a_key_binds_and_gains_one() {
        let dir = crate::plugins::package::tests::temp_dir("seq-bare");
        let file = dir.join("plugin-index.seq");
        let key = test_key();
        let keys = [public(&key)];
        std::fs::write(&file, "6\n").unwrap();
        assert_eq!(seen_at(&file), Ok(Floor { sequence: 6, key: None }));
        let (text, sig) = index_of(&key, 5);
        assert_eq!(take(&file, text.as_bytes(), &sig, &keys).unwrap_err().kind, Kind::CatalogUnverified, "a bare number binds");
        let (text, sig) = index_of(&key, 6);
        assert_eq!(take(&file, text.as_bytes(), &sig, &keys).unwrap().sequence, 6);
        assert_eq!(seen_at(&file), Ok(Floor { sequence: 6, key: Some(public(&key)) }), "written again with its key");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_floor_that_cannot_be_read_refuses_the_catalog() {
        let dir = crate::plugins::package::tests::temp_dir("seq-garbage");
        let file = dir.join("plugin-index.seq");
        let key = test_key();
        let keys = [public(&key)];
        let (text, sig) = index_of(&key, 7);
        let hex64 = hex(&public(&key));
        for garbage in ["six".to_string(), format!("6 {}", &hex64[..62]), format!("6 {hex64}zz"), format!("6 {}", "g".repeat(64)), format!("6 {hex64} 7"), String::new(), format!("{hex64} 6")] {
            std::fs::write(&file, &garbage).unwrap();
            assert_eq!(take(&file, text.as_bytes(), &sig, &keys).map(|i| i.sequence).map_err(|f| f.kind), Err(Kind::CatalogUnavailable), "{garbage:?}");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), garbage, "left as it was");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_later_format_is_said_to_need_a_later_player() {
        let key = test_key();
        let text = INDEX.replace("\"format\":1", "\"format\":2");
        let error = read(text.as_bytes(), &sign(&key, text.as_bytes()), &[public(&key)], 0).unwrap_err();
        assert_eq!(error.kind, Kind::CatalogOutdated);
        assert!(error.detail.contains("update the player"), "{}", error.detail);
        // One with none of this format's fields is still a later one; this format without them is not one to believe.
        let later = r#"{"format":2,"sequence":6,"entries":[]}"#;
        assert_eq!(read(later.as_bytes(), &sign(&key, later.as_bytes()), &[public(&key)], 0).unwrap_err().kind, Kind::CatalogOutdated);
        let broken = r#"{"format":1,"sequence":6,"entries":[]}"#;
        assert_eq!(read(broken.as_bytes(), &sign(&key, broken.as_bytes()), &[public(&key)], 0).unwrap_err().kind, Kind::CatalogUnverified);
    }

    #[test]
    fn an_index_that_is_not_there_is_unavailable_and_one_that_is_wrong_unverified() {
        let failed = |kind: Kind| Failure::new(kind, "");
        let host = || "plugins.example.com".to_string();
        for status in [404, 410, 500, 503] {
            assert_eq!(catalog_kind(&failed(Kind::Refused { host: host(), status }), false), Kind::CatalogUnavailable, "{status}");
        }
        assert_eq!(catalog_kind(&failed(Kind::Unreachable { host: host() }), false), Kind::CatalogUnavailable);
        assert_eq!(catalog_kind(&failed(Kind::Slow { host: host() }), true), Kind::CatalogUnavailable);
        assert_eq!(catalog_kind(&failed(Kind::Refused { host: host(), status: 503 }), true), Kind::CatalogUnavailable);
        // An index that is there with no signature beside it, and a file too large to be one.
        assert_eq!(catalog_kind(&failed(Kind::Refused { host: host(), status: 404 }), true), Kind::CatalogUnverified);
        assert_eq!(catalog_kind(&failed(Kind::TooLarge { host: host(), mib: 1 }), false), Kind::CatalogUnverified);
        // A signature that fails, and contents that are not an index.
        let key = test_key();
        assert_eq!(read(INDEX.as_bytes(), &"0".repeat(128), &[public(&key)], 0).unwrap_err().kind, Kind::CatalogUnverified);
        let junk = b"not an index";
        assert_eq!(read(junk, &sign(&key, junk), &[public(&key)], 0).unwrap_err().kind, Kind::CatalogUnverified);
    }

    #[test]
    fn the_built_in_keys_parse() {
        // Empty until the owner adds the catalog's key; a line that is not a key fails here, not in a release.
        parse_keys(KEYS).unwrap();
    }

    #[test]
    fn the_authors_picture_never_leaves_the_catalogs_site() {
        let site = Url::parse("https://catalog.example.org/plugins/index.json").unwrap();
        assert!(within(&site, &Url::parse("https://catalog.example.org/plugins/avatars/a.png").unwrap()).is_ok());
        for away in ["https://elsewhere.example.net/a.png", "https://catalog.example.org:8443/a.png", "https://sub.catalog.example.org/a.png"] {
            assert!(within(&site, &Url::parse(away).unwrap()).is_err(), "{away}");
        }
    }
}
