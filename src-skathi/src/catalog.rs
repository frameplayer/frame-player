//! The catalog: what to watch (TMDB, through a metadata proxy) and where to get it (a release
//! search server the viewer names: Torznab, or the jacred-format API). The rules: docs/catalog.md.
//!
//! There is no TMDB key in this binary: the proxy (`services/tmdb`) holds it, since a key shared by
//! every copy would break TMDB's terms. Posters are returned as paths, and the page picks the base
//! that loads (`posterUrl` in catalog.svelte.ts).
//!
//! Only a typed query travels, nothing derived from a file on disk, so no private folder is asked
//! about. A feature that searches for the file being watched needs that gate first.

use std::time::Duration;

use serde::Serialize;

const TIMEOUT: Duration = Duration::from_secs(15);

/// An indexer answers a broad title with hundreds of rows, more than anybody reads.
const MAX_RELEASES: usize = 120;

/// One client for every catalog conversation, with a `User-Agent` on it.
fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
            .timeout(TIMEOUT)
            .build()
            .unwrap_or_default()
    })
}

/// The client for the built-in metadata proxy, which has a second name to move on to (mirror.ts in
/// the page). A network that cuts the connection never lets it open, or stops it after a few
/// kilobytes, so connecting gets 3 s and a silence 8 s. Any other address keeps `http()`'s 15 s,
/// and so does the indexer, whose first byte is slow.
fn tmdb_http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
            .timeout(TIMEOUT)
            .connect_timeout(Duration::from_secs(3))
            .read_timeout(Duration::from_secs(8))
            .build()
            .unwrap_or_default()
    })
}

/// The built-in proxy's two names, the only addresses `tmdb_http`'s short fuses are for.
const BUILT_IN_PROXIES: [&str; 2] = ["tmdb.frameplayer.app", "tmdb-mirror.frameplayer.app"];

/// The short fuses for the built-in proxy by either name, exactly (`https`, the default port, the
/// root), as `builtIn` in the page's mirror.ts; `http()` for any other address.
fn proxy_http(base: &str) -> &'static reqwest::Client {
    let built_in = reqwest::Url::parse(base).is_ok_and(|u| {
        u.scheme() == "https"
            && u.port().is_none()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && u.path() == "/"
            && u.host_str().is_some_and(|h| BUILT_IN_PROXIES.contains(&h))
    });
    if built_in {
        tmdb_http()
    } else {
        http()
    }
}

/// Normalize the proxy's address. Plaintext is refused off loopback: over `http://` it would work,
/// and what travels is what somebody is searching for.
fn proxy_base(raw: &str) -> Result<String, String> {
    let base = raw.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("no_proxy".into());
    }
    let url = reqwest::Url::parse(base).map_err(|_| "bad_proxy".to_string())?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]"));
    match url.scheme() {
        "https" => Ok(base.to_string()),
        "http" if loopback => Ok(base.to_string()),
        _ => Err("insecure_proxy".into()),
    }
}

// ---- What the frontend gets ------------------------------------------------

/// `kind` is TMDB's `movie`/`tv`, also the path segment of every later request.
#[derive(Serialize, Clone)]
pub struct CatalogItem {
    pub kind: String,
    pub id: i64,
    /// Localized, which is what the viewer reads.
    pub title: String,
    /// What an indexer is searched by: it matches far more reliably than a translation.
    pub original_title: String,
    pub year: Option<i32>,
    pub poster: Option<String>,
    /// The title's backdrop, a wide still, as the same kind of path as `poster`: the start screen's
    /// card of a torrent opened from the catalog shows it until a frame of the film is kept.
    pub backdrop: Option<String>,
    pub overview: String,
    pub rating: f64,
}

#[derive(Serialize)]
pub struct CatalogDetails {
    #[serde(flatten)]
    pub item: CatalogItem,
    /// Without specials (season 0). Empty for a film, and then the panel draws no season picker.
    pub seasons: Vec<i32>,
    pub runtime: Option<i32>,
    pub genres: Vec<String>,
    /// The age rating as its body writes it ("16+", "R", "TV-MA"), see `read_certification`.
    pub certification: Option<String>,
}

/// One release from the indexer.
#[derive(Serialize, Clone)]
pub struct Release {
    /// The tracker's own title, whole: the only place the rip's provenance is written.
    pub title: String,
    pub tracker: String,
    pub size: u64,
    pub seeders: i64,
    pub peers: i64,
    /// 480/720/1080/2160, or 0 when the indexer could not tell.
    pub quality: i64,
    /// `hdr` / `sdr` / `dv`, as the indexer classified it.
    pub video_type: String,
    pub voices: Vec<String>,
    pub seasons: Vec<i32>,
    /// Empty when the server named no hash — then `torrent` is the way in.
    pub magnet: String,
    /// A `.torrent` link, which Torznab gives where a tracker has no magnet; empty from the jacred
    /// API. May carry the server's key, so it is used once and never remembered.
    pub torrent: String,
    pub created: String,
    /// The tracker's page for this release: unique and stable, the only exact handle on "this same
    /// release, later".
    pub url: String,
}

// ---- TMDB ------------------------------------------------------------------

/// Whether a metadata proxy is there and answering: a real request, since an address written down
/// proves nothing. Without one the panel searches the indexer by the typed text.
pub async fn catalog_ready(proxy: String) -> bool {
    let Ok(base) = proxy_base(&proxy) else {
        return false;
    };
    matches!(
        proxy_http(&base)
            .get(format!("{base}/health"))
            .timeout(Duration::from_secs(4))
            .send()
            .await,
        Ok(r) if r.status().is_success()
    )
}

/// TMDB wants a full BCP-47 tag; the player stores a bare `ru`/`en`/`zh`.
pub(crate) fn tmdb_lang(locale: &str) -> &'static str {
    if locale.starts_with("ru") {
        "ru-RU"
    } else if locale.starts_with("zh") {
        "zh-CN"
    } else {
        "en-US"
    }
}

/// The countries whose age rating is shown, in order; the US has one for far more titles.
fn certification_countries(locale: &str) -> [&'static str; 2] {
    let own = if locale.starts_with("ru") {
        "RU"
    } else if locale.starts_with("zh") {
        "CN"
    } else {
        "US"
    };
    [own, "US"]
}

/// The age rating out of a title's details: a film's theatrical release first (TMDB's type 3), else
/// the first that has one; a series has one a country. TMDB keeps empty ratings, which are none.
fn read_certification(body: &serde_json::Value, kind: &str, locale: &str) -> Option<String> {
    let rows = if kind == "movie" {
        body.pointer("/release_dates/results")
    } else {
        body.pointer("/content_ratings/results")
    }?
    .as_array()?;
    let text = |v: Option<&serde_json::Value>| {
        v.and_then(|c| c.as_str())
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .map(str::to_string)
    };
    certification_countries(locale).into_iter().find_map(|country| {
        let row = rows
            .iter()
            .find(|r| r.get("iso_3166_1").and_then(|c| c.as_str()) == Some(country))?;
        if kind != "movie" {
            return text(row.get("rating"));
        }
        row.get("release_dates")?
            .as_array()?
            .iter()
            .filter_map(|d| {
                let theatrical = d.get("type").and_then(|t| t.as_i64()) == Some(3);
                Some((!theatrical, text(d.get("certification"))?))
            })
            .min_by_key(|(not_theatrical, _)| *not_theatrical)
            .map(|(_, c)| c)
    })
}

/// One call to the proxy. The path is TMDB's own, so the proxy needs no change for a new route, and
/// the setting may point at TMDB itself.
pub(crate) async fn tmdb_get(
    proxy: &str,
    path: &str,
    params: &[(&str, String)],
) -> Result<serde_json::Value, String> {
    let base = proxy_base(proxy)?;
    let url = reqwest::Url::parse_with_params(&format!("{base}/3{path}"), params)
        .map_err(|e| e.to_string())?;
    // Without its address, which carries the title searched for: the page logs the error, and the log
    // goes into an issue report, where an address of our own is left as it is (`redact.ts`).
    let response = proxy_http(&base).get(url).send().await.map_err(|e| e.without_url().to_string())?;
    if !response.status().is_success() {
        return Err(format!("http_{}", response.status().as_u16()));
    }
    response.json().await.map_err(|e| e.without_url().to_string())
}

/// One row as a `CatalogItem`. TMDB names the fields differently for films and series, and a
/// multi-search also returns people, who have neither.
pub(crate) fn read_item(v: &serde_json::Value, forced_kind: Option<&str>) -> Option<CatalogItem> {
    let kind = forced_kind
        .or_else(|| v.get("media_type").and_then(|m| m.as_str()))
        .unwrap_or("");
    if kind != "movie" && kind != "tv" {
        return None;
    }
    let str_of = |k: &str| v.get(k).and_then(|s| s.as_str()).unwrap_or("").to_string();
    let title = {
        let t = str_of("title");
        if t.is_empty() { str_of("name") } else { t }
    };
    let original = {
        let t = str_of("original_title");
        if t.is_empty() {
            str_of("original_name")
        } else {
            t
        }
    };
    if title.is_empty() && original.is_empty() {
        return None;
    }
    let date = {
        let d = str_of("release_date");
        if d.is_empty() {
            str_of("first_air_date")
        } else {
            d
        }
    };
    Some(CatalogItem {
        kind: kind.to_string(),
        id: v.get("id").and_then(|i| i.as_i64())?,
        title: if title.is_empty() {
            original.clone()
        } else {
            title
        },
        original_title: original,
        year: date.get(..4).and_then(|y| y.parse().ok()),
        // The path, not a URL: only the page can find out which base loads (`posterUrl`).
        poster: v
            .get("poster_path")
            .and_then(|p| p.as_str())
            .map(|p| p.to_string()),
        backdrop: v
            .get("backdrop_path")
            .and_then(|p| p.as_str())
            .map(|p| p.to_string()),
        overview: str_of("overview"),
        rating: v
            .get("vote_average")
            .and_then(|r| r.as_f64())
            .unwrap_or(0.0),
    })
}

fn read_list(body: &serde_json::Value, forced_kind: Option<&str>) -> Vec<CatalogItem> {
    body.get("results")
        .and_then(|r| r.as_array())
        .map(|rows| rows.iter().filter_map(|v| read_item(v, forced_kind)).collect())
        .unwrap_or_default()
}

/// What the panel shows before anybody types. The daily list churns too much to read as a
/// selection.
pub async fn catalog_trending(
    proxy: String,
    locale: String,
) -> Result<Vec<CatalogItem>, String> {
    let body = tmdb_get(
        &proxy,
        "/trending/all/week",
        &[("language", tmdb_lang(&locale).to_string())],
    )
    .await?;
    Ok(read_list(&body, None))
}

pub async fn catalog_search(
    proxy: String,
    query: String,
    locale: String,
) -> Result<Vec<CatalogItem>, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let body = tmdb_get(
        &proxy,
        "/search/multi",
        &[
            ("query", query),
            ("language", tmdb_lang(&locale).to_string()),
            ("include_adult", "false".into()),
        ],
    )
    .await?;
    Ok(read_list(&body, None))
}

pub async fn catalog_details(
    proxy: String,
    kind: String,
    id: i64,
    locale: String,
) -> Result<CatalogDetails, String> {
    if kind != "movie" && kind != "tv" {
        return Err("bad_kind".into());
    }
    let ratings = if kind == "movie" { "release_dates" } else { "content_ratings" };
    let body = tmdb_get(
        &proxy,
        &format!("/{kind}/{id}"),
        &[
            ("language", tmdb_lang(&locale).to_string()),
            ("append_to_response", ratings.to_string()),
        ],
    )
    .await?;
    let item = read_item(&body, Some(&kind)).ok_or("no_item")?;
    let certification = read_certification(&body, &kind, &locale);
    // Season 0 is TMDB's specials, never a release's season.
    let seasons = body
        .get("seasons")
        .and_then(|s| s.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|s| s.get("season_number").and_then(|n| n.as_i64()))
                .filter(|n| *n > 0)
                .map(|n| n as i32)
                .collect()
        })
        .unwrap_or_default();
    Ok(CatalogDetails {
        item,
        seasons,
        runtime: body
            .get("runtime")
            .and_then(|r| r.as_i64())
            .map(|r| r as i32),
        genres: body
            .get("genres")
            .and_then(|g| g.as_array())
            .map(|rows| {
                rows.iter()
                    .filter_map(|g| g.get("name").and_then(|n| n.as_str()))
                    .map(|s| s.to_string())
                    .collect()
            })
            .unwrap_or_default(),
        certification,
    })
}

/// Defaults the service supplies, asked for at runtime so that an instance's operator can change
/// them without a release. They never override a viewer's setting, and the page does not persist
/// them.
#[derive(serde::Deserialize, Serialize, Default)]
pub struct CatalogConfig {
    #[serde(default)]
    pub indexer: String,
    /// Above the address: a complaint may be about the feature rather than where it points.
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub notice: String,
    /// The document was read. Every failure answers the default, which says "not disabled".
    #[serde(skip_deserializing)]
    pub read: bool,
}

/// Read the configuration document: a static `https` file, independent of whether the proxy is up.
/// Every failure is the same answer, no configuration, since the player then asks the viewer.
pub async fn catalog_config(url: String) -> CatalogConfig {
    let url = url.trim();
    if !url.starts_with("https://") {
        return CatalogConfig::default();
    }
    let Ok(response) = http()
        .get(url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
    else {
        return CatalogConfig::default();
    };
    if !response.status().is_success() {
        return CatalogConfig::default();
    }
    response
        .json::<CatalogConfig>()
        .await
        .map(|config| CatalogConfig { read: true, ..config })
        .unwrap_or_default()
}

// ---- The indexer -----------------------------------------------------------

/// Fold a title down to what two spellings of the same film share: case, punctuation and the
/// Latin/Cyrillic homoglyphs that tracker names mix freely.
fn fold(s: &str) -> String {
    s.chars()
        .filter_map(|c| {
            let c = c.to_lowercase().next().unwrap_or(c);
            match c {
                'а' => Some('a'),
                'е' | 'ё' => Some('e'),
                'о' => Some('o'),
                'с' => Some('c'),
                'р' => Some('p'),
                'у' => Some('y'),
                'х' => Some('x'),
                'к' => Some('k'),
                'м' => Some('m'),
                'т' => Some('t'),
                'в' => Some('b'),
                'н' => Some('h'),
                c if c.is_alphanumeric() => Some(c),
                _ => None,
            }
        })
        .collect()
}

/// One row of `/api/v1.0/torrents`, by the API's own field names (`relased` included). Everything
/// is optional: instances differ in what they fill in.
#[derive(serde::Deserialize, Default)]
struct IndexerRow {
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    tracker: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    sid: i64,
    #[serde(default)]
    pir: i64,
    #[serde(default)]
    magnet: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    originalname: String,
    #[serde(default)]
    relased: i32,
    #[serde(default)]
    videotype: String,
    #[serde(default)]
    quality: i64,
    #[serde(default)]
    voices: Vec<String>,
    #[serde(default)]
    seasons: Vec<i32>,
    #[serde(default, rename = "createTime")]
    create_time: String,
}

/// Jackett's `all`, or a Prowlarr before several trackers, answers only once the slowest has.
const TORZNAB_TIMEOUT: Duration = Duration::from_secs(45);

/// Which dialect an address speaks. The interface names only Torznab; the jacred-format JSON API
/// works for whoever has such an address set.
enum Indexer {
    /// The base address, without a trailing slash.
    Jacred(String),
    /// The full Torznab endpoint, `/api` included, the key already in its query.
    Torznab(reqwest::Url),
}

/// Read the address the viewer gave, and the key beside it. Torznab is told by a key, a `torznab`
/// in the path or the `/api` endpoint; anything else is a jacred base. A copied feed address gets
/// the `/api` it lacks, and any `t` or `q` in it is dropped.
///
/// Plaintext is accepted: a Jackett or Prowlarr on this machine or a NAS is served over `http://`.
fn indexer(base: &str, key: &str) -> Result<Indexer, String> {
    let base = base.trim();
    if base.is_empty() {
        return Err("no_indexer".into());
    }
    let mut url = reqwest::Url::parse(base).map_err(|_| "bad_indexer".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("bad_indexer".into());
    }
    let key = key.trim();
    let path = url.path().trim_end_matches('/').to_string();
    let lower = path.to_ascii_lowercase();
    let key_in_query = url.query_pairs().any(|(k, _)| k.eq_ignore_ascii_case("apikey"));
    if key.is_empty() && !key_in_query && !lower.contains("torznab") && !lower.ends_with("/api") {
        return Ok(Indexer::Jacred(base.trim_end_matches('/').to_string()));
    }
    if !lower.ends_with("/api") {
        url.set_path(&format!("{path}/api"));
    }
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| {
            let k = k.to_ascii_lowercase();
            // The field's key wins over one left in the address.
            k != "t" && k != "q" && (k != "apikey" || key.is_empty())
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    url.set_query(None);
    if !kept.is_empty() || !key.is_empty() {
        let mut q = url.query_pairs_mut();
        for (k, v) in &kept {
            q.append_pair(k, v);
        }
        if !key.is_empty() {
            q.append_pair("apikey", key);
        }
    }
    Ok(Indexer::Torznab(url))
}

/// One release before the filters, with what they need: the names, and every year it mentions.
struct Candidate {
    release: Release,
    names: Vec<String>,
    years: Vec<i32>,
}

/// The answers the panel tells apart. `indexer_http_…`, never the proxy's bare `http_…`: an
/// instance that is down is not the whole catalog failing.
fn indexer_status(status: reqwest::StatusCode) -> Result<(), String> {
    match status.as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err("indexer_key".into()),
        404 => Err("indexer_not_found".into()),
        n => Err(format!("indexer_http_{n}")),
    }
}

async fn ask_jacred(base: &str, query: &str) -> Result<Vec<Candidate>, String> {
    let url = reqwest::Url::parse_with_params(
        &format!("{base}/api/v1.0/torrents"),
        &[("search", query), ("apikey", "null")],
    )
    .map_err(|_| "bad_indexer".to_string())?;
    let response = http()
        .get(url)
        .send()
        .await
        .map_err(|_| "indexer_unreachable".to_string())?;
    indexer_status(response.status())?;
    // One row that will not parse must not take the rest with it. A body that is no JSON list is a
    // server that is not this API.
    let rows: Vec<serde_json::Value> = response
        .json()
        .await
        .map_err(|_| "indexer_not_found".to_string())?;
    Ok(rows
        .into_iter()
        .filter_map(|v| serde_json::from_value::<IndexerRow>(v).ok())
        .filter(|row| !row.magnet.is_empty())
        .map(|row| Candidate {
            // The API's parse of the name, never the raw title, which matches anything that merely
            // mentions the film.
            names: vec![row.name, row.originalname],
            years: (row.relased > 0).then_some(row.relased).into_iter().collect(),
            release: Release {
                title: row.title,
                tracker: row.tracker,
                size: row.size,
                seeders: row.sid,
                peers: row.pir,
                quality: row.quality,
                video_type: row.videotype,
                voices: row.voices,
                seasons: row.seasons,
                magnet: row.magnet,
                torrent: String::new(),
                created: row.create_time,
                url: row.url,
            },
        })
        .collect())
}

/// The code of the spec's `<error code="…"/>`, which some servers send with a 200 and others with a
/// 4xx; `0` when the code is missing.
fn torznab_error(text: &str) -> Option<u32> {
    let mut head = text.trim_start();
    if head.starts_with("<?xml") {
        head = head.split_once("?>").map(|(_, rest)| rest.trim_start()).unwrap_or(head);
    }
    let rest = head.strip_prefix("<error")?;
    let tag = rest.split('>').next().unwrap_or(rest);
    let code = tag
        .split_once("code=")
        .map(|(_, v)| {
            v.trim_start_matches(['"', '\''])
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
        })
        .and_then(|digits| digits.parse().ok());
    Some(code.unwrap_or(0))
}

async fn ask_torznab(endpoint: &reqwest::Url, query: &str) -> Result<Vec<Candidate>, String> {
    let mut url = endpoint.clone();
    // The one function every server and every indexer behind it implements; the filtering is ours.
    url.query_pairs_mut()
        .append_pair("t", "search")
        .append_pair("q", query);
    let response = http()
        .get(url)
        .timeout(TORZNAB_TIMEOUT)
        .send()
        .await
        .map_err(|_| "indexer_unreachable".to_string())?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|_| "indexer_unreachable".to_string())?;
    let text = crate::feed::decode_body(&bytes);
    if let Some(code) = torznab_error(&text) {
        // 100–102 are the spec's three ways of saying the key is wrong.
        return Err(if (100..=102).contains(&code) {
            "indexer_key".into()
        } else {
            "indexer_error".into()
        });
    }
    indexer_status(status)?;
    let feed = crate::feed::parse_feed(&text).map_err(|_| "indexer_not_found".to_string())?;
    Ok(feed.items.into_iter().filter_map(torznab_candidate).collect())
}

fn torznab_candidate(item: crate::feed::FeedItem) -> Option<Candidate> {
    // A magnet only when it names the hash the item reports: a base32 magnet beside a hex hash
    // would read as two torrents to the update check.
    let magnet = match (&item.info_hash, item.magnet) {
        (Some(hash), Some(m)) if m.to_ascii_lowercase().contains(hash.as_str()) => m,
        (Some(hash), _) => format!("magnet:?xt=urn:btih:{hash}"),
        (None, Some(m)) => m,
        (None, None) => String::new(),
    };
    let torrent = item.torrent_url.unwrap_or_default();
    if magnet.is_empty() && torrent.is_empty() {
        return None;
    }
    let title = item.title;
    let mut years = title_years(&title);
    years.extend(item.year);
    Some(Candidate {
        names: title_names(&title),
        years,
        release: Release {
            quality: title_quality(&title),
            video_type: title_dynamic(&title).to_string(),
            seasons: title_seasons(&title),
            // A dub list cannot be read out of a release name reliably, so it is left absent.
            voices: Vec::new(),
            tracker: item.source.unwrap_or_default(),
            size: item.size.unwrap_or(0),
            seeders: item.seeders.unwrap_or(0),
            peers: item.peers.unwrap_or(0),
            magnet,
            torrent,
            created: item.published.map(iso_time).unwrap_or_default(),
            url: item.page.unwrap_or_default(),
            title,
        },
    })
}

async fn ask(indexer: &Indexer, query: &str) -> Result<Vec<Candidate>, String> {
    match indexer {
        Indexer::Jacred(base) => ask_jacred(base, query).await,
        Indexer::Torznab(endpoint) => ask_torznab(endpoint, query).await,
    }
}

// ---- Reading a release name --------------------------------------------------
//
// Torznab gives the name and nothing else, so the rest is read out of the two shapes names come in:
// the scene's `Title.2024.2160p.WEB-DL…` and the forum's `Название / Title (Director) [2024,
// Country, WEB-DL 1080p]`.

/// The alphanumeric runs of a name, lower-cased, each with the text before it.
fn words(s: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut sep = String::new();
    let mut word = String::new();
    for c in s.chars() {
        if c.is_alphanumeric() {
            word.extend(c.to_lowercase());
        } else {
            if !word.is_empty() {
                out.push((std::mem::take(&mut sep), std::mem::take(&mut word)));
            }
            sep.push(c);
        }
    }
    if !word.is_empty() {
        out.push((sep, word));
    }
    out
}

/// `1080p` → 1080. Only the `p`/`i` spellings: a bare number is never a height.
fn height(word: &str) -> Option<i64> {
    let digits = word.strip_suffix('p').or_else(|| word.strip_suffix('i'))?;
    let n: i64 = digits.parse().ok()?;
    matches!(n, 360 | 480 | 540 | 576 | 720 | 1080 | 1440 | 2160 | 4320).then_some(n)
}

/// 480/720/1080/2160, or 0 when the name does not say. A written height wins over `4K`/`UHD`, which
/// may describe the source ("4K Remaster") of a 1080p rip.
fn title_quality(title: &str) -> i64 {
    let w = words(title);
    if let Some(h) = w.iter().filter_map(|(_, x)| height(x)).max() {
        return h;
    }
    if w.iter().any(|(_, x)| x == "4k" || x == "uhd") {
        2160
    } else {
        0
    }
}

/// `dv`, `hdr` or empty, which is all `dynamic_rank` and the tags distinguish.
fn title_dynamic(title: &str) -> &'static str {
    let w = words(title);
    let has = |want: &str| w.iter().any(|(_, x)| x == want);
    if has("dv") || has("dovi") || w.windows(2).any(|p| p[0].1 == "dolby" && p[1].1 == "vision") {
        return "dv";
    }
    if w.iter().any(|(_, x)| matches!(x.as_str(), "hdr" | "hdr10" | "hdr10plus" | "hlg")) {
        "hdr"
    } else {
        ""
    }
}

/// Every four-digit year a name mentions: which one is the release's is not knowable (`Blade Runner
/// 2049 (2017)`, `[2019-2024]`), so the filter asks whether any fits.
fn title_years(title: &str) -> Vec<i32> {
    words(title)
        .iter()
        .filter(|(_, w)| w.len() == 4)
        .filter_map(|(_, w)| w.parse::<i32>().ok())
        .filter(|y| (1900..=2100).contains(y))
        .collect()
}

const SEASON_WORDS: [&str; 6] = ["season", "seasons", "сезон", "сезоны", "сезона", "сезонов"];

/// `s01`, `s1`, `s01e05` → the season.
fn tagged_season(word: &str) -> Option<i32> {
    let rest = word.strip_prefix('s')?;
    let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 || digits > 2 {
        return None;
    }
    let tail = &rest[digits..];
    let episode = tail
        .strip_prefix('e')
        .is_some_and(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_digit()));
    if !tail.is_empty() && !episode {
        return None;
    }
    rest[..digits].parse().ok().filter(|&n| n > 0)
}

fn small_number(word: &str) -> Option<i32> {
    (word.len() <= 2 && word.bytes().all(|b| b.is_ascii_digit()))
        .then(|| word.parse().ok())
        .flatten()
        .filter(|&n| n > 0)
}

/// The seasons a name says it holds: `S02`, `S01-S03`, `S01E05`, `Season 2`, `Сезон: 1`, `Сезоны
/// 1-4`, `3 сезон`. Often empty (a film, a complete-series pack), and the filter keeps such rows.
fn title_seasons(title: &str) -> Vec<i32> {
    let w = words(title);
    let is_range = |sep: &str| sep.contains('-') || sep.contains('–');
    let mut out: Vec<i32> = Vec::new();
    for i in 0..w.len() {
        let word = w[i].1.as_str();
        // Where the first number is, and the index of the word holding it.
        let start = if let Some(n) = tagged_season(word) {
            Some((n, i))
        } else if SEASON_WORDS.contains(&word) {
            match w.get(i + 1).and_then(|(_, x)| small_number(x)) {
                Some(n) => Some((n, i + 1)),
                // "3 сезон", "1-3 сезон": the number came first.
                None if i > 0 => small_number(&w[i - 1].1).map(|n| {
                    match (i > 1 && is_range(&w[i - 1].0)).then(|| small_number(&w[i - 2].1)) {
                        Some(Some(first)) if first <= n => {
                            out.extend(first..n);
                            (n, i)
                        }
                        _ => (n, i),
                    }
                }),
                None => None,
            }
        } else {
            None
        };
        let Some((first, at)) = start else { continue };
        let last = w
            .get(at + 1)
            .filter(|(sep, _)| is_range(sep))
            .and_then(|(_, x)| tagged_season(x).or_else(|| small_number(x)))
            .filter(|&n| n >= first && n - first <= 40)
            .unwrap_or(first);
        out.extend(first..=last);
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// A word that ends a title inside a release name.
fn ends_title(word: &str) -> bool {
    (word.len() == 4 && word.parse::<i32>().is_ok_and(|y| (1900..=2100).contains(&y)))
        || height(word).is_some()
        || tagged_season(word).is_some()
        || SEASON_WORDS.contains(&word)
        || matches!(
            word,
            "4k" | "uhd"
                | "web" | "webrip" | "webdl" | "webdlrip"
                | "bdrip" | "bdremux" | "remux" | "bluray" | "blu"
                | "hdtv" | "hdtvrip" | "hdrip" | "dvdrip" | "dvd"
                | "x264" | "x265" | "h264" | "h265" | "hevc" | "avc"
                | "complete" | "серии" | "серия"
        )
}

/// The names a release could be filed under, to be compared whole after `fold`, never as a
/// substring. A forum name is split on ` / `, a scene name's dots become spaces, and each part also
/// offers its prefix before every word that ends a title. `Blade.Runner.2049.2017` so offers `Blade
/// Runner` too, which the year filter then refuses.
fn title_names(title: &str) -> Vec<String> {
    let mut s = title.trim();
    // A leading release group, `[Group] Name - 05 (1080p)`.
    while let Some(rest) = s
        .strip_prefix('[')
        .and_then(|r| r.split_once(']'))
        .map(|(_, r)| r.trim_start())
    {
        s = rest;
    }
    let head = s.split(['(', '[', '|']).next().unwrap_or(s);
    let mut out: Vec<String> = Vec::new();
    let mut push = |name: String| {
        if !name.is_empty() && !out.contains(&name) {
            out.push(name);
        }
    };
    for part in head.split(" / ") {
        let part = if part.trim().contains(' ') {
            part.to_string()
        } else {
            part.replace(['.', '_'], " ")
        };
        let mut so_far = String::new();
        for (i, (sep, word)) in words(&part).iter().enumerate() {
            if i > 0 && ends_title(word) {
                push(so_far.clone());
            }
            // An episode's ` - 05` ends the title as well.
            if i > 0 && (sep.contains(" - ") || sep.contains(" – ")) {
                push(so_far.clone());
            }
            if !so_far.is_empty() {
                so_far.push(' ');
            }
            so_far.push_str(word);
        }
        push(so_far);
    }
    out
}

/// `YYYY-MM-DDTHH:MM:SSZ`, which sorts as text for `catalog_find_update`.
fn iso_time(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Howard Hinnant's civil_from_days, the inverse of `feed::epoch`.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    )
}

/// Find the releases for one title, by its original name (what an uploader typed) and the localized
/// one, asked at once: an aggregator answers only when its slowest tracker has. Year and season are
/// matched here, since which parameters a server honors varies.
pub async fn catalog_releases(
    base: String,
    key: Option<String>,
    title: String,
    original_title: String,
    year: Option<i32>,
    season: Option<i32>,
) -> Result<Vec<Release>, String> {
    let indexer = indexer(&base, key.as_deref().unwrap_or(""))?;
    let mut queries: Vec<String> = Vec::new();
    for q in [original_title.trim(), title.trim()] {
        if !q.is_empty() && !queries.iter().any(|had| fold(had) == fold(q)) {
            queries.push(q.to_string());
        }
    }
    if queries.is_empty() {
        return Err("no_query".into());
    }

    let (first, second) = tokio::join!(ask(&indexer, &queries[0]), async {
        match queries.get(1) {
            Some(q) => Some(ask(&indexer, q).await),
            None => None,
        }
    });
    // A failure is reported only when the other query did not answer either.
    let answers: Vec<Vec<Candidate>> = match (first, second) {
        (Err(e), None | Some(Err(_))) => return Err(e),
        (a, b) => a.into_iter().chain(b.and_then(Result::ok)).collect(),
    };

    let wanted: Vec<String> = queries.iter().map(|q| fold(q)).collect();
    let mut out: Vec<Release> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    for rows in answers {
        for c in rows {
            let matches_name = c
                .names
                .iter()
                .filter(|n| !n.is_empty())
                .any(|n| wanted.contains(&fold(n)));
            if !matches_name {
                continue;
            }
            // A year off by one is routine (a festival run, a national release date), and a row
            // with none is kept. A later season came out years after TMDB's year, which is the
            // series' first.
            if let (Some(want), false) = (year, c.years.is_empty()) {
                let fits = |y: &i32| {
                    (y - want).abs() <= 1 || (season.is_some_and(|s| s > 1) && *y > want)
                };
                if !c.years.iter().any(fits) {
                    continue;
                }
            }
            let row = c.release;
            // A row that declares no seasons is kept: it may be a complete-series pack.
            if let (Some(want), false) = (season, row.seasons.is_empty()) {
                if !row.seasons.contains(&want) {
                    continue;
                }
            }
            // The same release is on several trackers; the info hash says so, or the link where
            // there is none.
            let identity = if row.magnet.is_empty() {
                row.torrent.clone()
            } else {
                magnet_hash(&row.magnet)
            };
            if !seen.insert(identity) {
                continue;
            }
            out.push(row);
        }
        // Enough to choose from: a second query over a full first one adds mostly duplicates.
        if out.len() >= MAX_RELEASES {
            break;
        }
    }

    sort_releases(&mut out);
    out.truncate(MAX_RELEASES);
    Ok(out)
}

/// What a release's `.torrent` link turned out to be.
#[derive(Serialize)]
pub struct ReleaseSource {
    pub magnet: Option<String>,
    pub info_hash: Option<String>,
    pub name: Option<String>,
}

/// A season's `.torrent` is a few hundred kilobytes; past this it is a page.
const MAX_TORRENT_BYTES: usize = 32 * 1024 * 1024;

/// Fetch a release's `.torrent` and put its metadata where `torrent_add` looks first, so that it
/// opens without a DHT lookup; on a private tracker it is the only way in. Direct, not through the
/// torrent proxy, since it is the server the search just reached. Redirects are followed by hand:
/// for a tracker that has only magnets, the link redirects to one.
pub async fn catalog_torrent(url: String) -> Result<ReleaseSource, String> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
            .timeout(TORZNAB_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default()
    });
    let mut next = reqwest::Url::parse(url.trim()).map_err(|_| "bad_url".to_string())?;
    for _ in 0..5 {
        if !matches!(next.scheme(), "http" | "https") {
            return Err("bad_url".into());
        }
        let response = client
            .get(next.clone())
            .send()
            .await
            .map_err(|_| "indexer_unreachable".to_string())?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("bad_url")?;
            if location.starts_with("magnet:") {
                return Ok(ReleaseSource {
                    magnet: Some(location.to_string()),
                    info_hash: None,
                    name: None,
                });
            }
            next = next.join(location).map_err(|_| "bad_url".to_string())?;
            continue;
        }
        indexer_status(response.status())?;
        if response
            .content_length()
            .is_some_and(|n| n as usize > MAX_TORRENT_BYTES)
        {
            return Err("too_large".into());
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| "indexer_unreachable".to_string())?;
        if bytes.len() > MAX_TORRENT_BYTES {
            return Err("too_large".into());
        }
        // A file written to disk: on the blocking pool, as `feed_torrent` does it.
        let (info_hash, name) =
            crate::net_runtime::spawn_blocking(move || crate::torrent::cache_metadata(&bytes))
                .await
                .map_err(|e| e.to_string())??;
        return Ok(ReleaseSource {
            magnet: None,
            info_hash: Some(info_hash),
            name,
        });
    }
    Err("bad_url".into())
}

/// 1 for anything flagged as high dynamic range, 0 for ordinary. Not a ladder: over 768 rows the
/// field held only `sdr` and `hdr`, so an unknown value is likelier a new HDR flavor.
fn dynamic_rank(video_type: &str) -> i32 {
    match video_type.trim().to_ascii_lowercase().as_str() {
        "" | "sdr" => 0,
        _ => 1,
    }
}

/// Order the releases: quality first, then dynamic range, then seeders, then size. A release nobody
/// seeds sinks to the bottom (13 of 95 4K rows in one answer), or the first row would often be one
/// that never downloads. This also decides which releases survive `MAX_RELEASES`; the page may
/// re-sort (`sortedReleases`) but not recover a dropped row.
fn sort_releases(out: &mut [Release]) {
    out.sort_by(|a, b| {
        (b.seeders > 0)
            .cmp(&(a.seeders > 0))
            .then(b.quality.cmp(&a.quality))
            .then(dynamic_rank(&b.video_type).cmp(&dynamic_rank(&a.video_type)))
            .then(b.seeders.cmp(&a.seeders))
            .then(b.size.cmp(&a.size))
    });
}

/// Look for a newer release of something already on disk: first the same page with a different
/// torrent, then another page whose name is close enough, published later. Old pages are re-crawled
/// rarely (7 of 464 rows in 180 days), so the first finds little.
///
/// Only a candidate for the caller: replacing a torrent re-checks everything on disk.
#[allow(clippy::too_many_arguments)]
pub async fn catalog_find_update(
    base: String,
    key: Option<String>,
    title: String,
    original_title: String,
    year: Option<i32>,
    season: Option<i32>,
    known_url: String,
    known_hash: String,
    known_name: String,
    known_quality: i64,
) -> Result<Option<Release>, String> {
    let mut releases = catalog_releases(base, key, title, original_title, year, season).await?;
    // Both paths compare hashes, and a row with only a `.torrent` link has none: it would differ
    // from every torrent, the one on disk included.
    releases.retain(|r| !r.magnet.is_empty());
    let known_hash = known_hash.to_lowercase();
    let known_url = known_url.trim();

    // Exact: the same page, a different torrent on it.
    if !known_url.is_empty() {
        if let Some(hit) = releases
            .iter()
            .find(|r| r.url == known_url && magnet_hash(&r.magnet) != known_hash)
        {
            return Ok(Some(hit.clone()));
        }
    }

    // Another page, the same release by name; the newest wins.
    let mut candidates: Vec<&Release> = releases
        .iter()
        .filter(|r| {
            magnet_hash(&r.magnet) != known_hash
                && r.url != known_url
                // The same quality, or it is not an update: two rips of one series can share 7 of
                // 11 tokens, over the 0.6 threshold. `0` is unknown and must match nothing.
                && known_quality > 0
                && r.quality == known_quality
                && looks_like_same_release(&r.title, &known_name)
        })
        .collect();
    candidates.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(candidates.first().map(|r| (*r).clone()))
}

/// Token overlap, the page's rule for a pasted magnet, at the same threshold: a re-upload changes
/// the episode count in the middle of its name, so a prefix test is no use.
fn looks_like_same_release(a: &str, b: &str) -> bool {
    let tokens = |s: &str| -> std::collections::HashSet<String> {
        s.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() > 1)
            .map(|w| w.to_string())
            .collect()
    };
    let (x, y) = (tokens(a), tokens(b));
    if x.len() < 3 || y.len() < 3 {
        return false;
    }
    let (small, large) = if x.len() <= y.len() { (&x, &y) } else { (&y, &x) };
    let shared = small.iter().filter(|w| large.contains(*w)).count();
    shared as f64 / small.len() as f64 >= 0.6
}

/// The info hash out of a magnet, lower-cased, or the whole link when it has none.
fn magnet_hash(magnet: &str) -> String {
    magnet
        .split(['&', '?'])
        .find_map(|part| part.strip_prefix("xt=urn:btih:"))
        .map(|h| h.to_lowercase())
        .unwrap_or_else(|| magnet.to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn certification_follows_the_language_then_the_us() {
        let film = serde_json::json!({ "release_dates": { "results": [
            { "iso_3166_1": "US", "release_dates": [
                { "type": 4, "certification": "" },
                { "type": 4, "certification": "PG-13" },
                { "type": 3, "certification": "R" },
            ] },
            { "iso_3166_1": "RU", "release_dates": [{ "type": 3, "certification": " 16+ " }] },
        ] } });
        assert_eq!(read_certification(&film, "movie", "ru").as_deref(), Some("16+"));
        // The theatrical release's rating before a digital one's; an empty one is no rating.
        assert_eq!(read_certification(&film, "movie", "en").as_deref(), Some("R"));
        // No Chinese rating: the US one.
        assert_eq!(read_certification(&film, "movie", "zh").as_deref(), Some("R"));

        let series = serde_json::json!({ "content_ratings": { "results": [
            { "iso_3166_1": "RU", "rating": "" },
            { "iso_3166_1": "US", "rating": "TV-MA" },
        ] } });
        assert_eq!(read_certification(&series, "tv", "ru").as_deref(), Some("TV-MA"));
        assert_eq!(read_certification(&serde_json::json!({}), "tv", "ru"), None);
        assert_eq!(read_certification(&series, "movie", "en"), None);
    }

    #[test]
    fn fold_crosses_the_alphabets() {
        // Escapes, because as literals the two homoglyph sides would look the same in the file.
        // "Матрица" all in Cyrillic, then with Latin M, a and a.
        let cyrillic = "\u{041C}\u{0430}\u{0442}\u{0440}\u{0438}\u{0446}\u{0430}";
        let mixed = "\u{004D}\u{0061}\u{0442}\u{0440}\u{0438}\u{0446}\u{0061}";
        assert_ne!(cyrillic, mixed, "the fixtures must be different strings");
        assert_eq!(fold(cyrillic), fold(mixed));
        // Cyrillic С against Latin C at the head of a word.
        assert_eq!(fold("\u{0421}osmos"), fold("Cosmos"));
        assert_eq!(fold("The Matrix"), fold("the  matrix!"));
        // Different titles stay apart, or every sequel matches its predecessor.
        assert_ne!(fold("Матрица"), fold("Матрица 2"));
        // `д` and `л` have no Latin twin.
        assert_ne!(fold("дом"), fold("лом"));
    }

    #[test]
    fn magnet_hash_reads_the_btih() {
        assert_eq!(
            magnet_hash("magnet:?xt=urn:btih:61065EA115B7CC3E8DB9FB5AB1F6F327F08BD1C9&tr=http://x"),
            "61065ea115b7cc3e8db9fb5ab1f6f327f08bd1c9"
        );
        assert_eq!(
            magnet_hash("magnet:?xt=urn:btih:ABC&tr=one"),
            magnet_hash("magnet:?xt=urn:btih:abc&tr=two&dn=name")
        );
    }

    fn rel(quality: i64, video_type: &str, seeders: i64, size: u64) -> Release {
        Release {
            title: format!("{quality}p {video_type} s{seeders}"),
            tracker: "t".into(),
            size,
            seeders,
            peers: 0,
            quality,
            video_type: video_type.into(),
            voices: vec![],
            seasons: vec![],
            magnet: format!("magnet:?xt=urn:btih:{quality}{video_type}{seeders}{size}"),
            torrent: String::new(),
            created: String::new(),
            url: String::new(),
        }
    }

    #[test]
    fn releases_group_by_quality_then_dynamic_range() {
        // Shuffled, and each pair differs in one key.
        let mut v = vec![
            rel(1080, "sdr", 900, 5),  // busiest of all, and still not first
            rel(2160, "hdr", 10, 5),
            rel(720, "hdr", 500, 5),
            rel(2160, "sdr", 400, 5),
            rel(2160, "hdr", 50, 5),
            rel(1080, "hdr", 3, 5),
        ];
        sort_releases(&mut v);
        let order: Vec<_> = v.iter().map(|r| (r.quality, r.video_type.as_str(), r.seeders)).collect();
        assert_eq!(
            order,
            vec![
                (2160, "hdr", 50),
                (2160, "hdr", 10),
                (2160, "sdr", 400),
                (1080, "hdr", 3),
                (1080, "sdr", 900),
                (720, "hdr", 500),
            ],
            "quality is the outer key, dynamic range the inner one, seeders decide inside a group"
        );
    }

    #[test]
    fn a_release_nobody_seeds_sinks_to_the_bottom() {
        let mut v = vec![
            rel(2160, "hdr", 0, 9),
            rel(480, "sdr", 1, 9),
            rel(2160, "hdr", 0, 20),
        ];
        sort_releases(&mut v);
        assert_eq!(v[0].quality, 480, "the only live release must come first");
        // Among the dead ones the ordinary rules still apply.
        assert_eq!((v[1].quality, v[1].size), (2160, 20));
        assert_eq!((v[2].quality, v[2].size), (2160, 9));
    }

    #[test]
    fn dynamic_rank_buckets_anything_flagged() {
        assert_eq!(dynamic_rank("sdr"), 0);
        assert_eq!(dynamic_rank(""), 0);
        assert_eq!(dynamic_rank("SDR"), 0);
        assert_eq!(dynamic_rank("hdr"), 1);
        assert_eq!(dynamic_rank("HDR10"), 1);
        assert_eq!(dynamic_rank("dv"), 1);
    }

    #[test]
    fn only_the_built_in_proxy_gets_the_short_fuses() {
        let short = |raw: &str| std::ptr::eq(proxy_http(&proxy_base(raw).unwrap()), tmdb_http());
        assert!(short("https://tmdb.frameplayer.app"));
        assert!(short("https://tmdb.frameplayer.app/"));
        assert!(short("https://tmdb-mirror.frameplayer.app"));
        assert!(!short("https://tmdb.frameplayer.app:8443"));
        assert!(!short("https://tmdb.frameplayer.app/own"));
        assert!(!short("https://proxy.example.com"));
        assert!(!short("http://localhost:8787"));
    }

    #[test]
    fn proxy_base_refuses_plaintext_off_loopback() {
        assert!(proxy_base("http://example.org").is_err());
        assert!(proxy_base("ws://example.org").is_err());
        assert!(proxy_base("example.org").is_err());
        assert!(proxy_base("   ").is_err());
        // Loopback is exempt, so a proxy on this machine needs no certificate.
        assert_eq!(proxy_base("http://127.0.0.1:8090").unwrap(), "http://127.0.0.1:8090");
        assert_eq!(proxy_base("http://localhost:8090/").unwrap(), "http://localhost:8090");
        // And the trailing slash goes, or every URL built from it doubles one.
        assert_eq!(proxy_base("https://example.org///").unwrap(), "https://example.org");
    }

    #[test]
    fn same_release_matches_a_re_upload_and_not_a_neighbor() {
        // An uploader adds an episode, and the count changes in the middle of the name.
        let before = "Some Show / Сериал [2024, WEB-DL 1080p] Серии: 1-8 из 10 Dub + Sub";
        let after = "Some Show / Сериал [2024, WEB-DL 1080p] Серии: 1-10 из 10 Dub + Sub";
        assert!(looks_like_same_release(before, after));

        // The name alone is not enough: these two share 7 of 11 tokens, 0.64, which is why
        // `catalog_find_update` also requires the quality to match.
        let other = "Some Show / Сериал [2024, BDRemux 2160p HDR] Серии: 1-10 из 10 MVO";
        assert!(
            looks_like_same_release(before, other),
            "if this stops matching, the quality guard in catalog_find_update is no \
             longer load-bearing and the comment there should say so"
        );

        // Too little to judge is a refusal.
        assert!(!looks_like_same_release("Show", "Show"));
    }

    fn torznab_url(base: &str, key: &str) -> String {
        match indexer(base, key).unwrap() {
            Indexer::Torznab(url) => url.to_string(),
            Indexer::Jacred(base) => panic!("{base} read as the jacred API"),
        }
    }

    #[test]
    fn an_address_says_which_dialect_it_speaks() {
        // Jackett's "Copy Torznab Feed".
        assert_eq!(
            torznab_url("http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab/", "K"),
            "http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab/api?apikey=K"
        );
        // Prowlarr's per-indexer address is recognizable only by the key.
        assert_eq!(torznab_url("http://nas.local:9696/3/", "K"), "http://nas.local:9696/3/api?apikey=K");
        // The whole endpoint pasted, key included; a search left in it is dropped.
        assert_eq!(
            torznab_url("http://h:9696/3/api?apikey=K&t=search&q=dune", ""),
            "http://h:9696/3/api?apikey=K"
        );
        // The field's key beats one left in the address.
        assert_eq!(torznab_url("http://h/3/api?apikey=OLD", "NEW"), "http://h/3/api?apikey=NEW");
        // A bare base with no key is the jacred API it always was.
        assert!(matches!(indexer("https://example.org/", ""), Ok(Indexer::Jacred(b)) if b == "https://example.org"));
        assert_eq!(indexer("  ", "K").err().as_deref(), Some("no_indexer"));
        assert_eq!(indexer("localhost:9117", "").err().as_deref(), Some("bad_indexer"));
        assert_eq!(indexer("not a url", "").err().as_deref(), Some("bad_indexer"));
    }

    #[test]
    fn torznab_errors_are_read_out_of_the_body() {
        assert_eq!(
            torznab_error(r#"<?xml version="1.0" encoding="UTF-8"?><error code="100" description="Invalid API Key" />"#),
            Some(100)
        );
        assert_eq!(torznab_error("<error description=\"x\"/>"), Some(0));
        assert_eq!(torznab_error("<rss><channel></channel></rss>"), None);
        // An item that merely mentions an error is not one.
        assert_eq!(torznab_error("<rss><item><title><error></title></item></rss>"), None);
    }

    #[test]
    fn a_name_offers_its_titles_and_not_its_mentions() {
        let forum = "Дюна: Часть вторая / Dune: Part Two (Дени Вильнёв / Denis Villeneuve) [2024, США, фантастика, WEB-DL 2160p, HDR10] Dub + Original";
        let names: Vec<String> = title_names(forum).iter().map(|n| fold(n)).collect();
        assert!(names.contains(&fold("Dune: Part Two")));
        assert!(names.contains(&fold("Дюна: Часть вторая")));
        // The director in the parentheses is not a title.
        assert!(!names.contains(&fold("Denis Villeneuve")));

        let scene = "Blade.Runner.2049.2017.1080p.BluRay.x264-GRP";
        let names: Vec<String> = title_names(scene).iter().map(|n| fold(n)).collect();
        assert!(names.contains(&fold("Blade Runner 2049")));
        // A prefix offered too — which is why the year filter has to see 2017.
        assert!(names.contains(&fold("Blade Runner")));
        assert_eq!(title_years(scene), vec![2049, 2017]);

        let anime = "[Group] Sousou no Frieren - 05 (1080p) [ABCD1234]";
        let names: Vec<String> = title_names(anime).iter().map(|n| fold(n)).collect();
        assert!(names.contains(&fold("Sousou no Frieren")));

        // And a different film that contains the title is not the title.
        let sequel = "Dune.Part.Three.2026.2160p.WEB-DL";
        assert!(!title_names(sequel).iter().any(|n| fold(n) == fold("Dune: Part Two")));
    }

    #[test]
    fn quality_and_dynamic_range_from_a_name() {
        assert_eq!(title_quality("Film.2024.2160p.WEB-DL.DV.HDR"), 2160);
        assert_eq!(title_quality("Фильм [2024, BDRip 1080p]"), 1080);
        // A written height beats a "4K" that describes the source.
        assert_eq!(title_quality("Film 4K Remaster 1080p"), 1080);
        assert_eq!(title_quality("Film UHD BDRemux"), 2160);
        assert_eq!(title_quality("Film DVDRip"), 0);
        assert_eq!(title_dynamic("Film.2160p.DV.HDR10"), "dv");
        assert_eq!(title_dynamic("Film 2160p Dolby Vision"), "dv");
        assert_eq!(title_dynamic("Film [WEB-DL 2160p, HDR10+]"), "hdr");
        // HDRip and DVDRip are rips, not dynamic range.
        assert_eq!(title_dynamic("Film HDRip DVDRip"), "");
    }

    #[test]
    fn seasons_from_a_name() {
        assert_eq!(title_seasons("Show.S02E05.1080p"), vec![2]);
        assert_eq!(title_seasons("Show S01-S03 Complete"), vec![1, 2, 3]);
        assert_eq!(title_seasons("Show.S01-03.1080p"), vec![1, 2, 3]);
        assert_eq!(title_seasons("Сериал / Show / Сезон: 2 / Серии: 1-8 из 8 [2024]"), vec![2]);
        assert_eq!(title_seasons("Сериал (Сезоны 1-4) [2019-2024]"), vec![1, 2, 3, 4]);
        assert_eq!(title_seasons("Сериал 3 сезон"), vec![3]);
        assert_eq!(title_seasons("Show Season 2 1080p"), vec![2]);
        // An episode range is not a season range.
        assert_eq!(title_seasons("Show.S01E01-E05"), vec![1]);
        // A film says nothing, and nothing is what comes back.
        assert!(title_seasons("Film.2024.1080p.WEB-DL").is_empty());
        assert!(title_seasons("Seven Samurai 1954").is_empty());
    }

    #[test]
    fn a_jackett_item_becomes_a_release() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
  <item>
    <title>Film.2024.2160p.WEB-DL.DV.HDR</title>
    <guid>https://tracker.example/details/1</guid>
    <jackettindexer id="t">Tracker</jackettindexer>
    <comments>https://tracker.example/details/1</comments>
    <pubDate>Tue, 15 Sep 2026 12:50:59 +0000</pubDate>
    <size>1000</size>
    <link>http://127.0.0.1:9117/dl/t/?jackett_apikey=K&amp;path=x</link>
    <enclosure url="http://127.0.0.1:9117/dl/t/?jackett_apikey=K&amp;path=x" length="1000" type="application/x-bittorrent" />
    <torznab:attr name="seeders" value="12" />
    <torznab:attr name="peers" value="15" />
    <torznab:attr name="infohash" value="0123456789ABCDEF0123456789ABCDEF01234567" />
  </item>
  <item><title>Nothing to open</title><guid>https://tracker.example/details/2</guid></item>
</channel></rss>"#;
        let feed = crate::feed::parse_feed(xml).unwrap();
        let rows: Vec<Candidate> = feed.items.into_iter().filter_map(torznab_candidate).collect();
        assert_eq!(rows.len(), 1, "an item with nothing to open is not a release");
        let r = &rows[0].release;
        assert_eq!((r.quality, r.video_type.as_str(), r.seeders, r.size), (2160, "dv", 12, 1000));
        assert_eq!(r.tracker, "Tracker");
        assert_eq!(r.url, "https://tracker.example/details/1");
        assert_eq!(r.magnet, "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567");
        assert_eq!(r.torrent, "http://127.0.0.1:9117/dl/t/?jackett_apikey=K&path=x");
        assert_eq!(r.created, "2026-09-15T12:50:59Z");
        assert_eq!(rows[0].years, vec![2024]);
    }

    #[test]
    fn iso_time_inverts_the_feed_epoch() {
        assert_eq!(iso_time(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_time(1_789_476_659), "2026-09-15T12:50:59Z");
        assert_eq!(iso_time(951_782_400), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn tmdb_lang_is_a_full_tag() {
        assert_eq!(tmdb_lang("ru"), "ru-RU");
        assert_eq!(tmdb_lang("en"), "en-US");
        assert_eq!(tmdb_lang("zh"), "zh-CN");
    }
}
