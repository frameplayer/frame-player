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
//! The switch is the host's to enforce as well ([`allow`]): turned off while a report waits its turn or
//! its first name does not answer, no further request is begun.
//!
//! The state is `activity.json` in the data folder: the day of the installation, written at the first
//! start whether or not reports are on (absent for an installation made before this existed, whose age
//! is then `unknown` and which is never a first), the last day a report was tried, the last one that was
//! counted, and the last report, which the settings show. The day is taken before the request and given
//! back only when neither name of the site was connected to, so a player that ends in between does not
//! report it twice: after a connection it may have been counted with only its answer lost, and a day is
//! rather missed than counted twice. A report the intake refused was not counted, so the next day's still
//! says that it is the first of its week and month.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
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
    /// The last day a report was tried.
    last: Option<i64>,
    /// The last day a report was counted, or may have been: what the next one is the first after.
    counted: Option<i64>,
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
    // Tried today already (a refusal is not asked again the same day).
    if state.last == Some(today) {
        return None;
    }
    // A clock set back: a day that was counted by a fast one may stand up to two days ahead of today
    // (the intake takes a day either side of its own, and this clock may now be a day behind it), so any
    // day up to two ahead may already be in the sums. A counted day further ahead cannot be, and holds
    // nothing up.
    if state.counted.is_some_and(|counted| (0..=2).contains(&(counted - today))) {
        return None;
    }
    let (y, m, d) = civil(today);
    Some(Report {
        v: 1,
        day: format!("{y:04}-{m:02}-{d:02}"),
        platform: if cfg!(target_os = "macos") { "macos" } else { "windows" }.into(),
        version: version.into(),
        first: state.counted.is_none() && state.installed.is_some(),
        new_week: state.counted.map(week) != Some(week(today)),
        new_month: state.counted.map(month) != Some(month(today)),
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

#[derive(Debug, PartialEq)]
enum Sent {
    /// Counted, or connected with no answer, after which it may have been.
    Counted,
    Refused,
    /// No connection was made by any name, or the switch went off before one.
    Not,
}

async fn send(roads: &[String], report: &Report, allowed: impl Fn() -> bool) -> Sent {
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build();
    let Ok(client) = client else { return Sent::Not };
    for url in roads {
        if !allowed() {
            return Sent::Not;
        }
        match client.post(url).json(report).send().await {
            Ok(res) if res.status().is_success() => return Sent::Counted,
            Ok(res) => {
                eprintln!("[activity] refused: {}", res.status().as_u16());
                return Sent::Refused;
            }
            Err(e) if e.is_connect() => {}
            Err(_) => return Sent::Counted,
        }
    }
    eprintln!("[activity] no connection, tried again later");
    Sent::Not
}

/// Reports are on and the viewer was told of them. Off until the page has said so.
static ALLOWED: AtomicBool = AtomicBool::new(false);

/// The page's word, at the start and at every change of the switch. `fresh`: this installation was
/// first started by a version that counts; its day is written down here, at that first start, since a
/// report may come much later or never.
pub fn allow(on: bool, fresh: bool) {
    ALLOWED.store(on, Ordering::SeqCst);
    if !roads().is_empty() {
        begin(&path(), today(), fresh);
    }
}

fn begin(path: &Path, today: i64, fresh: bool) {
    if path.exists() {
        return;
    }
    let state = State { installed: fresh.then_some(today), ..State::default() };
    if let Err(e) = save(path, &state) {
        eprintln!("[activity] the installation's day was not kept: {e}");
    }
}

/// One at a time: two asks in the same moment (the window's focus and the timer) are one report.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn report_to(path: &Path, roads: &[String], today: i64, version: &str, allowed: impl Fn() -> bool) -> Result<Option<Report>, String> {
    let _one = ONE.lock().await;
    if !allowed() {
        return Ok(None);
    }
    let state = match load(path).map_err(|e| e.to_string())? {
        Some(state) => state,
        // Kept as what it was read as, or tomorrow would find it damaged and reported again.
        None if path.exists() => {
            let state = State { last: Some(today), counted: Some(today), ..State::default() };
            return save(path, &state).map(|()| None).map_err(|e| e.to_string());
        }
        None => State::default(),
    };
    let Some(report) = due(&state, today, version) else { return Ok(state.report) };
    // The day is taken before anything is sent: a player that ends before the answer has reported it, and
    // one that cannot write it down sends nothing.
    let taken = State { last: Some(today), counted: Some(today), ..state.clone() };
    save(path, &taken).map_err(|e| e.to_string())?;
    let after = match send(roads, &report, allowed).await {
        Sent::Counted => State { report: Some(report), ..taken },
        Sent::Refused => State { report: Some(report), counted: state.counted, ..taken },
        Sent::Not => state,
    };
    save(path, &after).map_err(|e| e.to_string())?;
    Ok(after.report)
}

/// The player is in use today: reported, if today was not yet. Answers the last report as it was sent,
/// or nothing.
pub async fn seen(version: String) -> Result<Option<Report>, String> {
    let roads = roads();
    if roads.is_empty() {
        return Ok(None);
    }
    report_to(&path(), &roads, today(), &version, || ALLOWED.load(Ordering::SeqCst)).await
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
        State { installed, last: Some(last), counted: Some(last), report: None }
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
    fn a_clock_set_back_reports_no_day_twice() {
        assert_eq!(due(&reported(None, SUNDAY + 1), SUNDAY, "2.0.0"), None);
        // Reported D, then D+2 by a clock a day fast on the intake's D+1, then back to D: not again.
        assert_eq!(due(&reported(None, SUNDAY + 2), SUNDAY, "2.0.0"), None);
        assert!(due(&reported(None, SUNDAY + 2), SUNDAY + 3, "2.0.0").is_some());
        // Refused from a day ahead: nothing was counted then, so today is reported.
        let refused = State { last: Some(SUNDAY + 1), counted: Some(SUNDAY - 1), ..State::default() };
        assert!(due(&refused, SUNDAY, "2.0.0").is_some());
        // A clock that was years ahead was refused, and does not silence the player until then.
        let far = State { last: Some(SUNDAY + 900), ..State::default() };
        assert!(due(&far, SUNDAY, "2.0.0").is_some());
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
        let ask = |roads: &[String], day: i64| rt.block_on(report_to(&path, roads, day, "2.0.0", || true)).unwrap();

        begin(&path, SUNDAY, true);
        begin(&path, SUNDAY + 90, false);
        assert_eq!(load(&path).unwrap().unwrap().installed, Some(SUNDAY), "the first start's day stays");
        assert_eq!(ask(&[nowhere(), nowhere()], SUNDAY), None);
        // Refused: not counted, so the next is still the installation's first and the month's.
        let (url, held) = server("429 Too Many Requests");
        assert!(ask(&[url], SUNDAY + 1).unwrap().first);
        held.join().unwrap();
        // By the second name, when the first does not connect.
        let (url, held) = server("204 No Content");
        let sent = ask(&[nowhere(), url], SUNDAY + 2).unwrap();
        assert!(sent.first && sent.new_month);
        assert_eq!(sent.age, "d1_6");
        let body = held.join().unwrap();
        assert!(body.ends_with(&serde_json::to_string(&sent).unwrap()), "{body}");
        // Today is done: nobody is asked, and the last report is still shown.
        assert_eq!(ask(&[nowhere()], SUNDAY + 2), Some(sent));
        // A damaged file adds no count that day, and the next day reports again.
        std::fs::write(&path, "{").unwrap();
        assert_eq!(ask(&[nowhere()], SUNDAY + 4), None);
        let (url, held) = server("204 No Content");
        let after = ask(&[url], SUNDAY + 5).unwrap();
        assert!(!after.first && after.age == "unknown");
        held.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn turned_off_between_the_two_names_the_second_is_not_asked() {
        let dir = std::env::temp_dir().join(format!("fp-activity-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join(STATE_FILE);
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let second = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        second.set_nonblocking(true).unwrap();
        let url = format!("http://{}/", second.local_addr().unwrap());
        // On for the lock and the first name, off from then.
        let asked = std::cell::Cell::new(0);
        let allowed = || asked.replace(asked.get() + 1) < 2;
        assert_eq!(rt.block_on(report_to(&path, &[nowhere(), url], SUNDAY, "2.0.0", allowed)).unwrap(), None);
        assert!(second.accept().is_err(), "nobody came");
        assert_eq!(load(&path).unwrap().unwrap().last, None, "the day is given back");
        assert_eq!(rt.block_on(report_to(&path, &[nowhere()], SUNDAY, "2.0.0", || false)).unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
