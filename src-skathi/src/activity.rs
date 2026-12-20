//! The daily activity report (ROADMAP-v2 V2-25): at most one request in a UTC day the player was
//! used, to `frameplayer.app/api/activity` (the site's worker, `site/activity/` in the repository),
//! so that how many people use the player in a day, a week and a month is known.
//!
//! **There is no identifier.** This side remembers the day it last reported and says itself whether
//! this report is the first of the week and of the month; the intake adds those answers up, and two
//! reports cannot be told to be one installation's. The report is the day, the system, the version,
//! those answers and how long ago the player was installed, as a bucket ([`Report`]): nothing about
//! a file, a title or what was watched, no country, no model, no language.
//!
//! **The page decides when, this side whether.** The page asks when the window is in front of the
//! viewer, and only once the viewer has been told (`app/src/lib/activity.svelte.ts`) and while the
//! switch is on. Refused here whatever the page says: a development build, a run on a data folder of
//! its own (`FPUI_DATA_DIR`, a test), and a window opened by another player, which is the same
//! installation.
//!
//! The state is `activity.json` in the data folder: the day of the installation (absent for one made
//! before this existed, whose age is then `unknown` and which is never a first), the last day
//! reported, and that report, which the settings show. A request that never connected by either name
//! of the site is tried again at the next ask; anything after a connection may have been counted with
//! only its answer lost, so it is the day's report, and a day is rather missed than counted twice.
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const URL: &str = "https://frameplayer.app/api/activity";
/// The same intake by its other name, for a network that cuts the first (`feedback.rs`).
const MIRROR_URL: &str = "https://mirror.frameplayer.app/api/activity";
const TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const STATE_FILE: &str = "activity.json";

/// What is sent, whole. The intake refuses a field it does not know (`site/activity/report.ts`);
/// the two are held together by `../shared/activity-report.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    v: u8,
    day: String,
    platform: String,
    version: String,
    first: bool,
    new_week: bool,
    new_month: bool,
    age: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
struct State {
    /// Days since 1970, UTC; absent for an installation older than this file.
    installed: Option<i64>,
    /// The last day reported.
    last: Option<i64>,
    /// The last report, as it was sent.
    report: Option<Report>,
}

/// The year, the month and the day of a day since 1970 (Howard Hinnant's `civil_from_days`).
fn civil(day: i64) -> (i64, i64, i64) {
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

/// The ISO week a day is in, counted from 1970's first: weeks start on Monday, and day 0 was a Thursday.
fn week(day: i64) -> i64 {
    (day + 3).div_euclid(7)
}

fn month(day: i64) -> (i64, i64) {
    let (y, m, _) = civil(day);
    (y, m)
}

fn age(installed: Option<i64>, today: i64) -> &'static str {
    match installed.map(|i| today - i) {
        None => "unknown",
        // A clock set back since: as new as it can be.
        Some(i64::MIN..=0) => "d0",
        Some(1..=6) => "d1_6",
        Some(7..=29) => "d7_29",
        Some(30..=89) => "d30_89",
        Some(_) => "d90plus",
    }
}

/// Today's report, or nothing when today has one.
fn due(state: &State, today: i64, version: &str) -> Option<Report> {
    if state.last == Some(today) {
        return None;
    }
    let (y, m, d) = civil(today);
    Some(Report {
        v: 1,
        day: format!("{y:04}-{m:02}-{d:02}"),
        platform: if cfg!(target_os = "macos") { "macos" } else { "windows" }.into(),
        version: version.into(),
        first: state.last.is_none() && state.installed.is_some(),
        new_week: state.last.map(week) != Some(week(today)),
        new_month: state.last.map(month) != Some(month(today)),
        age: age(state.installed, today).into(),
    })
}

/// The state on disk. None when there is none yet, or when the file is not one: that is an
/// installation of unknown age taken as having reported today (`report_to`), so that damage never
/// adds a count.
fn load(path: &Path) -> std::io::Result<Option<State>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn save(path: &Path, state: &State) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let part = path.with_extension("json.part");
    std::fs::write(&part, serde_json::to_vec_pretty(state)?)?;
    std::fs::rename(&part, path)
}

fn path() -> PathBuf {
    crate::commands::data_dir().join(STATE_FILE)
}

fn today() -> i64 {
    let s = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    (s / 86_400) as i64
}

/// `FP_ACTIVITY_URL` points a development build at a local `wrangler dev`; a release build ignores it.
fn override_url() -> Option<String> {
    if cfg!(debug_assertions) {
        return std::env::var("FP_ACTIVITY_URL").ok().filter(|u| !u.is_empty());
    }
    None
}

/// Where this copy reports, by the names to try in order; none for a copy that does not.
fn roads() -> Vec<String> {
    if crate::guest::is_guest() {
        return Vec::new();
    }
    if let Some(url) = override_url() {
        return vec![url];
    }
    let counted = !cfg!(debug_assertions) && crate::commands::installed() && std::env::var_os("FPUI_DATA_DIR").is_none();
    if counted {
        vec![URL.into(), MIRROR_URL.into()]
    } else {
        Vec::new()
    }
}

/// Whether the report reached one of `roads`, or may have: false only when no connection was made.
async fn send(roads: &[String], report: &Report) -> bool {
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build();
    let Ok(client) = client else { return false };
    for url in roads {
        match client.post(url).json(report).send().await {
            Ok(res) => {
                if !res.status().is_success() {
                    eprintln!("[activity] refused: {}", res.status().as_u16());
                }
                return true;
            }
            Err(e) if e.is_connect() => {}
            Err(_) => return true,
        }
    }
    eprintln!("[activity] no connection, tried again later");
    false
}

/// One at a time: two asks in the same moment (the window's focus and the timer) are one report.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn report_to(path: &Path, roads: &[String], today: i64, version: &str, fresh: bool) -> Result<Option<Report>, String> {
    let _one = ONE.lock().await;
    let mut state = match load(path).map_err(|e| e.to_string())? {
        Some(state) => state,
        // Kept as what it was read as, or tomorrow would find it damaged and reported again.
        None if path.exists() => {
            let state = State { last: Some(today), ..State::default() };
            return save(path, &state).map(|()| None).map_err(|e| e.to_string());
        }
        None => State { installed: fresh.then_some(today), ..State::default() },
    };
    let Some(report) = due(&state, today, version) else { return Ok(state.report) };
    // Written before anything is sent: without a place to remember the day, every ask would count.
    save(path, &state).map_err(|e| e.to_string())?;
    if send(roads, &report).await {
        state.last = Some(today);
        state.report = Some(report);
        save(path, &state).map_err(|e| e.to_string())?;
    }
    Ok(state.report)
}

/// The player is in use today: reported, if today was not yet. `fresh`: set-up was seen through in
/// this player by a version that counts, so it is a new installation; asked only while there is no
/// state. Answers the last report as it was sent, or nothing.
pub async fn seen(version: String, fresh: bool) -> Result<Option<Report>, String> {
    let roads = roads();
    if roads.is_empty() {
        return Ok(None);
    }
    report_to(&path(), &roads, today(), &version, fresh).await
}

/// The last report as it was sent, for the settings. No request.
pub async fn last() -> Result<Option<Report>, String> {
    Ok(load(&path()).ok().flatten().and_then(|s| s.report))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// 2026-12-20, a Sunday.
    const SUNDAY: i64 = 20_807;

    fn reported(installed: Option<i64>, last: i64) -> State {
        State { installed, last: Some(last), report: None }
    }

    #[test]
    fn days_are_the_calendars() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(SUNDAY), (2026, 12, 20));
        assert_eq!(civil(SUNDAY + 12), (2027, 1, 1));
        assert_eq!(civil(19_782), (2024, 2, 29));
        assert_ne!(week(SUNDAY), week(SUNDAY + 1));
        assert_eq!(week(SUNDAY - 6), week(SUNDAY));
    }

    #[test]
    fn a_day_is_reported_once_and_a_week_and_a_month_once() {
        let first = due(&State { installed: Some(SUNDAY), ..State::default() }, SUNDAY, "2.0.0").unwrap();
        assert!(first.first && first.new_week && first.new_month);
        assert_eq!(first.age, "d0");
        assert_eq!(due(&reported(Some(SUNDAY), SUNDAY), SUNDAY, "2.0.0"), None);
        // Monday: a new week of the same month.
        let monday = due(&reported(Some(SUNDAY), SUNDAY), SUNDAY + 1, "2.0.0").unwrap();
        assert!(!monday.first && monday.new_week && !monday.new_month);
        let tuesday = due(&reported(Some(SUNDAY), SUNDAY + 1), SUNDAY + 2, "2.0.0").unwrap();
        assert!(!tuesday.new_week && !tuesday.new_month);
        // Friday the 1st: a new month in the same week.
        let new_year = due(&reported(Some(SUNDAY), SUNDAY + 11), SUNDAY + 12, "2.0.0").unwrap();
        assert!(!new_year.new_week && new_year.new_month);
        // The same month of another year.
        assert!(due(&reported(None, SUNDAY - 365), SUNDAY, "2.0.0").unwrap().new_month);
    }

    #[test]
    fn an_installation_from_before_is_never_a_first() {
        let r = due(&State::default(), SUNDAY, "2.0.0").unwrap();
        assert!(!r.first && r.new_month);
        assert_eq!(r.age, "unknown");
    }

    #[test]
    fn ages_are_buckets() {
        let ages: Vec<_> = [-3, 0, 1, 6, 7, 29, 30, 89, 90, 4000].iter().map(|d| age(Some(SUNDAY - d), SUNDAY)).collect();
        assert_eq!(ages, ["d0", "d0", "d1_6", "d1_6", "d7_29", "d7_29", "d30_89", "d30_89", "d90plus", "d90plus"]);
    }

    /// The report the intake's own test takes (`site/src/activity-report.test.ts`).
    #[test]
    fn the_report_is_the_one_the_intake_knows() {
        let shared: serde_json::Value = serde_json::from_str(include_str!("../shared/activity-report.json")).unwrap();
        let mut mine = due(&reported(Some(SUNDAY - 20), SUNDAY), SUNDAY, "2.0.0-beta.116");
        assert_eq!(mine, None);
        mine = due(&reported(Some(SUNDAY - 20), SUNDAY - 1), SUNDAY, "2.0.0-beta.116");
        let mut mine = mine.unwrap();
        mine.platform = "macos".into();
        mine.new_month = true;
        assert_eq!(serde_json::to_value(mine).unwrap(), shared);
    }

    /// A server that answers `n` requests with `status` and hands back what it read.
    fn server(status: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let held = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while !String::from_utf8_lossy(&got).trim_end().ends_with('}') {
                match s.read(&mut buf) {
                    Ok(n) if n > 0 => got.extend_from_slice(&buf[..n]),
                    _ => break,
                }
            }
            let _ = write!(s, "HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            String::from_utf8_lossy(&got).into_owned()
        });
        (url, held)
    }

    /// An address nobody listens on.
    fn nowhere() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}/", listener.local_addr().unwrap())
    }

    #[test]
    fn a_day_without_a_connection_is_tried_again_and_an_answered_one_is_done() {
        let dir = std::env::temp_dir().join(format!("fp-activity-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join(STATE_FILE);
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let ask = |roads: &[String], day: i64, fresh: bool| rt.block_on(report_to(&path, roads, day, "2.0.0", fresh)).unwrap();

        assert_eq!(ask(&[nowhere(), nowhere()], SUNDAY, true), None);
        // Still the installation's first, two days later, by the second name.
        let (url, held) = server("204 No Content");
        let sent = ask(&[nowhere(), url], SUNDAY + 2, false).unwrap();
        assert!(sent.first);
        assert_eq!(sent.age, "d1_6");
        let body = held.join().unwrap();
        assert!(body.ends_with(&serde_json::to_string(&sent).unwrap()), "{body}");
        // Today is done: an address nobody answers is not asked, and the last report is still shown.
        assert_eq!(ask(&[nowhere()], SUNDAY + 2, false), Some(sent));
        // A refusal is an answer.
        let (url, held) = server("429 Too Many Requests");
        assert!(!ask(&[url], SUNDAY + 3, false).unwrap().first);
        held.join().unwrap();
        assert_eq!(load(&path).unwrap().unwrap().last, Some(SUNDAY + 3));
        // A damaged file adds no count that day, and the next day reports again.
        std::fs::write(&path, "{").unwrap();
        assert_eq!(ask(&[nowhere()], SUNDAY + 4, true), None);
        let (url, held) = server("204 No Content");
        let after = ask(&[url], SUNDAY + 5, true).unwrap();
        assert!(!after.first && after.age == "unknown");
        held.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
