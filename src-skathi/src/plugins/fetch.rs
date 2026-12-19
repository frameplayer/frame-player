//! What the player downloads for a plugin: the package a link names
//! (`frameplayer2://plugin/install?url=…&hash=sha256:…`), the one in the latest release of a GitHub
//! repository (`?github=<owner>/<repository>`, [`super::github`]) or the catalog's entry for an id
//! (`?catalog=<id>`), and the catalog's index itself ([`super::index`]).
//!
//! A link is a surface any web page can aim at, so nothing here runs on the link's word. The page asks
//! the viewer first and calls this only after their press; then:
//!
//! - **HTTPS only, at every hop.** An address with a user name or a password is refused, and so is a
//!   redirect to plain HTTP or to anything but HTTPS. At most [`MAX_HOPS`] redirects.
//! - **Public addresses only, at every hop.** A name is resolved here and only a public address it
//!   leads to is dialled (`gate::public_address`, the rule Skathi holds a plugin's `fetch` to); digits
//!   are held to the same rule. A web page cannot make the player send a request into the viewer's own
//!   network.
//! - **No cookies, no proxy, no credentials**: the request says nothing of the viewer.
//! - **At most [`MAX_PACKAGE`]**, the size the host reads a package to (`package.rs`), and within
//!   [`TIME`] in all.
//! - **The hash is the link's, or the signed index's, and it is checked before the viewer sees the
//!   sheet**: a file that is not the one promised is deleted and refused. Installing then goes by the hash
//!   the viewer was shown, as for a file (`Store::install_fetched`). A repository promises no hash: its
//!   file is held to the size and the digest GitHub gives for it, and the sheet says where it came from.
//!
//! One download at a time, and one waiting to be installed: a second link while one is on its way is
//! refused, and a new download drops the one before it. Another player on the same cache keeps its own:
//! each waits in its player's folder, held by a lock for that player's life ([`sweep`]).
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use rand::Rng as _;
use reqwest::Url;
use serde::Serialize;

use super::failure::{Failure, Kind};
use super::gate::public_address;
use super::package::{Package, MAX_ARCHIVE};
use super::state::Source;
use super::{github, index, Choice, Info, Store};

/// A package is read to this size and no further (`package.rs`).
pub const MAX_PACKAGE: u64 = MAX_ARCHIVE;
const MAX_HOPS: usize = 5;
/// All of a download, every hop included.
const TIME: Duration = Duration::from_secs(90);
const DIAL_TIME: Duration = Duration::from_secs(15);

/// How the link names the package's hash: the player's own hash of its files (`Package::hash`), with
/// the name of the function before it so that another can follow.
pub const HASH_PREFIX: &str = "sha256:";

/// The 64 hex digits of a `sha256:<hex>` hash, lowercase; None for anything else.
pub fn parse_hash(text: &str) -> Option<String> {
    let hex = text.trim().strip_prefix(HASH_PREFIX)?;
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hex.to_ascii_lowercase())
}

/// What a download may be fetched from: `https:`, a host, no user name or password, and digits only
/// when they are a public address. Checked for the first address and for every redirect.
pub fn checked_address(url: &Url) -> Result<(), Failure> {
    if url.scheme() != "https" {
        return Err(Failure::new(Kind::NotHttps, format!("{} is not HTTPS: a plugin is downloaded over HTTPS only", url.scheme())));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Failure::new(Kind::Credentials, "an address with a name or a password in it is not downloaded from"));
    }
    let host = url.host_str().filter(|h| !h.is_empty()).ok_or_else(|| Failure::new(Kind::BadAddress, "an address without a host"))?;
    if let Ok(ip) = host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>() {
        if !public_address(ip) {
            return Err(Failure::new(
                Kind::PrivateAddress { host: host.to_string() },
                format!("{host} is an address of a private network, which a plugin is never downloaded from"),
            ));
        }
    }
    Ok(())
}

/// What [`PublicNames`] says of a name that leads only into a private network, found again in the
/// failed request's causes.
#[derive(Debug)]
struct PrivateName(String);

impl std::fmt::Display for PrivateName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} leads to a private network, which a plugin is never downloaded from", self.0)
    }
}

impl std::error::Error for PrivateName {}

/// Resolves a name to its public addresses and nothing else: reqwest dials what this gives.
struct PublicNames;

impl reqwest::dns::Resolve for PublicNames {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let host = name.as_str().to_string();
            let found = tokio::net::lookup_host((host.as_str(), 0)).await.map_err(|_| format!("{host} was not found"))?;
            let good: Vec<SocketAddr> = found.filter(|a| public_address(a.ip())).collect();
            if good.is_empty() {
                return Err(Box::new(PrivateName(host)) as Box<dyn std::error::Error + Send + Sync>);
            }
            Ok(Box::new(good.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent("FramePlayer")
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .dns_resolver(Arc::new(PublicNames))
                .https_only(true)
                .connect_timeout(DIAL_TIME)
                .timeout(TIME)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// The bytes at `url`, at most `cap` of them, every hop held to [`checked_address`].
pub async fn get(url: &Url, cap: u64) -> Result<Vec<u8>, Failure> {
    let host = host_of(url);
    let client = client().map_err(|e| Failure::new(Kind::Unreachable { host: host.clone() }, e))?;
    tokio::time::timeout(TIME, follow(client, url.clone(), cap, checked_address))
        .await
        .map_err(|_| Failure::new(Kind::Slow { host: host.clone() }, format!("{host} took too long")))?
}

/// As [`get`], every address on the way (the first and each redirect) held to `check` instead of
/// [`checked_address`]: a request that must not leave one site.
pub async fn get_within(url: &Url, cap: u64, check: fn(&Url) -> Result<(), Failure>) -> Result<Vec<u8>, Failure> {
    let host = host_of(url);
    let client = client().map_err(|e| Failure::new(Kind::Unreachable { host: host.clone() }, e))?;
    tokio::time::timeout(TIME, follow(client, url.clone(), cap, check))
        .await
        .map_err(|_| Failure::new(Kind::Slow { host: host.clone() }, format!("{host} took too long")))?
}

fn host_of(url: &Url) -> String {
    url.host_str().unwrap_or_default().to_string()
}

async fn follow(client: &reqwest::Client, mut url: Url, cap: u64, check: fn(&Url) -> Result<(), Failure>) -> Result<Vec<u8>, Failure> {
    for _ in 0..=MAX_HOPS {
        check(&url)?;
        let host = host_of(&url);
        let mut answer = client.get(url.clone()).send().await.map_err(|e| failed_request(&host, &e))?;
        if answer.status().is_redirection() {
            let next = answer.headers().get("location").and_then(|v| v.to_str().ok()).and_then(|v| url.join(v).ok());
            url = next.ok_or_else(|| Failure::new(Kind::BadRedirect { host: host.clone() }, format!("{host} leads nowhere")))?;
            continue;
        }
        let status = answer.status().as_u16();
        if !answer.status().is_success() {
            return Err(Failure::new(Kind::Refused { host: host.clone(), status }, format!("{host} answered {status}")));
        }
        let large = || {
            let mib = cap.div_ceil(1 << 20);
            Failure::new(Kind::TooLarge { host: host.clone(), mib }, format!("the file at {host} is larger than {mib} MiB"))
        };
        if answer.content_length().is_some_and(|n| n > cap) {
            return Err(large());
        }
        let mut bytes = Vec::new();
        while let Some(part) = answer.chunk().await.map_err(|e| failed_request(&host, &e))? {
            if (bytes.len() + part.len()) as u64 > cap {
                return Err(large());
            }
            bytes.extend_from_slice(&part);
        }
        return Ok(bytes);
    }
    let host = host_of(&url);
    Err(Failure::new(Kind::BadRedirect { host: host.clone() }, format!("{host} leads on and on")))
}

/// A request that failed before an answer, or in the middle of one: a name of a private network, the
/// time run out, or the server not reached.
fn failed_request(host: &str, e: &reqwest::Error) -> Failure {
    let mut at: &dyn std::error::Error = e;
    loop {
        if let Some(private) = at.downcast_ref::<PrivateName>() {
            return Failure::new(Kind::PrivateAddress { host: private.0.clone() }, private.to_string());
        }
        match at.source() {
            Some(next) => at = next,
            None => break,
        }
    }
    // The innermost reason, which names no address.
    let detail = format!("{host}: {at}");
    let host = host.to_string();
    if e.is_timeout() {
        Failure::new(Kind::Slow { host }, detail)
    } else {
        Failure::new(Kind::Unreachable { host }, detail)
    }
}

// ---- A download waiting for the viewer's answer ----

/// What a link asked for, after the viewer's press.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask {
    /// `?url=<https>&hash=sha256:<hex>`.
    Link { url: String, hash: String },
    /// `?github=<owner>/<repository>`: the plugin in its latest release ([`github::latest`]).
    Github { repository: String },
    /// `?catalog=<id>`: the address, the size and the hash are the signed index's, and must still be the
    /// release the first question showed (`shown`: its hash and address, from `index::card`).
    Catalog { id: String, shown: Shown },
}

/// The release of a catalog entry the viewer was shown and pressed for: what the download is bound to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    pub hash: String,
    pub package: String,
}

/// A downloaded package, looked at and not installed: the consent sheet's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    /// What [`install`] and [`forget`] are called with.
    pub ticket: String,
    pub plugin: Info,
    pub installed: Option<Info>,
    /// Its files are the ones the signed catalog index names for its id. Never a link's word.
    pub catalog: bool,
    /// Where it was downloaded from, as the link, GitHub or the index gave it.
    pub url: String,
}

struct Waiting {
    ticket: String,
    file: PathBuf,
    source: Source,
    /// The record the sheet shows the package replacing ([`super::Inspection::incumbent`]): the installation
    /// is refused if the record is another by the time the viewer says yes.
    incumbent: String,
}

fn waiting() -> MutexGuard<'static, Option<Waiting>> {
    static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);
    WAITING.lock().unwrap_or_else(|e| e.into_inner())
}

static BUSY: AtomicBool = AtomicBool::new(false);

/// Where downloads wait: a folder per player under it, emptied at each of that player's new downloads, so
/// nothing outlives a crash for long.
fn root() -> PathBuf {
    crate::commands::cache_dir().join("plugin-downloads")
}

/// In a player's folder: the file whose lock that player holds for its life.
const OWNER: &str = ".owner";
/// In the root: the lock held while a folder is made and claimed, and while the root is swept, so a
/// sweep never finds a folder between the two.
const SWEEPING: &str = ".sweep";

/// A folder of this process's own, and the open file that holds its lock.
struct Own {
    dir: PathBuf,
    _owner: std::fs::File,
}

fn own() -> MutexGuard<'static, Option<Own>> {
    static OWN: Mutex<Option<Own>> = Mutex::new(None);
    OWN.lock().unwrap_or_else(|e| e.into_inner())
}

/// This process's folder, made and claimed at its first download.
fn folder() -> Result<PathBuf, String> {
    let mut own = own();
    if own.is_none() {
        *own = Some(claim(&root())?);
    }
    Ok(own.as_ref().map(|o| o.dir.clone()).unwrap_or_default())
}

/// The longest wait for the root's lock ([`SWEEPING`]): another player holds it while it makes a folder
/// or sweeps a few, and one that has held it this long is stopped (a debugger, a suspended copy).
const SWEEP_WAIT: Duration = Duration::from_secs(2);

/// The root's lock, or an error once [`SWEEP_WAIT`] is over: a blocking wait would hold the download
/// sheet, which the viewer cannot close, for as long as the other player stays stopped.
fn sweeping(root: &Path) -> std::io::Result<std::fs::File> {
    std::fs::create_dir_all(root)?;
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(root.join(SWEEPING))?;
    super::disk::lock_within(&lock, SWEEP_WAIT)?;
    Ok(lock)
}

/// A new folder in `root`, its owner's lock taken while no sweep runs. Without the root's lock there is
/// no folder: made beside a sweep that holds it, the folder could be deleted before its owner's file is
/// locked, and this player would keep a folder that is gone for its life. The download is refused
/// instead, and the next one claims again.
fn claim(root: &Path) -> Result<Own, String> {
    let failed = |e: std::io::Error| format!("{}: {e}", root.display());
    let _sweeping = sweeping(root).map_err(failed)?;
    let dir = root.join(format!("{:016x}", rand::rng().random::<u64>()));
    std::fs::create_dir_all(&dir).map_err(failed)?;
    let owner = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(OWNER)).and_then(|f| f.lock().map(|()| f));
    match owner {
        Ok(owner) => Ok(Own { dir, _owner: owner }),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(failed(e))
        }
    }
}

/// Empties `own` and deletes what players that no longer run left in `root`: a folder whose owner's
/// lock can be had, and a loose file of the layout before folders. A folder whose lock is held is
/// another player's, on the same cache (a development build beside the installed one, a second copy
/// the single instance did not catch: `SK_SINGLE_INSTANCE=0`, `open -n`), and its download may be
/// waiting on a consent sheet: it stays, as does one whose lock the system cannot be asked about.
/// No sweep while another player has held the root's lock past [`SWEEP_WAIT`]: what is left waits
/// for the next download.
fn sweep(root: &Path, own: &Path) {
    let Ok(_sweeping) = sweeping(root) else { return };
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == own {
            for file in std::fs::read_dir(own).into_iter().flatten().flatten() {
                if file.file_name() != OWNER {
                    let _ = std::fs::remove_file(file.path());
                }
            }
        } else if entry.file_name() == SWEEPING {
        } else if entry.file_type().is_ok_and(|t| t.is_dir()) {
            // Under the sweep's lock no folder is between made and claimed: one without an owner's file
            // was left by a player that ended there.
            let ended = match std::fs::OpenOptions::new().write(true).open(path.join(OWNER)) {
                Ok(owner) => owner.try_lock().is_ok(),
                Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            };
            if ended {
                let _ = std::fs::remove_dir_all(&path);
            }
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Downloads what `ask` names, checks it is the file promised and reads it as a package, for the
/// consent sheet. Refused while another download is on its way. Run on the network runtime: the page's
/// call is answered by an event (`plugins_module`), so no worker of Skathi's waits on a server.
pub async fn fetch(store: &Store, ask: Ask) -> Result<Fetched, String> {
    if BUSY.swap(true, Ordering::AcqRel) {
        return Err(Failure::new(Kind::Busy, "another plugin is being downloaded").into());
    }
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            BUSY.store(false, Ordering::Release);
        }
    }
    let _done = Done;
    forget_all();
    fetch_now(store, ask).await
}

async fn fetch_now(store: &Store, ask: Ask) -> Result<Fetched, String> {
    // One deadline for all of it, the viewer waiting on a sheet they cannot close: the index, the
    // download, and the index again for a link's attribution, which gets only what time is left.
    let deadline = tokio::time::Instant::now() + TIME;
    let late = || Failure::new(Kind::Slow { host: String::new() }, "the plugin took too long to download");
    let Download { url, promise, size, catalog_id, bytes } = tokio::time::timeout_at(deadline, download(&ask)).await.map_err(|_| late())??;
    if size.is_some_and(|size| size != bytes.len() as u64) {
        let kind = if catalog_id.is_some() { Kind::CatalogMismatch } else { Kind::Mismatch };
        return Err(Failure::new(kind, "the file is not the one listed: its size is another").into());
    }
    if let Promise::File(Some(digest)) = &promise {
        if github::digest_of(&bytes) != *digest {
            return Err(Failure::new(Kind::Mismatch, "the file is not the one in the release: its digest is another").into());
        }
    }
    let package = Package::read_zip(&bytes).map_err(|e| match &promise {
        // A release's own file, whole. Why it is refused is its author's to read, in the log: a manifest's
        // words are not put before a viewer a link brought here.
        Promise::File(_) => Failure::new(Kind::BadPackage, format!("the release's file is not a plugin package this player reads: {e}")),
        // Bytes that are not a package (a web page answered in its place) cannot be the files promised.
        Promise::Package(_) => {
            let kind = if catalog_id.is_some() { Kind::CatalogMismatch } else { Kind::Mismatch };
            Failure::new(kind, format!("the file is not the one promised: it is not a plugin package ({e})"))
        }
    })?;
    let hash = package.hash();
    if matches!(&promise, Promise::Package(promised) if *promised != hash) {
        return Err(Failure::new(Kind::Mismatch, "the file is not the one the link promised: its hash is another").into());
    }
    if catalog_id.as_ref().is_some_and(|id| *id != package.manifest.id) {
        return Err(Failure::new(Kind::CatalogMismatch, "the file is not the one the catalog lists: it is another plugin").into());
    }
    // A link's package is the catalog's when the signed index names these very files for its id.
    // Not said where the index does not answer in the time left: the install itself does not need it.
    let catalog = catalog_id.is_some()
        || tokio::time::timeout_at(deadline, index::entry(&package.manifest.id))
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
            .and_then(|e| parse_hash(&e.hash))
            .is_some_and(|listed| listed == hash);
    let ticket = format!("{:032x}", rand::rng().random::<u128>());
    let dir = folder()?;
    let file = dir.join(format!("{ticket}.fpplugin"));
    // A write that fails can leave part of the file, which no ticket names: it goes now, not at the next download.
    if let Err(e) = std::fs::write(&file, &bytes) {
        let _ = std::fs::remove_file(&file);
        return Err(format!("{}: {e}", file.display()));
    }
    let looked = store.inspect(&file);
    let inspection = match looked {
        Ok(inspection) => inspection,
        Err(e) => {
            let _ = std::fs::remove_file(&file);
            // An older version than the one installed is refused as its kind already (`not_older`).
            return Err(e);
        }
    };
    if inspection.installed.as_ref().is_some_and(|i| matches!(i.source, Some(Source::Dev { .. }))) {
        let _ = std::fs::remove_file(&file);
        let id = package.manifest.id.clone();
        return Err(Failure::new(Kind::DevFolder { id: id.clone() }, format!("the plugin {id} runs from a developer's folder: a link does not replace it")).into());
    }
    let source = if catalog { Source::Catalog { url: url.clone() } } else { Source::Link { url: url.clone() } };
    *waiting() = Some(Waiting { ticket: ticket.clone(), file, source, incumbent: inspection.incumbent });
    Ok(Fetched { ticket, plugin: inspection.plugin, installed: inspection.installed, catalog, url })
}

/// What a download is held to before it is shown.
enum Promise {
    /// The player's hash of the package's files: a link's, or the signed index's.
    Package(String),
    /// The SHA-256 of the file itself, as GitHub gives it for a release; None where it gives none.
    File(Option<String>),
}

/// What an [`Ask`] came to: the file's address and bytes, what it must be, and what the catalog or the
/// release says of it.
struct Download {
    url: String,
    promise: Promise,
    size: Option<u64>,
    catalog_id: Option<String>,
    bytes: Vec<u8>,
}

async fn download(ask: &Ask) -> Result<Download, Failure> {
    let (url, promise, size, catalog_id) = match ask {
        Ask::Link { url, hash } => {
            let hash = parse_hash(hash).ok_or_else(|| Failure::new(Kind::NoHash, "the link carries no hash of the plugin, or not one this player reads"))?;
            (url.clone(), Promise::Package(hash), None, None)
        }
        Ask::Github { repository } => {
            let file = github::latest(repository).await?;
            (file.url, Promise::File(file.digest), Some(file.size), None)
        }
        Ask::Catalog { id, shown } => {
            let entry = index::entry(id).await?.ok_or_else(|| index::not_listed(id))?;
            // The press was for the release its question showed. A later verified index may list another
            // (a new version, another host): nobody is contacted for it before the viewer has seen it.
            if !same_release(&entry, shown) {
                let detail = format!("the catalog lists another release of {id} ({} at {}) than the one shown", entry.version, entry.package);
                return Err(Failure::new(Kind::CatalogChanged { id: id.clone() }, detail));
            }
            let hash = parse_hash(&entry.hash).ok_or_else(|| Failure::new(Kind::CatalogUnverified, format!("the catalog's entry for {id} has no hash this player reads")))?;
            (entry.package.clone(), Promise::Package(hash), Some(entry.size), Some(entry.id.clone()))
        }
    };
    let address = Url::parse(&url).map_err(|e| Failure::new(Kind::BadAddress, format!("not an address: {e}")))?;
    let cap = size.unwrap_or(MAX_PACKAGE).min(MAX_PACKAGE);
    let bytes = match &promise {
        Promise::File(_) => get_within(&address, cap, github::on_github).await.map_err(|f| beyond_listed(f, size, Kind::Mismatch))?,
        Promise::Package(_) => get(&address, cap).await.map_err(|f| beyond_listed(f, size, Kind::CatalogMismatch))?,
    };
    Ok(Download { url, promise, size, catalog_id, bytes })
}

/// Whether the index's entry is the release a question showed: the same files from the same address.
fn same_release(entry: &index::Entry, shown: &Shown) -> bool {
    entry.hash == shown.hash && entry.package == shown.package
}

/// A download cut off at the size the signed index or the release lists, below the most a package may be, is a file
/// other than the listed one, not one too large for a plugin.
fn beyond_listed(failure: Failure, listed: Option<u64>, other: Kind) -> Failure {
    if matches!(failure.kind, Kind::TooLarge { .. }) && listed.is_some_and(|size| size < MAX_PACKAGE) {
        failure.with_kind(other)
    } else {
        failure
    }
}

/// Installs the download `ticket` names, if it is still the package of the sheet (`hash`) and the
/// record it replaces is still the one the sheet showed, with that sheet's switches of optional
/// permissions (`choice`) saved in the same change as the approval.
pub fn install(store: &Store, ticket: &str, hash: &str, choice: &Choice) -> Result<Info, String> {
    let Some(found) = waiting().take_if(|w| w.ticket == ticket) else { return Err(Failure::new(Kind::Gone, "the download is gone: open the link again").into()) };
    // A download that starts now empties this player's folder (`forget_all`), the file being installed
    // with it: it is refused as busy until the store has read the file. (One already under way took the
    // ticket's file with it before this one was taken.)
    struct Installing(bool);
    impl Drop for Installing {
        fn drop(&mut self) {
            if self.0 {
                BUSY.store(false, Ordering::Release);
            }
        }
    }
    let _installing = Installing(!BUSY.swap(true, Ordering::AcqRel));
    let done = store.install_fetched(&found.file, hash, &found.incumbent, choice, found.source);
    let _ = std::fs::remove_file(&found.file);
    done
}

/// The viewer said no: the download goes.
pub fn forget(ticket: &str) {
    if let Some(found) = waiting().take_if(|w| w.ticket == ticket) {
        let _ = std::fs::remove_file(found.file);
    }
}

fn forget_all() {
    waiting().take();
    if let Ok(dir) = folder() {
        sweep(&root(), &dir);
    }
}

/// Tickets of the downloads that wait, for the tests.
#[cfg(test)]
fn tickets() -> Vec<String> {
    waiting().iter().map(|w| w.ticket.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hash_is_the_players_with_its_name() {
        let hex = "ab".repeat(32);
        assert_eq!(parse_hash(&format!("sha256:{hex}")), Some(hex.clone()));
        assert_eq!(parse_hash(&format!("sha256:{}", hex.to_uppercase())), Some(hex.clone()));
        assert_eq!(parse_hash(&hex), None, "without the name of the function");
        assert_eq!(parse_hash(&format!("sha512:{hex}")), None);
        assert_eq!(parse_hash(&format!("sha256:{}", &hex[2..])), None);
        assert_eq!(parse_hash(&format!("sha256:{}zz", &hex[2..])), None);
    }

    #[test]
    fn only_https_to_a_public_address_without_credentials() {
        let ok = |s: &str| checked_address(&Url::parse(s).unwrap()).is_ok();
        assert!(ok("https://plugins.example.com/a.fpplugin"));
        assert!(ok("https://203.0.113.9/a.fpplugin") == public_address("203.0.113.9".parse().unwrap()));
        assert!(!ok("http://plugins.example.com/a.fpplugin"));
        assert!(!ok("ftp://plugins.example.com/a.fpplugin"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("https://user:pass@plugins.example.com/a.fpplugin"));
        assert!(!ok("https://user@plugins.example.com/a.fpplugin"));
        for private in ["https://127.0.0.1/a", "https://192.168.1.2/a", "https://10.0.0.1/a", "https://169.254.1.1/a", "https://[::1]/a", "https://[fd00::1]/a", "https://[::ffff:192.168.0.1]/a"] {
            assert!(!ok(private), "{private}");
        }
    }

    /// A server on the loopback that answers each request with what `answer` makes of its path.
    async fn server(answer: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = format!("http://{}", listener.local_addr().unwrap());
        let answer = Arc::new(answer);
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let answer = answer.clone();
                tokio::spawn(async move {
                    let mut head = vec![0u8; 4096];
                    let n = stream.read(&mut head).await.unwrap_or(0);
                    let text = String::from_utf8_lossy(&head[..n]).to_string();
                    let path = text.split_whitespace().nth(1).unwrap_or("/").to_string();
                    let _ = stream.write_all(&answer(&path)).await;
                });
            }
        });
        at
    }

    fn reply(status: &str, more: &str, body: &[u8]) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n{more}\r\n", body.len()).into_bytes();
        out.extend_from_slice(body);
        out
    }

    fn plain() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().unwrap()
    }

    /// The loopback server's rule for the tests: plain HTTP to 127.0.0.1, and the hop checks otherwise.
    fn local(url: &Url) -> Result<(), Failure> {
        if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") {
            Ok(())
        } else {
            checked_address(url)
        }
    }

    #[test]
    fn a_redirect_is_followed_only_where_a_download_may_go() {
        crate::net_runtime::block_on(async {
            let at = server(|path| match path {
                "/one" => reply("302 Found", "location: /two\r\n", b""),
                "/two" => reply("200 OK", "", b"package"),
                "/away" => reply("302 Found", "location: http://plugins.example.com/x\r\n", b""),
                "/home" => reply("302 Found", "location: https://192.168.0.10/x\r\n", b""),
                "/loop" => reply("302 Found", "location: /loop\r\n", b""),
                "/big" => reply("200 OK", "", &[0u8; 2048]),
                _ => reply("404 Not Found", "", b""),
            })
            .await;
            let get = |path: &str, cap: u64| {
                let url = Url::parse(&format!("{at}{path}")).unwrap();
                async move { follow(&plain(), url, cap, local).await }
            };
            let host = "127.0.0.1".to_string();
            assert_eq!(get("/one", 1024).await.unwrap(), b"package");
            assert_eq!(get("/away", 1024).await.unwrap_err().kind, Kind::NotHttps);
            assert_eq!(get("/home", 1024).await.unwrap_err().kind, Kind::PrivateAddress { host: "192.168.0.10".into() });
            assert_eq!(get("/loop", 1024).await.unwrap_err().kind, Kind::BadRedirect { host: host.clone() });
            assert_eq!(get("/big", 1024).await.unwrap_err().kind, Kind::TooLarge { host: host.clone(), mib: 1 });
            let none = get("/none", 1024).await.unwrap_err();
            assert_eq!(none.kind, Kind::Refused { host, status: 404 });
            assert!(none.detail.contains("404"), "the log keeps the detail");
        });
    }

    #[test]
    fn a_name_of_a_private_network_is_said_to_be_one() {
        crate::net_runtime::block_on(async {
            let failure = get(&Url::parse("https://localhost/a.fpplugin").unwrap(), 1024).await.unwrap_err();
            assert_eq!(failure.kind, Kind::PrivateAddress { host: "localhost".into() }, "{}", failure.detail);
        });
    }

    /// The one download that waits is the process's: the tests that touch it take turns.
    static SLOT: Mutex<()> = Mutex::new(());

    #[test]
    fn a_link_without_a_hash_is_refused_before_anything_is_fetched() {
        let _slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let (store, _dir) = super::super::tests::store("fetch-nohash");
        let fetched = |ask| crate::net_runtime::block_on(fetch(&store, ask));
        let error = fetched(Ask::Link { url: "https://plugins.example.com/a.fpplugin".into(), hash: "".into() }).unwrap_err();
        assert_eq!(error, Failure::new(Kind::NoHash, "").wire());
        let error = fetched(Ask::Link { url: "http://plugins.example.com/a.fpplugin".into(), hash: format!("sha256:{}", "0".repeat(64)) }).unwrap_err();
        assert_eq!(error, Failure::new(Kind::NotHttps, "").wire());
        assert!(tickets().is_empty());
    }

    #[test]
    fn a_player_stopped_while_it_holds_the_roots_lock_holds_up_neither_a_claim_nor_a_sweep() {
        let root = super::super::package::tests::temp_dir("downloads-stopped");
        let ended = {
            let gone = claim(&root).unwrap();
            gone.dir.clone()
        };
        // Another player, stopped in the middle of a sweep of its own: the root's lock stays held.
        let stopped = std::fs::OpenOptions::new().write(true).open(root.join(SWEEPING)).unwrap();
        stopped.lock().unwrap();
        let (done, answer) = std::sync::mpsc::channel();
        {
            let root = root.clone();
            std::thread::spawn(move || {
                let claimed = claim(&root).map(|_| ());
                sweep(&root, &root.join("none"));
                let _ = done.send(claimed);
            });
        }
        let claimed = answer.recv_timeout(SWEEP_WAIT * 4).expect("a claim and a sweep each give up after SWEEP_WAIT");
        assert!(claimed.is_err(), "no folder without the root's lock");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2, "nothing made, nothing swept: {root:?}");
        assert!(ended.exists());
        drop(stopped);
        assert!(claim(&root).is_ok(), "the next one claims");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_download_another_player_waits_on_outlives_this_ones_sweep() {
        let root = super::super::package::tests::temp_dir("downloads-shared");
        // Another player on the same cache, its download waiting on its consent sheet.
        let theirs = claim(&root).unwrap();
        let staged = theirs.dir.join("t1.fpplugin");
        std::fs::write(&staged, b"theirs").unwrap();
        // A player that ended with a download waiting, and a file of the layout before folders.
        let ended = {
            let gone = claim(&root).unwrap();
            std::fs::write(gone.dir.join("t2.fpplugin"), b"left").unwrap();
            gone.dir.clone()
        };
        let loose = root.join("t3.fpplugin");
        std::fs::write(&loose, b"old").unwrap();
        let ours = claim(&root).unwrap();
        let mine = ours.dir.join("t4.fpplugin");
        std::fs::write(&mine, b"mine").unwrap();
        sweep(&root, &ours.dir);
        assert!(staged.exists(), "a live player's download stays");
        assert!(!ended.exists(), "an ended player's folder goes");
        assert!(!loose.exists(), "a loose file goes");
        assert!(!mine.exists() && ours.dir.join(OWNER).exists(), "ours is emptied and still ours");
        drop(theirs);
        sweep(&root, &ours.dir);
        assert!(!staged.exists(), "once that player has ended, its folder goes too");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_ticket_installs_once() {
        let _slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let (store, dir) = super::super::tests::store("fetch-ticket");
        assert_eq!(install(&store, "nothing", "0", &Choice::default()).unwrap_err(), Failure::new(Kind::Gone, "").wire());
        forget("nothing");
        // A download that waits, as `fetch_now` leaves one: installed by its ticket once, and gone after.
        std::fs::create_dir_all(&dir).unwrap();
        let file = super::super::tests::package_file(&dir, "staged.fpplugin", &super::super::tests::manifest("org.example.staged", "[]", false, "[]"), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        let source = Source::Link { url: "https://plugins.example.com/staged.fpplugin".into() };
        let incumbent = store.incumbent_now(&file);
        *waiting() = Some(Waiting { ticket: "t1".into(), file: file.clone(), source, incumbent });
        let info = install(&store, "t1", &hash, &Choice::default()).unwrap();
        assert_eq!(info.id, "org.example.staged");
        assert!(!file.exists(), "the staged file goes with the installation");
        assert_eq!(install(&store, "t1", &hash, &Choice::default()).unwrap_err(), Failure::new(Kind::Gone, "").wire());
        assert!(tickets().is_empty());
    }

    #[test]
    fn a_staged_install_saves_the_sheets_refusal_with_the_approval() {
        let _slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let (store, dir) = super::super::tests::store("fetch-choice");
        std::fs::create_dir_all(&dir).unwrap();
        let id = "org.example.staged.choice";
        let permissions = r#"[{"name":"storage"},{"name":"secrets","optional":true}]"#;
        let file = super::super::tests::package_file(&dir, "choice.fpplugin", &super::super::tests::manifest(id, "[]", false, permissions), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        let source = Source::Link { url: "https://plugins.example.com/choice.fpplugin".into() };
        let incumbent = store.incumbent_now(&file);
        *waiting() = Some(Waiting { ticket: "t2".into(), file, source, incumbent });
        let refuse = Choice { give: vec![], refuse: vec![super::super::Permission::Secrets], on: false };
        let info = install(&store, "t2", &hash, &refuse).unwrap();
        let secrets = |info: &Info| info.permissions.iter().find(|p| p.ask.name == super::super::Permission::Secrets).map(|p| p.granted);
        assert!(info.approved && !info.enabled);
        assert_eq!(secrets(&info), Some(false), "refused across the call");
        // Saved in the one change that approved it: read back from the file, it is still refused.
        let state = super::super::state::State::load(&store.state_file()).unwrap();
        let record = &state.plugins[id];
        assert_eq!(record.approved, hash);
        assert!(record.may(super::super::Permission::Storage) && !record.may(super::super::Permission::Secrets));
        assert_eq!(secrets(&store.list().unwrap()[0]), Some(false));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_older_version_than_the_installed_one_is_refused_as_a_kind() {
        let (store, dir) = super::super::tests::store("fetch-older");
        std::fs::create_dir_all(&dir).unwrap();
        let id = "org.example.older";
        let at = |version: &str| {
            let manifest = super::super::tests::manifest(id, "[]", false, "[]").replace("1.0.0", version);
            super::super::tests::package_file(&dir, &format!("{version}.fpplugin"), &manifest, "1")
        };
        let later = at("2.0.0");
        store.install_now(&later, &store.inspect(&later).unwrap().plugin.hash, &Choice::default()).unwrap();
        let older = at("1.0.0");
        let kind = Kind::Older { id: id.into(), version: "1.0.0".into(), installed: "2.0.0".into() };
        // A file picked in Settings as much as a download: inspection and installation both.
        assert_eq!(store.inspect(&older).unwrap_err(), Failure::new(kind.clone(), "").wire());
        let hash = Package::read(&older).unwrap().hash();
        assert_eq!(store.install_now(&older, &hash, &Choice::default()).unwrap_err(), Failure::new(kind, "").wire());
    }

    #[test]
    fn a_file_longer_than_the_index_lists_is_not_the_listed_one() {
        let large = || Failure::new(Kind::TooLarge { host: "plugins.example.com".into(), mib: 1 }, "x");
        let beyond_listed = |f, listed| beyond_listed(f, listed, Kind::CatalogMismatch);
        assert_eq!(beyond_listed(large(), Some(4096)).kind, Kind::CatalogMismatch);
        assert_eq!(beyond_listed(large(), Some(MAX_PACKAGE)).kind, large().kind, "at the most a package may be, it is too large");
        assert_eq!(beyond_listed(large(), None).kind, large().kind, "a link names no size");
        let refused = Failure::new(Kind::Refused { host: "plugins.example.com".into(), status: 404 }, "x");
        assert_eq!(beyond_listed(refused.clone(), Some(4096)), refused);
    }

    #[test]
    fn a_press_downloads_only_the_release_its_question_showed() {
        let entry = |version: &str, package: &str, hash: &str| -> index::Entry {
            serde_json::from_value(serde_json::json!({ "id": "org.example.shelf", "version": version, "package": package, "size": 4096, "hash": hash })).unwrap()
        };
        let shown = Shown { hash: "sha256:aa".into(), package: "https://plugins.example.com/shelf-1.2.0.fpplugin".into() };
        assert!(same_release(&entry("1.2.0", "https://plugins.example.com/shelf-1.2.0.fpplugin", "sha256:aa"), &shown));
        // A later index lists a new release, or the same one from another host: asked again first.
        assert!(!same_release(&entry("1.3.0", "https://plugins.example.com/shelf-1.3.0.fpplugin", "sha256:bb"), &shown));
        assert!(!same_release(&entry("1.2.0", "https://elsewhere.example.net/shelf-1.2.0.fpplugin", "sha256:aa"), &shown));
        assert!(!same_release(&entry("1.2.0", "https://plugins.example.com/shelf-1.2.0.fpplugin", "sha256:cc"), &shown));
        let changed = Failure::new(Kind::CatalogChanged { id: "org.example.shelf".into() }, "x");
        assert_eq!(changed.wire(), r#"plugin-failure:{"kind":"catalogChanged","id":"org.example.shelf"}"#);
    }
}
