//! Covers for the start screen's cards: which film or series a file or a torrent is, asked of the
//! metadata service (TMDB through our proxy, `catalog.rs`) by its name.
//!
//! **This is the tenth privacy enforcement point**, and the reason it is a module of its own rather
//! than two more calls in `catalog.rs`. A catalog search sends what the viewer typed; this sends the
//! name of a file they hold, or of a torrent they downloaded — what is being watched, as surely as a
//! stored position names it. So the decision whether anything may leave is taken **here, at the
//! point the request leaves**, not only in the page that asked:
//!
//! - the viewer's switch ("Look up covers"), which only counts while the catalog is on and not
//!   suppressed: the page hands the combined answer over (`allow`) whenever one of the three changes,
//!   and it starts off, so a host whose page never said yes sends nothing;
//! - the source must be a file on this machine or a torrent (`thumbs::is_file_or_torrent`): a link's
//!   name is its site's, and anything that cannot be placed is refused;
//! - and the privacy decision (`thumbs::is_private`): the history switched off, an excluded folder,
//!   outside the allowed ones. The same function the thumbnail cache and the subtitle hash ask.
//!   A torrent is held to more (`torrent_excluded`): its own folder and the torrents' folder must
//!   be outside every excluded folder, with or without a whitelist.
//!
//! The page applies the same rules before it asks (`lib/covers/`), which is what keeps it from
//! asking; this is what keeps a page that forgot one from being answered. What the page sends with
//! the source is the query it parsed from that source's name, and this module cannot check that
//! the two belong together — only that the source it names may be spoken of at all.
//!
//! A `.nfo` file beside a local video is read here too (`read_nfo`): when it names the TMDB id, the
//! page needs no search. It sends nothing, and is refused for a private file all the same, since its
//! answer is only ever used to look the title up.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;

use crate::catalog::{read_item, tmdb_get, tmdb_lang, CatalogItem};

/// The page's answer: the switch on, the catalog on and not suppressed. Off until it says so.
static ALLOWED: AtomicBool = AtomicBool::new(false);

/// The longest query sent: a parsed title is a few words, and a whole path is never one.
const MAX_QUERY: usize = 200;
/// How many search results come back: the page scores a handful, never a page of them.
const MAX_RESULTS: usize = 8;

/// The page's switch, as the page combines it with the catalog's (`syncCoverGate` in the page).
pub fn allow(on: bool) {
    ALLOWED.store(on, Ordering::SeqCst);
}

/// Why nothing may be sent about `source`, or None when it may.
pub(crate) fn refusal(source: &str) -> Option<&'static str> {
    refusal_under(source, ALLOWED.load(Ordering::SeqCst), crate::thumbs::is_private, torrent_excluded)
}

/// The info hash a torrent source names: `torrent:<hash>/…` or the loopback stream's `/t/<hash>/`.
fn torrent_hash(source: &str) -> Option<&str> {
    let at = source.find("torrent:").map(|i| i + 8).or_else(|| source.find("/t/").map(|i| i + 3))?;
    source.get(at..at + 40).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Whether a torrent may not be named because of the folder rules: the torrents' folder inside an
/// excluded one, or the torrent's own folder (an older download folder keeps its torrents) refused.
fn torrent_excluded(source: &str) -> bool {
    if crate::thumbs::torrent_root_excluded() {
        return true;
    }
    if !crate::thumbs::folder_rules_on() {
        return false;
    }
    let folder = torrent_hash(source).and_then(|hash| crate::torrent::torrent_folder(hash.to_string()).ok().flatten());
    folder_refused(folder.as_deref(), crate::thumbs::is_private)
}

/// A torrent's own folder under the folder rules, judged as any path on this machine is: inside an
/// excluded folder, or outside every allowed one, or not found, and the torrent is not named.
fn folder_refused(folder: Option<&str>, private: impl Fn(&str) -> bool) -> bool {
    folder.is_none_or(private)
}

/// `refusal` with the switch and the privacy decisions given, for the tests. `torrents_excluded`:
/// the torrents' folder is inside an excluded one (or unknown while one is), which refuses every
/// torrent here even without a whitelist — stricter than the shared decision, for what leaves.
fn refusal_under(source: &str, allowed: bool, private: impl Fn(&str) -> bool, torrents_excluded: impl Fn(&str) -> bool) -> Option<&'static str> {
    if !allowed {
        return Some("cover_off");
    }
    if source.trim().is_empty() || !crate::thumbs::is_file_or_torrent(source) {
        return Some("cover_source");
    }
    if private(source) || (crate::thumbs::is_torrent(source) && torrents_excluded(source)) {
        return Some("cover_private");
    }
    None
}

fn checked_kind(kind: &str) -> Result<&str, String> {
    match kind {
        "movie" | "tv" => Ok(kind),
        _ => Err("bad_kind".into()),
    }
}

/// Films or series named like the query: TMDB's `/search/movie` or `/search/tv`, adult titles
/// excluded, in the interface's language. `source` is the file or torrent the query was parsed
/// from, which is what the gate is asked about.
pub async fn search(proxy: String, source: String, kind: String, query: String, locale: String) -> Result<Vec<CatalogItem>, String> {
    if let Some(why) = refusal(&source) {
        return Err(why.into());
    }
    let kind = checked_kind(&kind)?;
    let query: String = query.trim().chars().take(MAX_QUERY).collect();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let body = tmdb_get(
        &proxy,
        &format!("/search/{kind}"),
        &[
            ("query", query),
            ("language", tmdb_lang(&locale).to_string()),
            ("include_adult", "false".into()),
        ],
    )
    .await?;
    Ok(body
        .get("results")
        .and_then(|r| r.as_array())
        .map(|rows| rows.iter().filter_map(|v| read_item(v, Some(kind))).take(MAX_RESULTS).collect())
        .unwrap_or_default())
}

/// One episode of a season, as a series card and its episode list read it.
#[derive(Serialize, Debug, PartialEq)]
pub struct CoverEpisode {
    pub number: i32,
    pub name: String,
    /// `YYYY-MM-DD`; None while TMDB has no date.
    pub air_date: Option<String>,
    /// Minutes; None while TMDB has none.
    pub runtime: Option<i32>,
}

/// What the page scores a candidate by, and keeps of the one it takes.
#[derive(Serialize)]
pub struct CoverDetails {
    #[serde(flatten)]
    pub item: CatalogItem,
    /// A film's length in minutes.
    pub runtime: Option<i32>,
    /// A series' usual episode length in minutes, TMDB's first `episode_run_time`.
    pub episode_runtime: Option<i32>,
    /// The season asked for, and its episodes; None when none was asked or TMDB has no such season.
    pub season: Option<i32>,
    pub episodes: Option<Vec<CoverEpisode>>,
    /// The title's id at IMDb, which the open databases of openings are filed by (`skip_times.rs`).
    pub imdb: Option<String>,
}

/// A title's details: a film's runtime, or a series' episode length, one season's episodes and its IMDb
/// id — in the same request (`append_to_response`, which the proxy passes on).
pub async fn details(proxy: String, source: String, kind: String, id: i64, season: Option<i32>, locale: String) -> Result<CoverDetails, String> {
    if let Some(why) = refusal(&source) {
        return Err(why.into());
    }
    let kind = checked_kind(&kind)?;
    let season = season.filter(|n| kind == "tv" && *n >= 0);
    let mut params = vec![("language", tmdb_lang(&locale).to_string())];
    // A film's own answer carries its IMDb id; a series' has to be asked for.
    if kind == "tv" {
        params.push(("append_to_response", season.map_or("external_ids".into(), |n| format!("season/{n},external_ids"))));
    }
    let body = tmdb_get(&proxy, &format!("/{kind}/{id}"), &params).await?;
    read_details(&body, kind, season)
}

fn read_details(body: &serde_json::Value, kind: &str, season: Option<i32>) -> Result<CoverDetails, String> {
    let item = read_item(body, Some(kind)).ok_or("no_item")?;
    let minutes = |v: Option<&serde_json::Value>| v.and_then(|r| r.as_i64()).filter(|r| *r > 0).map(|r| r as i32);
    let episodes = season.and_then(|n| body.get(format!("season/{n}"))).and_then(|s| s.get("episodes")).and_then(|e| e.as_array()).map(|rows| {
        rows.iter()
            .filter_map(|e| {
                Some(CoverEpisode {
                    number: e.get("episode_number")?.as_i64()? as i32,
                    name: e.get("name").and_then(|n| n.as_str()).unwrap_or_default().to_string(),
                    air_date: e.get("air_date").and_then(|d| d.as_str()).filter(|d| !d.is_empty()).map(str::to_string),
                    runtime: minutes(e.get("runtime")),
                })
            })
            .collect::<Vec<_>>()
    });
    Ok(CoverDetails {
        item,
        runtime: minutes(body.get("runtime")),
        episode_runtime: minutes(body.get("episode_run_time").and_then(|r| r.as_array()).and_then(|r| r.first())),
        season: episodes.as_ref().and(season),
        episodes,
        imdb: body
            .get("imdb_id")
            .or_else(|| body.get("external_ids").and_then(|x| x.get("imdb_id")))
            .and_then(|v| v.as_str())
            .filter(|id| id.starts_with("tt"))
            .map(str::to_string),
    })
}

/// A TMDB id found in a `.nfo` file.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct NfoId {
    pub kind: &'static str,
    pub id: i64,
}

/// The largest `.nfo` read: the files Kodi and the media managers write are a few kilobytes.
const MAX_NFO: u64 = 256 * 1024;

/// The TMDB id a `.nfo` beside `path` names: `<stem>.nfo` or `movie.nfo` in its folder, else
/// `tvshow.nfo` there or one folder up (a season's folder). None while the switch is off, for a
/// private file, a source that is not a file, or nothing found.
pub fn read_nfo(path: &str) -> Option<NfoId> {
    // The whole gate, the switch included: a lookup that was waiting when the switch went off
    // reads nothing (`refusal` asks `is_private` too).
    if !is_local_path(path) || refusal(path).is_some() {
        return None;
    }
    let file = Path::new(path);
    let dir = file.parent()?;
    let mut tries: Vec<PathBuf> = Vec::new();
    if let Some(stem) = file.file_stem() {
        let mut own = stem.to_os_string();
        own.push(".nfo");
        tries.push(dir.join(own));
    }
    tries.push(dir.join("movie.nfo"));
    tries.push(dir.join("tvshow.nfo"));
    if let Some(up) = dir.parent() {
        tries.push(up.join("tvshow.nfo"));
    }
    tries.into_iter().find_map(|nfo| {
        // The `.nfo` itself is judged too: the series' one in the folder over a season's may be
        // outside the allowed folders while the season's folder is inside.
        if crate::thumbs::is_private(&nfo.to_string_lossy()) {
            return None;
        }
        let meta = std::fs::metadata(&nfo).ok()?;
        if !meta.is_file() || meta.len() > MAX_NFO {
            return None;
        }
        parse_nfo(&String::from_utf8_lossy(&std::fs::read(&nfo).ok()?))
    })
}

/// The id out of a `.nfo`'s text: a TMDB address (`themoviedb.org/movie/123`, `/tv/456`), else
/// Kodi's `<uniqueid type="tmdb">` or an older `<tmdbid>`, whose kind is the document's: `<movie>`
/// a film, `<tvshow>` a series. An episode's own file names the *episode's* id there, which is no
/// title's, so only an address counts in one.
pub fn parse_nfo(text: &str) -> Option<NfoId> {
    let lower = text.to_ascii_lowercase();
    for (marker, kind) in [("themoviedb.org/movie/", "movie"), ("themoviedb.org/tv/", "tv")] {
        if let Some(at) = lower.find(marker) {
            if let Some(id) = leading_number(&lower[at + marker.len()..]) {
                return Some(NfoId { kind, id });
            }
        }
    }
    let kind = if lower.contains("<episodedetails") {
        return None;
    } else if lower.contains("<tvshow") {
        "tv"
    } else if lower.contains("<movie") {
        "movie"
    } else {
        return None;
    };
    let tagged = |open_at: usize| -> Option<i64> {
        let rest = &lower[open_at..];
        let body = &rest[rest.find('>')? + 1..];
        leading_number(body.trim_start())
    };
    let mut from = 0;
    while let Some(at) = lower[from..].find("<uniqueid") {
        let start = from + at;
        let head_end = lower[start..].find('>').map(|e| start + e)?;
        let head = &lower[start..head_end];
        if head.contains("type=\"tmdb\"") || head.contains("type='tmdb'") {
            if let Some(id) = tagged(start) {
                return Some(NfoId { kind, id });
            }
        }
        from = head_end;
    }
    lower.find("<tmdbid>").and_then(tagged).map(|id| NfoId { kind, id })
}

/// An absolute path on this machine (`/…`, `C:\…`, `\\server\…`), not a URL or an id.
fn is_local_path(path: &str) -> bool {
    let b = path.as_bytes();
    path.starts_with('/') || path.starts_with("\\\\") || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
}

fn leading_number(s: &str) -> Option<i64> {
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok().filter(|id| *id > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_leaves_without_the_switch_or_for_a_private_or_unplaceable_source() {
        let none = |_: &str| false;
        let no = |_: &str| false;
        assert_eq!(refusal_under("/Users/anna/Films/Dune.mkv", false, none, no), Some("cover_off"));
        assert_eq!(refusal_under("/Users/anna/Films/Dune.mkv", true, none, no), None);
        assert_eq!(refusal_under("torrent:0123456789abcdef0123456789abcdef01234567/2", true, none, no), None);
        assert_eq!(refusal_under("http://127.0.0.1:8123/t/0123456789abcdef0123456789abcdef01234567/0", true, none, no), None);
        assert_eq!(refusal_under("https://example.com/watch?v=1", true, none, no), Some("cover_source"));
        assert_eq!(refusal_under("Dune.mkv", true, none, no), Some("cover_source"));
        assert_eq!(refusal_under("", true, none, no), Some("cover_source"));
        let private = |s: &str| s.starts_with("/Users/anna/Private");
        assert_eq!(refusal_under("/Users/anna/Private/a.mkv", true, private, no), Some("cover_private"));
        // The torrents' folder excluded: every torrent is refused, a local file is not.
        let yes = |_: &str| true;
        assert_eq!(refusal_under("torrent:0123456789abcdef0123456789abcdef01234567/2", true, none, yes), Some("cover_private"));
        assert_eq!(refusal_under("/Users/anna/Films/Dune.mkv", true, none, yes), None);
        assert_eq!(torrent_hash("torrent:0123456789abcdef0123456789abcdef01234567/2"), Some("0123456789abcdef0123456789abcdef01234567"));
        assert_eq!(torrent_hash("http://127.0.0.1:8123/t/0123456789abcdef0123456789abcdef01234567/0"), Some("0123456789abcdef0123456789abcdef01234567"));
        assert_eq!(torrent_hash("/Users/anna/Films/Dune.mkv"), None);
    }

    #[test]
    fn a_torrent_in_a_folder_outside_the_allowed_ones_is_refused() {
        // The current torrents' folder is allowed; an older one the torrent stayed in is not.
        let state = crate::thumbs::PrivacyState {
            allowed: vec!["/Volumes/New".into()],
            torrent_root: "/Volumes/New/torrents".into(),
            ..Default::default()
        };
        let private = |p: &str| crate::thumbs::decide(p, &state);
        assert!(!private("torrent:0123456789abcdef0123456789abcdef01234567/2"));
        assert!(folder_refused(Some("/Volumes/Old/torrents/a"), private));
        assert!(!folder_refused(Some("/Volumes/New/torrents/a"), private));
        assert!(folder_refused(None, private));
    }

    #[test]
    fn the_real_gate_starts_closed() {
        // Nothing has called `allow` in this process unless a test did; the flag starts off.
        allow(false);
        assert_eq!(refusal("/Users/anna/Films/Dune.mkv"), Some("cover_off"));
        // A `.nfo` is not read while it is closed, though one lies beside the file.
        let dir = std::env::temp_dir().join(format!("fp-covers-nfo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("movie.nfo"), "https://www.themoviedb.org/movie/693134").unwrap();
        let film = dir.join("Dune.mkv");
        assert_eq!(read_nfo(&film.to_string_lossy()), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nfo_ids_by_address_and_by_tag() {
        assert_eq!(parse_nfo("https://www.themoviedb.org/movie/693134-dune-part-two"), Some(NfoId { kind: "movie", id: 693134 }));
        assert_eq!(parse_nfo("<tvshow><title>X</title>\n https://www.themoviedb.org/tv/1399</tvshow>"), Some(NfoId { kind: "tv", id: 1399 }));
        assert_eq!(
            parse_nfo(r#"<?xml version="1.0"?><movie><uniqueid type="imdb">tt1</uniqueid><uniqueid type="tmdb" default="true">157336</uniqueid></movie>"#),
            Some(NfoId { kind: "movie", id: 157336 })
        );
        assert_eq!(parse_nfo("<tvshow><tmdbid>1399</tmdbid></tvshow>"), Some(NfoId { kind: "tv", id: 1399 }));
        // An episode's own id is no title's.
        assert_eq!(parse_nfo(r#"<episodedetails><uniqueid type="tmdb">63056</uniqueid></episodedetails>"#), None);
        assert_eq!(parse_nfo("<movie><uniqueid type=\"imdb\">tt0816692</uniqueid></movie>"), None);
        assert_eq!(parse_nfo("nothing here"), None);
    }

    #[test]
    fn details_read_a_film_and_a_season() {
        let film = serde_json::json!({ "id": 157336, "title": "Interstellar", "original_title": "Interstellar", "release_date": "2014-11-05", "runtime": 169, "poster_path": "/p.jpg" });
        let d = read_details(&film, "movie", None).unwrap();
        assert_eq!(d.runtime, Some(169));
        assert!(d.episodes.is_none());
        assert_eq!(d.imdb, None);
        let film = serde_json::json!({ "id": 157336, "title": "Interstellar", "imdb_id": "tt0816692" });
        assert_eq!(read_details(&film, "movie", None).unwrap().imdb.as_deref(), Some("tt0816692"));
        let show = serde_json::json!({
            "external_ids": { "imdb_id": "tt0000001" },
            "id": 1, "name": "Show", "original_name": "Show", "first_air_date": "2019-01-01", "episode_run_time": [44],
            "season/2": { "episodes": [
                { "episode_number": 1, "name": "One", "air_date": "2020-01-01", "runtime": 45 },
                { "episode_number": 2, "name": "Two", "air_date": "", "runtime": null }
            ] }
        });
        let d = read_details(&show, "tv", Some(2)).unwrap();
        assert_eq!(d.episode_runtime, Some(44));
        assert_eq!(d.season, Some(2));
        assert_eq!(d.imdb.as_deref(), Some("tt0000001"));
        let eps = d.episodes.unwrap();
        assert_eq!(eps.len(), 2);
        assert_eq!(eps[1], CoverEpisode { number: 2, name: "Two".into(), air_date: None, runtime: None });
        let none = read_details(&show, "tv", Some(3)).unwrap();
        assert_eq!(none.season, None);
    }
}
