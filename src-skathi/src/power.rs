//! Whether the machine is running on its own battery, for background work not worth doing at the
//! same rate then. Cached because the storyboard asks after every cell. Began as version 1's
//! `power.rs`; a fix both players need is made in both files.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long an answer is reused: unplugging a laptop mid-film is noticed within a few cells.
const TTL: Duration = Duration::from_secs(10);

static CACHE: Mutex<Option<(Instant, bool)>> = Mutex::new(None);

/// True when the machine is drawing from a battery. A power source that cannot be read counts as
/// plugged in: slowing the player on a machine that declined to answer is the worse way to be
/// wrong.
pub fn on_battery() -> bool {
    let mut cache = match CACHE.lock() {
        Ok(c) => c,
        Err(p) => p.into_inner(),
    };
    if let Some((at, value)) = *cache {
        if at.elapsed() < TTL {
            return value;
        }
    }
    let value = read();
    *cache = Some((Instant::now(), value));
    value
}

#[cfg(target_os = "macos")]
fn read() -> bool {
    // kIOPSTimeRemainingUnlimited (-2.0) is anything but a battery, a machine without one included.
    // Seconds remaining or kIOPSTimeRemainingUnknown (-1.0, an estimate not settled yet) are a
    // battery.
    const UNLIMITED: f64 = -2.0;
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPSGetTimeRemainingEstimate() -> f64;
    }
    // SAFETY: takes nothing and returns a double; no memory of ours involved.
    unsafe { IOPSGetTimeRemainingEstimate() != UNLIMITED }
}

#[cfg(windows)]
fn read() -> bool {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    // ACLineStatus: 0 offline, 1 online, 255 unknown, which counts as plugged in.
    // SAFETY: a struct of integers, for which all zeroes is a valid value.
    let mut status: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    // SAFETY: a local struct for the call to fill.
    if unsafe { GetSystemPowerStatus(&mut status) } == 0 {
        return false;
    }
    status.ACLineStatus == 0
}

#[cfg(not(any(target_os = "macos", windows)))]
fn read() -> bool {
    false
}
