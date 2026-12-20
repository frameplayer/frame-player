//! A link's storyboard, made of what playback has already loaded.
//!
//! A link has no storyboard of its own: decoding one would pull the stream a second time, in an order
//! unrelated to playback. But the stretch playback has read ahead is in mpv's demuxer cache, as packets, and
//! mpv writes any part of it out on request (`dump-cache`), without asking the server for anything. So the
//! cells under that stretch are decoded from there: mpv writes a short Matroska file to a socket of ours on
//! the loopback (a transport stream where Matroska cannot hold it), it is held in memory, and the storyboard's own decoder (thumbs.rs `Stretch`) takes the grid's
//! frames from it. A hover over them then answers at once, as over a file on disk; outside them it is the
//! preview core's, one request a rest, as before (preview_link.rs).
//!
//! **Nothing is written to disk and nothing is kept past the file**: a link's address may not be, and neither
//! is its picture.
//!
//! The page asks every couple of seconds while a link is open (`fill`), and that is all that drives it: no
//! timer here, and nothing at all for a file that is not a link.

use std::collections::HashSet;
use std::io::Read;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::mpv::Core;
use crate::{power, preview_link, thumbs};

/// The longest stretch taken in one go, s, and the most it may weigh: mpv holds its demuxer still while it
/// writes one (7 ms for 14 MB, measured), and the stretch is in memory until its cells are made.
const STRETCH_S: f64 = 30.0;
const STRETCH_BYTES: f64 = 24.0 * 1024.0 * 1024.0;
/// What is read of a stretch that turned out heavier than its film's average: the rest is let go.
const MOST_BYTES: usize = 96 * 1024 * 1024;
/// The longest a stretch may take to arrive: it is written from memory, in milliseconds.
const READ_WITHIN: Duration = Duration::from_secs(5);
/// How far short of the cache's end a stretch stops, s: a container interleaves sound and picture within a
/// second or so of each other, and a stretch is placed in the film by where its sound ends.
const TAIL_S: f64 = 3.0;
/// A cell needs its frame inside the stretch, not at its last packet.
const CELL_TAIL_S: f64 = 0.5;
/// A stretch begins at the keyframe before the moment asked for: further back than this, it was not placed.
const LONGEST_GOP_S: f64 = 60.0;
/// A file whose stretches cannot be taken (a codec Matroska does not carry, no sound) is left alone after this
/// many in a row, each container tried twice.
const GIVE_UP: u32 = 4;

/// What a stretch is written as. Matroska takes most codecs, but not a transport stream's own (a segmented
/// link's), whose codec headers are inside its packets: those go back into a transport stream. Told by mpv's
/// command failing, after which the other is tried.
const CONTAINERS: [&str; 2] = ["mkv", "ts"];

#[derive(Default)]
struct Fill {
    /// Which opening of a link this is, as the page counts them: the same address opened again may be another
    /// film, and a link that failed may have come back. 0 for none.
    opening: u64,
    /// A pass runs, of this opening or still of the last one.
    busy: bool,
    /// The last pass found nothing to make in what is loaded.
    done: bool,
    failures: u32,
    /// The container this file's stretches go into (`CONTAINERS`).
    container: usize,
    /// The grid's step the cells below are counted in.
    step: f64,
    /// Cells that were tried and gave no frame: not tried again.
    tried: HashSet<u32>,
}

static FILL: Mutex<Option<Fill>> = Mutex::new(None);

fn state() -> MutexGuard<'static, Option<Fill>> {
    FILL.lock().unwrap_or_else(|p| p.into_inner())
}

fn log(line: &str) {
    if std::env::var_os("FPUI_PREVIEW_LOG").is_some() {
        eprintln!("[fpui cells] {line}");
    }
}

/// The cells there are of the link `path`, as `[step, more, cell, ...]`, and a pass over what playback has loaded
/// since started behind the answer, when none is running. `more` is 1 while there may be cells to come of what
/// is loaded now. Empty while the storyboard's decoder is busy, and for anything but a link.
pub fn fill(core: &Arc<Core>, path: &str, duration: f64, opening: u64) -> Vec<f64> {
    if opening == 0 || !preview_link::is_link(path) || !duration.is_finite() || duration <= 0.0 {
        return Vec::new();
    }
    let Some((step, have)) = thumbs::link_grid(path, duration, opening) else { return Vec::new() };
    let (start, more) = {
        let mut state = state();
        let fill = state.get_or_insert_with(Fill::default);
        if fill.opening != opening {
            // A pass over the last link ends by itself at its next stretch; this one starts after it.
            *fill = Fill { opening, busy: fill.busy, ..Fill::default() };
        }
        // The length was corrected: the same number is another place now.
        if fill.step != step {
            fill.step = step;
            fill.tried.clear();
        }
        let able = fill.failures < GIVE_UP;
        let start = !fill.busy && able;
        fill.busy |= start;
        (start, able && !fill.done)
    };
    if start {
        let (core, path) = (core.clone(), path.to_string());
        let spawned = std::thread::Builder::new().name("stream-cells".into()).spawn(move || {
            thumbs::background_qos();
            pass(&core, &path, duration, opening);
            if let Some(fill) = state().as_mut() {
                fill.busy = false;
            }
        });
        if spawned.is_err() {
            if let Some(fill) = state().as_mut() {
                fill.busy = false;
            }
        }
    }
    let mut out = vec![step, f64::from(u8::from(more))];
    out.extend(have.into_iter().map(f64::from));
    out
}

/// That opening of a link is over: its cells go, and the pass over it ends at its next stretch. Answers at once;
/// the decoder may be busy with one of them, so it is waited for on a thread of its own.
pub fn end(opening: u64) {
    if let Some(fill) = state().as_mut().filter(|f| f.opening == opening) {
        *fill = Fill { busy: fill.busy, ..Fill::default() };
    }
    let _ = std::thread::Builder::new().name("stream-cells-end".into()).spawn(move || thumbs::link_forget(opening));
}

/// Whether there is nothing to make in what is loaded: what the page stops asking by.
fn settle(opening: u64, done: bool) {
    if let Some(fill) = state().as_mut().filter(|f| f.opening == opening) {
        fill.done = done;
    }
}

/// Stretch after stretch, from the playhead to the end of what is loaded, while there are cells to make.
fn pass(core: &Core, path: &str, duration: f64, opening: u64) {
    loop {
        let Some((step, count, have)) = thumbs::link_cells(opening) else { return };
        let Some((from, to)) = loaded(core, path) else { return settle(opening, true) };
        let (skip, container) = {
            let state = state();
            let Some(fill) = state.as_ref().filter(|f| f.opening == opening && f.failures < GIVE_UP) else { return };
            (have.iter().chain(fill.tried.iter()).copied().collect::<HashSet<u32>>(), fill.container)
        };
        let Some((start, end, cells)) = next_stretch(from, to, step, count, &skip, stretch_length(core, duration)) else { return settle(opening, true) };
        settle(opening, false);
        let began = Instant::now();
        let made = take(core, (path, opening), (start, end), &cells, step, CONTAINERS[container]);
        let spent = began.elapsed();
        {
            let mut state = state();
            let Some(fill) = state.as_mut().filter(|f| f.opening == opening) else { return };
            match &made {
                Ok(None) => return,
                Ok(Some(made)) => {
                    fill.failures = 0;
                    fill.tried.extend(cells.iter().filter(|c| !made.contains(c)));
                }
                // The same stretch is asked for again by the next call, and the file is given up on after a few.
                Err(_) => {
                    fill.failures += 1;
                    fill.container = (container + 1) % CONTAINERS.len();
                }
            }
        }
        match made {
            Ok(made) => log(&format!("{start:.1}-{end:.1}: {} of {} cell(s), {:.0} ms", made.map_or(0, |m| m.len()), cells.len(), spent.as_secs_f64() * 1e3)),
            Err(e) => {
                log(&format!("{start:.1}-{end:.1} as {}: {e}", CONTAINERS[container]));
                return;
            }
        }
        // The machine is the player's: a rest for a share of what was spent, longer on battery, as the storyboard's.
        std::thread::sleep(if power::on_battery() { spent * 2 } else { spent / 3 });
    }
}

/// How long a stretch may be, by how heavy the film is.
fn stretch_length(core: &Core, duration: f64) -> f64 {
    let size = number(core, "file-size").unwrap_or(0.0);
    if size > 0.0 {
        (STRETCH_BYTES * duration / size).clamp(1.0, STRETCH_S)
    } else {
        STRETCH_S
    }
}

/// The first missing cell of `from..to`, and the stretch to take for it and for those after it.
fn next_stretch(from: f64, to: f64, step: f64, count: u32, skip: &HashSet<u32>, longest: f64) -> Option<(f64, f64, Vec<u32>)> {
    let at = |cell: u32| f64::from(cell) * step;
    let first = (from.max(0.0) / step).ceil() as u32;
    let mut missing = (first..count).take_while(|c| at(*c) + CELL_TAIL_S <= to).filter(|c| !skip.contains(c));
    let begin = missing.next()?;
    // A step longer than a heavy film's stretch still has its one cell.
    let limit = (at(begin) + longest.max(CELL_TAIL_S * 2.0)).min(to);
    let mut cells = vec![begin];
    cells.extend(missing.take_while(|c| at(*c) + CELL_TAIL_S <= limit));
    // No further than the last cell needs.
    let end = (at(*cells.last()?) + CELL_TAIL_S * 2.0).min(limit);
    Some((at(begin), end, cells))
}

fn number(core: &Core, name: &str) -> Option<f64> {
    let _lent = core.lend();
    core.get_property(name, "double").ok()?.as_f64().filter(|v| v.is_finite())
}

/// Whether playback is still at `path`.
fn playing(core: &Core, path: &str) -> bool {
    let _lent = core.lend();
    core.get_property("path", "string").is_ok_and(|p| p.as_str() == Some(path))
}

/// From the playhead to the end of what is loaded after it, on the film's clock; `None` when playback is at
/// another file, or nothing is.
fn loaded(core: &Core, path: &str) -> Option<(f64, f64)> {
    if !playing(core, path) {
        return None;
    }
    let from = number(core, "time-pos")?;
    let to = number(core, "demuxer-cache-time")?;
    // The file's end is there when all of it is: nothing more to wait for, but the margin stays, since it is
    // the sound's.
    (to - TAIL_S > from).then_some((from, to - TAIL_S))
}

/// The cells of one stretch: which of them were made, or `None` when playback has gone to another file.
fn take(core: &Core, (path, opening): (&str, u64), (start, end): (f64, f64), cells: &[u32], step: f64, container: &str) -> Result<Option<Vec<u32>>, String> {
    let bytes = dump(core, start, end, container)?;
    // The file may have changed while mpv wrote: what it wrote is then the next one's.
    if !playing(core, path) {
        return Ok(None);
    }
    let size = bytes.len();
    let mut stretch = thumbs::Stretch::open(bytes, container, end)?;
    let base = stretch.base();
    if base > start + CELL_TAIL_S || start - base > LONGEST_GOP_S {
        return Err(format!("{} KiB placed at {base:.2}, which is not where it was cut", size / 1024));
    }
    let mut made = Vec::new();
    for cell in cells {
        match stretch.file(opening, *cell, step) {
            Ok(true) => made.push(*cell),
            Ok(false) => return Ok(None),
            Err(e) => log(&format!("cell {cell}: {e}")),
        }
    }
    Ok(Some(made))
}

/// `start..end` of mpv's cache, as a file in memory. mpv writes it to a listener of ours on the
/// loopback (a name it can open that is not a file), and its command ends when it has.
fn dump(core: &Core, start: f64, end: f64, container: &str) -> Result<Vec<u8>, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("listen: {e}"))?;
    let port = listener.local_addr().map_err(|e| format!("listen: {e}"))?.port();
    listener.set_nonblocking(true).map_err(|e| format!("listen: {e}"))?;
    let over = Arc::new(AtomicBool::new(false));
    let ended = over.clone();
    let reader = std::thread::Builder::new()
        .name("stream-cells-read".into())
        .spawn(move || receive(&listener, &ended))
        .map_err(|e| format!("reader: {e}"))?;
    // `no-osd`: the command otherwise says on the picture that it has begun and ended.
    let args: Vec<Value> = vec![json!("dump-cache"), json!(format!("{start:.3}")), json!(format!("{end:.3}")), json!(format!("tcp://127.0.0.1:{port}/stretch.{container}"))];
    let asked = {
        let _lent = core.lend();
        core.command("no-osd", &args)
    };
    over.store(true, Ordering::SeqCst);
    let bytes = reader.join().map_err(|_| "the reader of the stretch panicked".to_string())?;
    asked?;
    bytes
}

/// The next connection, or `None` when the command has ended and nobody else came.
fn next_connection(listener: &TcpListener, over: &AtomicBool) -> Result<Option<TcpStream>, String> {
    loop {
        // Asked before the look, so a connection made while the command ran is seen after it has ended.
        let ended = over.load(Ordering::SeqCst);
        match listener.accept() {
            Ok((stream, _)) => return Ok(Some(stream)),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock && ended => return Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(1)),
            Err(e) => return Err(format!("accept: {e}")),
        }
    }
}

/// What mpv writes. **Only of the one connection there was**: any program of this machine may connect to the
/// port, and bytes of its would be decoded as the film. mpv's command succeeds only over a connection of its
/// own, so a single one is mpv's, and with a second nothing is taken.
fn receive(listener: &TcpListener, over: &AtomicBool) -> Result<Vec<u8>, String> {
    let stream = next_connection(listener, over)?.ok_or("mpv wrote nothing")?;
    let bytes = read_all(stream, listener)?;
    if next_connection(listener, over)?.is_some() {
        return Err("somebody else connected".into());
    }
    Ok(bytes)
}

/// Everything the connection sends. Read to its end even past `MOST_BYTES`: mpv's demuxer waits for us. For the
/// same reason a second connection ends it at once, and so does `READ_WITHIN`: the one waited for may be mpv's,
/// and letting the listener go fails its writing, where it would wait for good.
fn read_all(mut stream: TcpStream, listener: &TcpListener) -> Result<Vec<u8>, String> {
    let until = Instant::now() + READ_WITHIN;
    // Windows hands the listener's mode on to what it accepts.
    stream.set_nonblocking(false).map_err(|e| format!("read: {e}"))?;
    stream.set_read_timeout(Some(Duration::from_millis(50))).map_err(|e| format!("read: {e}"))?;
    let mut bytes = Vec::new();
    let mut chunk = vec![0u8; 256 * 1024];
    let mut heavy = false;
    loop {
        if listener.accept().is_ok() {
            return Err("somebody else connected".into());
        }
        if Instant::now() >= until {
            return Err("the stretch took too long".into());
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) if !heavy && bytes.len() + n <= MOST_BYTES => bytes.extend_from_slice(&chunk[..n]),
            Ok(_) => {
                heavy = true;
                bytes = Vec::new();
            }
            // A quiet moment is `TimedOut` on Windows and `WouldBlock` elsewhere.
            Err(e) if matches!(e.kind(), std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(e) => return Err(format!("read: {e}")),
        }
    }
    if heavy {
        return Err("the stretch is too heavy to hold".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn none() -> HashSet<u32> {
        HashSet::new()
    }

    #[test]
    fn a_stretch_begins_at_the_first_missing_cell_and_ends_with_the_last_one_it_holds() {
        // Cells every 6 s; loaded 10..100.
        let (start, end, cells) = next_stretch(10.0, 100.0, 6.0, 240, &none(), 30.0).unwrap();
        assert_eq!((start, cells), (12.0, vec![2, 3, 4, 5, 6]));
        assert_eq!(end, 37.0);
        let skip = HashSet::from([2, 3, 5]);
        let (start, _, cells) = next_stretch(10.0, 100.0, 6.0, 240, &skip, 30.0).unwrap();
        assert_eq!((start, cells), (24.0, vec![4, 6, 7, 8]));
    }

    #[test]
    fn nothing_is_taken_past_what_is_loaded_or_past_the_film() {
        assert!(next_stretch(10.0, 12.2, 6.0, 240, &none(), 30.0).is_none());
        assert_eq!(next_stretch(10.0, 12.6, 6.0, 240, &none(), 30.0).unwrap().2, vec![2]);
        assert_eq!(next_stretch(10.0, 100.0, 6.0, 4, &none(), 30.0).unwrap().2, vec![2, 3]);
        assert!(next_stretch(30.0, 100.0, 6.0, 4, &none(), 30.0).is_none());
    }

    #[test]
    fn a_heavy_film_still_gets_one_cell_a_stretch() {
        let (start, end, cells) = next_stretch(0.0, 100.0, 10.0, 240, &HashSet::from([0]), 1.0).unwrap();
        assert_eq!((start, end, cells), (10.0, 11.0, vec![1]));
    }

    #[test]
    fn the_reader_gives_up_when_nobody_came() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        assert!(receive(&listener, &AtomicBool::new(true)).is_err());
    }

    #[test]
    fn the_reader_takes_all_of_one_connection() {
        use std::io::Write;
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let at = listener.local_addr().unwrap();
        let over = Arc::new(AtomicBool::new(false));
        let ended = over.clone();
        let writer = std::thread::spawn(move || {
            let mut s = TcpStream::connect(at).unwrap();
            s.write_all(&vec![7u8; 700_000]).unwrap();
            drop(s);
            ended.store(true, Ordering::SeqCst);
        });
        assert_eq!(receive(&listener, &over).unwrap().len(), 700_000);
        writer.join().unwrap();
    }

    #[test]
    fn nothing_is_taken_when_somebody_else_connected_too() {
        use std::io::Write;
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let at = listener.local_addr().unwrap();
        let mut other = TcpStream::connect(at).unwrap();
        other.write_all(b"not the film").unwrap();
        drop(other);
        let mpv = TcpStream::connect(at).unwrap();
        assert!(receive(&listener, &AtomicBool::new(true)).is_err());
        drop(mpv);
    }

    #[test]
    fn a_connection_that_stays_open_does_not_hold_the_one_after_it() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let at = listener.local_addr().unwrap();
        let _other = TcpStream::connect(at).unwrap();
        let _mpv = TcpStream::connect(at).unwrap();
        let began = Instant::now();
        assert!(receive(&listener, &AtomicBool::new(false)).is_err());
        assert!(began.elapsed() < READ_WITHIN);
    }
}
