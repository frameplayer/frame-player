//! Other video players on this machine, for onboarding's "where are you coming from" step (the
//! page's `presets.svelte.ts`): which known ones are installed, which one opens video now, and the
//! icon each shows in Finder or Explorer.
//!
//! Read only: nothing is written, and the answer goes to the page and nowhere else — no log line
//! names a player found, and an issue report does not carry the list.
//!
//! The icon is the installed application's own, read from it at the moment the step asks: no
//! other player's artwork is shipped with this one. A player that is not installed has none, and
//! the page draws its card without.
//!
//! - **macOS**: LaunchServices — the application a `.mkv` and an `.mp4` open in now
//!   (`default_app::handler_for_ext`), and where each known bundle identifier is installed.
//! - **Windows**: the registry — the ProgId the viewer chose for `.mkv` and `.mp4` (`UserChoice`,
//!   or the class's own default where nothing was chosen), and each known executable under
//!   `App Paths`, `Applications` or the vendor's own key.

use serde_json::{json, Value};

/// A player the page has a preset for, or may have one later. `id` is the page's preset id.
pub struct Known {
    pub id: &'static str,
    /// macOS bundle identifiers. Each system reads only its own half of an entry.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub bundles: &'static [&'static str],
    /// Windows executables, by file name.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub exes: &'static [&'static str],
    /// Windows: a ProgId (or an `Applications\<exe>` class) containing one of these, in lower case,
    /// belongs to the player.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub marks: &'static [&'static str],
}

pub const KNOWN: &[Known] = &[
    Known { id: "mpv", bundles: &["io.mpv"], exes: &["mpv.exe", "mpvnet.exe"], marks: &["mpv"] },
    Known { id: "vlc", bundles: &["org.videolan.vlc"], exes: &["vlc.exe"], marks: &["vlc"] },
    Known { id: "iina", bundles: &["com.colliderli.iina"], exes: &[], marks: &[] },
    Known {
        id: "mpc",
        bundles: &[],
        exes: &["mpc-hc64.exe", "mpc-hc.exe", "mpc-be64.exe", "mpc-be.exe"],
        marks: &["mpc-hc", "mplayerc", "mpc-be"],
    },
    Known { id: "potplayer", bundles: &[], exes: &["potplayermini64.exe", "potplayermini.exe"], marks: &["potplayer"] },
];

/// The extensions whose handler says which player opens video now.
const PROBE_EXTENSIONS: [&str; 2] = ["mkv", "mp4"];

/// The icon's side, in pixels: a card shows it at 24 CSS px, on a display at up to 2x.
const ICON_PX: i32 = 48;

/// The known player a bundle identifier is, if any.
#[cfg(any(target_os = "macos", test))]
pub fn by_bundle(bundle: &str) -> Option<&'static Known> {
    KNOWN.iter().find(|k| k.bundles.iter().any(|b| b.eq_ignore_ascii_case(bundle)))
}

#[cfg(any(windows, test))]
/// The known player a Windows ProgId (`VLC.mkv`, `mpc-hc64.mkv`, `Applications\mpv.exe`) is, if any.
pub fn by_prog_id(prog_id: &str) -> Option<&'static Known> {
    let p = prog_id.to_ascii_lowercase();
    // Our own ProgIds name no other player, but "FramePlayer2.mkv" must never match a short mark.
    if p.starts_with("frameplayer") {
        return None;
    }
    KNOWN.iter().find(|k| k.marks.iter().any(|m| p.contains(m)))
}

#[cfg(any(windows, test))]
/// A path's drive (`C:\`) when it is an absolute path on a lettered drive: nothing for a share, a
/// device path (`\\?\…`) or a relative one, which the detector does not follow.
pub fn drive_root(path: &str) -> Option<String> {
    let b = path.as_bytes();
    (b.len() > 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')).then(|| format!("{}:\\", b[0] as char))
}

#[cfg(any(windows, test))]
/// The executable a shell command line starts: the quoted first token, or everything up to and
/// including the first `.exe`.
pub fn exe_of_command(command: &str) -> Option<String> {
    let c = command.trim();
    if let Some(rest) = c.strip_prefix('"') {
        return rest.split('"').next().filter(|s| !s.is_empty()).map(str::to_string);
    }
    let lower = c.to_ascii_lowercase();
    lower.find(".exe").map(|i| c[..i + 4].to_string())
}

/// One player found: `{ id, installed, opensVideo, icon }`, `icon` a PNG data URL or null.
fn entry(id: &str, installed: bool, opens_video: bool, icon: Option<Vec<u8>>) -> Value {
    use base64::Engine;
    let icon = icon.map(|png| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)));
    json!({ "id": id, "installed": installed, "opensVideo": opens_video, "icon": icon })
}

/// `{ players: [...] }`: every known player that is installed or opens video now.
#[cfg(target_os = "macos")]
pub fn detect() -> Value {
    use crate::default_app::{app_path, handler_for_ext, icon_png};
    let opening: Vec<&str> =
        PROBE_EXTENSIONS.iter().filter_map(|ext| handler_for_ext(ext)).filter_map(|b| by_bundle(&b)).map(|k| k.id).collect();
    let mut players = Vec::new();
    for known in KNOWN {
        let path = known.bundles.iter().find_map(|b| app_path(b));
        let opens = opening.contains(&known.id);
        if path.is_none() && !opens {
            continue;
        }
        let icon = path.as_deref().and_then(|p| icon_png(p, ICON_PX));
        players.push(entry(known.id, path.is_some(), opens, icon));
    }
    json!({ "players": players })
}

#[cfg(windows)]
pub fn detect() -> Value {
    let mut opening: Vec<(&str, Option<String>)> = Vec::new();
    for ext in PROBE_EXTENSIONS {
        if let Some(prog) = win::chosen_prog_id(ext) {
            if let Some(known) = by_prog_id(&prog) {
                if !opening.iter().any(|(id, _)| *id == known.id) {
                    opening.push((known.id, win::exe_of_prog_id(&prog)));
                }
            }
        }
    }
    let mut players = Vec::new();
    for known in KNOWN {
        let installed = win::installed_exe(known);
        let opens = opening.iter().find(|(id, _)| *id == known.id);
        if installed.is_none() && opens.is_none() {
            continue;
        }
        let exe = installed.clone().or_else(|| opens.and_then(|(_, e)| e.clone()));
        let icon = exe.as_deref().and_then(|e| win::icon_png(e, ICON_PX));
        players.push(entry(known.id, installed.is_some(), opens.is_some(), icon));
    }
    json!({ "players": players })
}

#[cfg(windows)]
mod win {
    use std::path::Path;

    use windows_registry::{CLASSES_ROOT, CURRENT_USER, LOCAL_MACHINE};

    use super::{exe_of_command, Known};

    /// The ProgId a file with this extension opens with: the viewer's choice in Settings
    /// (`UserChoiceLatest` on newer Windows 11, `UserChoice` before it), else the class's default.
    pub fn chosen_prog_id(ext: &str) -> Option<String> {
        let base = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}");
        // `UserChoiceLatest` keeps it one key deeper where Windows has migrated to it (not documented;
        // seen on Windows 11), so both of its forms are read before the older key, which the
        // migration leaves behind with what may be a previous choice.
        for sub in ["UserChoiceLatest\\ProgId", "UserChoiceLatest", "UserChoice"] {
            if let Ok(id) = CURRENT_USER.open(format!("{base}\\{sub}")).and_then(|k| k.get_string("ProgId")) {
                if !id.is_empty() {
                    return Some(id);
                }
            }
        }
        CLASSES_ROOT.open(format!(".{ext}")).and_then(|k| k.get_string("")).ok().filter(|s| !s.is_empty())
    }

    /// The executable a ProgId opens, from its `shell\open\command`.
    pub fn exe_of_prog_id(prog_id: &str) -> Option<String> {
        let command = CLASSES_ROOT.open(format!("{prog_id}\\shell\\open\\command")).and_then(|k| k.get_string("")).ok()?;
        exe_of_command(&command).filter(|e| on_this_machine(e))
    }

    /// Where a known player's executable is, if it is installed: `App Paths` (64- and 32-bit,
    /// machine and user), the `Applications` class "Open with" uses, then the vendors' own keys.
    pub fn installed_exe(known: &Known) -> Option<String> {
        let exists = |p: String| on_this_machine(&p).then_some(p);
        for exe in known.exes {
            for (root, path) in [
                (LOCAL_MACHINE, "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths"),
                (LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths"),
                (CURRENT_USER, "Software\\Microsoft\\Windows\\CurrentVersion\\App Paths"),
            ] {
                if let Ok(p) = root.open(format!("{path}\\{exe}")).and_then(|k| k.get_string("")) {
                    if let Some(p) = exists(p.trim_matches('"').to_string()) {
                        return Some(p);
                    }
                }
            }
            if let Some(p) = CLASSES_ROOT
                .open(format!("Applications\\{exe}\\shell\\open\\command"))
                .and_then(|k| k.get_string(""))
                .ok()
                .and_then(|c| exe_of_command(&c))
                .and_then(exists)
            {
                return Some(p);
            }
        }
        // The vendors' own keys, for an installation that wrote neither of the above.
        let vendor: &[(&windows_registry::Key, &str, &str, &str)] = match known.id {
            "vlc" => &[
                (LOCAL_MACHINE, "SOFTWARE\\VideoLAN\\VLC", "InstallDir", "vlc.exe"),
                (LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\VideoLAN\\VLC", "InstallDir", "vlc.exe"),
            ],
            "mpc" => &[
                (CURRENT_USER, "Software\\MPC-HC\\MPC-HC", "ExePath", ""),
                (CURRENT_USER, "Software\\MPC-BE", "ExePath", ""),
            ],
            "potplayer" => &[(CURRENT_USER, "Software\\DAUM\\PotPlayer64", "ProgramPath", "")],
            _ => &[],
        };
        for (root, path, name, file) in vendor {
            if let Ok(v) = root.open(path).and_then(|k| k.get_string(*name)) {
                let p = if file.is_empty() { v } else { Path::new(&v).join(file).display().to_string() };
                if let Some(p) = exists(p) {
                    return Some(p);
                }
            }
        }
        None
    }

    /// Whether a path read from the registry is a file on this machine's own disks. Checked before
    /// anything touches the path: a share (`\\host\…`), a mapped network drive or a link to either
    /// would be a request to another machine, made as this user, from a value any program of theirs
    /// can write.
    pub fn on_this_machine(path: &str) -> bool {
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        const DRIVE_REMOVABLE: u32 = 2;
        const DRIVE_FIXED: u32 = 3;
        let Some(root) = super::drive_root(path) else { return false };
        let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
        // SAFETY: a NUL-terminated wide string that outlives the call.
        let kind = unsafe { GetDriveTypeW(wide.as_ptr()) };
        if kind != DRIVE_FIXED && kind != DRIVE_REMOVABLE {
            return false;
        }
        // A link on a local disk can still lead to another machine (Windows follows local-to-remote
        // symbolic links by default): every part of the path is looked at from the drive down, none
        // of them followed, and a link or junction anywhere ends it. What is left is a plain file
        // the icon extraction reads where the path says.
        let parts: Vec<&Path> = Path::new(path).ancestors().collect();
        parts.iter().rev().skip(1).all(|part| std::fs::symlink_metadata(part).is_ok_and(|m| !m.file_type().is_symlink()))
            && std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
    }

    /// The executable's icon as a PNG `px` pixels square: Explorer's own extraction, then the
    /// icon's colour bitmap read back (its mask where an old icon has no alpha).
    pub fn icon_png(exe: &str, px: i32) -> Option<Vec<u8>> {
        use windows::core::HSTRING;
        use windows::Win32::Graphics::Gdi::{
            CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
            BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
        };
        use windows::Win32::UI::Shell::SHDefExtractIconW;
        use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

        let mut icon = HICON::default();
        // SAFETY: a valid string for the call; one large icon written into `icon`.
        let hr = unsafe { SHDefExtractIconW(&HSTRING::from(exe), 0, 0, Some(&mut icon), None, px as u32) };
        if hr.is_err() || icon.is_invalid() {
            return None;
        }
        let mut info = ICONINFO::default();
        // SAFETY: `icon` is ours until DestroyIcon below.
        let got = unsafe { GetIconInfo(icon, &mut info) };
        let out = got.ok().and_then(|()| {
            // SAFETY: a memory DC of the screen's format, deleted below.
            let dc = unsafe { CreateCompatibleDC(None) };
            let read = |bitmap: HGDIOBJ| -> Option<(i32, i32, Vec<u8>)> {
                let mut bm = BITMAP::default();
                // SAFETY: `bm` is a BITMAP of the size passed.
                if unsafe { GetObjectW(bitmap, size_of::<BITMAP>() as i32, Some((&raw mut bm).cast())) } == 0 {
                    return None;
                }
                let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
                let mut bmi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut buf = vec![0u8; (w * h * 4) as usize];
                // SAFETY: `buf` holds `h` top-down rows of `w` 32-bit pixels, as `bmi` asks for.
                let lines = unsafe {
                    GetDIBits(dc, windows::Win32::Graphics::Gdi::HBITMAP(bitmap.0), 0, h as u32, Some(buf.as_mut_ptr().cast()), &mut bmi, DIB_RGB_COLORS)
                };
                (lines == h).then_some((w, h, buf))
            };
            let colour = if info.hbmColor.is_invalid() { None } else { read(HGDIOBJ(info.hbmColor.0)) };
            let result = colour.and_then(|(w, h, mut px)| {
                let has_alpha = px.as_chunks::<4>().0.iter().any(|p| p[3] != 0);
                if !has_alpha {
                    let (_, _, mask) = read(HGDIOBJ(info.hbmMask.0))?;
                    for (p, m) in px.as_chunks_mut::<4>().0.iter_mut().zip(mask.as_chunks::<4>().0) {
                        p[3] = if m[0] == 0 { 255 } else { 0 };
                    }
                }
                for p in px.as_chunks_mut::<4>().0 {
                    p.swap(0, 2);
                }
                let img = image::RgbaImage::from_raw(w as u32, h as u32, px)?;
                let mut png = std::io::Cursor::new(Vec::new());
                img.write_to(&mut png, image::ImageFormat::Png).ok()?;
                Some(png.into_inner())
            });
            // SAFETY: the DC and the two bitmaps GetIconInfo made are ours to free.
            unsafe {
                let _ = DeleteDC(dc);
                if !info.hbmColor.is_invalid() {
                    let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
                }
                let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
            }
            result
        });
        // SAFETY: the icon SHDefExtractIconW made, freed once.
        let _ = unsafe { DestroyIcon(icon) };
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_lettered_drives_are_followed() {
        assert_eq!(drive_root("C:\\Program Files\\VLC\\vlc.exe").as_deref(), Some("C:\\"));
        assert_eq!(drive_root("d:/mpv/mpv.exe").as_deref(), Some("d:\\"));
        assert_eq!(drive_root("\\\\host\\share\\vlc.exe"), None);
        assert_eq!(drive_root("\\\\?\\UNC\\host\\share\\vlc.exe"), None);
        assert_eq!(drive_root("\\\\?\\C:\\vlc.exe"), None);
        assert_eq!(drive_root("vlc.exe"), None);
        assert_eq!(drive_root("C:"), None);
    }

    #[test]
    fn prog_ids_name_their_players() {
        let id = |p: &str| by_prog_id(p).map(|k| k.id);
        assert_eq!(id("VLC.mkv"), Some("vlc"));
        assert_eq!(id("Applications\\vlc.exe"), Some("vlc"));
        assert_eq!(id("mplayerc64.mkv"), Some("mpc"));
        assert_eq!(id("mpc-hc64.mp4"), Some("mpc"));
        assert_eq!(id("mpc-be64.mkv"), Some("mpc"));
        assert_eq!(id("io.mpv.mkv"), Some("mpv"));
        assert_eq!(id("mpv.net.mkv"), Some("mpv"));
        assert_eq!(id("PotPlayerMini64.MKV"), Some("potplayer"));
        assert_eq!(id("FramePlayer2.mkv"), None);
        assert_eq!(id("AppX6eg8h5sxqq90pv53845wmnbewywdqq5h"), None);
        assert_eq!(id("WMP11.AssocFile.MKV"), None);
    }

    #[test]
    fn bundles_name_their_players() {
        assert_eq!(by_bundle("org.videolan.vlc").map(|k| k.id), Some("vlc"));
        assert_eq!(by_bundle("com.colliderli.iina").map(|k| k.id), Some("iina"));
        assert_eq!(by_bundle("io.mpv").map(|k| k.id), Some("mpv"));
        assert_eq!(by_bundle("com.apple.QuickTimePlayerX").map(|k| k.id), None);
    }

    #[test]
    fn the_executable_of_a_command_line() {
        assert_eq!(exe_of_command(r#""C:\Program Files\VideoLAN\VLC\vlc.exe" --started-from-file "%1""#).as_deref(), Some(r"C:\Program Files\VideoLAN\VLC\vlc.exe"));
        assert_eq!(exe_of_command(r"C:\mpv\mpv.exe -- %1").as_deref(), Some(r"C:\mpv\mpv.exe"));
        assert_eq!(exe_of_command(r#""""#), None);
        assert_eq!(exe_of_command("rundll32 shell32.dll"), None);
    }
}
