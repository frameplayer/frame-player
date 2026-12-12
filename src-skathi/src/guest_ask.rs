//! A guest's way to the first player: "open a window with these files" (guest.rs).
//!
//! A new window starts from a copy of the first player's settings as they lie on disk, and the
//! page's storage reaches the disk up to a second and a half after a change. A guest that opened a
//! sibling by itself copied that file as it found it: a folder the viewer had just excluded in the
//! first player was not excluded in the new window. So a guest does not open a window: it asks the
//! first player to, and that one writes its storage out and makes the copy, as it does for a window
//! of its own asking.
//!
//! The way is a socket in the first player's data folder, which is the viewer's own (and the
//! socket is 0600): whoever can write there can already start the player with any file. One
//! request to a connection, one line each way. A first player that is not running has nothing
//! still on its way to disk, and the guest then makes the copy itself, as before this existed.
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

const SOCKET: &str = "window.sock";
/// How long the page has to take a request: it listens from its start, so this is a page that hangs.
const PAGE: Duration = Duration::from_secs(20);
/// How often a second copy of the player asks whether the one that listens is still there.
const TAKEOVER: Duration = Duration::from_secs(5);
/// A request is a list of paths or a batch of changed settings; one longer than this is neither.
const LONGEST: u64 = 16 << 20;

/// A request the page has not taken yet, and those it has taken and not answered.
struct Asks {
    next: u32,
    waiting: Vec<(u32, Vec<String>)>,
    taken: Vec<(u32, mpsc::Sender<Result<(), String>>)>,
    answers: Vec<(u32, mpsc::Sender<Result<(), String>>)>,
}

/// What guests changed in their storage and the page has not taken yet, a batch to a string.
static SAVES: Mutex<Vec<String>> = Mutex::new(Vec::new());

static ASKS: Mutex<Asks> = Mutex::new(Asks { next: 1, waiting: Vec::new(), taken: Vec::new(), answers: Vec::new() });

pub fn socket(origin: &Path) -> PathBuf {
    origin.join(SOCKET)
}

/// The first player listens for its guests. `told` tells the page there is a request to take
/// (`take`). A second copy of the player started beside a first on the same data folder leaves
/// the socket to the one that listens, and takes it when that one has gone: the guests' requests
/// go to a player that runs for as long as one does.
pub fn listen(path: PathBuf, told: impl Fn() + Send + Sync + 'static) -> std::io::Result<()> {
    let told: Told = std::sync::Arc::new(told);
    let Some(listener) = bind(&path)? else {
        std::thread::Builder::new().name("guest-ask-wait".into()).spawn(move || loop {
            std::thread::sleep(TAKEOVER);
            // Another copy that waited may have taken it first: then that one listens, and this
            // one goes on waiting.
            if let Ok(Some(listener)) = bind(&path) {
                return accept(&listener, &told);
            }
        })?;
        return Ok(());
    };
    std::thread::Builder::new().name("guest-ask".into()).spawn(move || accept(&listener, &told))?;
    Ok(())
}

type Told = std::sync::Arc<dyn Fn() + Send + Sync>;

/// The folder's lock, held until the file returned is dropped: for taking the socket.
fn lock(socket: &Path) -> std::io::Result<std::fs::File> {
    use std::os::fd::AsRawFd;
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(socket.with_extension("lock"))?;
    // SAFETY: a lock on a file this function holds open; it goes when the file is closed.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(lock)
}

/// The socket, unless somebody listens on it (`None`). Asked and taken under a lock of the
/// folder's: two copies that find it silent in the same moment would each remove the other's name
/// and bind their own, and the one left without a name would listen where no guest looks.
fn bind(path: &Path) -> std::io::Result<Option<UnixListener>> {
    let _lock = lock(path)?;
    if UnixStream::connect(path).is_ok() {
        return Ok(None);
    }
    // What a player that ended left behind: nobody answers there.
    let _ = std::fs::remove_file(path);
    let listener = UnixListener::bind(path)?;
    let _ = std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600));
    Ok(Some(listener))
}

fn accept(listener: &UnixListener, told: &Told) {
    for stream in listener.incoming().flatten() {
        let told = told.clone();
        // A thread to a request: one waits for the page, and the next guest is not kept by it.
        let _ = std::thread::Builder::new().name("guest-ask-one".into()).spawn(move || serve(&stream, &*told));
    }
}

fn serve(mut stream: &UnixStream, told: &(dyn Fn() + Send + Sync)) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut line = String::new();
    let read = BufReader::new(std::io::Read::take(stream, LONGEST)).read_line(&mut line);
    let request = read.ok().and_then(|_| serde_json::from_str::<serde_json::Value>(line.trim()).ok());
    // What a guest changed in its storage, for this player's page to keep (guest_save.rs): held
    // for the page and answered at once, since the guest's page waits for the answer.
    if let Some(changes) = request.as_ref().and_then(|r| r.get("save")).and_then(|s| s.as_str()) {
        SAVES.lock().unwrap().push(changes.to_owned());
        told();
        let _ = writeln!(stream, "{}", serde_json::json!({ "ok": true }));
        return;
    }
    let answer = match request.map(serde_json::from_value::<Vec<String>>) {
        Some(Ok(paths)) => {
            let (tx, rx) = mpsc::channel();
            let id = {
                let mut asks = ASKS.lock().unwrap();
                let id = asks.next;
                asks.next = asks.next.wrapping_add(1).max(1);
                asks.waiting.push((id, paths));
                asks.answers.push((id, tx));
                id
            };
            told();
            match rx.recv_timeout(PAGE) {
                Ok(answer) => answer,
                Err(_) => {
                    // The time is the page's to *take* the request, and ends it only while it
                    // waits: withdrawn here, it opens nothing, and the refusal is a fact. One the
                    // page has taken is being opened, and its answer is waited for however long
                    // the copy takes: a guest told "no" would play the files itself, beside the
                    // window that then comes.
                    let withdrawn = {
                        let mut asks = ASKS.lock().unwrap();
                        let waited = asks.waiting.iter().any(|(i, _)| *i == id);
                        asks.waiting.retain(|(i, _)| *i != id);
                        asks.answers.retain(|(i, _)| *i != id);
                        waited
                    };
                    if withdrawn {
                        Err("the first player did not open the window".into())
                    } else {
                        rx.recv().unwrap_or_else(|_| Err("the first player did not open the window".into()))
                    }
                }
            }
        }
        _ => Err("not a request".into()),
    };
    let reply = match answer {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(e) => serde_json::json!({ "ok": false, "error": e }),
    };
    let _ = writeln!(stream, "{reply}");
}

/// The requests that wait, for the page, once each: `[{ id, paths }]`.
pub fn take() -> serde_json::Value {
    let mut asks = ASKS.lock().unwrap();
    let waiting = std::mem::take(&mut asks.waiting);
    for (id, _) in &waiting {
        if let Some(at) = asks.answers.iter().position(|(i, _)| i == id) {
            let answer = asks.answers.remove(at);
            asks.taken.push(answer);
        }
    }
    waiting.into_iter().map(|(id, paths)| serde_json::json!({ "id": id, "paths": paths })).collect()
}

/// The page's answer to a request it took: `error` empty when the window was started.
pub fn answer(id: u32, error: &str) {
    let mut asks = ASKS.lock().unwrap();
    if let Some(at) = asks.taken.iter().position(|(i, _)| *i == id) {
        let (_, tx) = asks.taken.remove(at);
        let _ = tx.send(if error.is_empty() { Ok(()) } else { Err(error.to_owned()) });
    }
}

/// A guest asks the first player for a window. `None`: nobody listens there (it is not running),
/// and the guest opens the window itself. The answer is waited for as long as the first player
/// takes: it refuses in a fact (the request withdrawn, the window not started) or not at all, so a
/// guest never plays here what is about to open there. A first player that ends before it answers
/// closes the connection, and that is an error too.
pub fn ask(path: &Path, paths: &[String]) -> Option<Result<(), String>> {
    exchange(path, &serde_json::to_string(paths).ok()?, None)
}

/// A guest hands the first player what changed in its storage (`changes`, guest_save.rs), to be
/// kept. `None`: nobody listens there, and the guest writes the changes into the file itself.
pub fn save(path: &Path, changes: &str, wait: Duration) -> Option<Result<(), String>> {
    exchange(path, &serde_json::json!({ "save": changes }).to_string(), Some(wait))
}

/// The windows' changes the page has not taken yet, once each.
pub fn take_saves() -> Vec<String> {
    std::mem::take(&mut *SAVES.lock().unwrap())
}

/// One line there, one line back. `None`: nobody listens.
fn exchange(path: &Path, line: &str, wait: Option<Duration>) -> Option<Result<(), String>> {
    let mut stream = UnixStream::connect(path).ok()?;
    // The wait is for the whole exchange: a first player that does not read is not waited for
    // any longer than one that does not answer.
    let _ = stream.set_write_timeout(wait);
    if writeln!(stream, "{line}").is_err() {
        return None;
    }
    let _ = stream.set_read_timeout(wait);
    let mut line = String::new();
    let _ = BufReader::new(std::io::Read::take(&stream, LONGEST)).read_line(&mut line);
    let reply: serde_json::Value = serde_json::from_str(line.trim()).unwrap_or_default();
    Some(match reply["ok"].as_bool() {
        Some(true) => Ok(()),
        Some(false) => Err(reply["error"].as_str().unwrap_or("the first player refused").to_owned()),
        None => Err("the first player went before it answered".into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A short path: a socket's name has about a hundred bytes.
    fn scratch(name: &str) -> PathBuf {
        let dir = PathBuf::from(format!("/tmp/fp-ask-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_guest_is_answered_by_the_page_of_the_first_player_or_told_nobody_listens() {
        let dir = scratch("door");
        let path = socket(&dir);
        assert!(ask(&path, &[]).is_none(), "no socket: the guest opens its own");
        // The page: takes what waits when told, and refuses a film named `no`.
        let (told, page) = mpsc::channel::<()>();
        let told = Mutex::new(told);
        listen(path.clone(), move || {
            let _ = told.lock().unwrap().send(());
        })
        .unwrap();
        std::thread::spawn(move || {
            while page.recv().is_ok() {
                for ask in take().as_array().unwrap() {
                    let refuse = ask["paths"][0] == "no";
                    answer(ask["id"].as_u64().unwrap() as u32, if refuse { "no room" } else { "" });
                }
            }
        });
        assert_eq!(ask(&path, &["a film.mkv".into()]), Some(Ok(())));
        assert_eq!(ask(&path, &["no".into()]), Some(Err("no room".into())));
        // What a guest changed is held for the page, and answered without it.
        assert_eq!(save(&path, "[1]", Duration::from_secs(3)), Some(Ok(())));
        assert!(save(&socket(&scratch("nobody")), "[1]", Duration::from_secs(3)).is_none());
        // A second player started beside the first leaves the socket to it.
        listen(path.clone(), || {}).unwrap();
        assert_eq!(ask(&path, &[]), Some(Ok(())));
        // A socket nobody listens on: what a player that ended leaves.
        let stale = socket(&scratch("stale"));
        drop(UnixListener::bind(&stale).unwrap());
        // (A child another test started in that moment holds a copy of the listener until it has
        // become its own program: waited out.)
        assert!((0..100).any(|_| ask(&stale, &[]).is_none() || {
            std::thread::sleep(Duration::from_millis(10));
            false
        }));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
