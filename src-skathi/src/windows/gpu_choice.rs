//! Windows: which graphics card the player draws and decodes on (Settings, Video, "Graphics card").
//!
//! Skathi makes its device on the card it is told of before it starts (`Builder::gpu_preference`), and
//! everything else follows that device: mpv's Direct3D 11 (`mpv.rs` `own_device`), the previews, the
//! upscalers' check, the networks. So the choice is made once, here, before the platform is there, and holds
//! until the player ends; the page's row changes the next start.
//!
//! - The choice is `graphics.json` in the data folder, not the page's storage: it is needed before there is a
//!   page. No file is Automatic, the system's choice. A card's LUID does not outlive a restart of Windows, so
//!   the card is kept by its PCI ids and its place among cards that have the same ones; the name is kept to
//!   be shown while the card is away.
//! - A card that is not there, or that makes no device, is Automatic for that run, and the choice stays.
//! - A start that ends before the page's first frame on the chosen card is Automatic the next time: a mark
//!   (`graphics.starting`) is written before Skathi starts and removed after the first frame. The process
//!   holds the mark open and lets nobody share it, so a mark that cannot be opened belongs to a player that is
//!   starting now, and one that can was left by a player that is gone.
//! - `SK_ADAPTER` and `--sk-adapter` decide over all of this, as Skathi has it, and then there is no mark.
//! - A window opened by another player (guest.rs) has a copy of the choice, no mark, and no row. When its
//!   opener runs without the chosen card because the last start on it failed, so does the window (`GUEST_AUTO`).

use std::fs::File;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use skathi::{GpuAdapter, GpuAdapterKind, GpuPreference};
use windows::Win32::Foundation::LUID;

/// The choice, in the data folder. A guest's folder gets a copy (guest.rs `COPIED`).
pub const FILE: &str = "graphics.json";
const MARK: &str = "graphics.starting";
/// Set for a window opened by a player that is on Automatic because its last start failed.
pub const GUEST_AUTO: &str = "FP_GRAPHICS_AUTO";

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
    /// It was there, and Skathi could not draw on it (or lost it since).
    Failed,
}

impl Problem {
    fn key(self) -> &'static str {
        match self {
            Problem::Missing => "missing",
            Problem::Crashed => "crashed",
            Problem::Failed => "failed",
        }
    }
}

/// What a start makes of the choice and of what the last one left.
fn decide(saved: Option<&Saved>, crashed: bool, all: &[GpuAdapter]) -> (GpuPreference, Option<Problem>) {
    let Some(saved) = saved else { return (GpuPreference::Default, None) };
    if crashed {
        return (GpuPreference::Default, Some(Problem::Crashed));
    }
    match saved.find(all) {
        Some(a) => (GpuPreference::Adapter(a.luid), None),
        None => (GpuPreference::Default, Some(Problem::Missing)),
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

/// What the last start left.
#[derive(Debug, PartialEq, Eq)]
enum Left {
    Nothing,
    /// A player that is gone never came to its first frame.
    Mark,
    /// A player is starting this moment.
    Busy,
}

/// Opened for this process alone.
fn alone() -> std::fs::OpenOptions {
    let mut o = File::options();
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut o, 0);
    o.write(true);
    o
}

/// Looks for a mark and removes one whose player is gone.
fn take_mark(dir: &Path) -> Left {
    let path = dir.join(MARK);
    match alone().open(&path) {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(path);
            Left::Mark
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Left::Nothing,
        Err(_) => Left::Busy,
    }
}

/// On the disk before the card is touched: a driver can take the whole machine down.
fn set_mark(dir: &Path) -> std::io::Result<File> {
    let file = alone().create(true).truncate(true).open(dir.join(MARK))?;
    file.sync_all()?;
    Ok(file)
}

struct Started {
    saved: Option<Saved>,
    problem: Option<Problem>,
    /// `SK_ADAPTER` or `--sk-adapter` decided.
    forced: bool,
}

static STARTED: OnceLock<Started> = OnceLock::new();
static HELD: Mutex<Option<File>> = Mutex::new(None);

fn forced() -> bool {
    std::env::var("SK_ADAPTER").is_ok_and(|v| !v.trim().is_empty()) || std::env::args().any(|a| a == "--sk-adapter" || a.starts_with("--sk-adapter="))
}

/// What to tell Skathi, once, before it starts. With no choice made nothing is looked at and nothing written.
pub fn at_start() -> GpuPreference {
    let dir = crate::commands::data_dir();
    let guest = crate::guest::is_guest();
    let saved = read(&dir);
    let mut started = Started { saved, problem: None, forced: forced() };
    let mut preference = GpuPreference::Default;
    if started.saved.is_some() && !started.forced {
        let left = if guest { Left::Nothing } else { take_mark(&dir) };
        let crashed = left == Left::Mark || (guest && std::env::var_os(GUEST_AUTO).is_some());
        (preference, started.problem) = decide(started.saved.as_ref(), crashed, &skathi::gpu_adapters());
        if preference != GpuPreference::Default && !guest && left == Left::Nothing {
            match set_mark(&dir) {
                Ok(file) => *HELD.lock().unwrap_or_else(|p| p.into_inner()) = Some(file),
                Err(e) => eprintln!("[gpu] no mark for this start: {e}"),
            }
        }
    }
    std::env::remove_var(GUEST_AUTO);
    if let Some(saved) = &started.saved {
        eprintln!("[gpu] chosen: {}{}{}", saved.label(), started.problem.map(|p| format!(", not used: {}", p.key())).unwrap_or_default(), if started.forced { ", SK_ADAPTER decides" } else { "" });
    }
    let _ = STARTED.set(started);
    preference
}

/// The start is over: the page has drawn, or this process ends in order.
pub fn start_is_over() {
    if let Some(file) = HELD.lock().unwrap_or_else(|p| p.into_inner()).take() {
        drop(file);
        if let Err(e) = std::fs::remove_file(crate::commands::data_dir().join(MARK)) {
            eprintln!("[gpu] the start's mark was not removed: {e}");
        }
    }
}

/// Skathi's hook at the beginning of every frame: at the second one the first has been drawn and presented.
pub fn on_frame() {
    static FRAMES: AtomicU32 = AtomicU32::new(0);
    if FRAMES.load(Ordering::Relaxed) < 2 && FRAMES.fetch_add(1, Ordering::Relaxed) == 1 {
        start_is_over();
    }
}

/// Whether the windows this player opens are to stay off the chosen card.
pub fn guests_on_automatic() -> bool {
    STARTED.get().is_some_and(|s| s.problem == Some(Problem::Crashed))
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
    (s.saved.is_some() && s.problem.is_none() && !s.forced).then(skathi::active_gpu_adapter).flatten().filter(|a| a.fallback.is_none()).map(|a| a.adapter.vendor_id)
}

/// Said once, when the window is there; the networks' crate is told of the card before anybody asks it.
pub fn at_setup() {
    let Some(a) = skathi::active_gpu_adapter() else { return };
    frameplayer_neural::windows::on_card(a.adapter.luid);
    eprintln!("[gpu] the interface draws on {} (luid {:#x}){}", a.adapter.name, a.adapter.luid, a.fallback.map(|f| format!(", because {f}")).unwrap_or_default());
}

/// `{cards: [{key, label}], chosen, active, problem, restart}` for the page's row and the report. `chosen` is
/// `{key, label}` or null for Automatic; a chosen card that is not in `cards` is away. `active` is the name of the
/// card in use, `problem` why it is not the chosen one, `restart` whether a restart would change it.
pub fn state() -> Value {
    let all = skathi::gpu_adapters();
    let saved = read(&crate::commands::data_dir());
    let active = skathi::active_gpu_adapter();
    let row = |s: &Saved| json!({ "key": s.key(), "label": s.label() });
    let listed = cards(&all);
    let (mut problem, mut restart) = (None, false);
    if let (Some(started), Some(active)) = (STARTED.get().filter(|s| !s.forced), &active) {
        let failed = started.saved.is_some() && active.fallback.is_some();
        problem = started.problem.or(failed.then_some(Problem::Failed));
        restart = restart_changes(saved.as_ref(), started.saved.as_ref(), problem, &all, active.adapter.luid);
        // What happened to one choice says nothing of the next.
        problem = problem.filter(|_| saved == started.saved);
    }
    let in_use = active.map(|a| listed.iter().find(|(_, c)| c.luid == a.adapter.luid).map_or(a.adapter.name, |(s, _)| s.label()));
    json!({
        "cards": listed.iter().map(|(s, _)| row(s)).collect::<Vec<_>>(),
        "chosen": saved.as_ref().map(row),
        "active": in_use,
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
        assert_eq!(decide(Some(&big), false, &later), (GpuPreference::Adapter(77), None));
    }

    #[test]
    fn a_start_falls_back_to_automatic() {
        let all = laptop();
        let big = saved(&all, 1);
        assert_eq!(decide(None, true, &all), (GpuPreference::Default, None));
        assert_eq!(decide(Some(&big), true, &all), (GpuPreference::Default, Some(Problem::Crashed)));
        assert_eq!(decide(Some(&big), false, &all[..1]), (GpuPreference::Default, Some(Problem::Missing)));
        assert_eq!(decide(Some(&big), false, &[]), (GpuPreference::Default, Some(Problem::Missing)));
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
        assert_eq!(take_mark(&dir), Left::Nothing);
        let held = set_mark(&dir).unwrap();
        // Another start while this one is under way.
        assert_eq!(take_mark(&dir), Left::Busy);
        assert!(dir.join(MARK).exists());
        // The process ended without removing it.
        drop(held);
        assert_eq!(take_mark(&dir), Left::Mark);
        assert_eq!(take_mark(&dir), Left::Nothing);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
