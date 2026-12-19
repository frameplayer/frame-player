//! Openings, recaps and credits marked by other people: two open databases, kept on this machine and
//! searched here.
//!
//! **Nothing says what is being watched.** Both databases are published whole, so the player downloads
//! the files as they are and looks the episode up in its own copy. A request to their API would name
//! the episode at the moment it is watched, which is what this avoids; the request made here is the
//! same for everybody.
//!
//! - **IntroDB** (introdb.app), ODbL 1.0: by IMDb id, season and episode, films too; published daily.
//!   It does not say which cut a mark was made on, so its marks are held against the file's length
//!   (`introdb_marks`).
//! - **AniSkip** (aniskip.com), ODbL 1.0: anime, by MyAnimeList id and episode, published weekly.
//!   Every row carries the length of the file it was made on, and only a row of this file's length is
//!   used: the same episode with a distributor's logo in front of it is the same marks twelve seconds
//!   late.
//! - **The table of ids** (Fribb's anime-lists) says which MyAnimeList entry an episode of a TMDB series
//!   is: a series there is often several entries here, each numbered from one.
//!
//! **Asked for at launch and when a file opens, at most every `INTERVAL`**, or `RETRY` after a check
//! that failed (`refresh`), and by `ETag`: a file that has not changed is an empty answer. What arrives
//! replaces the copy only once it has been read through (`Source::sound`), so a truncated download or an
//! error page leaves the old one.
//!
//! What the marks are worth, and why the player's own search comes first: `docs/rules/mpv-playback.md`.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// The least time between two checks of the databases, across launches.
const INTERVAL: Duration = Duration::from_secs(4 * 3600);
/// After a check that failed.
const RETRY: Duration = Duration::from_secs(30 * 60);
const TIMEOUT: Duration = Duration::from_secs(60);
/// The largest download taken, and the largest it may unpack to. The files are 0.8–1.7 MB packed.
const MAX_BYTES: usize = 24 * 1024 * 1024;
const MAX_UNPACKED: u64 = 256 * 1024 * 1024;
/// A database with fewer rows than this is not the database.
const MIN_ROWS: usize = 1000;

/// AniSkip's rows are for a file of one length; this far from it is the same file.
const SAME_CUT_SECONDS: f64 = 3.0;
/// A mark that ends this far past the file was made on another cut.
const PAST_END_SECONDS: f64 = 3.0;
/// Credits that end this close to the file's end run to it.
const TO_END_SECONDS: f64 = 5.0;
/// IntroDB's credits that end further than this before the file does were made on a shorter cut.
const MAX_TAIL_SECONDS: f64 = 120.0;
/// Nothing shorter is worth a button; nothing longer is an opening.
const MIN_SECONDS: f64 = 15.0;
const MAX_INTRO_SECONDS: f64 = 300.0;
/// How far from the end an episode's credits and a film's may begin.
const MAX_CREDITS_SECONDS: f64 = 15.0 * 60.0;
const MAX_FILM_CREDITS_SECONDS: f64 = 30.0 * 60.0;

const INTRODB_HEADER: &str = "imdb_id,is_movie,season,episode,segment,start_ms,end_ms,";
const ANISKIP_HEADER: &str = "anime_id,episode_number,provider_name,skip_type,votes,start_time,end_time,episode_length,submit_date";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    IntroDb,
    AniSkip,
    Ids,
}

const SOURCES: [Source; 3] = [Source::IntroDb, Source::AniSkip, Source::Ids];

impl Source {
    fn url(self) -> &'static str {
        match self {
            Source::IntroDb => "https://data.introdb.app/latest/segments.csv.gz",
            Source::AniSkip => "https://raw.githubusercontent.com/aniskip/sanitize-db-dump/HEAD/skip_times_public.csv",
            Source::Ids => "https://raw.githubusercontent.com/Fribb/anime-lists/HEAD/anime-list-mini.json",
        }
    }

    fn file(self) -> &'static str {
        match self {
            Source::IntroDb => "introdb",
            Source::AniSkip => "aniskip",
            Source::Ids => "anime-ids",
        }
    }

    /// Whether what arrived is this database, read to its end: a packed file's checksum is at the end.
    fn sound(self, bytes: &[u8]) -> bool {
        let reader = unpacked(std::io::Cursor::new(bytes));
        let table = |header: &str| {
            let mut lines = reader.lines();
            if !matches!(lines.next(), Some(Ok(first)) if first.starts_with(header)) {
                return false;
            }
            let mut rows = 0;
            for line in lines {
                if line.is_err() {
                    return false;
                }
                rows += 1;
            }
            rows >= MIN_ROWS
        };
        match self {
            Source::IntroDb => table(INTRODB_HEADER),
            Source::AniSkip => table(ANISKIP_HEADER),
            Source::Ids => serde_json::from_reader::<_, Vec<AnimeIds>>(unpacked(std::io::Cursor::new(bytes))).is_ok_and(|l| l.len() >= MIN_ROWS),
        }
    }
}

/// A reader of at most `left` bytes. More than that is an error and not an end: cut off in silence, a file
/// would pass for a whole one with its last rows missing.
struct Capped<R> {
    inner: R,
    left: u64,
}

impl<R: Read> Read for Capped<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.left == 0 {
            return match self.inner.read(&mut [0])? {
                0 => Ok(0),
                _ => Err(std::io::Error::other("larger than a database is")),
            };
        }
        let most = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..most])?;
        self.left -= read as u64;
        Ok(read)
    }
}

/// The text of a file that may be packed, never more than `MAX_UNPACKED` of it.
fn unpacked<'a>(mut raw: impl BufRead + 'a) -> Box<dyn BufRead + 'a> {
    let packed = raw.fill_buf().is_ok_and(|b| b.starts_with(&[0x1f, 0x8b]));
    if packed {
        Box::new(BufReader::new(Capped { inner: flate2::bufread::MultiGzDecoder::new(raw), left: MAX_UNPACKED }))
    } else {
        Box::new(BufReader::new(Capped { inner: raw, left: MAX_UNPACKED }))
    }
}

// ---- Keeping the copies --------------------------------------------------

#[derive(Serialize, Deserialize, Default)]
struct State {
    /// When the databases were last checked, in seconds since 1970.
    #[serde(default)]
    checked: u64,
    /// When a check last failed, kept so that a relaunch does not ask at once again.
    #[serde(default)]
    failed: u64,
    /// The `ETag` of each copy and the copy's length, by `Source::file`. A copy of another length was written
    /// by another player on this folder, and its tag is not known.
    #[serde(default)]
    tags: std::collections::BTreeMap<String, (String, u64)>,
}

fn dir() -> PathBuf {
    crate::commands::cache_dir().join("skip-times")
}

/// The copies here, for a window this process opens (`guest.rs`), in its own cache folder. Without them
/// it finds nothing, which is all that is lost.
pub fn copy_for(cache: &Path) {
    let (from, to) = (dir(), cache.join("skip-times"));
    if from.exists() && std::fs::create_dir_all(&to).is_ok() {
        for source in SOURCES {
            let _ = std::fs::copy(from.join(source.file()), to.join(source.file()));
        }
    }
}

fn load_state(dir: &Path) -> State {
    std::fs::read(dir.join("state.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_state(dir: &Path, state: &State) -> std::io::Result<()> {
    write_whole(&dir.join("state.json"), &serde_json::to_vec(state)?)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Whether the databases are to be checked again. A clock set back since the last check is due too.
fn due(state: &State, now: u64) -> bool {
    let past = |at: u64, wait: Duration| at > now || now - at >= wait.as_secs();
    past(state.checked, INTERVAL) && past(state.failed, RETRY)
}

/// Written beside and renamed over: a reader finds the old file or the new one.
fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

/// One check at a time.
static CHECKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Check the databases, when that is due, and answer whether any copy changed. The page calls it only
/// while the setting is on, at launch and when a file opens. A window opened by another has a folder of
/// its own that goes with it, and downloads nothing for it.
pub async fn refresh() -> Result<bool, String> {
    if crate::guest::is_guest() {
        return Ok(false);
    }
    let _one = CHECKING.lock().await;
    let dir = dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // And one among the players on this folder: the state is read under the lock, so the second finds it not due.
    // It goes with the file.
    let alone = std::fs::File::create(dir.join("lock")).map_err(|e| e.to_string())?;
    if alone.try_lock().is_err() {
        return Ok(false);
    }
    let mut state = load_state(&dir);
    if !due(&state, now()) {
        return Ok(false);
    }
    // Counted as failed until it is over: a player closed in the middle of it does not ask again at its next start.
    // Where that cannot be written nothing is asked, or every start would ask.
    state.failed = now();
    save_state(&dir, &state).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let mut changed = false;
    let mut error = None;
    for source in SOURCES {
        let path = dir.join(source.file());
        let length = std::fs::metadata(&path).map(|m| m.len()).ok();
        let etag = state.tags.get(source.file()).filter(|(_, l)| Some(*l) == length).map(|(tag, _)| tag.clone());
        match fetch(&client, source, etag).await {
            Ok(None) => {}
            Ok(Some((bytes, etag))) => {
                let size = bytes.len();
                let target = path.clone();
                let written = crate::net_runtime::spawn_blocking(move || {
                    if !source.sound(&bytes) {
                        return Err("not the database".to_string());
                    }
                    std::fs::create_dir_all(target.parent().unwrap_or(Path::new("."))).and_then(|()| write_whole(&target, &bytes)).map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| e.to_string())?;
                match written {
                    Ok(()) => {
                        match etag {
                            Some(tag) => state.tags.insert(source.file().into(), (tag, size as u64)),
                            None => state.tags.remove(source.file()),
                        };
                        changed = true;
                        eprintln!("[skip] {} updated, {} KB", source.file(), size / 1024);
                    }
                    Err(e) => error = Some(format!("{}: {e}", source.file())),
                }
            }
            Err(e) => error = Some(format!("{}: {e}", source.file())),
        }
    }
    // Only a check all three answered counts for `INTERVAL`; the tags of those that did are kept.
    match error {
        None => (state.checked, state.failed) = (now(), 0),
        Some(_) => state.failed = now(),
    }
    if let Err(e) = save_state(&dir, &state) {
        eprintln!("[skip] the date of the check was not kept ({e}); asked again in half an hour");
    }
    if let Some(e) = error {
        eprintln!("[skip] the databases were not all reached ({e}); the copies here stay");
    }
    Ok(changed)
}

/// One database from its publisher: `None` when it has not changed since `etag`.
async fn fetch(client: &reqwest::Client, source: Source, etag: Option<String>) -> Result<Option<(Vec<u8>, Option<String>)>, String> {
    // Asked packed and kept packed: this client does not unpack by itself.
    let mut ask = client.get(source.url()).header("accept-encoding", "gzip");
    if let Some(tag) = etag {
        ask = ask.header("if-none-match", tag);
    }
    let mut answer = ask.send().await.map_err(|e| e.without_url().to_string())?;
    if answer.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(None);
    }
    if !answer.status().is_success() {
        return Err(format!("HTTP {}", answer.status()));
    }
    let tag = answer.headers().get("etag").and_then(|v| v.to_str().ok()).map(str::to_string);
    let mut bytes = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(|e| e.without_url().to_string())? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some((bytes, tag)))
}

// ---- Finding an episode --------------------------------------------------

/// What is asked about: the title as TMDB and IMDb number it, and the file's place in it.
#[derive(Deserialize, Debug, Clone)]
pub struct Asked {
    pub kind: String,
    /// An anime's entry, as a plugin names it: `episode` is counted in it, and the series is found from it.
    #[serde(default)]
    pub mal: Option<i64>,
    #[serde(default)]
    pub anilist: Option<i64>,
    #[serde(default)]
    pub anidb: Option<i64>,
    #[serde(default)]
    pub tmdb: Option<i64>,
    #[serde(default)]
    pub imdb: Option<String>,
    /// None for an episode numbered through its series, as anime releases are.
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
    /// The file's length in seconds.
    pub duration: f64,
}

/// One stretch, and which database marked it.
#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
pub struct Mark {
    pub start: f64,
    pub end: f64,
    pub by: &'static str,
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Marks {
    pub intro: Option<Mark>,
    pub recap: Option<Mark>,
    pub credits: Option<Mark>,
}

#[derive(Deserialize)]
struct AnimeIds {
    #[serde(rename = "type", default)]
    form: Option<String>,
    #[serde(default)]
    mal_id: Option<i64>,
    #[serde(default)]
    anilist_id: Option<i64>,
    #[serde(default)]
    anidb_id: Option<i64>,
    #[serde(default)]
    imdb_id: Option<Vec<String>>,
    #[serde(default)]
    themoviedb_id: Option<TmdbIds>,
    #[serde(default)]
    season: Option<Numbers>,
    #[serde(default)]
    episode_offset: Option<Numbers>,
}

#[derive(Deserialize)]
struct TmdbIds {
    #[serde(default)]
    tv: Option<i64>,
}

#[derive(Deserialize, Clone, Copy, Default)]
struct Numbers {
    #[serde(default)]
    tvdb: Option<i64>,
    #[serde(default)]
    tmdb: Option<i64>,
}

/// The file's place in each database.
#[derive(Debug, Default, PartialEq)]
struct Place {
    /// MyAnimeList's entry and the episode in it.
    mal: Option<(i64, i64)>,
    imdb: Option<String>,
    /// The season IMDb would file it under, and the episode in it.
    season: Option<i64>,
    episode: Option<i64>,
    /// TVDB and TMDB number it differently: no database is asked by a season and an episode then.
    ambiguous: bool,
}

/// The place of an episode whose entry is named. Entries several of which share one AniDB number (a season
/// and its later part) are not told apart by it. MyAnimeList's own number needs no table: the episode of a
/// series too new for it is still found in AniSkip.
fn place_of_entry(list: &[AnimeIds], asked: &Asked, episode: i64) -> Place {
    let by = |wanted: Option<i64>, of: fn(&AnimeIds) -> Option<i64>| -> Option<&AnimeIds> {
        let wanted = wanted?;
        let mut here = list.iter().filter(|a| of(a) == Some(wanted));
        here.next().filter(|_| here.next().is_none())
    };
    let entry = by(asked.mal, |a| a.mal_id).or_else(|| by(asked.anilist, |a| a.anilist_id)).or_else(|| by(asked.anidb, |a| a.anidb_id));
    let mal = asked.mal.or(entry.and_then(|a| a.mal_id)).map(|m| (m, episode));
    let Some(entry) = entry else { return Place { mal, ..Default::default() } };
    let offset = |number: fn(&Numbers) -> Option<i64>| entry.episode_offset.as_ref().and_then(number).unwrap_or(0);
    let at = entry.season.as_ref().and_then(|s| s.tvdb.map(|n| (n, offset(|o| o.tvdb))).or(s.tmdb.map(|n| (n, offset(|o| o.tmdb)))));
    Place {
        mal,
        imdb: entry.imdb_id.as_ref().and_then(|ids| ids.first().cloned()),
        season: at.map(|(season, _)| season).filter(|&s| s > 0),
        episode: at.map(|(_, before)| before + episode),
        ambiguous: false,
    }
}

/// Which entry of MyAnimeList an episode is, and what else the table knows.
///
/// A season of a series may be several entries ("part 2" starts at one again), told apart by
/// `episode_offset`; TVDB and TMDB may cut the same series into seasons differently, and a file's name
/// follows either. Where the two give different episodes there is no telling which the name meant, and
/// nothing is answered. Two entries in one place by either (a remake, a recut) leave no entry at all, though the
/// season and the episode still say where IntroDB has it. An episode numbered through its series is taken only for a series of one
/// season, where the numbers are the season's own.
fn place(list: &[AnimeIds], tmdb: i64, season: Option<i64>, episode: i64) -> Place {
    let mine: Vec<&AnimeIds> = list
        .iter()
        .filter(|a| a.themoviedb_id.as_ref().and_then(|t| t.tv) == Some(tmdb) && matches!(a.form.as_deref(), Some("TV" | "ONA")) && a.mal_id.is_some())
        // Season 0 is the specials'.
        .filter(|a| a.season.is_none_or(|s| s.tvdb.or(s.tmdb) != Some(0)))
        .collect();
    let imdb = mine.iter().find_map(|a| a.imdb_id.as_ref()?.first().cloned());
    let wanted = match season {
        Some(s) => s,
        None if mine.len() == 1 && mine[0].season.is_none() => {
            return Place { mal: mine[0].mal_id.map(|m| (m, episode)), imdb, ..Default::default() };
        }
        None if !mine.is_empty() && mine.iter().all(|a| a.season.is_some_and(|s| s.tvdb.unwrap_or(1) == 1 && s.tmdb.unwrap_or(1) == 1)) => 1,
        None => return Place { imdb, ..Default::default() },
    };
    // None: this numbering has no entry there. `Err`: it has two.
    let by = |number: fn(&Numbers) -> Option<i64>| -> Option<Result<(i64, i64), ()>> {
        let offset = |a: &AnimeIds| a.episode_offset.as_ref().and_then(number).unwrap_or(0);
        let here: Vec<&&AnimeIds> = mine.iter().filter(|a| a.season.as_ref().and_then(number) == Some(wanted) && offset(a) < episode).collect();
        let last = here.iter().map(|a| offset(a)).max()?;
        let mut last = here.iter().filter(|a| offset(a) == last);
        let only = last.next()?;
        Some(if last.next().is_none() { Ok((only.mal_id?, episode - offset(only))) } else { Err(()) })
    };
    let (tvdb, tmdb) = (by(|n| n.tvdb), by(|n| n.tmdb));
    let ambiguous = matches!((tvdb, tmdb), (Some(Ok(a)), Some(Ok(b))) if a != b);
    let mal = match (tvdb, tmdb) {
        (Some(Err(())), _) | (_, Some(Err(()))) => None,
        _ if ambiguous => None,
        _ => tvdb.or(tmdb).and_then(Result::ok),
    };
    Place { mal, imdb, season: Some(wanted), episode: Some(episode), ambiguous }
}

#[derive(Clone, Copy, PartialEq)]
enum Segment {
    Intro,
    Recap,
    Credits,
}

/// A mark as the button can use it, or None when it cannot be this file's.
fn fitted(segment: Segment, start: f64, end: f64, duration: f64, film: bool, by: &'static str) -> Option<Mark> {
    if !(start.is_finite() && end.is_finite()) || start < 0.0 || end > duration + PAST_END_SECONDS {
        return None;
    }
    let end = if segment == Segment::Credits && duration - end <= TO_END_SECONDS { duration } else { end.min(duration) };
    let length = end - start;
    let ok = length >= MIN_SECONDS
        && match segment {
            Segment::Intro | Segment::Recap => length <= MAX_INTRO_SECONDS && start < duration / 2.0,
            Segment::Credits => start > duration / 2.0 && duration - start <= if film { MAX_FILM_CREDITS_SECONDS } else { MAX_CREDITS_SECONDS },
        };
    ok.then_some(Mark { start, end, by })
}

/// AniSkip's marks for an entry's episode: the rows of this file's length, the best voted one of each
/// kind. A row voted down is not used, nor "mixed" ones, where the opening plays over the story.
fn aniskip_marks(rows: impl BufRead, mal: i64, episode: i64, duration: f64) -> Marks {
    let key = format!("{mal},{episode},");
    let mut best: [Option<(i64, f64, String, Mark)>; 3] = [None, None, None];
    for line in rows.lines().map_while(Result::ok).filter(|l| l.starts_with(&key)) {
        // From the end: the third column is a site's name, which may hold a comma.
        let mut cells = line.trim_end().rsplitn(7, ',');
        let Some((date, length, end, start, votes, kind)) = (|| Some((cells.next()?, cells.next()?, cells.next()?, cells.next()?, cells.next()?, cells.next()?)))() else { continue };
        let (Ok(length), Ok(end), Ok(start), Ok(votes)) = (length.parse::<f64>(), end.parse::<f64>(), start.parse::<f64>(), votes.parse::<i64>()) else { continue };
        let (at, segment) = match kind {
            "op" => (0, Segment::Intro),
            "recap" => (1, Segment::Recap),
            "ed" => (2, Segment::Credits),
            _ => continue,
        };
        let off = (length - duration).abs();
        if votes < 0 || off.is_nan() || off > SAME_CUT_SECONDS {
            continue;
        }
        let Some(mark) = fitted(segment, start, end, duration, false, "aniskip") else { continue };
        let better = best[at].as_ref().is_none_or(|(v, o, d, _)| (votes, -off, date) > (*v, -*o, d.as_str()));
        if better {
            best[at] = Some((votes, off, date.to_string(), mark));
        }
    }
    let [intro, recap, credits] = best.map(|b| b.map(|(.., mark)| mark));
    Marks { intro, recap, credits }
}

/// IntroDB's marks for an episode, or for a film (`at` None). They do not say which cut they were made
/// on, so one that ends after the file does refuses them all, and credits that end long before it are
/// of a shorter cut.
fn introdb_marks(rows: impl BufRead, imdb: &str, at: Option<(i64, i64)>, duration: f64) -> Marks {
    let key = match at {
        Some((season, episode)) => format!("{imdb},f,{season},{episode},"),
        None => format!("{imdb},t,"),
    };
    let mut marks = Marks::default();
    for line in rows.lines().map_while(Result::ok).filter(|l| l.starts_with(&key)) {
        let mut cells = line.split(',').skip(4);
        let (Some(kind), Some(start), Some(end)) = (cells.next(), cells.next(), cells.next()) else { continue };
        let (Ok(start), Ok(end)) = (start.parse::<f64>(), end.parse::<f64>()) else { continue };
        let (start, end) = (start / 1000.0, end / 1000.0);
        if end > duration + PAST_END_SECONDS {
            return Marks::default();
        }
        let (slot, segment) = match kind {
            "intro" => (&mut marks.intro, Segment::Intro),
            "recap" => (&mut marks.recap, Segment::Recap),
            "outro" if duration - end <= MAX_TAIL_SECONDS => (&mut marks.credits, Segment::Credits),
            _ => continue,
        };
        *slot = fitted(segment, start, end, duration, at.is_none(), "introdb");
    }
    marks
}

/// AniSkip's marks where it has them, since they are of this file's length, and IntroDB's in the rest. A
/// recap that runs into the opening is one of the two mistaken: the opening is kept.
fn combined(aniskip: Marks, introdb: Marks) -> Marks {
    let intro = aniskip.intro.or(introdb.intro);
    let recap = aniskip.recap.or(introdb.recap).filter(|r| intro.is_none_or(|i| r.end <= i.start + 1.0 || r.start >= i.end - 1.0));
    Marks { intro, recap, credits: aniskip.credits.or(introdb.credits) }
}

fn open(dir: &Path, source: Source) -> Option<Box<dyn BufRead>> {
    Some(unpacked(BufReader::new(std::fs::File::open(dir.join(source.file())).ok()?)))
}

fn find_in(dir: &Path, asked: &Asked) -> Marks {
    let film = asked.kind == "movie";
    if !asked.duration.is_finite() || asked.duration <= 0.0 || (!film && asked.episode.is_none_or(|e| e < 1)) {
        return Marks::default();
    }
    let imdb = asked.imdb.clone().filter(|id| id.starts_with("tt") && id[2..].bytes().all(|b| b.is_ascii_digit()));
    let anime = asked.mal.or(asked.anilist).or(asked.anidb).is_some();
    let list: Vec<AnimeIds> = if film && !anime { Vec::new() } else { open(dir, Source::Ids).and_then(|r| serde_json::from_reader(r).ok()).unwrap_or_default() };
    if film {
        let at = if anime { place_of_entry(&list, asked, 1) } else { Place::default() };
        let aniskip = match (at.mal, open(dir, Source::AniSkip)) {
            (Some((mal, n)), Some(rows)) => aniskip_marks(rows, mal, n, asked.duration),
            _ => Marks::default(),
        };
        let introdb = match (imdb.or(at.imdb), open(dir, Source::IntroDb)) {
            (Some(id), Some(rows)) => introdb_marks(rows, &id, None, asked.duration),
            _ => Marks::default(),
        };
        return combined(aniskip, introdb);
    }
    let episode = asked.episode.unwrap_or_default();
    let at = match asked.tmdb {
        _ if anime => place_of_entry(&list, asked, episode),
        Some(tmdb) => place(&list, tmdb, asked.season, episode),
        None => Place::default(),
    };
    drop(list);
    let aniskip = match (at.mal, open(dir, Source::AniSkip)) {
        (Some((mal, n)), Some(rows)) => aniskip_marks(rows, mal, n, asked.duration),
        _ => Marks::default(),
    };
    // An entry's episode is not the series': with an entry named, only its place in the table says which.
    if at.ambiguous {
        return combined(aniskip, Marks::default());
    }
    let (season, n) = if anime { (at.season, at.episode) } else { (asked.season.or(at.season), Some(episode)) };
    let introdb = match (imdb.or(at.imdb), season.zip(n), open(dir, Source::IntroDb)) {
        (Some(id), Some(place), Some(rows)) => introdb_marks(rows, &id, Some(place), asked.duration),
        _ => Marks::default(),
    };
    combined(aniskip, introdb)
}

/// The marks for a file, out of the copies on this machine. Sends nothing.
pub async fn find(asked: Asked) -> Result<Marks, String> {
    // One at a time: each reads the files through.
    static ONE: Mutex<()> = Mutex::new(());
    crate::net_runtime::spawn_blocking(move || {
        let _held = ONE.lock().unwrap_or_else(|e| e.into_inner());
        find_in(&dir(), &asked)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mark(start: f64, end: f64, by: &'static str) -> Option<Mark> {
        Some(Mark { start, end, by })
    }

    fn ids(json: &str) -> Vec<AnimeIds> {
        serde_json::from_str(json).unwrap()
    }

    const ANI: &str = "anime_id,episode_number,provider_name,skip_type,votes,start_time,end_time,episode_length,submit_date\n\
        100,2,\"Site, the\",op,0,13,103,1427,2026-01-01\n\
        100,2,Site,op,1,25,115,1503.7,2026-01-02\n\
        100,2,Site,op,-1,40,130,1427,2026-01-03\n\
        100,2,Site,mixed-ed,5,1226,1316,1427,2026-01-03\n\
        100,2,Site,ed,0,1237,1326,1406,2026-01-03\n\
        100,21,Site,op,9,500,590,1427,2026-01-03\n";

    #[test]
    fn aniskip_takes_only_rows_of_this_length_and_not_voted_down() {
        let m = aniskip_marks(ANI.as_bytes(), 100, 2, 1427.3);
        assert_eq!(m, Marks { intro: mark(13.0, 103.0, "aniskip"), recap: None, credits: None });
        // The other cut has its own row, and its own credits.
        assert_eq!(aniskip_marks(ANI.as_bytes(), 100, 2, 1503.0).intro, mark(25.0, 115.0, "aniskip"));
        assert_eq!(aniskip_marks(ANI.as_bytes(), 100, 2, 1405.0).credits, mark(1237.0, 1326.0, "aniskip"));
        assert_eq!(aniskip_marks(ANI.as_bytes(), 10, 2, 1427.0), Marks::default());
    }

    const INTRO: &str = "imdb_id,is_movie,season,episode,segment,start_ms,end_ms,confidence,submission_count,updated_at\n\
        tt1,f,1,1,recap,0,50000,1.000,1,x\n\
        tt1,f,1,1,intro,298000,408000,1.000,2,x\n\
        tt1,f,1,1,outro,3047000,3107000,1.000,1,x\n\
        tt1,f,1,2,intro,212000,221000,1.000,1,x\n\
        tt1,f,1,10,intro,10000,90000,1.000,1,x\n\
        tt2,t,0,0,outro,6000000,6500000,1.000,1,x\n";

    #[test]
    fn introdb_marks_are_held_against_the_files_length() {
        let at = Some((1, 1));
        let m = introdb_marks(INTRO.as_bytes(), "tt1", at, 3108.9);
        assert_eq!(m.recap, mark(0.0, 50.0, "introdb"));
        assert_eq!(m.intro, mark(298.0, 408.0, "introdb"));
        // Two seconds before the end is the end.
        assert_eq!(m.credits, mark(3047.0, 3108.9, "introdb"));
        // A shorter file: another cut, and its opening is not trusted either.
        assert_eq!(introdb_marks(INTRO.as_bytes(), "tt1", at, 3000.0), Marks::default());
        // Two episodes in one file: the first one's credits are in the middle of it.
        assert_eq!(introdb_marks(INTRO.as_bytes(), "tt1", at, 6200.0).credits, None);
        // A nine-second title card gets no button, and episode 10 is not episode 1.
        assert_eq!(introdb_marks(INTRO.as_bytes(), "tt1", Some((1, 2)), 2465.0), Marks::default());
        assert_eq!(introdb_marks(INTRO.as_bytes(), "tt2", None, 6503.0).credits, mark(6000.0, 6503.0, "introdb"));
    }

    #[test]
    fn a_recap_over_the_opening_gives_way_to_it() {
        let intro = Marks { intro: mark(20.0, 110.0, "aniskip"), ..Default::default() };
        let recap = |start, end| Marks { recap: mark(start, end, "introdb"), ..Default::default() };
        assert_eq!(combined(intro, recap(0.0, 60.0)).recap, None);
        let intro = Marks { intro: mark(60.0, 150.0, "aniskip"), ..Default::default() };
        assert_eq!(combined(intro, recap(0.0, 60.0)).recap, mark(0.0, 60.0, "introdb"));
    }

    #[test]
    fn an_episode_is_placed_in_its_own_entry() {
        let two_parts = ids(
            r#"[{"type":"TV","mal_id":1,"imdb_id":["tt9"],"themoviedb_id":{"tv":7},"season":{"tvdb":1,"tmdb":1}},
                {"type":"TV","mal_id":2,"themoviedb_id":{"tv":7},"season":{"tvdb":1,"tmdb":1},"episode_offset":{"tvdb":11,"tmdb":11}},
                {"type":"SPECIAL","mal_id":3,"themoviedb_id":{"tv":7},"season":{"tvdb":0,"tmdb":0}},
                {"type":"MOVIE","mal_id":4,"themoviedb_id":{"movie":[7]}}]"#,
        );
        let at = |season, episode| place(&two_parts, 7, season, episode);
        assert_eq!(at(Some(1), 11), Place { mal: Some((1, 11)), imdb: Some("tt9".into()), season: Some(1), episode: Some(11), ambiguous: false });
        assert_eq!(at(Some(1), 14).mal, Some((2, 3)));
        // Numbered through a series of one season: the season's own numbers.
        assert_eq!(at(None, 14), Place { mal: Some((2, 3)), imdb: Some("tt9".into()), season: Some(1), episode: Some(14), ambiguous: false });
        assert_eq!(at(Some(2), 1).mal, None);
        assert_eq!(place(&two_parts, 8, Some(1), 1), Place { season: Some(1), episode: Some(1), ..Default::default() });
    }

    #[test]
    fn a_named_entry_is_found_by_any_of_its_numbers() {
        let list = ids(
            r#"[{"type":"TV","mal_id":1,"anilist_id":10,"anidb_id":100,"imdb_id":["tt9"],"season":{"tvdb":1,"tmdb":1}},
                {"type":"TV","mal_id":2,"anilist_id":20,"anidb_id":100,"imdb_id":["tt9"],"season":{"tvdb":1,"tmdb":1},"episode_offset":{"tvdb":11,"tmdb":11}}]"#,
        );
        let at = |ask: &str| place_of_entry(&list, &serde_json::from_str(&format!(r#"{{"kind":"tv","duration":1,{ask}}}"#)).unwrap(), 3);
        // The third episode of the second part is the series' fourteenth.
        let second = Place { mal: Some((2, 3)), imdb: Some("tt9".into()), season: Some(1), episode: Some(14), ambiguous: false };
        assert_eq!(at(r#""mal":2"#), second);
        assert_eq!(at(r#""anilist":20"#), second);
        // One AniDB number for both parts; an entry the table does not have yet.
        assert_eq!(at(r#""anidb":100"#), Place::default());
        assert_eq!(at(r#""mal":77"#), Place { mal: Some((77, 3)), ..Default::default() });
    }

    #[test]
    fn seasons_cut_differently_are_not_guessed_at() {
        let list = ids(
            r#"[{"type":"TV","mal_id":1,"themoviedb_id":{"tv":7},"season":{"tvdb":1,"tmdb":1}},
                {"type":"TV","mal_id":2,"themoviedb_id":{"tv":7},"season":{"tvdb":2,"tmdb":1},"episode_offset":{"tmdb":24}},
                {"type":"TV","mal_id":5,"themoviedb_id":{"tv":8}}]"#,
        );
        assert_eq!(place(&list, 7, Some(2), 3).mal, Some((2, 3)));
        // Episode 30 of season 1: TMDB's numbering alone knows one, TVDB's would give entry 1 a thirtieth.
        let at = place(&list, 7, Some(1), 30);
        assert_eq!((at.mal, at.ambiguous), (None, true));
        // Two seasons: an episode numbered through the series is not a season's.
        assert_eq!(place(&list, 7, None, 3).mal, None);
        // A series with no seasons at all is numbered through.
        assert_eq!(place(&list, 8, None, 1000), Place { mal: Some((5, 1000)), ..Default::default() });
    }

    #[test]
    fn two_entries_in_one_place_are_not_told_apart_by_the_other_numbering() {
        let list = ids(
            r#"[{"type":"TV","mal_id":1,"imdb_id":["tt9"],"themoviedb_id":{"tv":7},"season":{"tvdb":1,"tmdb":1}},
                {"type":"ONA","mal_id":2,"themoviedb_id":{"tv":7},"season":{"tvdb":1}}]"#,
        );
        assert_eq!(place(&list, 7, Some(1), 3), Place { imdb: Some("tt9".into()), season: Some(1), episode: Some(3), ..Default::default() });
    }

    #[test]
    fn a_file_larger_than_the_most_taken_is_no_end() {
        let read = |left| std::io::read_to_string(Capped { inner: &b"12345"[..], left });
        assert_eq!(read(5).unwrap(), "12345");
        assert!(read(4).is_err());
    }

    #[test]
    fn a_check_is_due_after_the_interval_or_a_clock_set_back() {
        let hours = |h: u64| h * 3600;
        let at = |checked, failed, now| due(&State { checked, failed, ..Default::default() }, now);
        assert!(at(0, 0, hours(500_000)));
        assert!(!at(hours(100), 0, hours(103)));
        assert!(at(hours(100), 0, hours(104)));
        assert!(at(hours(100), 0, hours(99)));
        // A failed check is asked again after half an hour, a relaunch between them or not.
        assert!(!at(0, hours(100), hours(100) + 60));
        assert!(at(0, hours(100), hours(101)));
    }

    #[test]
    fn a_truncated_or_foreign_download_is_refused() {
        use std::io::Write;
        let mut text = String::from(ANI.lines().next().unwrap());
        for n in 0..MIN_ROWS {
            text.push_str(&format!("\n{n},1,Site,op,0,1,91,1427,2026-01-01"));
        }
        assert!(Source::AniSkip.sound(text.as_bytes()));
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(text.as_bytes()).unwrap();
        let packed = gz.finish().unwrap();
        assert!(Source::AniSkip.sound(&packed));
        assert!(!Source::AniSkip.sound(&packed[..packed.len() - 8]));
        assert!(!Source::AniSkip.sound(ANI.as_bytes()));
        assert!(!Source::IntroDb.sound(text.as_bytes()));
        assert!(!Source::Ids.sound(b"<html></html>"));
    }

    /// The databases as they are today, by hand:
    /// `FP_SKIP_ASK='{"kind":"tv","tmdb":207332,"episode":3,"duration":1427.1}' cargo test skip_times::tests::real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_databases() {
        let Ok(asks) = std::env::var("FP_SKIP_ASK") else { return };
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        for _ in 0..2 {
            let t = std::time::Instant::now();
            println!("refresh: {:?} in {:.2} s", rt.block_on(refresh()), t.elapsed().as_secs_f64());
        }
        // The second check of a run is not due; with the date forgotten it asks by `ETag`.
        let mut state = load_state(&dir());
        state.checked = 0;
        std::fs::write(dir().join("state.json"), serde_json::to_vec(&state).unwrap()).unwrap();
        println!("by ETag: {:?}", rt.block_on(refresh()));
        for ask in asks.lines().filter(|l| !l.trim().is_empty()) {
            let asked: Asked = serde_json::from_str(ask).unwrap();
            let t = std::time::Instant::now();
            println!("{ask} -> {:?} in {:.0} ms", find_in(&dir(), &asked), t.elapsed().as_secs_f64() * 1000.0);
        }
    }
}
