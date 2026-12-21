//! Crash reports (ROADMAP-v2 V2-24), first step: a panic of the player's own code. It is written to
//! `crashes/` in the data folder as it happens and sent to `frameplayer.app/api/crash` (the site's
//! worker, `site/activity/`) when the player is next started; the worker hands it to Sentry.
//!
//! **What is sent is [`Report`], whole:** the version, the system and its version, where in the code it
//! was, the addresses on the panicking thread's stack, and for each library one of them is in its file
//! name, the id its symbols are found by and where it was loaded. No memory, no path, no log line, no
//! time and no identifier: `id` is random and belongs to this one report, so that one sent twice is
//! counted once.
//!
//! **The panic's words are sent only when they are a literal of the code.** A formatted message carries
//! whatever was put in it, a file's name among them, and by the next start nothing here knows that name
//! to take it out. A literal is the payload's `&'static str`; anything formatted arrives as a `String`
//! and is left out ([`literal`]).
//!
//! A panic here is not always the end of the player (Skathi and tokio catch them), and is a fault of the
//! code either way. A crash in native code (mpv, FFmpeg, a GPU driver) does not panic and is not here.
//!
//! The switch is Settings → About and lives here ([`enabled`]): `crashes/off` is there when it is off,
//! and then nothing is written, nothing is sent and what waited is deleted. Kept on this side, unlike
//! the page's other settings, because a player that panics while starting never gets to ask its page.
//!
//! Never from a development build or a run on a data folder of its own. A window opened by another
//! player writes into that player's folder and leaves the sending to it (guest.rs).
use std::cell::Cell;
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

const URL: &str = "https://frameplayer.app/api/crash";
/// The same intake by its other name, for a network that cuts the first (`feedback.rs`).
const MIRROR_URL: &str = "https://mirror.frameplayer.app/api/crash";
const TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const OFF: &str = "off";
/// How many reports wait at most, and how many one run may write: a loop that panics is one fault.
const WAITING: usize = 10;
const PER_RUN: usize = 5;
const FRAMES: usize = 100;
const MESSAGE: usize = 200;

/// What is sent, whole. The intake refuses a field it does not know (`site/activity/crash.ts`); the two
/// are held together by `../shared/crash-report.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Report {
    v: u8,
    id: String,
    kind: String,
    version: String,
    platform: String,
    os: String,
    arch: String,
    /// The panic's words when they are a literal of the code.
    message: Option<String>,
    file: String,
    line: u32,
    /// Return addresses, the innermost first.
    frames: Vec<String>,
    images: Vec<Image>,
}

/// A library or the player itself, as it was loaded.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Image {
    name: String,
    debug_id: String,
    /// Windows: the other id a file is found by.
    code_id: Option<String>,
    addr: String,
    size: u64,
}

fn version() -> &'static str {
    option_env!("FP_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// `FP_CRASH_URL` points a development build at a local `wrangler dev`; a release build ignores it.
fn override_url() -> Option<String> {
    if cfg!(debug_assertions) {
        return std::env::var("FP_CRASH_URL").ok().filter(|u| !u.is_empty());
    }
    None
}

/// Does this copy report at all?
fn reports() -> bool {
    override_url().is_some() || (!cfg!(debug_assertions) && crate::commands::installed() && std::env::var_os("FPUI_DATA_DIR").is_none())
}

fn folder() -> PathBuf {
    crate::guest::origin().join("crashes")
}

// ---- Writing one down

/// First in `main` after the isolator's helper: a panic anywhere below is written down.
pub fn install() {
    if !reports() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        note(info);
    }));
}

thread_local! {
    /// This thread is the one writing a report: its own panic is not one.
    static WRITING: Cell<bool> = const { Cell::new(false) };
}

/// The places this run has reported, one report each.
static SEEN: Mutex<Vec<(String, u32)>> = Mutex::new(Vec::new());

/// A panic inside a panic's hook ends the process, so everything that could fail is done on a thread of
/// its own; this one waits for it, since the process may be gone as soon as the hook returns.
fn note(info: &PanicHookInfo) {
    if WRITING.get() {
        return;
    }
    let Some(at) = info.location() else { return };
    let (file, line) = (source(at.file()), at.line());
    {
        let mut seen = SEEN.lock().unwrap_or_else(|p| p.into_inner());
        if seen.len() >= PER_RUN || seen.iter().any(|(f, l)| *f == file && *l == line) {
            return;
        }
        seen.push((file.clone(), line));
    }
    let message = literal(info.payload());
    let frames = stack();
    let (done, wait) = mpsc::sync_channel::<()>(1);
    let spawned = std::thread::Builder::new().name("fp-crash".into()).spawn(move || {
        WRITING.set(true);
        let report = report(file, line, message, &frames);
        if let Err(e) = keep(&folder(), &report) {
            eprintln!("[crash] not written down: {e}");
        }
        let _ = done.send(());
    });
    if spawned.is_ok() {
        let _ = wait.recv_timeout(Duration::from_secs(2));
    }
}

/// A panic's words, when they are a literal of the code: a formatted one is a `String`.
fn literal(payload: &(dyn std::any::Any + Send)) -> Option<String> {
    let words = payload.downcast_ref::<&'static str>()?;
    Some(words.chars().map(|c| if c.is_control() { ' ' } else { c }).take(MESSAGE).collect())
}

/// Where in the code, without the folder of the machine it was built on: `src/…` of the player,
/// `<crate>-<version>/src/…` of a crate, `library/…` of Rust's own.
fn source(file: &str) -> String {
    let file = file.replace('\\', "/");
    let short = if let Some((_, rest)) = file.split_once("/registry/src/") {
        rest.split_once('/').map_or(rest, |(_, rest)| rest)
    } else if let Some((_, rest)) = file.split_once("/rustc/") {
        rest.split_once('/').map_or(rest, |(_, rest)| rest)
    } else if let Some((_, rest)) = file.split_once("/vendor/") {
        rest
    } else if file.starts_with('/') || file.contains(':') {
        file.rsplit('/').next().unwrap_or_default()
    } else {
        file.trim_start_matches("../")
    };
    short.chars().filter(|c| c.is_ascii_alphanumeric() || "/._+-".contains(*c)).take(200).collect()
}

fn stack() -> Vec<usize> {
    let mut frames = Vec::with_capacity(FRAMES);
    backtrace::trace(|frame| {
        let ip = frame.ip() as usize;
        if ip != 0 {
            frames.push(ip);
        }
        frames.len() < FRAMES
    });
    frames
}

fn report(file: String, line: u32, message: Option<String>, frames: &[usize]) -> Report {
    let mut images: Vec<(usize, Image)> = Vec::new();
    for &ip in frames {
        if images.iter().any(|(at, i)| (*at..*at + i.size as usize).contains(&ip)) {
            continue;
        }
        images.extend(image_of(ip));
    }
    Report {
        v: 1,
        id: format!("{:032x}", rand::random::<u128>()),
        kind: "panic".into(),
        version: version().into(),
        platform: if cfg!(target_os = "macos") { "macos" } else { "windows" }.into(),
        os: os_version(),
        arch: if cfg!(target_arch = "aarch64") { "arm64" } else { "x86_64" }.into(),
        message,
        file,
        line,
        frames: frames.iter().map(|ip| format!("0x{ip:x}")).collect(),
        images: images.into_iter().map(|(_, i)| i).collect(),
    }
}

/// A library's file name; the player's own is one word whatever its file was renamed to.
fn image_name(path: &Path) -> String {
    if std::env::current_exe().is_ok_and(|exe| exe == path) {
        return "FramePlayer2".into();
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    name.chars().map(|c| if c.is_ascii_alphanumeric() || "._+-".contains(c) { c } else { '_' }).take(80).collect()
}

/// The library an address is in: where it is loaded and what its symbols are found by.
#[cfg(target_os = "macos")]
fn image_of(ip: usize) -> Option<(usize, Image)> {
    use std::os::unix::ffi::OsStrExt;
    unsafe {
        let mut at: libc::Dl_info = std::mem::zeroed();
        if libc::dladdr(ip as *const _, &mut at) == 0 || at.dli_fbase.is_null() || at.dli_fname.is_null() {
            return None;
        }
        let base = at.dli_fbase as usize;
        // `mach_header_64`: 32 bytes, the magic first and the number of load commands fifth.
        let header = &*(base as *const [u32; 8]);
        if header[0] != 0xfeed_facf {
            return None;
        }
        const LC_UUID: u32 = 0x1b;
        let (mut uuid, mut size) = (None, 0u64);
        let mut command = base + 32;
        for _ in 0..header[4] {
            let c = &*(command as *const libc::load_command);
            match c.cmd {
                LC_UUID => uuid = Some(*((command + 8) as *const [u8; 16])),
                libc::LC_SEGMENT_64 => {
                    let segment = &*(command as *const libc::segment_command_64);
                    // The code's segment starts with the header. The others are elsewhere for a library
                    // of the system's shared cache, so the image is said to be this one.
                    if segment.segname.starts_with(&[95, 95, 84, 69, 88, 84, 0]) {
                        size = segment.vmsize;
                    }
                }
                _ => {}
            }
            command += c.cmdsize as usize;
        }
        let name = std::ffi::CStr::from_ptr(at.dli_fname);
        let name = image_name(Path::new(std::ffi::OsStr::from_bytes(name.to_bytes())));
        let debug_id = dashed(&uuid?);
        Some((base, Image { name, debug_id, code_id: None, addr: format!("0x{base:x}"), size }))
    }
}

#[cfg(windows)]
fn image_of(ip: usize) -> Option<(usize, Image)> {
    use std::os::windows::ffi::OsStringExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::System::LibraryLoader::{
        GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
    };
    unsafe {
        let mut module = HMODULE::default();
        let flags = GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT;
        GetModuleHandleExW(flags, PCWSTR(ip as *const u16), &mut module).ok()?;
        let mut path = [0u16; 1024];
        let len = GetModuleFileNameW(Some(module), &mut path) as usize;
        let name = image_name(Path::new(&std::ffi::OsString::from_wide(&path[..len])));
        let base = module.0 as usize;
        // The loaded image's own headers (PE32+).
        let u32_at = |rva: usize| ((base + rva) as *const u32).read_unaligned();
        let nt = u32_at(0x3c) as usize;
        if u32_at(nt) != 0x4550 {
            return None;
        }
        let (stamp, size) = (u32_at(nt + 8), u32_at(nt + 24 + 56));
        // The debug directory is the seventh.
        let (dir, bytes) = (u32_at(nt + 24 + 112 + 48) as usize, u32_at(nt + 24 + 112 + 52) as usize);
        const CODEVIEW: u32 = 2;
        const RSDS: u32 = 0x5344_5352;
        let record = (0..bytes / 28)
            .filter(|_| dir != 0)
            .map(|i| dir + i * 28)
            .find(|d| u32_at(d + 12) == CODEVIEW)
            .map(|d| u32_at(d + 20) as usize)
            .filter(|r| *r != 0 && u32_at(*r) == RSDS)?;
        let mut guid = ((base + record + 4) as *const [u8; 16]).read_unaligned();
        guid[..4].reverse();
        guid[4..6].reverse();
        guid[6..8].reverse();
        let debug_id = format!("{}-{:x}", dashed(&guid), u32_at(record + 20));
        let code_id = Some(format!("{stamp:08x}{size:x}"));
        Some((base, Image { name, debug_id, code_id, addr: format!("0x{base:x}"), size: size.into() }))
    }
}

fn dashed(id: &[u8; 16]) -> String {
    let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}

#[cfg(target_os = "macos")]
fn os_version() -> String {
    let mut buf = [0u8; 32];
    let mut len = buf.len();
    let failed = unsafe { libc::sysctlbyname(c"kern.osproductversion".as_ptr(), buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) } != 0;
    if failed {
        return "0".into();
    }
    String::from_utf8_lossy(&buf[..len.min(buf.len())]).trim_end_matches('\0').to_string()
}

#[cfg(windows)]
fn os_version() -> String {
    let v = windows_version::OsVersion::current();
    format!("{}.{}.{}", v.major, v.minor, v.build)
}

fn keep(folder: &Path, report: &Report) -> std::io::Result<()> {
    if folder.join(OFF).exists() || waiting(folder).len() >= WAITING {
        return Ok(());
    }
    std::fs::create_dir_all(folder)?;
    let part = folder.join(format!("{}.part", report.id));
    std::fs::write(&part, serde_json::to_vec(report)?)?;
    std::fs::rename(&part, folder.join(format!("{}.json", report.id)))
}

fn waiting(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json")).collect()
}

// ---- The switch

pub fn enabled() -> bool {
    !folder().join(OFF).exists()
}

/// Answers what the switch is now, which is not what was asked when it could not be written down.
pub fn enable(on: bool) -> bool {
    if let Err(e) = switch(&folder(), on) {
        eprintln!("[crash] the switch was not kept: {e}");
    }
    enabled()
}

fn switch(folder: &Path, on: bool) -> std::io::Result<()> {
    if on {
        return match std::fs::remove_file(folder.join(OFF)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    std::fs::create_dir_all(folder)?;
    std::fs::write(folder.join(OFF), "")?;
    for path in waiting(folder) {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

// ---- Sending

/// What waits from earlier runs, sent on a thread of its own, once a start and without the page: a
/// player that panics as it starts has to be able to say so.
pub fn send_waiting() {
    if !reports() || crate::guest::is_guest() {
        return;
    }
    let folder = folder();
    // Listed before anything of this run can be written.
    let files = waiting(&folder);
    if !files.is_empty() {
        let roads = override_url().map_or_else(|| vec![URL.into(), MIRROR_URL.into()], |u| vec![u]);
        let _ = std::thread::Builder::new().name("fp-crash-send".into()).spawn(move || {
            let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
            rt.block_on(send_all(&folder, files, &roads));
        });
    }
    // For a hand's check of the whole road (README): a message with a value in it, which must not arrive.
    if let Ok(value) = std::env::var("FP_CRASH_TEST") {
        let _ = std::thread::Builder::new().name("fp-crash-test".into()).spawn(move || panic!("a crash asked for with {value}"));
    }
}

#[derive(Debug, PartialEq)]
enum Sent {
    /// Taken, or refused for good: the file goes.
    Done,
    /// Not reached, too many today, or a fault of the intake's: the next start tries again. A report that
    /// did arrive is the same one the second time, by its id.
    Later,
}

async fn send_all(folder: &Path, files: Vec<PathBuf>, roads: &[String]) {
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build();
    let Ok(client) = client else { return };
    for path in files {
        // A file that is not a report (damaged, or of a version that wrote another shape) is not one later.
        let report = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Report>(&b).ok());
        let sent = match report {
            Some(report) => send(&client, roads, &report, || !folder.join(OFF).exists()).await,
            None => Sent::Done,
        };
        if sent == Sent::Later {
            return;
        }
        let _ = std::fs::remove_file(&path);
    }
}

async fn send(client: &reqwest::Client, roads: &[String], report: &Report, allowed: impl Fn() -> bool) -> Sent {
    for url in roads {
        if !allowed() {
            return Sent::Later;
        }
        if let Ok(res) = client.post(url).json(report).send().await {
            let status = res.status();
            eprintln!("[crash] an earlier run's report: {}", status.as_u16());
            // 404: an intake that does not know crashes yet.
            let later = status.is_server_error() || matches!(status.as_u16(), 404 | 429);
            return if later { Sent::Later } else { Sent::Done };
        }
    }
    eprintln!("[crash] no answer, sent at the next start");
    Sent::Later
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-crash-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// The report the intake's own test takes (`site/src/crash-report.test.ts`).
    fn shared() -> Report {
        serde_json::from_str(include_str!("../shared/crash-report.json")).unwrap()
    }

    #[test]
    fn the_report_is_the_one_the_intake_knows() {
        let value: serde_json::Value = serde_json::from_str(include_str!("../shared/crash-report.json")).unwrap();
        assert_eq!(serde_json::to_value(shared()).unwrap(), value);
    }

    #[test]
    fn only_a_literals_words_are_kept() {
        let film = "MARKER.mkv";
        let said = |f: Box<dyn FnOnce() + Send + std::panic::UnwindSafe>| literal(&*std::panic::catch_unwind(f).unwrap_err());
        assert_eq!(said(Box::new(|| panic!("no head"))).as_deref(), Some("no head"));
        assert_eq!(said(Box::new(move || panic!("cannot open {film}"))), None);
        assert_eq!(said(Box::new(move || std::panic::panic_any(film.to_string()))), None);
        assert_eq!(said(Box::new(move || assert_eq!(film.parse::<u8>().unwrap(), 0))), None);
    }

    #[test]
    fn a_place_in_the_code_names_no_folder_of_the_machine() {
        for (file, short) in [
            ("src/torrent/queue.rs", "src/torrent/queue.rs"),
            (r"src\windows\app.rs", "src/windows/app.rs"),
            ("/Users/anna/.cargo/registry/src/index.crates.io-1949/tokio-1.50.0/src/time.rs", "tokio-1.50.0/src/time.rs"),
            (r"C:\Users\anna\.cargo\registry\src\index.crates.io-1949\tokio-1.50.0\src\time.rs", "tokio-1.50.0/src/time.rs"),
            ("/rustc/0a1b2c/library/core/src/option.rs", "library/core/src/option.rs"),
            ("/Users/anna/player/vendor/librqbit/src/lib.rs", "librqbit/src/lib.rs"),
            ("/Users/anna/player/other.rs", "other.rs"),
            (r"D:\player\other.rs", "other.rs"),
        ] {
            assert_eq!(source(file), short);
        }
    }

    #[test]
    fn a_stack_is_addresses_in_libraries_with_ids() {
        let frames = stack();
        let report = report("src/crash.rs".into(), 1, None, &frames);
        assert!(frames.len() > 3 && report.frames.len() == frames.len());
        let own = report.images.iter().find(|i| i.name == "FramePlayer2").expect("the player itself");
        let base = usize::from_str_radix(&own.addr[2..], 16).unwrap();
        assert!((base..base + own.size as usize).contains(&(stack as *const () as usize)));
        assert!(own.debug_id.len() >= 36 && own.debug_id != "00000000-0000-0000-0000-000000000000", "{}", own.debug_id);
        assert!(report.images.len() < 10 && !report.os.is_empty());
        assert!(!serde_json::to_string(&report).unwrap().contains(std::env::temp_dir().to_str().unwrap()));
    }

    #[test]
    fn off_keeps_nothing_and_drops_what_waited() {
        let dir = scratch("off");
        let mut report = shared();
        for n in 0..WAITING + 3 {
            report.id = format!("{n:032x}");
            keep(&dir, &report).unwrap();
        }
        assert_eq!(waiting(&dir).len(), WAITING);
        switch(&dir, false).unwrap();
        keep(&dir, &report).unwrap();
        assert!(waiting(&dir).is_empty());
        switch(&dir, true).unwrap();
        switch(&dir, true).unwrap();
        keep(&dir, &report).unwrap();
        assert_eq!(waiting(&dir).len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A server that answers one request with `status` and hands back what it read.
    fn server(status: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let held = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while !got.ends_with(b"]}") {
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

    #[test]
    fn a_report_waits_until_it_is_answered() {
        let dir = scratch("send");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let ask = |roads: &[String]| {
            rt.block_on(send_all(&dir, waiting(&dir), roads));
            waiting(&dir).len()
        };
        keep(&dir, &shared()).unwrap();
        let nowhere = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}/", listener.local_addr().unwrap())
        };
        assert_eq!(ask(std::slice::from_ref(&nowhere)), 1);
        for later in ["429 Too Many Requests", "503 Service Unavailable", "404 Not Found"] {
            let (url, held) = server(later);
            assert_eq!(ask(&[url]), 1, "{later}");
            held.join().unwrap();
        }
        // By the second name, when the first does not answer.
        let (url, held) = server("204 No Content");
        assert_eq!(ask(&[nowhere.clone(), url]), 0);
        assert!(held.join().unwrap().ends_with(&serde_json::to_string(&shared()).unwrap()));
        // Refused for good, and a damaged file: neither is asked about again.
        keep(&dir, &shared()).unwrap();
        let (url, held) = server("400 Bad Request");
        assert_eq!(ask(&[url]), 0);
        held.join().unwrap();
        std::fs::write(dir.join("x.json"), "{").unwrap();
        assert_eq!(ask(&[nowhere]), 0);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
