//! A guest's way to the first player: "open a window with these files" (guest.rs).
//!
//! A new window starts from a copy of the first player's settings as they lie on disk, and the
//! page's storage reaches the disk up to a second and a half after a change. A guest that opened a
//! sibling by itself copied that file as it found it: a folder the viewer had just excluded in the
//! first player was not excluded in the new window. So a guest does not open a window: it asks the
//! first player to, and that one writes its storage out and makes the copy, as it does for a window
//! of its own asking.
//!
//! One request to a connection, one line each way. A first player that is not running has nothing
//! still on its way to disk, and the guest then makes the copy itself, as before this existed.
//!
//! The way is the system's own, and only the viewer's:
//! - macOS: a socket in the first player's data folder (`window.sock`), which is the viewer's own
//!   (and the socket is 0600): whoever can write there can already start the player with any file.
//! - Windows: a named pipe, `\\.\pipe\frameplayer2-window-<key>`, the key a hash of the user and the
//!   first player's data folder, so two data folders (an installed copy and a portable one) never
//!   share one. Only this user may open it (its access list names the user's SID and nobody else),
//!   a client on another machine is refused (`PIPE_REJECT_REMOTE_CLIENTS`), and the first instance
//!   is made with `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a pipe of that name that somebody else made
//!   first is not served as ours. A pipe goes with the process that made it: nothing is left behind.
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

// Each system's: `claim` (the way, `None` when a player that runs has it), the `Listener` that
// yields its guests' connections, `connect` (`None`: nobody listens there) and the `Stream`.
#[cfg(target_os = "macos")]
use unix::{claim, connect, Listener, Stream};
#[cfg(windows)]
use pipe::{claim, connect, Listener, Stream};

/// How long the page has to take a request: it listens from its start, so this is a page that hangs.
const PAGE: Duration = Duration::from_secs(20);
/// How often a second copy of the player asks whether the one that listens is still there.
const TAKEOVER: Duration = Duration::from_secs(5);
/// A request is a list of paths, or what a window changed in its storage; one longer than this is neither.
const LONGEST: u64 = 16 << 20;

/// A request the page has not taken yet, and those it has taken and not answered.
struct Asks {
    next: u32,
    waiting: Vec<(u32, Vec<String>)>,
    taken: Vec<(u32, mpsc::Sender<Result<(), String>>)>,
    answers: Vec<(u32, mpsc::Sender<Result<(), String>>)>,
}

static ASKS: Mutex<Asks> = Mutex::new(Asks { next: 1, waiting: Vec::new(), taken: Vec::new(), answers: Vec::new() });

/// What guests changed in their storage, for the page to take (`take_saves`).
static SAVES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Where the first player whose data folder is `origin` listens.
pub fn socket(origin: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    return origin.join("window.sock");
    #[cfg(windows)]
    return pipe::name(origin);
}

/// The first player listens for its guests. `told` tells the page there is a request to take
/// (`take`). A second copy of the player started beside a first on the same data folder leaves
/// the socket to the one that listens, and takes it when that one has gone: the guests' requests
/// go to a player that runs for as long as one does.
pub fn listen(path: PathBuf, told: impl Fn() + Send + Sync + 'static) -> std::io::Result<()> {
    let told: Told = std::sync::Arc::new(told);
    let Some(listener) = claim(&path)? else {
        std::thread::Builder::new().name("guest-ask-wait".into()).spawn(move || loop {
            std::thread::sleep(TAKEOVER);
            // Another copy that waited may have taken it in the same moment: then it listens, and
            // this one goes on waiting.
            if let Ok(Some(listener)) = claim(&path) {
                return accept(listener, &told);
            }
        })?;
        return Ok(());
    };
    std::thread::Builder::new().name("guest-ask".into()).spawn(move || accept(listener, &told))?;
    Ok(())
}

type Told = std::sync::Arc<dyn Fn() + Send + Sync>;

fn accept(listener: Listener, told: &Told) {
    for stream in listener {
        let told = told.clone();
        // A thread to a request: one waits for the page, and the next guest is not kept by it.
        let _ = std::thread::Builder::new().name("guest-ask-one".into()).spawn(move || serve(&stream, &*told));
    }
}

fn serve(stream: &Stream, told: &(dyn Fn() + Send + Sync)) {
    #[cfg(target_os = "macos")]
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut line = String::new();
    #[cfg(target_os = "macos")]
    let read = BufReader::new(std::io::Read::take(stream, LONGEST)).read_line(&mut line);
    // A pipe has no timeout of its own: a peer that connects and sends no line would keep this
    // thread and an instance of the pipe for as long as it lives.
    #[cfg(windows)]
    let read = pipe::within(stream, pipe::IO, |late| BufReader::new(std::io::Read::take(pipe::Timed(stream, late), LONGEST)).read_line(&mut line));
    let request = read.ok().and_then(|_| serde_json::from_str::<serde_json::Value>(line.trim()).ok());
    // What a guest changed in its storage, for this player's page to keep (guest_save.rs): held
    // for the page and answered at once, since the guest's page waits for the answer.
    if let Some(changes) = request.as_ref().and_then(|r| r.get("save")).and_then(|s| s.as_str()) {
        SAVES.lock().unwrap().push(changes.to_owned());
        told();
        return reply(stream, &serde_json::json!({ "ok": true }));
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
    reply(
        stream,
        &match answer {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        },
    );
}

/// The first player's one line back.
fn reply(stream: &Stream, reply: &serde_json::Value) {
    #[cfg(target_os = "macos")]
    let _ = writeln!(&*stream, "{reply}");
    // A pipe's end closed with a line still in it may lose the line: it waits for the guest's read,
    // and for no longer than a guest that reads takes.
    #[cfg(windows)]
    pipe::within(stream, pipe::IO, |late| {
        let _ = writeln!(&*stream, "{reply}");
        if !late() {
            let _ = stream.sync_all();
        }
    });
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

/// A guest asks the first player for a window. `None`: nobody listens there (it is not running,
/// or what answers there is not this user's player), and the guest opens the window itself. The answer is waited for as long as the first player
/// takes: it refuses in a fact (the request withdrawn, the window not started) or not at all, so a
/// guest never plays here what is about to open there. A first player that ends before it answers
/// closes the connection, and that is an error too.
pub fn ask(path: &Path, paths: &[String]) -> Option<Result<(), String>> {
    match serde_json::to_string(paths) {
        Ok(line) => exchange(path, &line, None),
        Err(e) => Some(Err(format!("new window: {e}"))),
    }
}

/// A guest hands the first player what changed in its storage (`changes`, guest_save.rs), to be
/// kept. `None`: nobody listens there, and the guest writes the changes into the file itself.
/// `wait` is for the whole exchange: a first player that does not read is not waited for any
/// longer than one that does not answer.
pub fn save(path: &Path, changes: &str, wait: Duration) -> Option<Result<(), String>> {
    exchange(path, &serde_json::json!({ "save": changes }).to_string(), Some(wait))
}

/// The windows' changes the page has not taken yet, once each.
pub fn take_saves() -> Vec<String> {
    std::mem::take(&mut *SAVES.lock().unwrap())
}

/// One line there, one line back. `None`: nobody listens.
fn exchange(path: &Path, line: &str, wait: Option<Duration>) -> Option<Result<(), String>> {
    // One wait for the whole of it, the connection included.
    #[cfg(windows)]
    let started = std::time::Instant::now();
    let stream = match connect(path, wait)? {
        Ok(stream) => stream,
        // There, and not taking connections (Windows: every instance of its pipe busy for seconds).
        Err(e) => return Some(Err(format!("the first player could not be reached: {e}"))),
    };
    #[cfg(target_os = "macos")]
    {
        let _ = stream.set_write_timeout(wait);
        let _ = stream.set_read_timeout(wait);
    }
    let mut written = false;
    let mut answer = String::new();
    #[cfg(target_os = "macos")]
    let started = std::time::Instant::now();
    let mut talk = || -> std::io::Result<()> {
        writeln!(&stream, "{line}")?;
        written = true;
        // What the write took comes out of the wait for the answer (a wait of nothing is refused).
        #[cfg(target_os = "macos")]
        let _ = stream.set_read_timeout(wait.map(|wait| wait.saturating_sub(started.elapsed()).max(Duration::from_millis(1))));
        BufReader::new(std::io::Read::take(&stream, LONGEST)).read_line(&mut answer).map(|_| ())
    };
    #[cfg(target_os = "macos")]
    let talked = talk();
    #[cfg(windows)]
    let talked = match wait {
        Some(wait) => pipe::within(&stream, wait.saturating_sub(started.elapsed()), |_| talk()),
        None => talk(),
    };
    if let (Err(e), false) = (talked, written) {
        // It listened a moment ago: not "nobody there", which would be an answer about the player
        // and not about this request.
        return Some(Err(format!("the first player went before it was asked: {e}")));
    }
    let reply: serde_json::Value = serde_json::from_str(answer.trim()).unwrap_or_default();
    Some(match reply["ok"].as_bool() {
        Some(true) => Ok(()),
        Some(false) => Err(reply["error"].as_str().unwrap_or("the first player refused").to_owned()),
        None => Err("the first player went before it answered".into()),
    })
}

#[cfg(target_os = "macos")]
mod unix {
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::Path;

    pub type Stream = UnixStream;

    pub struct Listener(UnixListener);

    impl Iterator for Listener {
        type Item = Stream;

        fn next(&mut self) -> Option<Stream> {
            loop {
                if let Ok((stream, _)) = self.0.accept() {
                    return Some(stream);
                }
            }
        }
    }

    /// The socket, unless somebody listens on it (`None`). Asked and taken under a lock of the
    /// folder's: two copies that find it silent in the same moment would each remove the other's
    /// name and bind their own, and the one left without a name would listen where no guest looks.
    pub fn claim(path: &Path) -> std::io::Result<Option<Listener>> {
        use std::os::fd::AsRawFd;
        let lock = std::fs::File::options().create(true).truncate(false).write(true).open(path.with_extension("lock"))?;
        // SAFETY: a lock on a file this function holds open; it goes when the file is closed, at return.
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if UnixStream::connect(path).is_ok() {
            return Ok(None);
        }
        // What a player that ended left behind: nobody answers there.
        let _ = std::fs::remove_file(path);
        let listener = UnixListener::bind(path)?;
        let _ = std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600));
        Ok(Some(Listener(listener)))
    }

    /// `None`: nobody listens there. (A socket connects or does not, at once: `wait` is the pipe's.)
    pub fn connect(path: &Path, _wait: Option<std::time::Duration>) -> Option<std::io::Result<Stream>> {
        UnixStream::connect(path).ok().map(Ok)
    }
}

#[cfg(windows)]
mod pipe {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, LocalFree, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION};
    use windows_sys::Win32::System::IO::CancelIoEx;
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeServerProcessId, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};

    pub type Stream = std::fs::File;

    const ERROR_FILE_NOT_FOUND: i32 = 2;
    const ERROR_ACCESS_DENIED: i32 = 5;
    const ERROR_PIPE_BUSY: i32 = 231;
    /// How long a guest waits for an instance of the pipe to be free: the first player makes the
    /// next one as soon as one is taken, so a longer wait is a player that does not take any.
    const BUSY: Duration = Duration::from_secs(10);
    /// How long the first player gives a connected guest to send its line, and to read the answer:
    /// both are one write and one read of a process that is already there.
    pub const IO: Duration = Duration::from_secs(5);

    /// The SID, as text (`S-1-5-21-…`), of the user a process runs as; `None` when it does not say.
    ///
    /// SAFETY: `process` is a process handle open for a limited query at least, the caller's to close.
    unsafe fn user_of(process: HANDLE) -> Option<String> {
        // SAFETY: the token is closed once; the buffer is sized by the first call and aligned for
        // TOKEN_USER (u64s); the SID's text is freed with LocalFree.
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
            let mut buffer = vec![0u64; (len as usize).div_ceil(8)];
            let ok = GetTokenInformation(token, TokenUser, buffer.as_mut_ptr().cast(), len, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return None;
            }
            let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
            let mut text = std::ptr::null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
                return None;
            }
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            Some(sid)
        }
    }

    /// This user's SID as text, read once.
    fn user() -> Option<&'static str> {
        static USER: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
        // SAFETY: the pseudo-handle of this process, which is never closed.
        USER.get_or_init(|| unsafe { user_of(GetCurrentProcess()) }).as_deref()
    }

    /// Whether the pipe a guest has opened is served by a process of this same user. The name is
    /// not proof of it: while no first player runs, anybody on the machine may make a pipe of that
    /// name, be sent the paths of what is being opened, and answer that the window is there. The
    /// list of who may open *our* pipe protects the player's end and says nothing of whose end a
    /// guest has reached. Anything that cannot be asked is "not ours".
    fn ours(stream: &Stream) -> bool {
        let Some(user) = user() else { return false };
        // SAFETY: the handle is the File's, which lives through the call; the process handle is
        // closed once.
        unsafe {
            let mut pid = 0u32;
            if GetNamedPipeServerProcessId(stream.as_raw_handle(), &mut pid) == 0 {
                return false;
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return false;
            }
            let server = user_of(process);
            CloseHandle(process);
            server.as_deref() == Some(user)
        }
    }

    /// Runs `io` on the pipe and ends it after `limit`: a read or a write that is still waiting
    /// for the peer then fails, and the thread and the pipe's instance are free again. `io` may be
    /// several operations (a line read in parts, a write and its flush): past the limit each one
    /// that starts is ended in its turn, until `io` has returned; and `io` is given the means to
    /// ask whether the limit has passed, so as not to start one at all (`Timed`).
    pub fn within<T>(stream: &Stream, limit: Duration, io: impl FnOnce(&dyn Fn() -> bool) -> T) -> T {
        let until = Instant::now() + limit;
        let handle = stream.as_raw_handle() as usize;
        let (done, wait) = std::sync::mpsc::channel::<()>();
        // Scoped: the watcher has ended before this returns, so it never cancels what comes after.
        std::thread::scope(|scope| {
            scope.spawn(move || {
                let mut wait_for = limit;
                while wait.recv_timeout(wait_for) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
                    // SAFETY: the File outlives the scope; no OVERLAPPED: everything waiting on it.
                    unsafe { CancelIoEx(handle as HANDLE, std::ptr::null()) };
                    wait_for = Duration::from_millis(20);
                }
            });
            let out = io(&|| Instant::now() >= until);
            drop(done);
            out
        })
    }

    /// The pipe of the first player whose data folder is `origin`. FNV-1a over the user and the
    /// folder (case folded, as Windows names it): the same in every process of the same build, so a
    /// guest finds its first player by the folder it was handed (`FP_GUEST_ORIGIN`).
    pub fn name(origin: &Path) -> PathBuf {
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        let folder = origin.to_string_lossy().to_lowercase();
        for byte in user().unwrap_or("").bytes().chain([0]).chain(folder.bytes()) {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
        PathBuf::from(format!(r"\\.\pipe\frameplayer2-window-{hash:016x}"))
    }

    /// The pipe read through its deadline: no read is started once the time is up.
    pub struct Timed<'a>(pub &'a Stream, pub &'a dyn Fn() -> bool);

    impl std::io::Read for Timed<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if (self.1)() {
                return Err(std::io::ErrorKind::TimedOut.into());
            }
            std::io::Read::read(&mut &*self.0, buffer)
        }
    }

    /// An instance of the pipe; `first`: none may exist yet, ours or anybody's.
    fn create(path: &Path, first: bool) -> std::io::Result<Stream> {
        let user = user().ok_or_else(|| std::io::Error::other("this process's user could not be read"))?;
        // Generic all to this user, nothing to anybody else, nothing inherited.
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;{user})").encode_utf16().chain([0]).collect();
        let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: both strings are NUL-terminated and outlive the calls; the descriptor is freed
        // once, after the pipe is made (the pipe keeps its own copy); the handle is owned by the
        // File from here on.
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut descriptor, std::ptr::null_mut()) == 0 {
                return Err(std::io::Error::last_os_error());
            }
            let attributes = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: descriptor, bInheritHandle: 0 };
            let open = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
            let mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
            let handle = CreateNamedPipeW(name.as_ptr(), open, mode, PIPE_UNLIMITED_INSTANCES, 4096, 4096, 0, &attributes);
            let error = std::io::Error::last_os_error();
            LocalFree(descriptor);
            if handle == INVALID_HANDLE_VALUE {
                return Err(error);
            }
            Ok(std::fs::File::from_raw_handle(handle))
        }
    }

    /// The pipe's first instance, and the connections to it one after another; `None` when it
    /// exists already (another copy of the player has it: its first instance cannot be made then).
    /// Never a probe that is closed again: a guest could connect to it in between.
    pub fn claim(path: &Path) -> std::io::Result<Option<Listener>> {
        match create(path, true) {
            Ok(first) => Ok(Some(Listener { path: path.to_path_buf(), next: Some(first) })),
            Err(e) if matches!(e.raw_os_error(), Some(ERROR_ACCESS_DENIED | ERROR_PIPE_BUSY)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub struct Listener {
        path: PathBuf,
        next: Option<Stream>,
    }

    impl Iterator for Listener {
        type Item = Stream;

        /// Waits for a guest on the free instance, and makes the next instance before handing this
        /// one over: the pipe's name never goes away between two guests, so another copy of the
        /// player waiting to take it over (`listen`) never makes a pipe of its own beside this one.
        fn next(&mut self) -> Option<Stream> {
            loop {
                let free = match self.next.take() {
                    Some(free) => free,
                    // The instance before this one could not be followed by another, so the name
                    // may have gone, and another copy of the player may have taken it since
                    // (`listen`). The player goes on running and takes the pipe again as anybody
                    // takes it: as its first instance, which cannot be made beside that copy's.
                    // Guests that came in between found no pipe and opened their windows themselves.
                    None => loop {
                        std::thread::sleep(Duration::from_secs(1));
                        if let Ok(free) = create(&self.path, true) {
                            break free;
                        }
                    },
                };
                // SAFETY: a handle of the File's, which lives through the call; no overlapped I/O.
                let connected = unsafe { ConnectNamedPipe(free.as_raw_handle(), std::ptr::null_mut()) } != 0
                    || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                match create(&self.path, false) {
                    Ok(next) => self.next = Some(next),
                    // No next instance: made again when this guest has been handed over.
                    Err(e) => eprintln!("[guest] the pipe for the windows' requests has no free instance: {e}"),
                }
                if connected {
                    return Some(free);
                }
                // A guest that went before it was connected: its instance is dropped, the next waits.
            }
        }
    }

    /// `None`: this user's player does not listen there (no such pipe, one this user may not
    /// open, or one served by somebody else: `ours`). Opened for identification only: whatever
    /// serves the pipe learns who the guest is and can do nothing in its name.
    /// `wait`: how long at most for a free instance, when the caller has less time than `BUSY`.
    pub fn connect(path: &Path, wait: Option<Duration>) -> Option<std::io::Result<Stream>> {
        let deadline = Instant::now() + wait.map_or(BUSY, |wait| wait.min(BUSY));
        loop {
            match std::fs::OpenOptions::new().read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION).open(path) {
                Ok(stream) if ours(&stream) => return Some(Ok(stream)),
                Ok(_) => {
                    eprintln!("[guest] the pipe of the first player is served by somebody else: nothing is sent to it");
                    return None;
                }
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                    if Instant::now() >= deadline {
                        return Some(Err(e));
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(e) if e.raw_os_error() == Some(ERROR_FILE_NOT_FOUND) => return None,
                // Ours lets this user in: one that does not is not ours.
                Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED) => {
                    eprintln!("[guest] the first player's pipe: {e}");
                    return None;
                }
                // There, and not opened: the request failed, which is not "no first player".
                Err(e) => return Some(Err(e)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A short path: a socket's name has about a hundred bytes.
    fn scratch(name: &str) -> PathBuf {
        #[cfg(target_os = "macos")]
        let dir = PathBuf::from(format!("/tmp/fp-ask-{}-{name}", std::process::id()));
        #[cfg(windows)]
        let dir = std::env::temp_dir().join(format!("fp-ask-{}-{name}", std::process::id()));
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
        // Several guests at once: each gets its own instance and its own answer.
        let many: Vec<_> = (0..4).map(|i| {
            let path = path.clone();
            std::thread::spawn(move || ask(&path, &[format!("film {i}.mkv")]))
        }).collect();
        for guest in many {
            assert_eq!(guest.join().unwrap(), Some(Ok(())));
        }
        // What a guest changed is held for the page, and answered without it.
        assert_eq!(save(&path, "[1]", Duration::from_secs(3)), Some(Ok(())));
        assert_eq!(take_saves(), vec!["[1]".to_owned()]);
        assert!(save(&socket(&scratch("nobody")), "[1]", Duration::from_secs(3)).is_none());
        // A second player started beside the first leaves the socket to it.
        listen(path.clone(), || {}).unwrap();
        assert_eq!(ask(&path, &[]), Some(Ok(())));
        // A socket nobody listens on: what a player that ended leaves (macOS; a pipe goes with its
        // process).
        #[cfg(target_os = "macos")]
        {
            let stale = socket(&scratch("stale"));
            drop(std::os::unix::net::UnixListener::bind(&stale).unwrap());
            // (A child another test started in that moment holds a copy of the listener until it
            // has become its own program: waited out.)
            assert!((0..100).any(|_| ask(&stale, &[]).is_none() || {
                std::thread::sleep(Duration::from_millis(10));
                false
            }));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The deadline on a connected guest, against the pipe itself: a guest that sends nothing, one
    /// that sends half a line, and one that never reads its answer each give the thread back.
    #[cfg(windows)]
    #[test]
    fn a_silent_guest_does_not_keep_the_pipe() {
        use std::io::Read;
        use std::time::Instant;
        let path = socket(&scratch("silent"));
        let mut guests = claim(&path).unwrap().expect("nobody has this pipe");
        let limit = Duration::from_millis(300);
        // Sends nothing, then half a line: the read ends, with an error or with what came.
        for sent in ["", "[\"half"] {
            let mut guest = connect(&path, None).unwrap().unwrap();
            let served = guests.next().unwrap();
            guest.write_all(sent.as_bytes()).unwrap();
            // Should the deadline not hold, the guest's end closes and the test fails, not hangs.
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(6));
                drop(guest);
            });
            let started = Instant::now();
            let mut line = String::new();
            let read = pipe::within(&served, limit, |late| BufReader::new(Read::take(pipe::Timed(&served, late), LONGEST)).read_line(&mut line));
            assert!(started.elapsed() < Duration::from_secs(3), "the read was not ended: {:?}", started.elapsed());
            assert!(read.is_err() || !line.ends_with('\n'), "no whole line came: {read:?} {line:?}");
        }
        // Never reads its answer: the flush that waits for it ends.
        let guest = connect(&path, None).unwrap().unwrap();
        let served = guests.next().unwrap();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(6));
            drop(guest);
        });
        let started = Instant::now();
        pipe::within(&served, limit, |late| {
            let _ = writeln!(&served, "{{\"ok\":true}}");
            if !late() {
                let _ = served.sync_all();
            }
        });
        assert!(started.elapsed() < Duration::from_secs(3), "the flush was not ended: {:?}", started.elapsed());
    }

    #[cfg(windows)]
    #[test]
    fn two_data_folders_never_share_a_pipe() {
        let (a, b) = (scratch("one"), scratch("two"));
        assert_ne!(socket(&a), socket(&b));
        assert_eq!(socket(&a), socket(Path::new(&a.to_string_lossy().to_uppercase())), "a folder is one whatever its case");
        assert!(socket(&a).to_string_lossy().starts_with(r"\\.\pipe\frameplayer2-window-"));
    }
}
