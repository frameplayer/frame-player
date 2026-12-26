//! Subtitle search and download through the OpenSubtitles REST API, as the live API answers rather
//! than as it is documented:
//!
//! - 5 requests a second (`/login`: 1), so a search may make a second request.
//! - Searching has no quota, downloading does: 5 a day per IP with no account, 10–1000 with one.
//!   Signing in raises the ceiling and unlocks nothing.
//! - Only `moviehash_match` says "this is for your exact file"; a text query is fuzzy.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

const API: &str = "https://api.opensubtitles.com/api/v1";
const TIMEOUT: Duration = Duration::from_secs(15);

/// The build's version (`FP_VERSION`), as the API asks; the crate's without one.
fn user_agent() -> String {
    format!("FramePlayer v{}", option_env!("FP_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")))
}

/// One client for every conversation with the API and its download links. HTTPS only, redirects
/// included: the requests carry the key and the account's token, and the answers are files mpv opens.
fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(user_agent())
            .timeout(TIMEOUT)
            .https_only(true)
            .build()
            .unwrap_or_else(|_| reqwest::Client::builder().https_only(true).build().unwrap_or_default())
    })
}

/// `work` on the blocking pool: the keychain (which may prompt) and the disk.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    crate::net_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

/// The application's API key; OpenSubtitles bans apps whose users register their own. Shipped with
/// the binary, it is no secret, so it can be replaced without a release:
///
/// 1. `<data folder>/opensubtitles.key`, since a leaked key may be revoked for everyone at once.
/// 2. `src-skathi/.opensubtitles-key`, the developer's, debug builds only; never in the repository.
/// 3. Compiled in from the CI secret (`FP_OPENSUBTITLES_KEY`): what a release carries.
fn api_key() -> Option<String> {
    let dev = cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".opensubtitles-key"));
    key_from(&crate::commands::data_dir(), dev.as_deref(), option_env!("FP_OPENSUBTITLES_KEY"))
}

fn key_from(data: &Path, dev: Option<&Path>, built_in: Option<&str>) -> Option<String> {
    let cleaned = |s: &str| {
        let s = s.trim();
        (!s.is_empty()).then(|| s.to_string())
    };
    let read = |path: &Path| std::fs::read_to_string(path).ok().and_then(|k| cleaned(&k));
    read(&data.join("opensubtitles.key"))
        .or_else(|| dev.and_then(read))
        .or_else(|| built_in.and_then(cleaned))
}

const NO_KEY: &str = "no API key";

#[derive(serde::Serialize, Debug)]
pub struct SubtitleHit {
    file_id: i64,
    file_name: String,
    language: String,
    release: String,
    /// The film or episode this belongs to, as OpenSubtitles knows it.
    movie: String,
    year: Option<i64>,
    /// For an episode: the series, and which episode. The title alone is often just "Episode 3".
    parent: String,
    season: Option<i64>,
    episode: Option<i64>,
    /// TMDB's ids of the film, or of an episode's series (`parent_tmdb_id`): for a hash match the
    /// start screen's cover takes them without a search of its own.
    tmdb_id: Option<i64>,
    parent_tmdb_id: Option<i64>,
    /// `Movie`, `Episode` or `Tvshow`, as the API writes it.
    feature_type: String,
    downloads: i64,
    /// Matched by the file's own hash — the same release, already in sync.
    hash_match: bool,
    hearing_impaired: bool,
    from_trusted: bool,
    /// Machine output: shown, since for a rare language it may be all there is.
    ai_translated: bool,
    fps: Option<f64>,
    uploader: String,
}

#[derive(serde::Serialize, Debug)]
pub struct SearchResult {
    items: Vec<SubtitleHit>,
    /// `"hash"`: matches for this exact file; `"title"`: not. Derived from the results, not from
    /// the request: the API answers a hash together with a query with the union of both.
    match_kind: &'static str,
    /// The file's hash was looked up and matched nothing, which the panel says.
    hash_tried: bool,
    /// The file is in a private folder, and its hash names what is being watched.
    hash_blocked: bool,
    total: i64,
}

fn parse_hits(body: &Value) -> Vec<SubtitleHit> {
    let Some(data) = body.get("data").and_then(|d| d.as_array()) else {
        return Vec::new();
    };
    data.iter()
        .filter_map(|item| {
            let a = item.get("attributes")?;
            // A second file is the second half of a multi-CD release, not an alternative.
            let file = a.get("files")?.as_array()?.first()?;
            let feature = a.get("feature_details");
            let name = |v: Option<&Value>, k: &str| {
                v.and_then(|v| v.get(k)).and_then(|v| v.as_str()).unwrap_or_default().to_string()
            };
            let flag = |k: &str| a.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
            let number = |k: &str| feature.and_then(|f| f.get(k)).and_then(|v| v.as_i64());
            Some(SubtitleHit {
                file_id: file.get("file_id")?.as_i64()?,
                file_name: name(Some(file), "file_name"),
                language: name(Some(a), "language"),
                release: name(Some(a), "release"),
                movie: {
                    let title = name(feature, "movie_name");
                    if title.is_empty() {
                        name(feature, "title")
                    } else {
                        title
                    }
                },
                year: number("year"),
                parent: name(feature, "parent_title"),
                season: number("season_number"),
                episode: number("episode_number"),
                tmdb_id: number("tmdb_id").filter(|id| *id > 0),
                parent_tmdb_id: number("parent_tmdb_id").filter(|id| *id > 0),
                feature_type: name(feature, "feature_type"),
                downloads: a.get("download_count").and_then(|v| v.as_i64()).unwrap_or(0),
                hash_match: flag("moviehash_match"),
                hearing_impaired: flag("hearing_impaired"),
                from_trusted: flag("from_trusted"),
                ai_translated: flag("ai_translated") || flag("machine_translated"),
                fps: a.get("fps").and_then(|v| v.as_f64()).filter(|f| *f > 0.0),
                uploader: name(a.get("uploader"), "name"),
            })
        })
        .collect()
}

/// A failed request, kept structured until the last moment. A spent daily allowance is HTTP 406,
/// with a `message` and `reset_time`; the rate limit is another thing and must not be taken for it.
#[derive(Debug)]
struct ApiFailure {
    status: u16,
    /// The API's own words when it has any, often with when the quota renews.
    message: String,
    reset: Option<String>,
}

impl ApiFailure {
    fn is_quota(&self) -> bool {
        self.status == 406
    }
}

/// For the paths that still speak in strings.
impl From<ApiFailure> for String {
    fn from(failure: ApiFailure) -> Self {
        if failure.message.is_empty() {
            failure.status.to_string()
        } else {
            format!("{}: {}", failure.status, failure.message)
        }
    }
}

/// What the page is told. `kind` is what the download's handler branches on: a spent quota has a
/// way out (wait, or sign in).
#[derive(Debug, PartialEq)]
pub struct SubsError {
    pub kind: &'static str,
    pub message: String,
    pub reset: Option<String>,
}

impl From<ApiFailure> for SubsError {
    fn from(failure: ApiFailure) -> Self {
        SubsError {
            kind: if failure.is_quota() { "quota" } else { "other" },
            reset: failure.reset.clone(),
            message: String::from(failure),
        }
    }
}

impl From<String> for SubsError {
    fn from(message: String) -> Self {
        SubsError { kind: "other", message, reset: None }
    }
}

impl From<&str> for SubsError {
    fn from(message: &str) -> Self {
        SubsError::from(message.to_string())
    }
}

/// A failure of ours rather than the server's — no status, no reset time.
fn local_failure(message: String) -> ApiFailure {
    ApiFailure { status: 0, message, reset: None }
}

/// The API's own reason (`message` or `errors`) when there is one.
fn api_error(status: u16, body: &str) -> ApiFailure {
    let parsed = serde_json::from_str::<Value>(body).ok();
    let text = |v: &Value, key: &str| v.get(key).and_then(|m| m.as_str()).map(|s| s.trim().to_string());
    let message = parsed
        .as_ref()
        .and_then(|v| {
            text(v, "message").or_else(|| {
                let errors = v.get("errors")?.as_array()?;
                let joined: Vec<_> = errors.iter().filter_map(|e| e.as_str()).collect();
                (!joined.is_empty()).then(|| joined.join("; "))
            })
        })
        .unwrap_or_default();
    ApiFailure { status, message, reset: parsed.as_ref().and_then(|v| text(v, "reset_time")) }
}

/// The answer's body as JSON, or the API's refusal.
async fn read_json(response: reqwest::Response) -> Result<Value, ApiFailure> {
    let status = response.status();
    let body = response.text().await.map_err(|e| local_failure(e.to_string()))?;
    if !status.is_success() {
        return Err(api_error(status.as_u16(), &body));
    }
    serde_json::from_str(&body).map_err(|e| local_failure(e.to_string()))
}

async fn get_json(key: &str, params: &[(&str, String)]) -> Result<Value, ApiFailure> {
    let url = reqwest::Url::parse_with_params(&format!("{API}/subtitles"), params)
        .map_err(|e| local_failure(e.to_string()))?;
    let response = http()
        .get(url)
        .header("Api-Key", key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| local_failure(e.to_string()))?;
    read_json(response).await
}

async fn post_json(key: &str, base: &str, path: &str, token: Option<&str>, body: &Value) -> Result<Value, ApiFailure> {
    let mut request = http()
        .post(format!("{base}{path}"))
        .header("Api-Key", key)
        .header("Accept", "application/json")
        .json(body);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = request.send().await.map_err(|e| local_failure(e.to_string()))?;
    read_json(response).await
}

/// What the page searches by.
#[derive(serde::Deserialize, Default)]
pub struct SearchQuery {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub languages: String,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
}

/// The request by the file's hash: that alone, with `moviehash_match=only`.
fn hash_params(languages: &str, hash: u64) -> Vec<(&'static str, String)> {
    let mut params = language_param(languages);
    params.push(("moviehash", format!("{hash:016x}")));
    // `only` drops anything that is not a match for this file.
    params.push(("moviehash_match", "only".into()));
    params
}

/// The request by the typed title.
fn title_params(languages: &str, query: &str, season: Option<i64>, episode: Option<i64>) -> Vec<(&'static str, String)> {
    let mut params = language_param(languages);
    params.push(("query", query.to_string()));
    // The numbers are what reach a series: "the day of the jackal" alone returns the 1973 film.
    // `year` is no substitute; the API answers it with unrelated films.
    if let (Some(season), Some(episode)) = (season, episode) {
        params.push(("season_number", season.to_string()));
        params.push(("episode_number", episode.to_string()));
    }
    params
}

/// Empty means "any" and has to be absent: `languages=` is a malformed value.
fn language_param(languages: &str) -> Vec<(&'static str, String)> {
    if languages.is_empty() {
        Vec::new()
    } else {
        vec![("languages", languages.to_string())]
    }
}

/// `"hash"` when any result is a match for the file, whatever was asked.
fn match_kind(items: &[SubtitleHit]) -> &'static str {
    if items.iter().any(|i| i.hash_match) {
        "hash"
    } else {
        "title"
    }
}

/// Only the hits flagged as a match, whatever `moviehash_match=only` was supposed to leave out.
fn hash_hits(body: &Value) -> (Vec<SubtitleHit>, i64) {
    let mut items = parse_hits(body);
    let all = items.len();
    items.retain(|i| i.hash_match);
    items.sort_by_key(|i| std::cmp::Reverse(i.downloads));
    let total = if items.len() == all { body.get("total_count").and_then(|v| v.as_i64()).unwrap_or(0) } else { items.len() as i64 };
    (items, total)
}

/// Search by the file's hash, by a typed query, or both. No hash is sent for a file in a private
/// folder: it names what is being watched to a third party. A typed query is the viewer's own words
/// and stays available there.
pub async fn subs_search(q: SearchQuery) -> Result<SearchResult, SubsError> {
    let key = api_key().ok_or(NO_KEY)?;

    let local = q.path.filter(|p| !p.contains("://"));
    let hash_blocked = local.as_deref().is_some_and(crate::thumbs::is_private);
    let hash = match local {
        Some(p) if !hash_blocked => blocking(move || crate::commands::movie_hash(Path::new(&p)).ok().map(|(h, _)| h))
            .await
            .ok()
            .flatten(),
        _ => None,
    };

    let query = q.query.map(|q| q.trim().to_string()).filter(|q| !q.is_empty());
    if hash.is_none() && query.is_none() {
        return Err("nothing to search by".into());
    }

    // Two requests, never one with both: the API would return the union, and nothing would tell
    // which hits are for this file.
    let mut hash_tried = false;
    if let Some(h) = hash {
        hash_tried = true;
        let body = get_json(&key, &hash_params(&q.languages, h)).await?;
        let (items, total) = hash_hits(&body);
        if !items.is_empty() {
            return Ok(SearchResult { match_kind: match_kind(&items), items, hash_tried, hash_blocked, total });
        }
    }

    // Nothing for this exact file, the normal case: the title is the fallback, and the page is told
    // so.
    let Some(text) = query else {
        return Ok(SearchResult { items: Vec::new(), match_kind: "hash", hash_tried, hash_blocked, total: 0 });
    };
    let body = get_json(&key, &title_params(&q.languages, &text, q.season, q.episode)).await?;
    let mut items = parse_hits(&body);
    let total = body.get("total_count").and_then(|v| v.as_i64()).unwrap_or(0);

    // The API's relevance puts a documentary about "interstellar" above the film.
    items.sort_by_key(|i| std::cmp::Reverse(i.downloads));

    Ok(SearchResult { match_kind: match_kind(&items), items, hash_tried, hash_blocked, total })
}

// ---- The account ----------------------------------------------------------
//
// The token goes into the system's credential store: it lasts 24 h, has no refresh endpoint and can
// be revoked from the site. The password is stored only when asked for, to renew the token
// silently. Neither ever touches localStorage or a file of ours.

/// The credential store's service: `app.frameplayer2.opensubtitles` (`credentials.rs`), two items.
const STORE: &str = "opensubtitles";
const STORE_SESSION: &str = "session";
const STORE_PASSWORD: &str = "password";

#[derive(Clone, serde::Serialize, serde::Deserialize, Debug, PartialEq)]
struct Session {
    username: String,
    token: String,
    /// A VIP account is answered by a host of its own, named at login; elsewhere it gets an
    /// ordinary account's allowance.
    #[serde(default)]
    base_url: Option<String>,
}

/// `loaded`: the store was read, and a caller during that read waits on the lock. `generation`
/// counts every change, so a renewal or a 401 begun under one session cannot overwrite or clear the
/// one put there since.
struct SessionState {
    loaded: bool,
    session: Option<Session>,
    generation: u64,
}

static STATE: std::sync::Mutex<SessionState> = std::sync::Mutex::new(SessionState { loaded: false, session: None, generation: 0 });

fn state() -> std::sync::MutexGuard<'static, SessionState> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The session and its generation, from memory or, once per run, from the store. Blocking (a macOS
/// keychain read may prompt, with the lock held): run it on the blocking pool.
fn session_now() -> (Option<Session>, u64) {
    let mut st = state();
    if !st.loaded {
        st.session = crate::credentials::get(STORE, STORE_SESSION)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Session>(&raw).ok());
        st.loaded = true;
    }
    (st.session.clone(), st.generation)
}

/// Keeps `session`; `None` and nothing written if the session has changed since generation `from`.
/// Otherwise whether the store took it: a refusal must be reported, since the session then ends
/// with the app.
fn remember_session(session: &Session, from: Option<u64>) -> Option<bool> {
    let mut st = state();
    if from.is_some_and(|g| g != st.generation) {
        return None;
    }
    st.session = Some(session.clone());
    st.loaded = true;
    st.generation += 1;
    let kept = serde_json::to_string(session).is_ok_and(|raw| crate::credentials::set(STORE, STORE_SESSION, &raw).is_ok());
    if !kept {
        // The one stored before must not be what the next launch restores.
        let _ = crate::credentials::delete(STORE, STORE_SESSION);
    }
    Some(kept)
}

/// With `from`, only if it is still that generation's session.
fn forget_session(from: Option<u64>) -> Result<(), String> {
    let mut st = state();
    if from.is_some_and(|g| g != st.generation) {
        return Ok(());
    }
    st.session = None;
    st.loaded = true;
    st.generation += 1;
    crate::credentials::delete(STORE, STORE_SESSION)
}

/// Kept with its account, so one left behind is never sent with another account's name.
#[derive(serde::Serialize, serde::Deserialize)]
struct StoredPassword {
    username: String,
    password: String,
}

fn stored_password(username: &str) -> Option<String> {
    let raw = crate::credentials::get(STORE, STORE_PASSWORD).ok().flatten()?;
    let stored = serde_json::from_str::<StoredPassword>(&raw).ok()?;
    (stored.username == username).then_some(stored.password)
}

fn keep_password(username: &str, password: &str) -> bool {
    let stored = StoredPassword { username: username.to_string(), password: password.to_string() };
    serde_json::to_string(&stored).is_ok_and(|raw| crate::credentials::set(STORE, STORE_PASSWORD, &raw).is_ok())
}

fn forget_password() -> Result<(), String> {
    crate::credentials::delete(STORE, STORE_PASSWORD)
}

/// The host to talk to, announced only in the login response.
fn base_for(session: Option<&Session>) -> String {
    session
        .and_then(|s| s.base_url.clone())
        .map(|host| {
            // Always HTTPS: the token goes to this host. An `http://` it was given is asked over HTTPS.
            let host = host.trim_end_matches('/');
            let host = host.strip_prefix("https://").or_else(|| host.strip_prefix("http://")).unwrap_or(host);
            format!("https://{host}/api/v1")
        })
        .unwrap_or_else(|| API.to_string())
}

#[derive(serde::Serialize, Default, Debug, PartialEq)]
pub struct AccountInfo {
    signed_in: bool,
    username: Option<String>,
    /// A password is in the store, so an expired token renews itself.
    remembered_password: bool,
    /// Downloads a day this account is entitled to, and how many are left.
    allowed_downloads: Option<i64>,
    remaining_downloads: Option<i64>,
    level: Option<String>,
    /// The store refused to keep the session, so it lasts until the app quits.
    keychain_failed: bool,
}

/// The session a `/login` answer carries, for `username`.
fn session_from_login(username: &str, body: &Value) -> Option<Session> {
    Some(Session {
        username: username.to_string(),
        token: body.get("token")?.as_str()?.to_string(),
        base_url: body.get("base_url").and_then(|v| v.as_str()).map(|s| s.to_string()),
    })
}

/// The allowance and level of an account, from a `/login` answer's `user` or `/infos/user`'s `data`.
fn fill_allowance(info: &mut AccountInfo, user: Option<&Value>) {
    let field = |k: &str| user.and_then(|u| u.get(k));
    info.allowed_downloads = field("allowed_downloads").and_then(|v| v.as_i64());
    info.remaining_downloads = field("remaining_downloads").and_then(|v| v.as_i64());
    info.level = field("level").and_then(|v| v.as_str()).map(|s| s.to_string());
}

/// `remember_password` is the explicit opt-in; the token is kept either way. The endpoint allows 1
/// request a second, so nothing here may retry in a loop.
pub async fn subs_login(username: String, password: String, remember_password: bool) -> Result<AccountInfo, SubsError> {
    let key = api_key().ok_or(NO_KEY)?;
    let body = post_json(&key, API, "/login", None, &serde_json::json!({ "username": username, "password": password }))
        .await?;
    let session = session_from_login(&username, &body).ok_or("no token in the response")?;

    let (kept, password_kept, password_failed) = blocking({
        let session = session.clone();
        let username = username.clone();
        move || {
            let kept = remember_session(&session, None).unwrap_or(false);
            let (password_kept, password_failed) = if remember_password {
                let ok = keep_password(&username, &password);
                (ok, !ok)
            } else {
                match forget_password() {
                    Ok(()) => (false, false),
                    // Refused: what stays is said as it is — remembered when it is this account's.
                    Err(_) => (stored_password(&username).is_some(), true),
                }
            };
            (kept, password_kept, password_failed)
        }
    })
    .await
    .unwrap_or((false, false, true));

    // As the store answered. The sign-in stands either way.
    let mut info = AccountInfo {
        signed_in: true,
        username: Some(username),
        remembered_password: password_kept,
        keychain_failed: !kept || password_failed,
        ..Default::default()
    };
    fill_allowance(&mut info, body.get("user"));
    Ok(info)
}

/// Sign out: revoke the token, then drop both secrets whatever the server says. A store that
/// refuses is reported, and signing out again retries.
pub async fn subs_logout() -> Result<AccountInfo, SubsError> {
    let (session, _) = blocking(session_now).await.unwrap_or((None, 0));
    if let (Some(key), Some(session)) = (api_key(), session.as_ref()) {
        let base = base_for(Some(session));
        let _ = post_json(&key, &base, "/logout", Some(&session.token), &serde_json::json!({})).await;
    }
    blocking(forget_both).await??;
    Ok(AccountInfo::default())
}

/// The sign-out's local half: both deletions attempted, the first refusal said.
fn forget_both() -> Result<(), String> {
    let session = forget_session(None);
    let password = forget_password();
    session.and(password).map_err(|e| format!("the sign-in could not be removed from the system's store: {e}"))
}

/// The current state; with `refresh` also the live quota from the server.
pub async fn subs_account(refresh: bool) -> Result<AccountInfo, SubsError> {
    let (session, generation, has_password) = blocking(account_now).await.unwrap_or((None, 0, false));

    let Some(session) = session else {
        return Ok(AccountInfo::default());
    };
    let mut info = AccountInfo {
        signed_in: true,
        username: Some(session.username.clone()),
        remembered_password: has_password,
        ..Default::default()
    };
    if !refresh {
        return Ok(info);
    }
    let Some(key) = api_key() else {
        return Ok(info);
    };

    let response = http()
        .get(format!("{}/infos/user", base_for(Some(&session))))
        .header("Api-Key", &key)
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {}", session.token))
        .send()
        .await;
    let Ok(response) = response else { return Ok(info) };

    // Every session ends so, after 24 h: renewed silently with a remembered password.
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Some((renewed, _)) = renew(&key, &session.username, generation).await {
            return Ok(renewed);
        }
        let _ = blocking(move || forget_session(Some(generation))).await;
        // A sign-in made meanwhile is the state now, not the expired one.
        let (now, _) = blocking(session_now).await.unwrap_or((None, 0));
        let mut info = AccountInfo::default();
        if let Some(now) = now {
            info.signed_in = true;
            info.username = Some(now.username);
        }
        return Ok(info);
    }
    let body = response.json::<Value>().await.ok();
    // The session changed while the server answered, and the state now is said instead.
    let (now, now_generation, now_password) = blocking(account_now).await.unwrap_or((None, 0, false));
    if now_generation != generation {
        return Ok(AccountInfo {
            signed_in: now.is_some(),
            username: now.map(|s| s.username),
            remembered_password: now_password,
            ..Default::default()
        });
    }
    fill_allowance(&mut info, body.as_ref().and_then(|b| b.get("data")));
    Ok(info)
}

/// The session, its generation, and whether a password is remembered for its account. Blocking.
fn account_now() -> (Option<Session>, u64, bool) {
    let (session, generation) = session_now();
    let has_password = session.as_ref().is_some_and(|s| stored_password(&s.username).is_some());
    (session, generation, has_password)
}

/// Sign in again with the remembered password. `None` when there is none, or when the session of
/// generation `from` was replaced meanwhile (nothing is written then).
async fn renew(key: &str, username: &str, from: u64) -> Option<(AccountInfo, Session)> {
    let password = blocking({
        let username = username.to_string();
        move || stored_password(&username)
    })
    .await
    .ok()
    .flatten()?;
    let body = post_json(key, API, "/login", None, &serde_json::json!({ "username": username, "password": password }))
        .await
        .ok()?;
    let session = session_from_login(username, &body)?;
    let kept = blocking({
        let session = session.clone();
        move || remember_session(&session, Some(from))
    })
    .await
    .ok()
    .flatten()?;
    let mut info = AccountInfo {
        signed_in: true,
        username: Some(username.to_string()),
        remembered_password: true,
        keychain_failed: !kept,
        ..Default::default()
    };
    fill_allowance(&mut info, body.get("user"));
    Some((info, session))
}

#[derive(serde::Serialize, Debug)]
pub struct DownloadResult {
    /// Where it landed, for mpv's `sub-add`.
    path: String,
    /// Downloads left today.
    remaining: Option<i64>,
    /// Human-readable time until the quota renews, straight from the API.
    reset: Option<String>,
    /// SHA-256, lower-case hex, which `subs_delete_file` checks the file against.
    sha256: String,
}

/// Fetch one subtitle file and put it next to the video. `POST /download`, the quota'd half,
/// returns a short-lived link; the file comes with a plain GET over HTTPS.
///
/// Named `<video name>.<language>.<ext>`, so mpv's `sub-auto=fuzzy` finds it the next time. A
/// folder that cannot be written to falls back to the cache. A private folder is not special:
/// downloading is an explicit act.
pub async fn subs_download(file_id: i64, video_path: Option<String>, language: String) -> Result<DownloadResult, SubsError> {
    let key = api_key().ok_or(NO_KEY)?;

    // Charged to the account when signed in, else to the anonymous per-IP allowance.
    let (session, generation) = blocking(session_now).await.unwrap_or((None, 0));
    let request = serde_json::json!({ "file_id": file_id });
    let attempt = post_json(&key, &base_for(session.as_ref()), "/download", session.as_ref().map(|s| s.token.as_str()), &request)
        .await;
    let ticket = match attempt {
        Ok(ticket) => ticket,
        // An expired token: renewed once with a remembered password, else the download goes
        // anonymously. A session of another account, signed in meanwhile, is not this download's to
        // spend.
        Err(e) if e.status == 401 && session.is_some() => {
            let username = session.as_ref().map(|s| s.username.clone()).unwrap_or_default();
            let mut renewed = renew(&key, &username, generation).await.map(|(_, session)| session);
            if renewed.is_none() {
                // A renewal that ran alongside for this account may have replaced it already.
                let old = session.as_ref().map(|s| s.token.clone());
                let (now, _) = blocking(session_now).await.unwrap_or((None, 0));
                renewed = now.filter(|s| s.username == username && Some(&s.token) != old.as_ref());
                if renewed.is_none() {
                    let _ = blocking(move || forget_session(Some(generation))).await;
                }
            }
            post_json(&key, &base_for(renewed.as_ref()), "/download", renewed.as_ref().map(|s| s.token.as_str()), &request)
                .await?
        }
        Err(e) => return Err(e.into()),
    };

    let link = ticket.get("link").and_then(|v| v.as_str()).ok_or("no download link in the response")?;
    if !reqwest::Url::parse(link).is_ok_and(|url| url.scheme() == "https") {
        return Err("the download link is not HTTPS".into());
    }
    let remote_name = ticket.get("file_name").and_then(|v| v.as_str()).unwrap_or("subtitle.srt").to_string();

    let bytes = http()
        .get(link)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    let extension = download_extension(&remote_name);
    let language = name_part(&language, "sub");
    let cache = crate::commands::cache_dir().join("subtitles");
    let sha256 = sha256_hex(&bytes);
    let target = blocking(move || save(video_path.as_deref(), &language, &extension, &remote_name, &cache, &bytes)).await??;

    Ok(DownloadResult {
        path: target.to_string_lossy().to_string(),
        remaining: ticket.get("remaining").and_then(|v| v.as_i64()),
        reset: ticket.get("reset_time").and_then(|v| v.as_str()).map(|s| s.to_string()),
        sha256,
    })
}

/// The remote name's when it is a text subtitle mpv reads, else `srt`, what the API converts to:
/// never one the system would open as something else.
fn download_extension(remote_name: &str) -> String {
    const TEXT: [&str; 6] = ["srt", "ass", "ssa", "vtt", "sub", "smi"];
    Path::new(remote_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .filter(|e| TEXT.contains(&e.as_str()))
        .unwrap_or_else(|| "srt".to_string())
}

/// `text`, the provider's and never trusted as a path, as one piece of a file name of at most 64
/// characters; `fallback` when nothing is left.
fn name_part(text: &str, fallback: &str) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .take(64)
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() { fallback.to_string() } else { trimmed.to_string() }
}

fn sha256_hex(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// The path comes from the page, and one wrong argument must not remove the video.
const SUBTITLE_EXTENSIONS: [&str; 8] = ["srt", "ass", "ssa", "sub", "vtt", "idx", "sup", "smi"];

/// Delete a subtitle this player downloaded, if it is still that file (`sha256`, from
/// `DownloadResult`). One the viewer changed since answers `changed` and stays.
pub fn subs_delete_file(path: &str, sha256: &str) -> Result<(), String> {
    let file = Path::new(path);
    let ok = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .is_some_and(|e| SUBTITLE_EXTENSIONS.contains(&e.as_str()));
    if !ok {
        return Err("not a subtitle file".into());
    }
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    if !sha256.eq_ignore_ascii_case(&sha256_hex(&bytes)) {
        return Err(CHANGED.into());
    }
    // A window opened by another player has a copy of that player's record of downloads: a file
    // outside its own folder is the first player's, and is left as a changed one is.
    if !crate::guest::may_delete(file) {
        return Err(CHANGED.into());
    }
    std::fs::remove_file(file).map_err(|e| e.to_string())
}

pub const CHANGED: &str = "changed";

/// Writes the subtitle beside the video, or into `cache` if that folder refuses it. Names are
/// created exclusively: a file already there may be the viewer's own. Creating is also the test of
/// the folder, since its metadata does not always tell.
fn save(video: Option<&str>, language: &str, extension: &str, remote_name: &str, cache: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    // A guest window keeps its downloads in its own folder, which goes with it (guest.rs).
    let local = video.filter(|p| !p.contains("://") && !crate::guest::is_guest()).map(Path::new);
    if let Some(video) = local {
        if let (Some(dir), Some(stem)) = (video.parent(), video.file_stem()) {
            if !dir.as_os_str().is_empty() {
                let base = format!("{}.{}", stem.to_string_lossy(), language);
                if let Ok(path) = write_new(dir, &base, extension, bytes) {
                    return Ok(path);
                }
            }
        }
    }
    std::fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    let base = Path::new(remote_name)
        .file_stem()
        .map(|s| name_part(&s.to_string_lossy(), "subtitle"))
        .unwrap_or_else(|| "subtitle".into());
    write_new(cache, &base, extension, bytes).map_err(|e| e.to_string())
}

/// `bytes` in a file of `dir` that did not exist: `base.ext`, then `base (2).ext` up to `(99)`.
fn write_new(dir: &Path, base: &str, extension: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write;
    for n in 1..100 {
        let name = if n == 1 { format!("{base}.{extension}") } else { format!("{base} ({n}).{extension}") };
        // Exactly one name inside `dir`, whatever the parts were: nothing is written anywhere else.
        if !matches!(Path::new(&name).components().collect::<Vec<_>>()[..], [std::path::Component::Normal(_)]) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a file name"));
        }
        let path = dir.join(name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(e);
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "no free name for the subtitle"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-opensubtitles-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A search answer as the API sends it, trimmed to the fields read.
    fn answer() -> Value {
        json!({
            "total_count": 3,
            "data": [
                { "attributes": {
                    "language": "en", "release": "Show.S01E03.1080p", "download_count": 50,
                    "moviehash_match": true, "hearing_impaired": true, "fps": 23.976,
                    "uploader": { "name": "someone" },
                    "feature_details": { "title": "Episode 3", "parent_title": "Show", "season_number": 1, "episode_number": 3, "year": 2024, "feature_type": "Episode", "tmdb_id": 63056, "parent_tmdb_id": 1399 },
                    "files": [ { "file_id": 11, "file_name": "show.s01e03.srt" }, { "file_id": 12, "file_name": "cd2.srt" } ]
                } },
                { "attributes": {
                    "language": "ru", "release": "Film", "download_count": 900, "machine_translated": true, "fps": 0,
                    "feature_details": { "movie_name": "Film", "title": "ignored" },
                    "files": [ { "file_id": 21, "file_name": "film.srt" } ]
                } },
                { "attributes": { "language": "de", "files": [] } }
            ]
        })
    }

    #[test]
    fn a_hit_is_read_field_for_field_and_one_without_a_file_is_dropped() {
        let hits = parse_hits(&answer());
        assert_eq!(hits.len(), 2);
        let e = &hits[0];
        assert_eq!((e.file_id, e.file_name.as_str(), e.language.as_str()), (11, "show.s01e03.srt", "en"));
        assert_eq!((e.movie.as_str(), e.parent.as_str(), e.season, e.episode, e.year), ("Episode 3", "Show", Some(1), Some(3), Some(2024)));
        assert!(e.hash_match && e.hearing_impaired && !e.from_trusted && !e.ai_translated);
        assert_eq!((e.tmdb_id, e.parent_tmdb_id, e.feature_type.as_str()), (Some(63056), Some(1399), "Episode"));
        assert_eq!((e.fps, e.uploader.as_str(), e.downloads), (Some(23.976), "someone", 50));
        let f = &hits[1];
        assert_eq!(f.movie, "Film", "movie_name wins over title");
        assert!(f.ai_translated, "machine translation counts as AI");
        assert_eq!(f.fps, None, "a zero fps is no fps");
        assert_eq!(f.uploader, "");
        assert_eq!((f.tmdb_id, f.parent_tmdb_id), (None, None));
        assert!(parse_hits(&json!({})).is_empty());
    }

    #[test]
    fn the_hit_crosses_with_version_1s_field_names() {
        let hit = serde_json::to_value(&parse_hits(&answer())[0]).unwrap();
        for field in [
            "file_id", "file_name", "language", "release", "movie", "year", "parent", "season", "episode", "downloads", "hash_match",
            "hearing_impaired", "from_trusted", "ai_translated", "fps", "uploader",
        ] {
            assert!(hit.get(field).is_some(), "{field}");
        }
    }

    #[test]
    fn the_verdict_comes_from_the_results_not_from_the_request() {
        let mut hits = parse_hits(&answer());
        assert_eq!(match_kind(&hits), "hash");
        hits.retain(|h| !h.hash_match);
        assert_eq!(match_kind(&hits), "title");
        assert_eq!(match_kind(&[]), "title");
    }

    #[test]
    fn a_hash_answer_counts_only_its_flagged_hits() {
        let hit = |id: i64, flagged: bool| json!({ "attributes": { "language": "en", "moviehash_match": flagged, "download_count": id, "files": [{ "file_id": id, "file_name": "a.srt" }] } });
        let (items, total) = hash_hits(&json!({ "total_count": 2, "data": [hit(1, true), hit(2, false)] }));
        assert_eq!((items.iter().map(|i| i.file_id).collect::<Vec<_>>(), total), (vec![1], 1));
        let (items, total) = hash_hits(&json!({ "total_count": 1, "data": [hit(2, false)] }));
        assert_eq!((items.len(), total), (0, 0), "none flagged is the empty answer: the title search follows");
        assert_eq!(hash_hits(&json!({ "total_count": 7, "data": [hit(1, true)] })).1, 7);
    }

    #[test]
    fn the_hash_and_the_title_are_separate_requests() {
        let by_hash = hash_params("en,ru", 0xabc);
        assert_eq!(
            by_hash,
            vec![("languages", "en,ru".into()), ("moviehash", "0000000000000abc".into()), ("moviehash_match", "only".into())]
        );
        assert!(!by_hash.iter().any(|(k, _)| *k == "query"));
        // An empty filter is no parameter at all; the numbers only as a pair.
        assert_eq!(title_params("", "the day of the jackal", Some(1), None), vec![("query", "the day of the jackal".into())]);
        assert_eq!(
            title_params("en", "show", Some(1), Some(3)),
            vec![("languages", "en".into()), ("query", "show".into()), ("season_number", "1".into()), ("episode_number", "3".into())]
        );
    }

    #[test]
    fn a_spent_quota_is_its_own_kind_with_the_time_it_renews() {
        let quota = SubsError::from(api_error(406, r#"{"message":"You have downloaded your allowed 5 subtitles","reset_time":"23 hours"}"#));
        assert_eq!(quota.kind, "quota");
        assert_eq!(quota.reset.as_deref(), Some("23 hours"));
        assert_eq!(quota.message, "406: You have downloaded your allowed 5 subtitles");
        let limited = SubsError::from(api_error(429, r#"{"errors":["Throttle limit reached","Retry later"]}"#));
        assert_eq!((limited.kind, limited.message.as_str()), ("other", "429: Throttle limit reached; Retry later"));
        assert_eq!(SubsError::from(api_error(500, "<html>")).message, "500");
        assert_eq!(SubsError::from("no API key").kind, "other");
    }

    #[test]
    fn a_vip_account_is_answered_by_its_own_host() {
        let session = |base: Option<&str>| Session { username: "u".into(), token: "t".into(), base_url: base.map(String::from) };
        assert_eq!(base_for(None), API);
        assert_eq!(base_for(Some(&session(None))), API);
        assert_eq!(base_for(Some(&session(Some("vip-api.example/")))), "https://vip-api.example/api/v1");
        assert_eq!(base_for(Some(&session(Some("https://vip-api.example")))), "https://vip-api.example/api/v1");
        assert_eq!(base_for(Some(&session(Some("http://vip-api.example")))), "https://vip-api.example/api/v1");
    }

    #[test]
    fn a_login_answer_gives_the_session_and_the_allowance() {
        let body = json!({ "token": "tok", "base_url": "vip-api.example", "user": { "allowed_downloads": 20, "remaining_downloads": 12, "level": "Sub leecher" } });
        let session = session_from_login("me", &body).unwrap();
        assert_eq!(session, Session { username: "me".into(), token: "tok".into(), base_url: Some("vip-api.example".into()) });
        assert!(session_from_login("me", &json!({ "user": {} })).is_none());
        let mut info = AccountInfo::default();
        fill_allowance(&mut info, body.get("user"));
        assert_eq!((info.allowed_downloads, info.remaining_downloads, info.level.as_deref()), (Some(20), Some(12), Some("Sub leecher")));
    }


    /// The tests below share the one session state of the process, so they run as one.
    #[test]
    fn the_session_is_loaded_once_kept_and_never_brought_back_by_a_stale_renewal() {
        let session = |token: &str| Session { username: "me".into(), token: token.into(), base_url: None };
        // A run reads the store once, and a caller during that read waits for it.
        crate::credentials::set(STORE, STORE_SESSION, &serde_json::to_string(&session("stored")).unwrap()).unwrap();
        *state() = SessionState { loaded: false, session: None, generation: 0 };
        let readers: Vec<_> = (0..4).map(|_| std::thread::spawn(session_now)).collect();
        for r in readers {
            assert_eq!(r.join().unwrap().0, Some(session("stored")));
        }

        // A renewal begun under one generation writes nothing after a sign-out.
        let (_, from) = session_now();
        assert!(keep_password("me", "secret"));
        assert_eq!(stored_password("me").as_deref(), Some("secret"));
        assert_eq!(stored_password("someone else"), None, "a password is only ever its own account's");
        forget_both().unwrap();
        assert_eq!(remember_session(&session("renewed"), Some(from)), None);
        assert_eq!(session_now().0, None);
        assert_eq!(crate::credentials::get(STORE, STORE_SESSION).unwrap(), None);
        assert_eq!(stored_password("me"), None);

        // A sign-in always wins; a 401 on the session before it clears nothing.
        let (_, before) = session_now();
        assert_eq!(remember_session(&session("new"), None), Some(true));
        forget_session(Some(before)).unwrap();
        assert_eq!(session_now().0, Some(session("new")));
        // A renewal of the current generation is kept.
        let (_, now) = session_now();
        assert_eq!(remember_session(&session("renewed"), Some(now)), Some(true));
        assert_eq!(session_now().0, Some(session("renewed")));
        forget_session(None).unwrap();
        assert_eq!(session_now().0, None);
    }

    #[test]
    fn a_subtitle_goes_beside_the_video_and_never_over_a_file() {
        let dir = temp("dest");
        let cache = dir.join("cache");
        let video = dir.join("Show.S01E03.mkv");
        let video = video.to_str();
        let first = save(video, "en", "srt", "remote.srt", &cache, b"one").unwrap();
        assert_eq!(first, dir.join("Show.S01E03.en.srt"));
        let second = save(video, "en", "srt", "remote.srt", &cache, b"two").unwrap();
        assert_eq!(second, dir.join("Show.S01E03.en (2).srt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one", "the first file is untouched");
        // Every name taken: the cache, never a file written over.
        for n in 3..100 {
            std::fs::write(dir.join(format!("Show.S01E03.en ({n}).srt")), "x").unwrap();
        }
        assert_eq!(save(video, "en", "srt", "remote.srt", &cache, b"three").unwrap(), cache.join("remote.srt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read_dir(&dir).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with('.')).count(), 0, "no probe left behind");
        // A link has no folder of its own: the cache, under the remote name.
        assert_eq!(save(Some("https://a.example/v.mp4"), "en", "ass", "Remote Name.ass", &cache, b"a").unwrap(), cache.join("Remote Name.ass"));
        assert_eq!(save(None, "en", "srt", "", &cache, b"b").unwrap(), cache.join("subtitle.srt"));
        // And a cache with every name taken is an error, not an overwrite.
        for n in 2..100 {
            std::fs::write(cache.join(format!("subtitle ({n}).srt")), "x").unwrap();
        }
        assert!(save(None, "en", "srt", "", &cache, b"c").is_err());
        assert_eq!(std::fs::read(cache.join("subtitle.srt")).unwrap(), b"b");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_providers_names_stay_one_file_name_with_a_subtitle_extension() {
        assert_eq!(name_part("en", "sub"), "en");
        assert_eq!(name_part("pt-BR", "sub"), "pt-BR");
        assert_eq!(name_part("../../x", "sub"), "_.._x");
        assert_eq!(name_part("..\\evil", "sub"), "_evil");
        assert_eq!(name_part("..", "sub"), "sub");
        assert_eq!(name_part("C:a", "sub"), "C_a");
        assert_eq!(download_extension("a.SRT"), "srt");
        assert_eq!(download_extension("a.ass"), "ass");
        assert_eq!(download_extension("a.exe"), "srt");
        assert_eq!(download_extension("a.command"), "srt");
        assert_eq!(download_extension("a"), "srt");

        let dir = temp("confined");
        let video = dir.join("film.mkv");
        let cache = dir.join("cache");
        let lang = name_part("/../../escape", "sub");
        let saved = save(video.to_str(), &lang, "srt", "x.srt", &cache, b"s").unwrap();
        assert_eq!(saved.parent(), Some(dir.as_path()));
        assert!(write_new(&dir, "a/b", "srt", b"s").is_err(), "a name with a separator is refused");
        assert!(!dir.join("a").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_subtitle_file_downloaded_is_deleted() {
        let dir = temp("delete");
        let video = dir.join("film.mkv");
        let sub = dir.join("film.en.SRT");
        std::fs::write(&video, "v").unwrap();
        std::fs::write(&sub, "s").unwrap();
        let ours = sha256_hex(b"s");
        assert_eq!(ours, "043a718774c572bd8a25adbeb1bfcd5c0256ae11cecf9f9c3f925d0e52beaf89");
        assert_eq!(subs_delete_file(&video.to_string_lossy(), &sha256_hex(b"v")), Err("not a subtitle file".into()));
        assert!(video.exists());
        // The viewer saved a corrected copy over it: not ours any more.
        std::fs::write(&sub, "corrected").unwrap();
        assert_eq!(subs_delete_file(&sub.to_string_lossy(), &ours), Err(CHANGED.into()));
        assert!(sub.exists());
        std::fs::write(&sub, "s").unwrap();
        subs_delete_file(&sub.to_string_lossy(), &ours.to_uppercase()).unwrap();
        assert!(!sub.exists());
        assert!(subs_delete_file(&sub.to_string_lossy(), &ours).is_err(), "a file that is gone is said");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_key_is_looked_up_file_first_then_the_developers_then_the_built_in_one() {
        let data = temp("key");
        let dev = data.join("dev-key");
        assert_eq!(key_from(&data, Some(&dev), None), None);
        assert_eq!(key_from(&data, Some(&dev), Some("  ")), None, "blank is no key");
        assert_eq!(key_from(&data, Some(&dev), Some("built")).as_deref(), Some("built"));
        std::fs::write(&dev, "dev\n").unwrap();
        assert_eq!(key_from(&data, Some(&dev), Some("built")).as_deref(), Some("dev"));
        assert_eq!(key_from(&data, None, Some("built")).as_deref(), Some("built"), "a release build reads no developer key");
        std::fs::write(data.join("opensubtitles.key"), " replaced ").unwrap();
        assert_eq!(key_from(&data, Some(&dev), Some("built")).as_deref(), Some("replaced"));
        let _ = std::fs::remove_dir_all(&data);
    }



    #[test]
    fn the_user_agent_names_the_player_and_a_version() {
        assert!(user_agent().starts_with("FramePlayer v"));
        assert!(user_agent().len() > "FramePlayer v".len());
    }
}
