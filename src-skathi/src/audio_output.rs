//! Which device the system plays sound through right now (`native:mpv`'s `audioOutputDefault` and
//! its `audio-output` event). Version 1's `audio_output.rs` with Tauri taken out: the answer goes to
//! a callback instead of an app event, and the first question starts the watcher instead of the
//! app's setup.
//!
//! Asked for one reason: a Bluetooth speaker adds a delay the system does not report in full, so
//! the picture leads the sound by a fixed amount *for that speaker*, and the player keeps a
//! correction per output device (`audio-output.svelte.ts`). With `audio-device=auto`, the default,
//! mpv plays through the system's default output and says nothing about which one that is; only
//! the system can. Skathi has no such call.
//!
//! The id is the one mpv uses in its own device names, so a device has one key whichever way it
//! was reached: CoreAudio's device UID (`coreaudio/<UID>`) and the WASAPI endpoint id
//! (`wasapi/<id>`).
//!
//! **Polled, not subscribed to.** One thread asks every `POLL` and says so when the answer changes.
//! Both systems have a change notification, and both would be a callback on a system thread for a
//! question that costs microseconds to ask and changes when somebody pairs a speaker: a second and
//! a half late is not a thing anybody watching a film can see.

use std::sync::{Mutex, Once};
use std::time::Duration;

use serde::Serialize;

const POLL: Duration = Duration::from_millis(1500);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AudioOutput {
    pub id: String,
    pub name: String,
}

/// The last answer, for the page's first question: it may ask before the watcher's first look, and
/// on Windows only the watcher's thread has COM.
static LAST: Mutex<Option<AudioOutput>> = Mutex::new(None);

/// The device now, as last seen; from the first call on, `changed` hears of every change (the first
/// look included, which may come after this answer). One watcher per process: a later call's
/// `changed` is dropped.
pub fn watch(changed: impl Fn(Option<AudioOutput>) + Send + 'static) -> Option<AudioOutput> {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let spawned = std::thread::Builder::new().name("audio-output".into()).spawn(move || {
            let Some(mut source) = platform::Source::new() else { return };
            let mut first = true;
            loop {
                let now = source.default_output();
                if remember(&now) || first {
                    changed(now);
                    first = false;
                }
                std::thread::sleep(POLL);
            }
        });
        if let Err(e) = spawned {
            eprintln!("[audio-output] could not start the watcher: {e}");
        }
    });
    LAST.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// Keeps `now` as the last answer; whether it differs from the one before.
fn remember(now: &Option<AudioOutput>) -> bool {
    let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
    let changed = *last != *now;
    last.clone_from(now);
    changed
}

/// A WASAPI endpoint id as mpv's device list carries it: mpv drops the `{0.0.0.00000000}.` every
/// render endpoint's id starts with, and the page keys a device's offset by mpv's form, so the
/// default device and the same device chosen by name must give one key. Any other id is kept.
#[cfg_attr(not(windows), allow(dead_code))]
fn mpv_id(id: String) -> String {
    const PREFIX: &str = "{0.0.0.00000000}.";
    match id.get(..PREFIX.len()) {
        Some(head) if head.eq_ignore_ascii_case(PREFIX) => id[PREFIX.len()..].to_string(),
        _ => id,
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::AudioOutput;
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};
    use std::ffi::c_void;

    #[repr(C)]
    struct PropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyData(object: u32, address: *const PropertyAddress, qualifier_size: u32, qualifier: *const c_void, data_size: *mut u32, data: *mut c_void) -> i32;
    }

    const fn fourcc(code: &[u8; 4]) -> u32 {
        u32::from_be_bytes(*code)
    }

    const SYSTEM_OBJECT: u32 = 1;
    const SCOPE_GLOBAL: u32 = fourcc(b"glob");
    const ELEMENT_MAIN: u32 = 0;
    const DEFAULT_OUTPUT_DEVICE: u32 = fourcc(b"dOut");
    const DEVICE_UID: u32 = fourcc(b"uid ");
    const OBJECT_NAME: u32 = fourcc(b"lnam");

    pub struct Source;

    impl Source {
        pub fn new() -> Option<Self> {
            Some(Source)
        }

        pub fn default_output(&mut self) -> Option<AudioOutput> {
            let device = default_device()?;
            let id = string_property(device, DEVICE_UID)?;
            let name = string_property(device, OBJECT_NAME).unwrap_or_else(|| id.clone());
            Some(AudioOutput { id, name })
        }
    }

    fn address(selector: u32) -> PropertyAddress {
        PropertyAddress { selector, scope: SCOPE_GLOBAL, element: ELEMENT_MAIN }
    }

    fn default_device() -> Option<u32> {
        let mut device: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: the default output device is an `AudioObjectID` (u32), and the out-buffer is a
        // local u32 with its size passed; no qualifier.
        let status = unsafe { AudioObjectGetPropertyData(SYSTEM_OBJECT, &address(DEFAULT_OUTPUT_DEVICE), 0, std::ptr::null(), &mut size, &mut device as *mut u32 as *mut c_void) };
        (status == 0 && device != 0).then_some(device)
    }

    /// Both string properties asked for here hand back a CFString the caller owns (CoreAudio's
    /// "create" rule for them), hence `wrap_under_create_rule`.
    fn string_property(device: u32, selector: u32) -> Option<String> {
        let mut value: CFStringRef = std::ptr::null();
        let mut size = std::mem::size_of::<CFStringRef>() as u32;
        // SAFETY: both selectors asked for here answer a CFStringRef, and the out-buffer is a local
        // of exactly that size, passed with its size; no qualifier.
        let status = unsafe { AudioObjectGetPropertyData(device, &address(selector), 0, std::ptr::null(), &mut size, &mut value as *mut CFStringRef as *mut c_void) };
        if status != 0 || value.is_null() {
            return None;
        }
        // SAFETY: a non-null CFString this call handed us under the create rule (see above),
        // released by `owned` and by nothing else.
        let owned = unsafe { CFString::wrap_under_create_rule(value) };
        let text = owned.to_string();
        (!text.is_empty()).then_some(text)
    }
}

#[cfg(windows)]
mod platform {
    use super::AudioOutput;
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};

    /// The enumerator lives on the watcher's thread, which is the one COM was initialised on.
    pub struct Source {
        enumerator: IMMDeviceEnumerator,
    }

    impl Source {
        pub fn new() -> Option<Self> {
            // SAFETY: COM initialised for this thread, which then keeps the enumerator (see
            // `Source`), and the enumerator created by its class id; the `windows` crate types both
            // calls' arguments.
            unsafe {
                // S_FALSE (already initialised) is fine; a mode clash is not ours to fix and the
                // create below will say so.
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
                Some(Source { enumerator })
            }
        }

        /// `eMultimedia`, the role mpv's WASAPI output asks for when it is left on its default
        /// device.
        pub fn default_output(&mut self) -> Option<AudioOutput> {
            // SAFETY: interface calls on a live enumerator on the thread COM was initialised on,
            // through the `windows` crate's typed wrappers; the id string `GetId` allocates is
            // copied out and then freed once with `CoTaskMemFree`, as its documentation asks.
            unsafe {
                let device = self.enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
                let raw = device.GetId().ok()?;
                let id = raw.to_string().ok();
                CoTaskMemFree(Some(raw.0 as *const _));
                let id = super::mpv_id(id?);
                let name = device
                    .OpenPropertyStore(STGM_READ)
                    .ok()
                    .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName).ok())
                    .map(|value| value.to_string())
                    .filter(|text| !text.is_empty())
                    .unwrap_or_else(|| id.clone());
                Some(AudioOutput { id, name })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str) -> Option<AudioOutput> {
        Some(AudioOutput { id: id.into(), name: id.into() })
    }

    /// One test, since `LAST` is the process's: a change is reported once, a repeat is not, and
    /// losing the device is a change too.
    #[test]
    fn only_a_different_answer_is_a_change() {
        *LAST.lock().unwrap() = None;
        assert!(remember(&device("a")));
        assert!(!remember(&device("a")));
        assert!(remember(&device("b")));
        assert!(remember(&None));
        assert!(!remember(&None));
    }

    /// The default endpoint and the same endpoint picked from mpv's list give one id.
    #[test]
    fn endpoint_ids_take_mpvs_form() {
        let guid = "{8b4a3c3e-0000-4000-8000-000000000001}";
        assert_eq!(mpv_id(format!("{{0.0.0.00000000}}.{guid}")), guid);
        assert_eq!(mpv_id(guid.to_string()), guid);
        assert_eq!(mpv_id("BuiltInSpeakerDevice".into()), "BuiltInSpeakerDevice");
    }

    /// The system's own answer, on a machine with a sound device (a CI runner may have none, and
    /// says nothing).
    #[test]
    fn the_system_names_its_device() {
        let Some(mut source) = platform::Source::new() else { return };
        if let Some(out) = source.default_output() {
            assert!(!out.id.is_empty() && !out.name.is_empty(), "{out:?}");
        }
    }
}
