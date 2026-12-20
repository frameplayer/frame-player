//! The two native modules of plugins, on both platforms.
//!
//! `native:plugins` is the page's: the list, the installation, the viewer's decisions, the code to
//! run. `native:pluginapi` is the one native module a plugin's isolate is granted: its stores and its
//! secrets. Each refuses the other's callers, whatever the page granted: a native module is granted
//! whole, so a mistake in one list there would otherwise hand every plugin the switches of all.
//!
//! **Who is asking comes from Skathi, never from an argument.** The page names an isolate after its
//! plugin's id and the hash of the files it runs (`<id>#<hash>`, `instanceName` in `grants.ts`),
//! [`skathi::Caller`] carries that name, and the record of that plugin (`plugins::Store`) is asked on
//! every call ([`plugins::Who`]): a plugin switched off a moment ago has nothing left here even while its
//! isolate still runs, and neither has old code whose files an update in another player replaced.
//!
//! Everything else touches the disk or the system's secret store, so it is a `#[task]`. A keychain
//! that prompts (a development build) holds one of Skathi's four workers until it is answered. What waits
//! on a server (a link's download, the catalog's card) is started instead: the function takes a number,
//! runs on the network runtime and is answered by the module's `done` event, `{id, ok, value | error}`,
//! as `native:catalog` answers (`host/plugins.ts` turns the pair into a promise).
use std::collections::BTreeMap;
use std::path::Path;
use std::future::Future;
use std::sync::{Once, OnceLock};
use std::time::Duration;

use reqwest::Url;
use serde::Serialize;
use serde_json::Value;

use crate::plugins::{self, manifest::Permission, state::Level, Store};

fn value<T: Serialize>(of: T) -> Value {
    serde_json::to_value(of).unwrap_or(Value::Null)
}

fn page_only(caller: &skathi::Caller) -> Result<Store, String> {
    match caller {
        skathi::Caller::App => Ok(Store::of_app()),
        skathi::Caller::Isolate { .. } => Err("native:plugins is the player's own".into()),
    }
}

/// The store, and the isolate's name: `<id>#<hash of the files it runs>`, read by [`plugins::Who::instance`].
fn plugin(caller: skathi::Caller) -> Result<(Store, String), String> {
    match caller {
        skathi::Caller::Isolate { name, .. } => Ok((Store::of_app(), name)),
        skathi::Caller::App => Err("native:pluginapi is for plugins".into()),
    }
}

/// A word of the API as its type reads it: `"process"`, `"storage.synced"`.
fn word<T: serde::de::DeserializeOwned>(text: String) -> Result<T, String> {
    serde_json::from_value(Value::String(text)).map_err(|e| e.to_string())
}

/// A consent sheet's switches, by the permissions' names. One name that is not a permission refuses the call.
fn choice(give: Vec<String>, refuse: Vec<String>) -> Result<plugins::Choice, String> {
    let words = |names: Vec<String>| names.into_iter().map(word).collect::<Result<Vec<_>, _>>();
    Ok(plugins::Choice { give: words(give)?, refuse: words(refuse)?, on: false })
}

/// Deletes a partition, or empties it while something holds it. A file held for a moment is waited for,
/// as in `plugins::disk`. Until it is done, nothing is put under the id (`Store::drop_partition`).
pub fn drop_partition(id: &str) -> Result<(), String> {
    skathi::isolate_partition(id).and_then(|partition| {
        for _ in 0..9 {
            if partition.delete().is_ok() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        partition.delete().or_else(|_| partition.clear(None))
    })
}

/// Deletes the partitions of plugins that are not here any more and that no removal is at work on: a
/// state that was lost knew of them. With an unreadable one nothing is known to be gone, and nothing goes.
fn sweep_partitions(store: &Store) {
    let (Ok(kept), Ok(found)) = (store.ids(), skathi::isolate_partitions()) else { return };
    // The list is a first look only: each is asked again in the turn that deletes it, so a plugin installed
    // under the id since keeps its partition.
    for id in found.iter().filter(|id| !kept.contains(*id)) {
        store.drop_orphan_partition(id).unwrap_or_else(|e| eprintln!("[plugins] {id}: its partition is left for later: {e}"));
    }
}

/// A film's cookies as mpv takes them, and each as `name=value`, for the log to be blanked of.
#[derive(Serialize, PartialEq, Eq, Debug)]
struct CookieFile {
    /// A `cookies.txt` in an address of its own (`hex://`): nothing is written to the disk.
    file: String,
    values: Vec<String>,
}

/// The cookies `jar` has for `addresses`, each held to its own host, path and scheme, so that a
/// redirect takes only what is its own along.
///
/// mpv's libcurl keeps to a line as a browser does. FFmpeg, which fetches where mpv has no libcurl, does
/// less: it compares the end of the host's name, with its port when the address has one, and passes over
/// `Secure`. So a line is there once more with the port, and a cookie FFmpeg would take to an address it
/// is not of is left out, and one it would take to a media host that is not among `addresses`, such as a
/// name under a wildcard (`strays_further`: the domain, and whether the cookie is the host's own). What it
/// still gets wrong: a host's own cookie goes to the names under it too, where the script may fetch from them.
/// And of a plain `http:` request sent to a proxy, as a plugin's film is (`plugins::gate`), it holds the
/// cookie's path to the whole address: that is what the path is written as for it.
fn cookie_file(addresses: &[Url], strays_further: impl Fn(&str, bool) -> bool, jar: impl Fn(&str) -> Vec<skathi::HostCookie>) -> Option<CookieFile> {
    let word = |text: &str| !text.contains(';') && text.bytes().all(|b| b.is_ascii_graphic());
    let mut found: Vec<(String, bool, String, skathi::HostCookie)> = Vec::new();
    for address in addresses {
        let Some(host) = address.host_str() else { continue };
        for cookie in jar(address.as_str()) {
            let below = cookie.domain.is_some();
            let domain = cookie.domain.as_deref().unwrap_or(host).trim_start_matches('.').to_ascii_lowercase();
            let path = cookie.path.clone().unwrap_or_else(|| "/".into());
            // FFmpeg reads these names as a cookie's attributes.
            let attribute = ["path", "domain", "expires"].iter().any(|a| cookie.name.eq_ignore_ascii_case(a));
            if cookie.name.is_empty() || attribute || ![&cookie.name, &cookie.value, &path].into_iter().all(|t| word(t)) {
                continue;
            }
            if addresses.iter().any(|to| strays(&domain, cookie.secure, to)) || strays_further(&domain, !below) {
                continue;
            }
            let path = if cfg!(not(windows)) && address.scheme() == "http" { address.origin().ascii_serialization() + &path } else { path };
            let mut domains = vec![domain.trim_matches(['[', ']']).to_string()];
            domains.extend(address.port().map(|port| format!("{domain}:{port}")));
            for domain in domains {
                if !found.iter().any(|(d, _, p, c)| *d == domain && *p == path && c.name == cookie.name) {
                    found.push((domain, below, path.clone(), cookie.clone()));
                }
            }
        }
    }
    // Of two with one name FFmpeg keeps the first here.
    found.sort_by_key(|(domain, _, path, _)| std::cmp::Reverse((domain.len(), path.len())));
    let flag = |on: bool| if on { "TRUE" } else { "FALSE" };
    let lines: String = found
        .iter()
        .map(|(domain, below, path, c)| format!("{domain}\t{}\t{path}\t{}\t0\t{}\t{}\n", flag(*below), flag(c.secure), c.name, c.value))
        .collect();
    (!lines.is_empty()).then(|| CookieFile {
        file: format!("hex://{}", lines.bytes().map(|b| format!("{b:02x}")).collect::<String>()),
        values: found.iter().map(|(.., c)| format!("{}={}", c.name, c.value)).collect::<std::collections::BTreeSet<_>>().into_iter().collect(),
    })
}

/// Whether FFmpeg would take a cookie of `domain` to `to` where it has no business: to a name that only
/// ends in the same letters, or in the clear when it is `Secure`.
fn strays(domain: &str, secure: bool, to: &Url) -> bool {
    let Some(before) = to.host_str().and_then(|host| host.strip_suffix(domain)) else { return false };
    (secure && to.scheme() == "http") || !(before.is_empty() || before.ends_with('.'))
}

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what `done` is sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

/// Work that waits on a network and on FFmpeg, on the network runtime's blocking pool, as a `job`: neither
/// the page's thread nor one of Skathi's workers is held while a plugin's film is read.
async fn blocking<T, F>(work: F) -> Result<Value, String>
where
    T: Serialize + Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    crate::net_runtime::spawn_blocking(work).await.map_err(|e| format!("internal error: {e}"))?.map(value)
}

/// Runs `work` on the network runtime and answers the page's call `id` with the `done` event; dropped
/// while no page listens (a reload: the page that asked is gone with its promise).
fn job<F>(id: f64, work: F)
where
    F: Future<Output = Result<Value, String>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        // A task of its own, so that a panic is an answer rather than a promise waited on forever.
        let result = crate::net_runtime::spawn(work).await.unwrap_or_else(|e| {
            eprintln!("[plugins] a call panicked: {e}");
            Err(format!("internal error: {e}"))
        });
        let answer = match result {
            Ok(value) => serde_json::json!({ "id": id, "ok": true, "value": value }),
            Err(error) => serde_json::json!({ "id": id, "ok": false, "error": error }),
        };
        if let Some(ui) = UI.get() {
            let _ = ui.emit_to("plugins", "done", &answer);
        }
    });
}

#[derive(Default)]
pub struct PluginsModule;

#[skathi::module(events(done = Value))]
impl PluginsModule {
    /// Every plugin, as `plugins::Info`; an error while the state cannot be read.
    #[task]
    pub fn list(&self, caller: skathi::Caller) -> Result<Value, String> {
        let store = page_only(&caller)?;
        static SWEPT: Once = Once::new();
        SWEPT.call_once(|| {
            crate::logs::blank_last_run();
            store.tidy();
            sweep_partitions(&store);
        });
        store.list().map(value)
    }

    /// The package at `path` (a `.fpplugin` file or a folder), looked at and not installed:
    /// `{plugin, installed, incumbent}`.
    #[task]
    pub fn inspect(&self, caller: skathi::Caller, path: String) -> Result<Value, String> {
        page_only(&caller)?.inspect(Path::new(&path)).map(value)
    }

    /// Installs the package at `path` if it is still the one inspected (`hash`) and the plugin it replaces
    /// is still as the inspection showed it (`incumbent`), with the sheet's switches of optional
    /// permissions: those it `give`s and those it `refuse`s. `on`: a new plugin is installed switched on.
    #[task]
    #[allow(clippy::too_many_arguments)]
    pub fn install(&self, caller: skathi::Caller, path: String, hash: String, incumbent: String, give: Vec<String>, refuse: Vec<String>, on: bool) -> Result<Value, String> {
        page_only(&caller)?.install(Path::new(&path), &hash, &incumbent, &plugins::Choice { on, ..choice(give, refuse)? }).map(value)
    }

    /// Downloads the package a link named, after the viewer's press: HTTPS to public addresses only, at
    /// most 16 MiB, refused unless its files have `hash` (`sha256:<hex>`). `{ticket, plugin, installed,
    /// catalog, url}`, for the consent sheet; nothing is installed (`plugins::fetch`). Answered as `done`
    /// for `job`.
    pub fn fetch_link(&self, caller: skathi::Caller, job_id: f64, url: String, hash: String) -> Result<(), String> {
        let store = page_only(&caller)?;
        job(job_id, async move { plugins::fetch::fetch(&store, plugins::fetch::Ask::Link { url, hash }).await.map(value) });
        Ok(())
    }

    /// The same for `?github=<owner>/<repository>`: the plugin in the repository's latest release, which
    /// GitHub's API is asked for now, held to the size and the digest GitHub gives (`plugins::github`).
    pub fn fetch_github(&self, caller: skathi::Caller, job_id: f64, repository: String) -> Result<(), String> {
        let store = page_only(&caller)?;
        job(job_id, async move { plugins::fetch::fetch(&store, plugins::fetch::Ask::Github { repository }).await.map(value) });
        Ok(())
    }

    /// The same for `?catalog=<id>`: the address, the size and the hash are the signed index's, and still
    /// those of the release the first question showed (`hash`, `package`, from `catalog_card`); a later
    /// index's other release is refused before anything is downloaded (`catalogChanged`).
    pub fn fetch_catalog(&self, caller: skathi::Caller, job_id: f64, id: String, hash: String, package: String) -> Result<(), String> {
        let store = page_only(&caller)?;
        let shown = plugins::fetch::Shown { hash, package };
        job(job_id, async move { plugins::fetch::fetch(&store, plugins::fetch::Ask::Catalog { id, shown }).await.map(value) });
        Ok(())
    }

    /// What the signed index says of the plugin `id`, and its icon and its author's picture from beside the index: the
    /// first question of a `?catalog=<id>` link. Nothing but the site is asked (`plugins::index::card`).
    pub fn catalog_card(&self, caller: skathi::Caller, job_id: f64, id: String) -> Result<(), String> {
        page_only(&caller)?;
        job(job_id, async move { plugins::index::card(&id).await.map_err(String::from) });
        Ok(())
    }

    /// The installed plugins the signed index lists a later release of: `[{id, version, installed, package,
    /// hash}]`. Asks the site for the whole index and names no plugin (`plugins::index::updates`).
    pub fn catalog_updates(&self, caller: skathi::Caller, job_id: f64) -> Result<(), String> {
        let store = page_only(&caller)?;
        job(job_id, async move { plugins::index::updates(&store).await.map(value) });
        Ok(())
    }

    /// Installs a download whose sheet the viewer confirmed (`hash`), switched off when new, with the
    /// sheet's switches of optional permissions: those it `give`s and those it `refuse`s. `on`: a new plugin is installed switched on.
    #[task]
    pub fn install_fetched(&self, caller: skathi::Caller, ticket: String, hash: String, give: Vec<String>, refuse: Vec<String>, on: bool) -> Result<Value, String> {
        let store = page_only(&caller)?;
        let choice = plugins::Choice { on, ..choice(give, refuse)? };
        plugins::fetch::install(&store, &ticket, &hash, &choice).map(value)
    }

    /// The viewer said no: the download is deleted.
    #[task]
    pub fn forget_fetched(&self, caller: skathi::Caller, ticket: String) -> Result<(), String> {
        page_only(&caller)?;
        plugins::fetch::forget(&ticket);
        Ok(())
    }

    /// Runs a plugin from its author's folder (developer mode).
    #[task]
    pub fn dev_folder(&self, caller: skathi::Caller, path: String) -> Result<Value, String> {
        page_only(&caller)?.dev_folder(Path::new(&path)).map(value)
    }

    /// What `fp-plugin dev` registered for developer mode (`plugins::dev_links`): `[{id, path, build, known}]`,
    /// `known` being `on`, `off` or `no` (the record does not run this plugin from this folder).
    #[task]
    pub fn dev_links(&self, caller: skathi::Caller) -> Result<Value, String> {
        page_only(&caller)?.dev_links().map(value)
    }

    /// Developer mode's own `dev_folder`, bound to the registration's id: `reload` (a new build, no question)
    /// only while the record runs it from this folder, switched on.
    #[task]
    pub fn dev_link(&self, caller: skathi::Caller, id: String, path: String, reload: bool) -> Result<Value, String> {
        let how = if reload { plugins::DevLink::Reload } else { plugins::DevLink::Accept };
        page_only(&caller)?.dev_link(Path::new(&path), &id, how).map(value)
    }

    /// Switches a plugin on (approving the files `hash` names, with the sheet's switches of optional
    /// permissions) or off.
    #[task]
    pub fn set_enabled(&self, caller: skathi::Caller, id: String, on: bool, hash: String, give: Vec<String>, refuse: Vec<String>) -> Result<Value, String> {
        page_only(&caller)?.set_enabled(&id, on, &hash, &choice(give, refuse)?).map(value)
    }

    /// `vm` or `process`, for the next isolate.
    #[task]
    pub fn set_level(&self, caller: skathi::Caller, id: String, level: String) -> Result<(), String> {
        page_only(&caller)?.set_level(&id, word::<Level>(level)?)
    }

    /// The viewer's answer about an optional permission.
    #[task]
    pub fn set_permission(&self, caller: skathi::Caller, id: String, permission: String, on: bool) -> Result<(), String> {
        page_only(&caller)?.set_permission(&id, word::<Permission>(permission)?, on)
    }

    /// Removes a plugin with its stores, its secrets, its grants and its partition. The page has
    /// ended its isolate first. A partition somebody holds does not keep the plugin: it goes later, and
    /// before anything else has the id.
    #[task]
    pub fn remove(&self, caller: skathi::Caller, id: String) -> Result<(), String> {
        page_only(&caller)?.remove(&id)
    }

    /// The code of a plugin that is on: `{main, locales, hash}`.
    #[task]
    pub fn source(&self, caller: skathi::Caller, id: String) -> Result<Value, String> {
        page_only(&caller)?.source(&id).map(value)
    }

    /// Grants a plugin an address the viewer agreed to; the addresses it has afterwards. For a name,
    /// `addresses` are those of the viewer's network it was shown to lead to (`privateAddresses`).
    #[task]
    pub fn grant_origin(&self, caller: skathi::Caller, id: String, address: String, addresses: Vec<String>) -> Result<Vec<String>, String> {
        page_only(&caller)?.grant_origin(&id, &address, &addresses)
    }

    /// What the name of `origin` resolves to on this network that is a private address, in digits; nothing
    /// for digits. The viewer is shown them before the name may lead there. Started: the system's
    /// resolver can wait as long as it likes, so the lookup runs on the host's blocking pool, never on a
    /// worker of Skathi's, and the answer is the `done` event.
    pub fn private_addresses(&self, caller: skathi::Caller, job_id: f64, origin: String) -> Result<(), String> {
        page_only(&caller)?;
        job(job_id, async move {
            let found = crate::net_runtime::spawn_blocking(move || plugins::Store::private_addresses(&origin)).await.map_err(|e| e.to_string())??;
            Ok(value(found))
        });
        Ok(())
    }

    /// The certificate the viewer accepted for a granted `https` origin: its SHA-256 fingerprint.
    #[task]
    pub fn pin_origin(&self, caller: skathi::Caller, id: String, origin: String, fingerprint: String) -> Result<(), String> {
        page_only(&caller)?.pin_origin(&id, &origin, &fingerprint)
    }

    #[task]
    pub fn revoke_origin(&self, caller: skathi::Caller, id: String, origin: String) -> Result<Vec<String>, String> {
        page_only(&caller)?.revoke_origin(&id, &origin)
    }

    /// The plugin's own session for mpv to open `url` with, and to go on with to `others` (redirects,
    /// segments): `{file, values}`, or null for none. `others` the player may not load for it are left out.
    #[task]
    pub fn film_cookies(&self, caller: skathi::Caller, id: String, url: String, others: Vec<String>) -> Result<Option<Value>, String> {
        let store = page_only(&caller)?;
        store.player_may_load(&id, &url)?;
        let others = others.into_iter().filter(|address| store.player_may_load(&id, address).is_ok());
        let addresses: Vec<Url> = std::iter::once(url.clone()).chain(others).filter_map(|a| Url::parse(&a).ok()).collect();
        let jar = skathi::isolate_partition(&id)?.cookies;
        let access = store.load_access(&id)?;
        Ok(cookie_file(&addresses, |domain, own| access.strays_to_media(domain, own), |address| jar.get_all(address)).map(value))
    }

    /// Where the plugin's pictures are asked for (`plugins::gate`): the picture's address follows,
    /// percent-encoded.
    #[task]
    pub fn pictures(&self, caller: skathi::Caller, id: String) -> Result<String, String> {
        plugins::gate::pictures(&page_only(&caller)?, &id)
    }

    /// The proxy one film of the plugin's is opened through, for mpv's `http-proxy`.
    #[task]
    pub fn film_proxy(&self, caller: skathi::Caller, id: String) -> Result<String, String> {
        let store = page_only(&caller)?;
        crate::logs::plugin_film_opens()?;
        plugins::gate::film(&store, &id)
    }

    /// Blanks in mpv's log what a plugin's film carried (`values`, and its `url`) and every address
    /// written since a plugin's film was first opened.
    #[task]
    pub fn blank_log(&self, caller: skathi::Caller, mut values: Vec<String>, url: String) -> Result<(), String> {
        page_only(&caller)?;
        values.push(url);
        crate::logs::blank_in_mpv_log(&values)
    }

    /// Why pictures and films of the plugin's were refused since the last time this was asked.
    #[task]
    pub fn refusals(&self, caller: skathi::Caller, id: String) -> Result<Vec<String>, String> {
        page_only(&caller)?;
        Ok(plugins::gate::take_notes(&id))
    }

    /// The opening (`kind` `intro`) or the closing credits (`credits`) of a plugin's film, by its sound shared
    /// with another episode of the same plugin (`others`, tried in order for the credits, the first alone for the
    /// opening): `{start, end}` or null, as the `done` event of `id`. Each film is `{plugin, reference, address,
    /// headers}`; only the minutes each search needs are read, through the gate, within its budget.
    pub fn skip_find(&self, caller: skathi::Caller, id: f64, kind: String, film: Value, others: Value) -> Result<(), String> {
        page_only(&caller)?;
        let film: plugins::remote::Film = serde_json::from_value(film).map_err(|e| format!("film: {e}"))?;
        let others: Vec<plugins::remote::Film> = serde_json::from_value(others).map_err(|e| format!("others: {e}"))?;
        if others.iter().any(|other| other.plugin != film.plugin) {
            return Err("a film is compared only with another of its own plugin".into());
        }
        let prefix = format!("plugin://{}/", film.plugin);
        if !std::iter::once(&film).chain(&others).all(|f| f.reference.starts_with(&prefix)) {
            return Err("a film is kept under its own plugin's reference".into());
        }
        match kind.as_str() {
            "intro" => job(id, blocking(move || match others.first() {
                Some(other) => crate::intro::intro_find_films(&film, other),
                None => Ok(None),
            })),
            "credits" => job(id, blocking(move || crate::credits::credits_find_films(&film, &others))),
            _ => return Err(format!("no search called {kind}")),
        }
        Ok(())
    }

    /// What this build decodes: `{video, audio, subtitle}`, FFmpeg's codec names.
    #[task]
    pub fn capabilities(&self, caller: skathi::Caller) -> Result<Value, String> {
        page_only(&caller)?;
        Ok(value(plugins::capabilities()))
    }
}

#[derive(Default)]
pub struct PluginApiModule;

#[skathi::module]
impl PluginApiModule {
    /// The text kept under `key`; null for none. `synced`: the store meant for every device.
    #[task]
    pub fn store_get(&self, caller: skathi::Caller, synced: bool, key: String) -> Result<Option<String>, String> {
        let (store, name) = plugin(caller)?;
        store.store_get(plugins::Who::instance(&name)?, synced, &key)
    }

    #[task]
    pub fn store_set(&self, caller: skathi::Caller, synced: bool, key: String, value: String) -> Result<(), String> {
        let (store, name) = plugin(caller)?;
        store.store_set(plugins::Who::instance(&name)?, synced, &key, value)
    }

    #[task]
    pub fn store_remove(&self, caller: skathi::Caller, synced: bool, key: String) -> Result<(), String> {
        let (store, name) = plugin(caller)?;
        store.store_remove(plugins::Who::instance(&name)?, synced, &key)
    }

    #[task]
    pub fn store_all(&self, caller: skathi::Caller, synced: bool) -> Result<BTreeMap<String, String>, String> {
        let (store, name) = plugin(caller)?;
        store.store_all(plugins::Who::instance(&name)?, synced)
    }

    #[task]
    pub fn secret_get(&self, caller: skathi::Caller, key: String) -> Result<Option<String>, String> {
        let (store, name) = plugin(caller)?;
        store.secret_get(plugins::Who::instance(&name)?, &key)
    }

    #[task]
    pub fn secret_set(&self, caller: skathi::Caller, key: String, value: String) -> Result<(), String> {
        let (store, name) = plugin(caller)?;
        store.secret_set(plugins::Who::instance(&name)?, &key, &value)
    }

    #[task]
    pub fn secret_remove(&self, caller: skathi::Caller, key: String) -> Result<(), String> {
        let (store, name) = plugin(caller)?;
        store.secret_remove(plugins::Who::instance(&name)?, &key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_module_refuses_the_others_callers() {
        let isolate = || skathi::Caller::Isolate { id: 1, name: "org.example.shelf".into() };
        assert!(page_only(&skathi::Caller::App).is_ok());
        assert!(page_only(&isolate()).is_err());
        assert!(plugin(skathi::Caller::App).is_err());
        assert_eq!(plugin(isolate()).unwrap().1, "org.example.shelf");
    }

    #[test]
    fn a_word_is_its_types_or_an_error() {
        assert_eq!(word::<Level>("process".into()), Ok(Level::Process));
        assert_eq!(word::<Permission>("storage.synced".into()), Ok(Permission::StorageSynced));
        assert!(word::<Level>("realm".into()).is_err());
    }

    fn cookie(name: &str, value: &str, domain: Option<&str>, path: &str, secure: bool) -> skathi::HostCookie {
        skathi::HostCookie {
            url: String::new(),
            name: name.into(),
            value: value.into(),
            domain: domain.map(str::to_string),
            path: Some(path.into()),
            secure,
            http_only: true,
            same_site: skathi::SameSite::Lax,
            expires: None,
        }
    }

    /// The lines mpv reads, of a jar given as what each address has in it.
    fn lines(jar: &[(&str, skathi::HostCookie)]) -> Vec<String> {
        let mut addresses: Vec<Url> = Vec::new();
        for url in jar.iter().map(|(address, _)| Url::parse(address).unwrap()) {
            if !addresses.contains(&url) {
                addresses.push(url);
            }
        }
        let of = |address: &str| jar.iter().filter(|(a, c)| *a == address && !c.name.starts_with('-')).map(|(_, c)| c.clone()).collect();
        let Some(CookieFile { file, .. }) = cookie_file(&addresses, |_, _| false, of) else { return Vec::new() };
        let hex = file.strip_prefix("hex://").unwrap();
        let bytes = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        String::from_utf8(bytes).unwrap().lines().map(|l| l.replace('\t', " ")).collect()
    }

    #[test]
    fn a_films_cookies_are_each_its_own_hosts() {
        let film = "https://media.example.org/films/1.mkv";
        let cdn = "https://cdn.example.net/";
        assert_eq!(
            lines(&[
                (film, cookie("sid", "a1", None, "/", true)),
                (film, cookie("all", "b", Some("example.org"), "/films", false)),
                (cdn, cookie("sid", "c", None, "/", false)),
            ]),
            [
                "media.example.org FALSE / TRUE 0 sid a1",
                "cdn.example.net FALSE / FALSE 0 sid c",
                "example.org TRUE /films FALSE 0 all b",
            ],
        );
        assert_eq!(cookie_file(&[Url::parse(film).unwrap()], |_, _| false, |_| Vec::new()), None);
    }

    /// The session of the API stays with it: FFmpeg would take it to every name under the API's.
    #[test]
    fn a_cookie_ffmpeg_would_take_to_a_media_host_is_left_out() {
        let film = [Url::parse("https://cdn.example.net/1.mkv").unwrap(), Url::parse("https://example.com/").unwrap()];
        let jar = |address: &str| if address.contains("example.com") { vec![cookie("sid", "a", None, "/", true), cookie("all", "b", Some("example.com"), "/", true)] } else { vec![] };
        let values = |strays: &dyn Fn(&str, bool) -> bool| cookie_file(&film, strays, jar).map(|f| f.values).unwrap_or_default();
        assert_eq!(values(&|_, _| false), ["all=b", "sid=a"]);
        assert_eq!(values(&|domain, own| domain == "example.com" && own), ["all=b"], "the one meant for every name under it stays");
    }

    /// FFmpeg asks a proxy for the whole address, and looks for the cookie's path at its beginning.
    #[test]
    fn a_films_cookie_is_found_at_a_port_and_through_the_proxy() {
        let [first, second] = if cfg!(windows) { ["", ""] } else { ["http://192.168.1.20:8420", "http://[fd00::1]:8420"] };
        assert_eq!(
            lines(&[("http://192.168.1.20:8420/1.mkv", cookie("sid", "a", None, "/", false)), ("http://[fd00::1]:8420/", cookie("sid", "b", None, "/", false))]),
            [
                format!("192.168.1.20:8420 FALSE {first}/ FALSE 0 sid a"),
                format!("[fd00::1]:8420 FALSE {second}/ FALSE 0 sid b"),
                format!("192.168.1.20 FALSE {first}/ FALSE 0 sid a"),
                format!("fd00::1 FALSE {second}/ FALSE 0 sid b"),
            ],
        );
    }

    #[test]
    fn a_films_cookie_that_would_stray_is_left_out() {
        let none = || cookie("-", "", None, "/", false);
        let sid = |secure| cookie("sid", "a", None, "/", secure);
        let film = "https://a.example/1.mkv";
        // A name that ends in the same letters, and the same host in the clear.
        assert!(lines(&[(film, sid(false)), ("https://b-a.example/", none())]).is_empty());
        assert!(lines(&[(film, sid(true)), ("http://a.example/", none())]).is_empty());
        assert_eq!(lines(&[(film, sid(false)), ("http://a.example/", none())]).len(), 1);
        assert_eq!(lines(&[(film, sid(false)), ("https://sub.a.example/", none())]).len(), 1);
        // What would end its line, or be read as something else.
        for (name, value) in [("sid", "a\tb"), ("sid", "a;b"), ("sid", "a\nb"), ("path", "/x"), ("", "a")] {
            assert!(lines(&[(film, cookie(name, value, None, "/", false))]).is_empty(), "{name}={value:?}");
        }
    }
}
