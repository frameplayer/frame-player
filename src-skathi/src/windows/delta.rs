//! Windows: an update's deltas downloaded and patched into the full package, as Velopack's own
//! `download_and_apply_delta_updates` does it (1.2.161, manager.rs), with one difference: the patcher,
//! `Update.exe patch`, is started with `STARTF_FORCEOFFFEEDBACK`.
//!
//! Windows shows the busy cursor (the arrow with a ring) for a few seconds after one GUI program starts
//! another, until the new one first waits for input. `Update.exe` opens no window here, and Velopack
//! starts it with no flag and no way to ask for one: the viewer's cursor turned busy in the middle of a
//! film for a download they may not have known about. Measured on a real update: busy for the whole
//! patch, 4.4–4.9 s, and not at all with the flag. A console program that starts `Update.exe` sees no
//! busy cursor either way, so a test of this has to be a GUI program. The flag has no other effect.
//!
//! Everything else is Velopack's: the lock on the packages folder, the source, the checks, the patcher
//! and its arguments, the new `Update.exe` taken out of the package, and what is deleted at the end.
//! When any of it fails the caller (`update.rs`, `run_download`) asks Velopack for the full package,
//! which is what Velopack does itself. A new version of the crate is compared with this file.

use std::ffi::OsString;
use std::fs;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;

use velopack::locator::{auto_locate_app_manifest, LocationContext};
use velopack::sources::UpdateSource;
use velopack::{UpdateInfo, VelopackAsset};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    CreateProcessW, GetExitCodeProcess, WaitForSingleObject, CREATE_NO_WINDOW, INFINITE, PROCESS_INFORMATION, STARTF_FORCEOFFFEEDBACK, STARTUPINFOW,
};

/// The release of `info` in the packages folder, made from its deltas. `progress` is Velopack's
/// percent, for a source that reports none of its own (a folder feed).
pub fn download(log: &dyn Fn(&str), source: &dyn UpdateSource, info: &UpdateInfo, progress: Option<&Sender<i16>>) -> Result<(), String> {
    let base = info.BaseRelease.as_ref().ok_or("no base package")?;
    let locator = auto_locate_app_manifest(LocationContext::FromCurrentExe).map_err(|e| e.to_string())?;
    let _lock = locator.try_get_exclusive_lock().map_err(|e| e.to_string())?;
    let packages = locator.get_packages_dir();
    let target = packages.join(&info.TargetFullRelease.FileName);
    if target.exists() {
        return Ok(());
    }
    let report = |p: usize| {
        if let Some(tx) = progress {
            let _ = tx.send(p as i16);
        }
    };

    let partial = target.with_extension("partial");
    let mut args: Vec<OsString> = vec!["patch".into(), "--old".into(), packages.join(&base.FileName).into(), "--output".into(), partial.clone().into()];
    for (i, delta) in info.DeltasToTarget.iter().enumerate() {
        let file = packages.join(&delta.FileName);
        let coming = file.with_extension("partial");
        source.download_release_entry(delta, &coming, None).map_err(|e| e.to_string())?;
        check(&coming, delta)?;
        fs::rename(&coming, &file).map_err(|e| format!("{}: {e}", file.display()))?;
        report(i * 70 / info.DeltasToTarget.len());
        args.push("--delta".into());
        args.push(file.into());
    }
    report(70);

    let updater = locator.get_update_path();
    let code = run_quietly(&updater, &args).map_err(|e| format!("{}: {e}", updater.display()))?;
    if code != 0 {
        return Err(format!("the patcher ended with {code} (the reason is in Velopack's own log)"));
    }
    fs::rename(&partial, &target).map_err(|e| format!("{}: {e}", target.display()))?;

    // The updater that applies a release is that release's own. Written beside the old one and renamed
    // over it: Velopack writes in place, where a full disk would leave a piece of a program that
    // neither applies this release nor patches the next. Without the new one the old one applies it.
    let fresh = updater.with_extension("new");
    let taken = velopack::bundle::load_bundle_from_file(&target)
        .and_then(|b| b.extract_zip_predicate_to_path(|f| f.ends_with("Squirrel.exe"), &fresh))
        .map_err(|e| e.to_string())
        .and_then(|_| fs::rename(&fresh, &updater).map_err(|e| e.to_string()));
    if let Err(e) = taken {
        let _ = fs::remove_file(&fresh);
        log(&format!("the old Update.exe stays, the new one was not put in its place: {e}"));
    }
    for old in leftovers(&packages, &target) {
        let _ = fs::remove_file(old);
    }
    log(&format!("{} made from {} delta(s)", info.TargetFullRelease.FileName, info.DeltasToTarget.len()));
    report(100);
    Ok(())
}

/// The size and the hash the feed gives for `asset`: SHA-256, or SHA-1 in a feed without it.
fn check(file: &Path, asset: &VelopackAsset) -> Result<(), String> {
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let (sha1, sha256) = velopack::misc::calculate_sha1_sha256(file).map_err(|e| e.to_string())?;
    let same = if asset.SHA256.is_empty() { sha1.eq_ignore_ascii_case(&asset.SHA1) } else { sha256.eq_ignore_ascii_case(&asset.SHA256) };
    if size == asset.Size && same {
        Ok(())
    } else {
        Err(format!("{} is not the file the feed names", asset.FileName))
    }
}

/// The packages and unfinished downloads in `packages` besides `keep`: the old release, the deltas.
fn leftovers(packages: &Path, keep: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(packages) else { return Vec::new() };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p != keep && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("nupkg") || x.eq_ignore_ascii_case("partial")))
        .collect()
}

/// Runs `exe` to its end with no console window and no busy cursor, and returns its exit code. The
/// standard library can set the first and not the second (`startupinfo_force_feedback` is unstable).
fn run_quietly(exe: &Path, args: &[OsString]) -> Result<u32, String> {
    let app: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut line = command_line(exe, args)?;
    let startup = STARTUPINFOW { cb: std::mem::size_of::<STARTUPINFOW>() as u32, dwFlags: STARTF_FORCEOFFFEEDBACK, ..Default::default() };
    let mut process = PROCESS_INFORMATION::default();
    // SAFETY: both strings end with a zero and outlive the call, the command line is writable as
    // CreateProcessW asks, and the two handles it returns are closed here, once.
    unsafe {
        CreateProcessW(PCWSTR(app.as_ptr()), Some(PWSTR(line.as_mut_ptr())), None, None, false, CREATE_NO_WINDOW, None, PCWSTR::null(), &startup, &mut process)
            .map_err(|e| e.to_string())?;
        let mut code = 0;
        let ended = if WaitForSingleObject(process.hProcess, INFINITE) == WAIT_OBJECT_0 {
            GetExitCodeProcess(process.hProcess, &mut code).map_err(|e| e.to_string())
        } else {
            Err(windows::core::Error::from_thread().to_string())
        };
        let _ = CloseHandle(process.hThread);
        let _ = CloseHandle(process.hProcess);
        ended.map(|()| code)
    }
}

/// Every word in quotes. The words are this file's own switches and paths of files, so neither of the
/// two things that need more than quotes can come: a quote inside, or a backslash at the end.
fn command_line(exe: &Path, args: &[OsString]) -> Result<Vec<u16>, String> {
    const QUOTE: u16 = b'"' as u16;
    let mut line = Vec::new();
    for word in std::iter::once(exe.as_os_str()).chain(args.iter().map(OsString::as_os_str)) {
        let wide: Vec<u16> = word.encode_wide().collect();
        if wide.contains(&QUOTE) || wide.contains(&0) || wide.last() == Some(&(b'\\' as u16)) {
            return Err(format!("not an argument: {word:?}"));
        }
        if !line.is_empty() {
            line.push(u16::from(b' '));
        }
        line.push(QUOTE);
        line.extend(wide);
        line.push(QUOTE);
    }
    line.push(0);
    Ok(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(exe: &str, args: &[&str]) -> Result<String, String> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        command_line(Path::new(exe), &args).map(|l| String::from_utf16(&l).unwrap())
    }

    #[test]
    fn a_path_with_spaces_stays_one_argument() {
        assert_eq!(line(r"C:\A b\Update.exe", &["patch", "--old", r"C:\A b\x.nupkg"]).unwrap(), "\"C:\\A b\\Update.exe\" \"patch\" \"--old\" \"C:\\A b\\x.nupkg\"\0");
        assert!(line("a.exe", &["a\"b"]).is_err());
        assert!(line("a.exe", &[r"C:\dir\"]).is_err());
    }

    #[test]
    fn the_exit_code_is_the_programs() {
        // `where /q` answers by its exit code alone, and reads its arguments as C programs do (cmd.exe does not).
        let program = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\where.exe");
        let find = |name: &str| run_quietly(&program, &["/q".into(), name.into()]);
        assert_eq!(find("cmd.exe"), Ok(0));
        assert_eq!(find("no such program.exe"), Ok(1));
        assert!(run_quietly(Path::new(r"C:\no such\program.exe"), &[]).is_err());
    }

    #[test]
    fn only_packages_and_unfinished_downloads_go() {
        let dir = std::env::temp_dir().join(format!("fp-delta-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for name in ["new-full.nupkg", "old-full.nupkg", "new-delta.nupkg", "x.partial", ".betaId", ".velopack_lock"] {
            fs::write(dir.join(name), b"").unwrap();
        }
        let mut gone: Vec<String> = leftovers(&dir, &dir.join("new-full.nupkg")).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        gone.sort();
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(gone, ["new-delta.nupkg", "old-full.nupkg", "x.partial"]);
    }
}
