//! Sending a problem report or a feature request to the player's own intake,
//! `frameplayer.app/api/feedback` (`site/feedback/`).
//!
//! The page builds the body and redacts it (`redact.ts`); nothing here adds to it, reads it or
//! filters it. Nothing is sent without the viewer's Send, and nothing is retried later. The answer
//! is the intake's short id; an error is a short word the page tells apart (`too_many`,
//! `too_large`, `refused`, `unreachable`, `unconfirmed`).
//!
//! A send that gets no answer by one of the intake's two names is made by the other (`Route`).
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use flate2::write::GzEncoder;
use flate2::Compression;

const URL: &str = "https://frameplayer.app/api/feedback";
/// The same intake by its other name, which some networks reach when they cut the first.
const MIRROR_URL: &str = "https://mirror.frameplayer.app/api/feedback";

/// How long the first name is given when the other is still to try: a connection 3 s, the whole
/// request 20 s, which leaves the other name the rest of `TIMEOUT`.
const FIRST_CONNECT: Duration = Duration::from_secs(3);
const FIRST_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a verdict ("the other name works here") holds.
const REMEMBER: Duration = Duration::from_secs(30 * 60);

/// The whole request. A report is at most a couple of megabytes packed (the intake's cap), 45 KB/s
/// for that. The page waits a little longer (`host/catalog.ts`), so the host's word comes first.
const TIMEOUT: Duration = Duration::from_secs(45);
/// A server that cannot even be reached is said at once rather than after the whole timeout.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Where reports go. `FP_FEEDBACK_URL` points a development build at a local `wrangler dev`, as one
/// address with no second name, the built-in one written out included. A release build ignores it,
/// so the dialog's promise of where the words go holds.
fn override_url() -> Option<String> {
    if cfg!(debug_assertions) {
        return std::env::var("FP_FEEDBACK_URL").ok().filter(|u| !u.is_empty());
    }
    None
}

fn gzip(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(body.len() / 8), Compression::default());
    encoder.write_all(body).map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}

/// The error word for an answer that is not a 201.
fn refusal(status: u16) -> &'static str {
    match status {
        429 => "too_many",
        413 => "too_large",
        _ => "refused",
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Sent {
    pub id: String,
}

/// Which of the intake's two names goes first: the mirror until the second this holds (Unix
/// time), the primary otherwise. In memory: a player started again tries the primary first.
struct Route(AtomicU64);

impl Route {
    fn now() -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
    }

    /// The two addresses, the one to try first first.
    fn order(&self, now: u64) -> [&'static str; 2] {
        if self.0.load(Ordering::Relaxed) > now {
            [MIRROR_URL, URL]
        } else {
            [URL, MIRROR_URL]
        }
    }

    /// `url` answered: it goes first for the next `REMEMBER`.
    fn worked(&self, url: &str, now: u64) {
        let until = if url == MIRROR_URL { now + REMEMBER.as_secs() } else { 0 };
        self.0.store(until, Ordering::Relaxed);
    }
}

static ROUTE: Route = Route(AtomicU64::new(0));

/// Whether an error word is the network's, worth the other name; a refusal would be the same by
/// either. An `unconfirmed` first try may in rare cases have arrived whole, and the report is then
/// delivered twice.
fn worth_the_other(word: &str) -> bool {
    matches!(word, "unreachable" | "unconfirmed")
}

pub async fn send(body: String) -> Result<Sent, String> {
    if let Some(url) = override_url() {
        // An intake named in the environment is that one address.
        return send_to(&url, body, TIMEOUT, CONNECT_TIMEOUT).await;
    }
    let started = Instant::now();
    let [first, second] = ROUTE.order(Route::now());
    match send_to(first, body.clone(), FIRST_TIMEOUT, FIRST_CONNECT).await {
        Ok(sent) => {
            ROUTE.worked(first, Route::now());
            Ok(sent)
        }
        Err(word) if worth_the_other(&word) => {
            eprintln!("[feedback] trying the intake's other address");
            let left = TIMEOUT.saturating_sub(started.elapsed()).max(Duration::from_secs(5));
            let sent = send_to(second, body, left, CONNECT_TIMEOUT.min(left)).await;
            if sent.is_ok() {
                ROUTE.worked(second, Route::now());
            }
            after_both(&word, sent)
        }
        Err(word) => Err(word),
    }
}

/// What a send by both names comes to. Both failing is `unconfirmed` if either was: that one may have
/// kept the report, whatever the other said.
fn after_both(first: &str, second: Result<Sent, String>) -> Result<Sent, String> {
    match second {
        Err(_) if first == "unconfirmed" => Err(first.to_string()),
        other => other,
    }
}

/// Every outcome is one line of the log, with its reason; what was sent, and the reference, never
/// are: the log goes into the next report.
async fn send_to(url: &str, body: String, timeout: Duration, connect: Duration) -> Result<Sent, String> {
    // On the sending thread (catalog_module.rs), which waits for nothing else.
    let packed = gzip(body.as_bytes()).map_err(|e| {
        eprintln!("[feedback] not sent: could not pack it: {e}");
        e
    })?;
    eprintln!("[feedback] sending: {} KiB, {} KiB packed", body.len().div_ceil(1024), packed.len().div_ceil(1024));
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(timeout)
        .connect_timeout(connect)
        // A redirect would carry the body somewhere the dialog did not name.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| {
            eprintln!("[feedback] not sent: no client: {e}");
            e.to_string()
        })?;
    let res = client
        .post(url)
        .header("content-type", "application/json")
        .header("content-encoding", "gzip")
        .body(packed)
        .send()
        .await
        .map_err(|e| {
            let word = failure(e.is_connect());
            eprintln!("[feedback] not sent ({word}): {e}");
            word.to_string()
        })?;
    let status = res.status().as_u16();
    if status != 201 {
        let why = res.text().await.unwrap_or_default();
        eprintln!("[feedback] refused: {status} {}", why.chars().take(80).collect::<String>());
        return Err(refusal(status).into());
    }
    // An answer that cannot be read after a 201 is still a delivery: an empty id says "sent, with
    // no reference".
    let sent = res.json::<Sent>().await.unwrap_or_else(|e| {
        eprintln!("[feedback] sent, but the answer was unreadable: {e}");
        Sent { id: String::new() }
    });
    eprintln!("[feedback] sent");
    Ok(sent)
}

/// The error word for a request that got no answer. A failure after the connection may come after
/// the body went out: the intake may have kept it, and the viewer is not told to send it again.
fn failure(connect: bool) -> &'static str {
    if connect { "unreachable" } else { "unconfirmed" }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn a_packed_body_unpacks_to_itself() {
        let body = "x".repeat(100_000);
        let packed = gzip(body.as_bytes()).unwrap();
        assert!(packed.len() < 1_000, "log-like text packs small: {}", packed.len());
        let mut out = String::new();
        flate2::read::GzDecoder::new(&packed[..]).read_to_string(&mut out).unwrap();
        assert_eq!(out, body);
    }

    #[test]
    fn a_connection_never_made_is_unreachable_and_a_late_answer_unconfirmed() {
        assert_eq!(failure(true), "unreachable");
        assert_eq!(failure(false), "unconfirmed");
    }

    /// A server that takes the request and never answers: the send ends at its timeout.
    #[test]
    fn a_server_that_never_answers_ends_at_the_timeout() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let held = std::thread::spawn(move || {
            // Read what comes and say nothing, until the client gives up and closes.
            let (mut s, _) = listener.accept().unwrap();
            // Bounded, so that the test cannot hang on its own server.
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buf = [0u8; 4096];
            while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let t0 = std::time::Instant::now();
        let r = rt.block_on(send_to(
            &format!("http://{addr}/api/feedback"),
            "test payload, not a report".into(),
            Duration::from_millis(600),
            Duration::from_millis(300),
        ));
        assert_eq!(r.err().as_deref(), Some("unconfirmed"));
        assert!(t0.elapsed() < Duration::from_secs(5), "{:?}", t0.elapsed());
        // The given-up connection lives in the runtime's tasks: dropping it closes the socket.
        drop(rt);
        held.join().unwrap();
    }

    #[test]
    fn the_name_that_answered_goes_first_for_a_while() {
        let route = Route(AtomicU64::new(0));
        assert_eq!(route.order(1_000), [URL, MIRROR_URL]);
        route.worked(MIRROR_URL, 1_000);
        assert_eq!(route.order(1_001), [MIRROR_URL, URL]);
        assert_eq!(route.order(1_000 + REMEMBER.as_secs() + 1), [URL, MIRROR_URL]);
        route.worked(MIRROR_URL, 1_000);
        route.worked(URL, 1_002);
        assert_eq!(route.order(1_003), [URL, MIRROR_URL]);
    }

    #[test]
    fn only_the_network_is_worth_the_other_name() {
        assert!(worth_the_other("unreachable"));
        assert!(worth_the_other("unconfirmed"));
        assert!(!worth_the_other("too_many"));
        assert!(!worth_the_other("too_large"));
        assert!(!worth_the_other("refused"));
    }

    #[test]
    fn an_uncertain_first_send_stays_uncertain() {
        let sent = || Ok(Sent { id: "abc".into() });
        let word = |w: &str| Err::<Sent, String>(w.into());
        assert_eq!(after_both("unconfirmed", sent()).unwrap().id, "abc");
        assert_eq!(after_both("unreachable", sent()).unwrap().id, "abc");
        assert_eq!(after_both("unconfirmed", word("unreachable")).err().as_deref(), Some("unconfirmed"));
        assert_eq!(after_both("unconfirmed", word("refused")).err().as_deref(), Some("unconfirmed"));
        assert_eq!(after_both("unreachable", word("unconfirmed")).err().as_deref(), Some("unconfirmed"));
        assert_eq!(after_both("unreachable", word("unreachable")).err().as_deref(), Some("unreachable"));
        assert_eq!(after_both("unreachable", word("too_many")).err().as_deref(), Some("too_many"));
    }

    #[test]
    fn refusals_are_words_the_page_knows() {
        assert_eq!(refusal(429), "too_many");
        assert_eq!(refusal(413), "too_large");
        assert_eq!(refusal(400), "refused");
        assert_eq!(refusal(500), "refused");
    }
}
