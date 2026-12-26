//! Windows: which graphics card the player draws and decodes on (Settings, Video, "Graphics card").
//!
//! Skathi makes its device on the card it is told of before it starts, and everything else follows that device:
//! mpv's Direct3D 11 (`mpv.rs` `own_device`), the previews, the upscalers' check, the networks. So the choice is
//! made once, here, before the platform is there, and holds until the player ends; the page's row changes the next
//! start.
//!
//! - The choice is `graphics.json` in the data folder, not the page's storage: it is needed before there is a
//!   page. No file is Automatic, the system's choice. A card's LUID does not outlive a restart of Windows, so
//!   the card is kept by its PCI ids and its place among cards that have the same ones; the name is kept to
//!   be shown while the card is away.
//! - A card that is not there, or that makes no device, is Automatic for that run, and the choice stays.
//! - A start that ends before a frame of the page was presented on the chosen card is Automatic the next time: a
//!   mark (`graphics.starting`) is written before Skathi starts and removed after the first present (the video
//!   layer's `presented`, mpv.rs). The process holds the mark open and lets nobody share it, so a mark in use
//!   belongs to a player that is starting now, and one that can be opened was left by a player that is gone.
//!   Where no mark can be written a card that ends the player would be tried for ever, so that is Automatic too.
//! - All of it is decided in `Builder::prepare_data_dir`: after the single instance has settled which process
//!   stays (one that only hands its files over neither takes a mark nor leaves one) and before Skathi looks for
//!   its card. The builder's own `gpu_preference` is fixed before that, so the card is named in `SK_ADAPTER`,
//!   by its place in Skathi's list, until Skathi has read it (`at_setup` takes it out again).
//! - A viewer's own `SK_ADAPTER` or `--sk-adapter` decides over all of this, and then there is no mark.
//! - A window opened by another player (guest.rs) is told its opener's card (`GUEST_CARD`): a choice that waits
//!   for the opener's restart is not the window's either. It has no mark and no row.

use std::fs::File;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use skathi::{GpuAdapter, GpuAdapterKind};
use windows::Win32::Foundation::{ERROR_SHARING_VIOLATION, LUID};

/// The choice, in the data folder.
const FILE: &str = "graphics.json";
const MARK: &str = "graphics.starting";
/// For a window opened by a player: the LUID of the player's card, and `:chosen` where the viewer chose it.
pub const GUEST_CARD: &str = "FP_GRAPHICS_CARD";
/// What Skathi reads the card from, by its place in the list.
const SK_ADAPTER: &str = "SK_ADAPTER";

/// A card as it is kept.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Saved {
    vendor: u32,
    device: u32,
    /// Its place among the cards with these ids, in the system's order.
    #[serde(default)]
    index: usize,
    name: String,
}

impl Saved {
    /// What the page calls it by.
    fn key(&self) -> String {
        format!("{:04x}:{:04x}:{}", self.vendor, self.device, self.index)
    }

    /// The card in this machine. The name is not asked: a driver may change it.
    fn find<'a>(&self, all: &'a [GpuAdapter]) -> Option<&'a GpuAdapter> {
        cards(all).into_iter().find(|(s, _)| s.key() == self.key()).map(|(_, a)| a)
    }

    /// The second of two identical cards says so.
    fn label(&self) -> String {
        if self.index == 0 { self.name.clone() } else { format!("{} ({})", self.name, self.index + 1) }
    }
}

/// The graphics cards among the adapters, without the software renderers, each as it would be kept.
fn cards(all: &[GpuAdapter]) -> Vec<(Saved, &GpuAdapter)> {
    let mut found: Vec<(Saved, &GpuAdapter)> = Vec::new();
    for a in all.iter().filter(|a| a.kind != GpuAdapterKind::Software) {
        let index = found.iter().filter(|(s, _)| (s.vendor, s.device) == (a.vendor_id, a.device_id)).count();
        found.push((Saved { vendor: a.vendor_id, device: a.device_id, index, name: a.name.trim().to_string() }, a));
    }
    found
}

/// Why this run is not on the card that was chosen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Problem {
    /// It was not there at the start.
    Missing,
    /// The last start on it did not come to a first frame.
    Crashed,
    /// No mark could be written, so a start on it that fails would not be known of.
    Unguarded,
    /// It was there, and Skathi could not draw on it (or lost it since).
    Failed,
}

impl Problem {
    fn key(self) -> &'static str {
        match self {
            Problem::Missing => "missing",
            Problem::Crashed => "crashed",
            Problem::Unguarded => "unguarded",
            Problem::Failed => "failed",
        }
    }
}

/// What a start makes of the choice: the card to draw on, or why it is the system's; and the mark it holds.
fn decide<'a>(saved: &Saved, all: &'a [GpuAdapter], guard: impl FnOnce() -> Guard) -> (Result<&'a GpuAdapter, Problem>, Option<File>) {
    let Some(card) = saved.find(all) else { return (Err(Problem::Missing), None) };
    match guard() {
        Guard::Held(file) => (Ok(card), Some(file)),
        Guard::Busy => (Ok(card), None),
        Guard::Crashed => (Err(Problem::Crashed), None),
        Guard::Unguarded => (Err(Problem::Unguarded), None),
    }
}

/// Whether a start now would draw on another card than the one in use (its LUID).
fn restart_changes(saved: Option<&Saved>, started: Option<&Saved>, problem: Option<Problem>, all: &[GpuAdapter], active: u64) -> bool {
    // The same choice again gives the same card, unless what kept it from its card has passed.
    if saved == started && !matches!(problem, Some(Problem::Missing | Problem::Crashed)) {
        return false;
    }
    // Automatic is the system's first card.
    let next = saved.and_then(|s| s.find(all)).or_else(|| cards(all).first().map(|(_, a)| *a));
    next.is_some_and(|a| a.luid != active)
}

/// The kept choice; none for no file. One that cannot be read is Automatic too, and says so.
fn read(dir: &Path) -> Option<Saved> {
    let text = match std::fs::read_to_string(dir.join(FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            eprintln!("[gpu] the choice of a card was not read: {e}");
            return None;
        }
    };
    serde_json::from_str(&text).map_err(|e| eprintln!("[gpu] the choice of a card is not one: {e}")).ok()
}

/// `None` (Automatic) takes the file away.
fn write(dir: &Path, saved: Option<&Saved>) -> std::io::Result<()> {
    let path = dir.join(FILE);
    let Some(saved) = saved else {
        return match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    };
    // Beside it and renamed: a start never reads half a choice.
    let new = dir.join(format!("{FILE}.new"));
    std::fs::write(&new, serde_json::to_vec(saved)?)?;
    std::fs::rename(new, path)
}

/// What stands between this start and the chosen card.
#[derive(Debug)]
enum Guard {
    /// This start's mark, held until its first present.
    Held(File),
    /// A player that is gone never came to its first present. Its mark is taken away: the next start tries again.
    Crashed,
    /// Another player is starting on the card this moment (a second copy beside the first), under its own mark.
    Busy,
    /// No mark can be read or written here.
    Unguarded,
}

/// Opened for this process alone.
fn alone() -> std::fs::OpenOptions {
    let mut o = File::options();
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut o, 0);
    o.write(true);
    o
}

fn guard(dir: &Path) -> Guard {
    let path = dir.join(MARK);
    let refused = |e: std::io::Error| {
        if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION.0 as i32) {
            return Guard::Busy;
        }
        eprintln!("[gpu] no mark for this start: {e}");
        Guard::Unguarded
    };
    match alone().open(&path) {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(path);
            Guard::Crashed
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // On the disk before the card is touched: a driver can take the whole machine down.
            let set = alone().create(true).truncate(true).open(path).and_then(|file| file.sync_all().map(|()| file));
            set.map_or_else(refused, Guard::Held)
        }
        Err(e) => refused(e),
    }
}

#[derive(Default)]
struct Started {
    saved: Option<Saved>,
    problem: Option<Problem>,
    /// The viewer's own `SK_ADAPTER` or `--sk-adapter` decided.
    forced: bool,
    /// Skathi was told the card the viewer chose.
    chosen: bool,
}

static STARTED: OnceLock<Started> = OnceLock::new();
static HELD: Mutex<Option<File>> = Mutex::new(None);

fn forced() -> bool {
    std::env::var(SK_ADAPTER).is_ok_and(|v| !v.trim().is_empty()) || std::env::args().any(|a| a == "--sk-adapter" || a.starts_with("--sk-adapter="))
}

/// An opener's card as `guest_card` writes it: the LUID, and whether the viewer chose it.
fn parse_guest_card(text: &str) -> Option<(u64, bool)> {
    let (luid, chosen) = text.split_once(':').map_or((text, false), |(luid, rest)| (luid, rest == "chosen"));
    Some((u64::from_str_radix(luid, 16).ok()?, chosen))
}

/// Tells Skathi its card, once, in the process that stays and before Skathi looks for one
/// (`Builder::prepare_data_dir`). With no choice made nothing is looked at and nothing written.
pub fn at_start() {
    let dir = crate::commands::data_dir();
    let mut started = Started { forced: forced(), ..Default::default() };
    let mut card = None;
    if crate::guest::is_guest() {
        let told = std::env::var(GUEST_CARD).ok().and_then(|v| parse_guest_card(&v)).filter(|_| !started.forced);
        if let Some((luid, chosen)) = told {
            card = skathi::gpu_adapters().into_iter().find(|a| a.luid == luid);
            started.chosen = chosen && card.is_some();
        }
    } else if let Some(saved) = read(&dir) {
        if !started.forced {
            let all = skathi::gpu_adapters();
            let (found, held) = decide(&saved, &all, || guard(&dir));
            *HELD.lock().unwrap_or_else(|p| p.into_inner()) = held;
            started.problem = found.as_ref().err().copied();
            card = found.ok().cloned();
            started.chosen = card.is_some();
        }
        eprintln!("[gpu] chosen: {}{}{}", saved.label(), started.problem.map(|p| format!(", not used: {}", p.key())).unwrap_or_default(), if started.forced { ", SK_ADAPTER decides" } else { "" });
        started.saved = Some(saved);
    }
    std::env::remove_var(GUEST_CARD);
    if let Some(card) = card {
        std::env::set_var(SK_ADAPTER, card.index.to_string());
    }
    let _ = STARTED.set(started);
}

/// The start is over: a frame of the page was presented, or this process ends in order.
pub fn start_is_over() {
    if let Some(file) = HELD.lock().unwrap_or_else(|p| p.into_inner()).take() {
        drop(file);
        if let Err(e) = std::fs::remove_file(crate::commands::data_dir().join(MARK)) {
            eprintln!("[gpu] the start's mark was not removed: {e}");
        }
    }
}

/// What a window opened by this player is told (`GUEST_CARD`): the card in use here, whatever is chosen for the
/// next start.
pub fn guest_card() -> Option<String> {
    let active = skathi::active_gpu_adapter()?;
    Some(format!("{:x}{}", active.adapter.luid, if chosen_vendor().is_some() { ":chosen" } else { "" }))
}

fn luid(packed: u64) -> LUID {
    LUID { LowPart: packed as u32, HighPart: (packed >> 32) as i32 }
}

/// The adapter Skathi draws on now; none before its window is there.
pub fn active() -> Option<LUID> {
    skathi::active_gpu_adapter().map(|a| luid(a.adapter.luid))
}

/// The vendor of the card in use, where the viewer chose it (the converter's encoder, cast/convert.rs).
pub fn chosen_vendor() -> Option<u32> {
    let s = STARTED.get()?;
    s.chosen.then(skathi::active_gpu_adapter).flatten().filter(|a| a.fallback.is_none()).map(|a| a.adapter.vendor_id)
}

/// Said once, when the window is there; the networks' crate is told of the card before anybody asks it.
pub fn at_setup() {
    // Read by now, and not for a process this one starts.
    if STARTED.get().is_some_and(|s| !s.forced) {
        std::env::remove_var(SK_ADAPTER);
    }
    let Some(a) = skathi::active_gpu_adapter() else { return };
    frameplayer_neural::windows::on_card(a.adapter.luid);
    eprintln!("[gpu] the interface draws on {} (luid {:#x}){}", a.adapter.name, a.adapter.luid, a.fallback.map(|f| format!(", because {f}")).unwrap_or_default());
}

/// `{cards: [{key, label}], chosen, active, activeKey, problem, restart, opener}` for the page's row and the report. `chosen` is
/// `{key, label}` or null for Automatic; a chosen card that is not in `cards` is away. `active` is the name of the
/// card in use and `activeKey` its key, `problem` why it is not the chosen one, `restart` whether a restart would change it,
/// `opener` whether this window is on the card of the player that opened it.
pub fn state() -> Value {
    let all = skathi::gpu_adapters();
    let saved = read(&crate::commands::data_dir());
    let active = skathi::active_gpu_adapter();
    let row = |s: &Saved| json!({ "key": s.key(), "label": s.label() });
    let listed = cards(&all);
    let (mut problem, mut restart) = (None, false);
    if let (Some(started), Some(active)) = (STARTED.get().filter(|s| !s.forced), &active) {
        let failed = started.chosen && active.fallback.is_some();
        problem = started.problem.or(failed.then_some(Problem::Failed));
        restart = restart_changes(saved.as_ref(), started.saved.as_ref(), problem, &all, active.adapter.luid);
        // What happened to one choice says nothing of the next.
        problem = problem.filter(|_| saved == started.saved);
    }
    let in_use = active.as_ref().and_then(|a| listed.iter().find(|(_, c)| c.luid == a.adapter.luid)).map(|(s, _)| s);
    json!({
        "cards": listed.iter().map(|(s, _)| row(s)).collect::<Vec<_>>(),
        "chosen": saved.as_ref().map(row),
        "active": in_use.map(Saved::label).or(active.map(|a| a.adapter.name)),
        "activeKey": in_use.map(Saved::key),
        "opener": crate::guest::is_guest(),
        "problem": problem.map(Problem::key),
        "restart": restart,
    })
}

/// The page's choice: a key of `cards`, or empty for Automatic. The state after it.
pub fn choose(key: &str) -> Result<Value, String> {
    if crate::guest::is_guest() {
        return Err("not from a window opened by another".into());
    }
    let dir = crate::commands::data_dir();
    let all = skathi::gpu_adapters();
    let saved = match key {
        "" => None,
        key => Some(cards(&all).into_iter().find(|(s, _)| s.key() == key).ok_or("no such card")?.0),
    };
    // One at a time: two would write one file beside the choice.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    write(&dir, saved.as_ref()).map_err(|e| format!("the choice was not kept: {e}"))?;
    Ok(state())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(name: &str, vendor: u32, device: u32, luid: u64) -> GpuAdapter {
        let kind = if vendor == 0x1414 { GpuAdapterKind::Software } else { GpuAdapterKind::Discrete };
        GpuAdapter { index: 0, name: name.into(), kind, vendor_id: vendor, device_id: device, luid, dedicated_memory: 0, shared_memory: 0 }
    }

    fn laptop() -> Vec<GpuAdapter> {
        vec![card("Small", 0x1002, 1, 10), card("Big", 0x10de, 2, 20), card("Basic Render", 0x1414, 0x8c, 30)]
    }

    fn saved(all: &[GpuAdapter], at: usize) -> Saved {
        cards(all)[at].0.clone()
    }

    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-gpu-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn software_is_not_a_card_and_twins_are_told_apart() {
        let all = [laptop(), vec![card("Big", 0x10de, 2, 40)]].concat();
        let labels: Vec<String> = cards(&all).iter().map(|(s, _)| s.label()).collect();
        assert_eq!(labels, ["Small", "Big", "Big (2)"]);
        assert_eq!(saved(&all, 1).find(&all).unwrap().luid, 20);
        assert_eq!(saved(&all, 2).find(&all).unwrap().luid, 40);
        // With one of the twins gone, the second is away; it is not the first.
        assert_eq!(saved(&all, 2).find(&laptop()), None);
    }

    #[test]
    fn a_card_is_found_after_a_restart_of_windows_and_a_new_name() {
        let big = saved(&laptop(), 1);
        let later = [card("Big (TM)", 0x10de, 2, 77), card("Small", 0x1002, 1, 78)];
        assert_eq!(decide(&big, &later, || Guard::Busy).0.unwrap().luid, 77);
    }

    #[test]
    fn a_start_falls_back_to_automatic() {
        let all = laptop();
        let big = saved(&all, 1);
        assert_eq!(decide(&big, &all, || Guard::Crashed).0, Err(Problem::Crashed));
        assert_eq!(decide(&big, &all, || Guard::Unguarded).0, Err(Problem::Unguarded));
        // A card that is away is not started on: no mark is looked at or left for it.
        assert_eq!(decide(&big, &all[..1], || unreachable!()).0, Err(Problem::Missing));
        assert_eq!(decide(&big, &[], || unreachable!()).0, Err(Problem::Missing));
    }

    #[test]
    fn a_restart_is_offered_only_where_it_changes_the_card() {
        let all = laptop();
        let (small, big) = (saved(&all, 0), saved(&all, 1));
        let f = |saved, started, problem, active| restart_changes(saved, started, problem, &all, active);
        // Automatic to the card it has already given, and to the other one.
        assert!(!f(Some(&small), None, None, 10));
        assert!(f(Some(&big), None, None, 10));
        // Back to Automatic from the other card; and back to what this run was started with.
        assert!(f(None, Some(&big), None, 20));
        assert!(!f(Some(&big), Some(&big), None, 20));
        // A card that makes no device makes none after a restart; after a failed start it is tried again.
        assert!(!f(Some(&big), Some(&big), Some(Problem::Failed), 10));
        assert!(f(Some(&big), Some(&big), Some(Problem::Crashed), 10));
        // Away at the start: a restart helps once it is back.
        assert!(f(Some(&big), Some(&big), Some(Problem::Missing), 10));
        assert!(!restart_changes(Some(&big), Some(&big), Some(Problem::Missing), &all[..1], 10));
    }

    #[test]
    fn the_choice_is_kept_and_automatic_is_no_file() {
        let dir = folder("kept");
        let big = saved(&laptop(), 1);
        assert_eq!(read(&dir), None);
        write(&dir, None).unwrap();
        write(&dir, Some(&big)).unwrap();
        assert_eq!(read(&dir), Some(big));
        std::fs::write(dir.join(FILE), "{\"vendor\":").unwrap();
        assert_eq!(read(&dir), None);
        write(&dir, None).unwrap();
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_mark_is_a_failed_start_only_once_its_player_is_gone() {
        let dir = folder("mark");
        let Guard::Held(held) = guard(&dir) else { panic!("a first start holds its mark") };
        // Another start while this one is under way.
        assert!(matches!(guard(&dir), Guard::Busy));
        assert!(dir.join(MARK).exists());
        // The process ended without removing it.
        drop(held);
        assert!(matches!(guard(&dir), Guard::Crashed));
        assert!(matches!(guard(&dir), Guard::Held(_)));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn without_a_mark_the_card_is_not_tried() {
        let dir = folder("unguarded");
        // The mark cannot be opened, for another reason than a player that holds it.
        std::fs::create_dir(dir.join(MARK)).unwrap();
        assert!(matches!(guard(&dir), Guard::Unguarded));
        std::fs::remove_dir_all(&dir).unwrap();
        // It cannot be made.
        assert!(matches!(guard(&dir), Guard::Unguarded));
    }

    #[test]
    fn a_window_is_told_its_openers_card() {
        assert_eq!(parse_guest_card("1262a:chosen"), Some((0x1262a, true)));
        assert_eq!(parse_guest_card("f3b4"), Some((0xf3b4, false)));
        assert_eq!(parse_guest_card(""), None);
    }
}
