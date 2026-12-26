//! Turning RTX Video Super Resolution and RTX Video HDR on in the NVIDIA driver, as the NVIDIA App's own switches do:
//! at once, without elevation, for every program. NVIDIA has no public call for it, and the driver reads the
//! registry values only when it loads, so this goes through the App's own library, `NvCpl.dll`, or, without the
//! App, through the driver's in System32, which numbers the same two settings otherwise.
//!
//! The library is undocumented and its next version may differ. So it is loaded only on a press, in a process of its
//! own (`frameplayer --nvidia-switch …`): it leaves a thread behind and an unexpected version may crash. Nothing is
//! written unless it refuses a setting that does not exist and reads the switch as the registry has it.

use std::ffi::{c_int, c_void};
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub const ARG: &str = "--nvidia-switch";
/// Far above what the calls take; a library that hangs is ended.
const TIMEOUT: Duration = Duration::from_secs(10);
/// An id no version has.
const NO_SETTING: u32 = 0xFFFF;
/// More than any answer of these ids, whatever size is named.
const ROOM: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Switch {
    Vsr,
    Hdr,
}

impl Switch {
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "rtx" => Some(Self::Vsr),
            "rtxHdr" => Some(Self::Hdr),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Vsr => "rtx",
            Self::Hdr => "rtxHdr",
        }
    }

    /// What the App writes for "on": Auto for super resolution.
    fn on(self) -> u32 {
        match self {
            Self::Vsr => 5,
            Self::Hdr => 1,
        }
    }
}

/// A library's numbers for the two switches, each a 4-byte value.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ids {
    vsr: u32,
    hdr: u32,
}

impl Ids {
    const APP: Self = Self { vsr: 0x317, hdr: 0x31A };
    const DRIVER: Self = Self { vsr: 0x308, hdr: 0x309 };

    fn of(self, switch: Switch) -> u32 {
        match switch {
            Switch::Vsr => self.vsr,
            Switch::Hdr => self.hdr,
        }
    }
}

/// The installed NVIDIA App's library, else the driver's. Both in folders only an administrator writes to.
pub fn library() -> Option<(PathBuf, Ids)> {
    let app = windows_registry::LOCAL_MACHINE.open(r"SOFTWARE\NVIDIA Corporation\Global\NvApp").and_then(|k| k.get_string("FullPath")).ok();
    // `…\NVIDIA App\CEF\NVIDIA App.exe`
    let named = app.and_then(|p| Some(PathBuf::from(p).parent()?.parent()?.join(r"NvCpl\NvCpl.dll")));
    let usual = PathBuf::from(r"C:\Program Files\NVIDIA Corporation\NVIDIA App\NvCpl\NvCpl.dll");
    let system = std::env::var_os("SystemRoot").map(|r| PathBuf::from(r).join(r"System32\nvcpl.dll"));
    let app = named.into_iter().chain([usual]).map(|p| (p, Ids::APP));
    app.chain(system.map(|p| (p, Ids::DRIVER))).find(|(p, _)| p.is_absolute() && p.is_file())
}

/// Turn it on, `now` being its value in the registry. A task's: up to `TIMEOUT`.
pub fn turn_on(switch: Switch, now: u32) -> bool {
    let run = || -> std::io::Result<Option<i32>> {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new(std::env::current_exe()?)
            .args([ARG, switch.name(), &now.to_string()])
            .stdin(std::process::Stdio::null())
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()?;
        let since = Instant::now();
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status.code());
            }
            if since.elapsed() > TIMEOUT {
                child.kill()?;
                child.wait()?;
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let code = run();
    eprintln!("[fpui] nvidia switch {switch:?} (was {now}): {code:?}");
    matches!(code, Ok(Some(0)))
}

/// The process of its own: `ARG rtx|rtxHdr <value in the registry>`. 0 when the switch is on.
pub fn run(args: &[String]) -> i32 {
    // A crash of the library is an answer here, not a dialog.
    unsafe {
        use windows::Win32::System::Diagnostics::Debug::*;
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    }
    let (Some(switch), Some(now)) = (args.first().and_then(|a| Switch::from_name(a)), args.get(1).and_then(|a| a.parse().ok())) else { return 2 };
    match library().ok_or(3).and_then(|(p, ids)| flip(&unsafe { Library::load(&p) }?, ids, switch, now)) {
        Ok(()) => 0,
        Err(code) => code,
    }
}

/// The two calls, apart from the library so that the order of the checks is tested.
trait Settings {
    fn get(&self, id: u32) -> Option<u32>;
    fn set(&self, id: u32, value: u32) -> bool;
}

fn flip(lib: &impl Settings, ids: Ids, switch: Switch, now: u32) -> Result<(), i32> {
    if lib.get(NO_SETTING).is_some() {
        return Err(5);
    }
    // Both, not only the one asked for: ids that moved would hardly leave both plausible. The other may have no
    // answer: a card or a driver without it.
    let (vsr, hdr) = (lib.get(ids.vsr), lib.get(ids.hdr));
    if vsr.is_some_and(|v| v > 5) || hdr.is_some_and(|v| v > 1) {
        return Err(6);
    }
    let Some(was) = (if switch == Switch::Vsr { vsr } else { hdr }) else { return Err(6) };
    if was != now {
        return Err(7);
    }
    if was != 0 {
        return Ok(());
    }
    if !lib.set(ids.of(switch), switch.on()) {
        return Err(8);
    }
    if lib.get(ids.of(switch)) == Some(switch.on()) { Ok(()) } else { Err(9) }
}

type Call = unsafe extern "C" fn(c_int, *mut u64, u32, *mut c_void, u32) -> c_int;

struct Library {
    get: Call,
    set: Call,
}

impl Library {
    /// SAFETY: the signatures are those the App's own library has been seen to have; a different one can crash,
    /// which is why this runs in a process of its own.
    unsafe fn load(path: &std::path::Path) -> Result<Self, i32> {
        use libloading::os::windows::{Library as Dll, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32};
        let dll = Dll::load_with_flags(path, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(|_| 4)?;
        let init = *dll.get::<unsafe extern "C" fn(c_int, c_int) -> c_int>(b"NvCplApiInit\0").map_err(|_| 4)?;
        let get = *dll.get::<Call>(b"NvCplApiGetSetting\0").map_err(|_| 4)?;
        let set = *dll.get::<Call>(b"NvCplApiSetSetting\0").map_err(|_| 4)?;
        // Its thread runs on: never unloaded.
        std::mem::forget(dll);
        if init(0, 0) != 0 {
            return Err(4);
        }
        Ok(Self { get, set })
    }
}

impl Settings for Library {
    fn get(&self, id: u32) -> Option<u32> {
        let mut value = [0u32; ROOM];
        let mut target = 0u64;
        // SAFETY: as `load`; the buffer is larger than any of these settings.
        let code = unsafe { (self.get)(1, &mut target, id, value.as_mut_ptr().cast(), 4) };
        (code == 0).then_some(value[0])
    }

    fn set(&self, id: u32, value: u32) -> bool {
        let mut room = [0u32; ROOM];
        room[0] = value;
        let mut target = 0u64;
        // SAFETY: as `get`.
        unsafe { (self.set)(1, &mut target, id, room.as_mut_ptr().cast(), 4) == 0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    struct Fake {
        values: RefCell<HashMap<u32, u32>>,
        writes: RefCell<Vec<(u32, u32)>>,
        /// A library that says yes and keeps the old value.
        deaf: bool,
    }

    impl Settings for Fake {
        fn get(&self, id: u32) -> Option<u32> {
            self.values.borrow().get(&id).copied()
        }
        fn set(&self, id: u32, value: u32) -> bool {
            self.writes.borrow_mut().push((id, value));
            if !self.deaf {
                self.values.borrow_mut().insert(id, value);
            }
            true
        }
    }

    fn fake(values: &[(u32, u32)]) -> Fake {
        Fake { values: RefCell::new(values.iter().copied().collect()), writes: RefCell::default(), deaf: false }
    }

    #[test]
    fn writes_only_what_was_asked_for() {
        let lib = fake(&[(0x317, 0), (0x31A, 0)]);
        assert_eq!(flip(&lib, Ids::APP, Switch::Vsr, 0), Ok(()));
        assert_eq!(*lib.writes.borrow(), [(0x317, 5)]);
        assert_eq!(flip(&lib, Ids::APP, Switch::Hdr, 0), Ok(()));
        assert_eq!(*lib.writes.borrow(), [(0x317, 5), (0x31A, 1)]);
    }

    #[test]
    fn the_drivers_own_library_has_other_numbers() {
        let lib = fake(&[(0x308, 0), (0x309, 0)]);
        assert_eq!(flip(&lib, Ids::DRIVER, Switch::Hdr, 0), Ok(()));
        assert_eq!(*lib.writes.borrow(), [(0x309, 1)]);
        assert!(flip(&lib, Ids::APP, Switch::Vsr, 0).is_err());
    }

    #[test]
    fn a_library_it_does_not_know_is_never_written_to() {
        for (values, now) in [
            (&[(0x317, 0), (0x31A, 0), (NO_SETTING, 0)][..], 0), // answers to anything
            (&[(0x31A, 0)][..], 0),                              // the one asked for is gone
            (&[(0x317, 77), (0x31A, 0)][..], 77),                // not a level
            (&[(0x317, 0), (0x31A, 650)][..], 0),                // nor is the other a switch
            (&[(0x317, 0), (0x31A, 0)][..], 3),                  // not what the registry says
        ] {
            let lib = fake(values);
            assert!(flip(&lib, Ids::APP, Switch::Vsr, now).is_err(), "{values:?}");
            assert!(lib.writes.borrow().is_empty(), "{values:?}");
        }
    }

    #[test]
    fn a_level_the_viewer_chose_stays() {
        let lib = fake(&[(0x317, 2), (0x31A, 0)]);
        assert_eq!(flip(&lib, Ids::APP, Switch::Vsr, 2), Ok(()));
        assert!(lib.writes.borrow().is_empty());
    }

    #[test]
    fn a_yes_that_changed_nothing_is_a_no() {
        let lib = Fake { deaf: true, ..fake(&[(0x317, 0), (0x31A, 0)]) };
        assert_eq!(flip(&lib, Ids::APP, Switch::Vsr, 0), Err(9));
    }
}
