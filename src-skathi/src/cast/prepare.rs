//! Version 2's own copy. It began as version 1's `src-tauri/src/cast/prepare.rs`; the two are
//! maintained separately since, and a fix both players need is made in both files. What differs:
//! where the ffmpeg binary is looked for (`ffmpeg_bin`), progress goes to the service's listener
//! (an event of `native:cast`) rather than to a Tauri event, and the running child is parked with
//! the number of its job, so a job that ends takes its own child back and never a later one's.
//!
//! The ffmpeg side of preparing a file for a receiver: the cache, the
//! multi-track copy's arguments and the job runner. The commands are in mod.rs.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Deserialize;

use super::CastService;

// ---- Prepare: remux / audio-transcode into a Cast-ready MP4 ----------------
//
// The rung a real television validated: video is NEVER re-encoded (`-c:v copy`:
// lossless, and the whole reason a film takes seconds), audio is copied when
// the receiver can take it and re-encoded to E-AC-3 640k otherwise (passthrough
// confirmed working on the real chain). The output is a complete `+faststart`
// MP4 in the cast cache, so the serving side stays the plain
// Range-on-a-real-file path.
//
// The CLI rather than ffmpeg-the-third: `-movflags +faststart`, progress
// reporting and kill-to-cancel are free with the binary (a shim over the
// libraries the app already ships), and the library route would mean hand
// wiring a decode→encode chain for the audio rung.

/// HLS sessions live under this dot-dir inside the cast cache: transient by
/// contract (removed at disconnect, swept at the next HLS start), and the
/// dot name keeps them out of the file-only LRU maths.
pub(crate) const HLS_DIR: &str = ".hls";

/// Copies made of a private file (`thumbs::is_private`, judged by the host when the copy is asked
/// for) live under this dot-dir of the cast cache, apart from the others: the folder is the mark.
/// Nothing in it survives a restart (`cast::sweep_private` at start), and what the page forgets is
/// deleted from it at once or retried (`cast::forget_prepared`, `cast::retry_forgotten`).
pub(crate) const PRIVATE_DIR: &str = ".private";

#[cfg(windows)]
const FFMPEG_BIN: &str = "ffmpeg.exe";
#[cfg(not(windows))]
const FFMPEG_BIN: &str = "ffmpeg";

/// Where the ffmpeg CLI is, in the order a copy of the player has it:
/// - `FPUI_FFMPEG`, a developer's own;
/// - beside the executable: a Windows package (the DLLs it loads are there), and a development build
///   that put it there;
/// - `Contents/Helpers/ffmpeg` of a macOS bundle (`bundle-macos.sh`, which gives it the run path of
///   `Contents/Frameworks`);
/// - beside the library set of a development run: `MPV_LIB_DIR/../ffmpeg-macos/bin` (macOS), or in
///   `MPV_LIB_DIR` itself (Windows: `lib-win`, where the set puts the tool beside its DLLs);
/// - in a test, the same folders of the source tree (`ffmpeg-macos/bin`, `lib-win`).
pub(crate) fn ffmpeg_bin() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(own) = std::env::var_os("FPUI_FFMPEG") {
        candidates.push(PathBuf::from(own));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(FFMPEG_BIN));
            candidates.push(dir.join("../Helpers").join(FFMPEG_BIN));
        }
    }
    if let Some(lib) = std::env::var_os("MPV_LIB_DIR") {
        let lib = PathBuf::from(lib);
        candidates.push(lib.join("../ffmpeg-macos/bin").join(FFMPEG_BIN));
        candidates.push(lib.join(FFMPEG_BIN));
    }
    #[cfg(test)]
    {
        let tree = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        candidates.push(tree.join("ffmpeg-macos/bin").join(FFMPEG_BIN));
        candidates.push(tree.join("lib-win").join(FFMPEG_BIN));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// A command for the ffmpeg CLI that finds its libraries and shows no console.
///
/// In a package the binary finds them by itself (its run path in a macOS bundle, its own folder on
/// Windows). A development copy on macOS has the run path `@executable_path/lib`, which is no folder
/// of the source tree, so the library set is named as the loader's fallback: `MPV_LIB_DIR`, or the
/// `lib` beside `ffmpeg-macos`. The hardened runtime of a signed bundle ignores the variable, which
/// is right: there the run path is the answer.
pub(crate) fn ffmpeg_command(ffmpeg: &std::path::Path) -> std::process::Command {
    let mut cmd = std::process::Command::new(ffmpeg);
    if cfg!(target_os = "macos") {
        let lib = std::env::var_os("MPV_LIB_DIR")
            .map(PathBuf::from)
            .or_else(|| Some(ffmpeg.parent()?.parent()?.parent()?.join("lib")))
            .filter(|d| d.is_dir());
        if let Some(lib) = lib {
            cmd.env("DYLD_FALLBACK_LIBRARY_PATH", lib);
        }
    }
    #[cfg(windows)]
    {
        // No console window flash from a GUI process.
        use std::os::windows::process::CommandExt as _;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Windows: an ffmpeg this player started ends when the player does, however the player ends.
///
/// The quit path kills a running job (`shutdown`), and that is all macOS needs in practice. On
/// Windows a child is not ended with its parent, and a player ended from the Task Manager, by a
/// crash or at sign-out never reaches its quit path: measured, the tool then went on to the end of
/// the film, writing a copy the size of the film that nobody would serve. So every child is put in
/// one job object whose only rule is "end what is in it when its last handle closes", and the only
/// handle is this process's, never closed: the system closes it when the process is gone.
///
/// Nothing is reported when it fails (a job the player itself was started in may forbid it): the
/// quit path still does its part.
#[cfg(windows)]
pub(crate) fn end_with_the_player(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle as _;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    // The handle as a number: a `HANDLE` is a pointer and may not sit in a static.
    static JOB: OnceLock<Option<usize>> = OnceLock::new();
    let job = JOB.get_or_init(|| {
        // SAFETY: plain Win32 calls; `info` is a zeroed structure of the size it is said to have.
        unsafe {
            let job = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .ok()?;
            Some(job.0 as usize)
        }
    });
    if let Some(job) = *job {
        // SAFETY: both handles are live: the job's is never closed, the child's is the `Child`'s own.
        let _ = unsafe { AssignProcessToJobObject(HANDLE(job as _), HANDLE(child.as_raw_handle())) };
    }
}

/// Cache key: source identity (path + size + mtime, the thumbnail cache's
/// convention) plus what was asked of the transcode — a different audio track
/// or rung is a different output.
pub(super) fn prepare_key(path: &std::path::Path, meta: &std::fs::Metadata, audio_index: i64, transcode: bool) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.to_string_lossy().hash(&mut h);
    meta.len().hash(&mut h);
    if let Ok(modified) = meta.modified() {
        if let Ok(d) = modified.duration_since(std::time::UNIX_EPOCH) {
            d.as_secs().hash(&mut h);
        }
    }
    audio_index.hash(&mut h);
    transcode.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// Prepared files are full film size (video is copied), so the cap is real.
/// LRU by mtime; the file just produced is never pruned — a cap of zero
/// therefore means "keep nothing but the current session's file", and the
/// frontend deletes that one too when the session ends.
///
/// A partial file written to lately is another run's, still going (one that began as this one
/// ended): it is not a cache entry, and deleting it fails that run at its rename. One untouched
/// for `STALE_PART` is what a run that never finished left, and is pruned like the rest.
///
/// **One cap over both folders of copies**: `dir` is the one the copy was written to, the cache or
/// its `.private`, and both are counted and pruned together, or a private copy would leave the
/// public ones over the cap (and the other way round).
pub(super) fn prune_cast_cache(dir: &std::path::Path, keep: &std::path::Path, cap: u64) {
    const STALE_PART: std::time::Duration = std::time::Duration::from_secs(3600);
    let root = if dir.file_name().is_some_and(|n| n == PRIVATE_DIR) { dir.parent().unwrap_or(dir) } else { dir };
    let entries: Vec<std::fs::DirEntry> = [root.to_path_buf(), root.join(PRIVATE_DIR)]
        .iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flat_map(|d| d.flatten())
        .collect();
    if entries.is_empty() {
        return;
    }
    let mut files: Vec<(PathBuf, u64, std::time::SystemTime)> = entries
        .into_iter()
        .filter_map(|e| {
            let p = e.path();
            // A dot-file is the cache's own (the players' `.instance` lock), never a copy.
            if !p.is_file() || p == keep || e.file_name().to_string_lossy().starts_with('.') {
                return None;
            }
            let m = e.metadata().ok()?;
            let modified = m.modified().ok()?;
            let writing = p.extension().is_some_and(|x| x == "part") && !modified.elapsed().is_ok_and(|age| age >= STALE_PART);
            if writing {
                return None;
            }
            Some((p, m.len(), modified))
        })
        .collect();
    let keep_size = keep.metadata().map(|m| m.len()).unwrap_or(0);
    let mut total: u64 = keep_size + files.iter().map(|(_, s, _)| s).sum::<u64>();
    files.sort_by_key(|(_, _, t)| *t);
    for (path, size, _) in files {
        if total <= cap {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= size;
        }
    }
}

/// One track of a multi-track copy: which input it comes from (`None` is the
/// video file itself, `Some` an external file mpv loaded beside it), its index
/// among that input's streams of its kind, and what the copy needs to know.
#[derive(Deserialize, Hash, Clone, Debug)]
pub struct TrackSource {
    pub file: Option<String>,
    pub index: i64,
    pub lang: Option<String>,
    pub title: Option<String>,
    /// Audio only: the codec is one the receiver does not take, so E-AC-3.
    #[serde(default)]
    pub transcode: bool,
    #[serde(default)]
    pub channels: i64,
}

/// The source's identity, every external file's identity, and the plan — a
/// subtitle file added later is a different copy.
pub(super) fn tracks_key(
    src: &std::path::Path,
    meta: &std::fs::Metadata,
    audio: &[TrackSource],
    subs: &[TrackSource],
    hevc_tag: bool,
) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    "tracks-v1".hash(&mut h);
    prepare_key(src, meta, -1, false).hash(&mut h);
    for t in audio.iter().chain(subs) {
        t.hash(&mut h);
        if let Some(f) = &t.file {
            if let Ok(m) = std::fs::metadata(f) {
                m.len().hash(&mut h);
                if let Ok(d) = m.modified().map(|t| t.duration_since(std::time::UNIX_EPOCH)) {
                    d.map(|d| d.as_secs()).unwrap_or(0).hash(&mut h);
                }
            }
        }
    }
    audio.len().hash(&mut h);
    hevc_tag.hash(&mut h);
    format!("t{:015x}", h.finish() >> 4)
}

/// A sound file's copy: no picture to carry, so neither the MP4 with a video stream the prepare
/// rung makes nor its E-AC-3, which is a television's sound and not a speaker's. The page decides
/// the shape (`lib/cast/sound.ts`): the container the receiver plays (`ext`) and what goes in it —
/// the track copied, or re-encoded to AAC, FLAC or ALAC (`codec`). What this ffmpeg cannot write
/// is brought down to what it can (`resolve_sound`) before the shape names a file.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct SoundOut {
    pub ext: String,
    pub codec: String,
    /// The track's channels: more than two get a larger AAC bitrate.
    #[serde(default)]
    pub channels: i64,
}

/// The rates a re-encoded sound may keep: its own when it is one of them, else the nearest — 96 kHz
/// for anything above, the most a Cast receiver takes in FLAC. A filter rather than a rate read
/// from the player, so the copy never depends on a reading that can fail or be of another track.
const SOUND_RATES: &str = "aformat=sample_rates=8000|11025|12000|16000|22050|24000|32000|44100|48000|88200|96000";

/// A sound copy's key: the source's, the track, the shape, and the bitrate tier the channels pick
/// — everything the output depends on. Its own prefix, so no key of the picture's rung can be one.
pub(super) fn sound_key(path: &std::path::Path, meta: &std::fs::Metadata, audio_index: i64, sound: &SoundOut) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    "sound-v2".hash(&mut h);
    prepare_key(path, meta, audio_index, false).hash(&mut h);
    sound.ext.hash(&mut h);
    sound.codec.hash(&mut h);
    (sound.channels > 2).hash(&mut h);
    format!("s{:015x}", h.finish() >> 4)
}

/// What this ffmpeg can write, of what a sound copy may ask for. Version 2's Windows build carries a
/// trimmed list of encoders and muxers (`build-windows-libs.ps1`), the macOS one all of them.
#[derive(Clone, Debug, Default)]
pub struct SoundCaps {
    pub encoders: Vec<String>,
    pub muxers: Vec<String>,
}

impl SoundCaps {
    fn encodes(&self, name: &str) -> bool {
        self.encoders.iter().any(|e| e == name)
    }
    fn muxes(&self, name: &str) -> bool {
        self.muxers.iter().any(|m| m == name)
    }
}

/// The names in ffmpeg's `-encoders` / `-muxers` listing: the second word of each line under the
/// `--` rule (a muxer line may name several, comma-separated).
pub(super) fn listed_names(listing: &str) -> Vec<String> {
    listing
        .lines()
        .skip_while(|l| !l.trim_start().starts_with("--"))
        .skip(1)
        .filter_map(|l| l.split_whitespace().nth(1))
        .flat_map(|n| n.split(','))
        .map(str::to_owned)
        .collect()
}

/// Asked of the ffmpeg CLI once per run.
pub(super) fn sound_caps(ffmpeg: &std::path::Path) -> SoundCaps {
    static CAPS: std::sync::OnceLock<SoundCaps> = std::sync::OnceLock::new();
    CAPS.get_or_init(|| {
        let list = |what: &str| {
            ffmpeg_command(ffmpeg)
                .args(["-hide_banner", what])
                .output()
                .map(|o| listed_names(&String::from_utf8_lossy(&o.stdout)))
                .unwrap_or_default()
        };
        SoundCaps { encoders: list("-encoders"), muxers: list("-muxers") }
    })
    .clone()
}

/// The shape this ffmpeg can write: the one asked for, else AAC or a copy in an MP4 (`.m4a`), which
/// every build writes and every receiver plays. A FLAC track copies into an MP4 losslessly; an MP3
/// does not — the MP4 muxer refuses MP3 below 16 kHz, and the rate is not known here — so it becomes
/// AAC with a copy into Ogg or WAV and a re-encode to FLAC or ALAC.
pub(super) fn resolve_sound(sound: SoundOut, caps: &SoundCaps) -> SoundOut {
    let muxer = match sound.ext.as_str() {
        "m4a" => "mp4",
        other => other,
    };
    let writable = caps.muxes(muxer) && (sound.codec == "copy" || caps.encodes(&sound.codec));
    if writable {
        return sound;
    }
    let m4a = |codec: &str| SoundOut { ext: "m4a".into(), codec: codec.into(), channels: sound.channels };
    if sound.codec == "copy" && sound.ext == "flac" && caps.muxes("mp4") {
        return m4a("copy");
    }
    m4a("aac")
}

/// The codec and container arguments of a sound copy, or why the shape is not one this rung makes.
/// Pure, so the pairs are pinned by a test: AAC and ALAC go in an MP4 (`.m4a`), FLAC in its own
/// container, and a copy in whichever of the five the page named.
pub(super) fn sound_args(sound: &SoundOut) -> Result<Vec<String>, String> {
    let format = match sound.ext.as_str() {
        "m4a" => "mp4",
        "mp3" => "mp3",
        "flac" => "flac",
        "ogg" => "ogg",
        "wav" => "wav",
        other => return Err(format!("no sound copy in .{other}")),
    };
    let mut a: Vec<String> = Vec::new();
    match (sound.codec.as_str(), sound.ext.as_str()) {
        ("copy", _) => a.extend(["-c:a".into(), "copy".into()]),
        ("aac", "m4a") => {
            // 256k is transparent for stereo; more channels get more.
            let rate = if sound.channels > 2 { "448k" } else { "256k" };
            a.extend(["-c:a".into(), "aac".into(), "-b:a".into(), rate.into()]);
        }
        ("alac", "m4a") => a.extend(["-c:a".into(), "alac".into()]),
        // FLAC above 24 bits is not one every decoder takes; ffmpeg's encoder stops at 24 unless
        // told otherwise, which is what is wanted here.
        ("flac", "flac") => a.extend(["-c:a".into(), "flac".into()]),
        (codec, ext) => return Err(format!("no {codec} sound copy in .{ext}")),
    }
    if sound.codec != "copy" {
        a.extend(["-af".into(), SOUND_RATES.into()]);
    }
    if format == "mp4" {
        a.extend(["-movflags".into(), "+faststart".into()]);
    }
    a.extend(["-f".into(), format.into()]);
    Ok(a)
}

/// The sound copy: the chosen audio track and nothing else — no cover art (a picture stream the
/// receiver would have to skip), no subtitles.
#[allow(clippy::too_many_arguments)]
pub(super) fn run_sound_prepare(
    service: &Arc<CastService>,
    ffmpeg: &std::path::Path,
    src: &std::path::Path,
    tmp: &std::path::Path,
    out: &std::path::Path,
    audio_index: i64,
    sound: &SoundOut,
    duration: f64,
    cap_bytes: u64,
    generation: u64,
) -> Result<(), String> {
    let args = sound_args(sound)?;
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.arg("-y")
        .args(["-hide_banner", "-loglevel", "error", "-nostats"])
        .args(["-progress", "pipe:1"])
        .arg("-i")
        .arg(src)
        .args(["-map", &format!("0:a:{}", audio_index.max(0))])
        .args(["-vn", "-sn", "-dn"])
        .args(&args)
        .arg(tmp);
    finish_prepare(service, cmd, tmp, out, duration, cap_bytes, generation)
}

/// Run a prepare's ffmpeg and put its file in place: the partial file goes on failure, the cache
/// is pruned around the new one on success. `generation` is the cancel generation the prepare was
/// asked for in (`run_ffmpeg_job`).
fn finish_prepare(
    service: &Arc<CastService>,
    cmd: std::process::Command,
    tmp: &std::path::Path,
    out: &std::path::Path,
    duration: f64,
    cap_bytes: u64,
    generation: u64,
) -> Result<(), String> {
    if let Err(e) = run_ffmpeg_job(service, cmd, duration, generation) {
        let _ = std::fs::remove_file(tmp);
        return Err(e);
    }
    std::fs::rename(tmp, out).map_err(|e| format!("{e}"))?;
    prune_cast_cache(out.parent().unwrap_or(std::path::Path::new(".")), out, cap_bytes);
    Ok(())
}

/// Pure, so the argument list is pinned by a test: inputs deduplicated in
/// order of first use, one `-map` per track, per-stream codecs, and metadata
/// written only where the stream itself has none to carry (an external file).
fn tracks_args(src: &str, tmp: &str, audio: &[TrackSource], subs: &[TrackSource], hevc_tag: bool) -> Vec<String> {
    let mut inputs: Vec<String> = vec![src.to_string()];
    let mut input_of = |file: &Option<String>| -> usize {
        match file {
            None => 0,
            Some(f) => match inputs.iter().position(|i| i == f) {
                Some(n) => n,
                None => {
                    inputs.push(f.clone());
                    inputs.len() - 1
                }
            },
        }
    };
    let audio_maps: Vec<(usize, i64)> = audio.iter().map(|t| (input_of(&t.file), t.index)).collect();
    let sub_maps: Vec<(usize, i64)> = subs.iter().map(|t| (input_of(&t.file), t.index)).collect();

    let mut a: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1"]
        .map(String::from)
        .to_vec();
    for i in &inputs {
        a.push("-i".into());
        a.push(i.clone());
    }
    a.extend(["-map".into(), "0:v:0".into()]);
    for (n, i) in &audio_maps {
        a.extend(["-map".into(), format!("{n}:a:{i}")]);
    }
    for (n, i) in &sub_maps {
        a.extend(["-map".into(), format!("{n}:s:{i}")]);
    }
    a.extend(["-c:v".into(), "copy".into()]);
    if hevc_tag {
        a.extend(["-tag:v".into(), "hvc1".into()]);
    }
    for (k, t) in audio.iter().enumerate() {
        if t.transcode {
            a.extend([format!("-c:a:{k}"), "eac3".into(), format!("-b:a:{k}"), "640k".into()]);
            // E-AC-3 tops out at 5.1; a stereo source must not be upmixed.
            if t.channels > 6 {
                a.extend([format!("-ac:a:{k}"), "6".into()]);
            }
        } else {
            a.extend([format!("-c:a:{k}"), "copy".into()]);
        }
    }
    if !subs.is_empty() {
        a.extend(["-c:s".into(), "mov_text".into()]);
    }
    for (kind, tracks) in [("a", audio), ("s", subs)] {
        for (k, t) in tracks.iter().enumerate() {
            if t.file.is_none() {
                continue;
            }
            if let Some(lang) = t.lang.as_deref().filter(|l| !l.is_empty()) {
                a.extend([format!("-metadata:s:{kind}:{k}"), format!("language={lang}")]);
            }
            if let Some(title) = t.title.as_deref().filter(|l| !l.is_empty()) {
                a.extend([format!("-metadata:s:{kind}:{k}"), format!("title={title}")]);
            }
        }
    }
    // A receiver that cannot be told which track to play takes the default
    // one, so the first — the chosen — is it, and no other is.
    if !audio.is_empty() {
        a.extend(["-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into()]);
    }
    if !subs.is_empty() {
        a.extend(["-disposition:s".into(), "0".into()]);
    }
    a.extend(["-movflags".into(), "+faststart".into(), "-f".into(), "mp4".into(), tmp.to_string()]);
    a
}

pub(super) fn tracks_command(
    ffmpeg: &std::path::Path,
    src: &std::path::Path,
    tmp: &std::path::Path,
    audio: &[TrackSource],
    subs: &[TrackSource],
    hevc_tag: bool,
) -> std::process::Command {
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(tracks_args(&src.to_string_lossy(), &tmp.to_string_lossy(), audio, subs, hevc_tag));
    cmd
}

// ---- A DLNA renderer's copy: the film whole, the sound it cannot decode re-encoded --------------
//
// A renderer is the television's own player, and it takes a container it lists without looking at
// the sound inside: a film with DTS or TrueHD on a set that has no decoder for them plays its
// picture in silence, and says nothing a sender could read. So the page asks for this copy when a
// track's codec is one a television commonly lacks and the renderer does not list it: everything
// copied (the picture, every other sound track, the subtitles, the fonts they need), those tracks
// alone re-encoded to AC-3, in Matroska so nothing the original carried has to be left out. The
// television reads the copy's own index and seeks in it as it would in the original.

/// AC-3 is the sound every television with a Dolby decoder plays, E-AC-3 not on every older one;
/// 640k is its ceiling, and its ceiling of channels is 5.1.
const DLNA_SOUND_CODEC: &str = "ac3";
const DLNA_SOUND_BITRATE: &str = "640k";

/// What the copy holds and changes. `maps` are the input streams it keeps, by their index in the
/// file and in its order; `encode` and `text_subs` count places among the *kept* streams of a kind
/// (the output's `a:k` and `s:k`), which is what ffmpeg's per-stream options address.
#[derive(Debug, Default, PartialEq, Hash)]
pub(super) struct DlnaSoundPlan {
    pub maps: Vec<usize>,
    /// Kept audio tracks to re-encode, with their channel counts.
    pub encode: Vec<(usize, u32)>,
    /// Kept subtitles Matroska cannot take as they are but can as text: MP4's `mov_text`.
    pub text_subs: Vec<usize>,
}

/// The plan for `path`: its audio streams whose codec (FFmpeg's name, which is mpv's) is in `codecs`
/// are re-encoded. Everything is kept but two kinds of stream that would fail the whole copy, which
/// the original would not have shown either: a sound ffmpeg cannot use (no rate or no channels — a
/// TrueHD M2TS may announce an empty AC-3 companion, which Matroska refuses) and a subtitle Matroska
/// cannot hold (a DVB teletext, an MP4's CEA-608; MP4's own `mov_text` is converted instead). Data
/// streams are not mapped, and neither is a cover (an attached picture). The film's pictures and its
/// attachments always go: a font answers "no" to Matroska's codec query and is written all the same,
/// and a picture whose parameters are not read yet still copies. Empty `encode` means the copy would change nothing worth making it for.
pub(super) fn dlna_sound_plan(path: &std::path::Path, codecs: &[String]) -> Result<DlnaSoundPlan, String> {
    use ffmpeg_the_third as ffmpeg;
    use ffmpeg::media::Type;
    let ictx = ffmpeg::format::input(path).map_err(|_| "unreadable".to_string())?;
    // SAFETY: a static table entry of the linked libavformat, or null when it has no such muxer.
    let mkv = unsafe { ffmpeg::ffi::av_guess_format(c"matroska".as_ptr(), std::ptr::null(), std::ptr::null()) };
    let mut plan = DlnaSoundPlan::default();
    let (mut audio, mut subs) = (0usize, 0usize);
    for s in ictx.streams() {
        let par = s.parameters();
        let medium = par.medium();
        let name = par.id().name();
        // SAFETY: the stream's codec parameters, alive while `s` borrows the context.
        let (rate, channels, codec_id) = unsafe {
            let p = par.as_ptr();
            if p.is_null() { (0, 0, ffmpeg::ffi::AVCodecID::NONE) } else { ((*p).sample_rate, (*p).ch_layout.nb_channels, (*p).codec_id) }
        };
        match medium {
            // A cover is an attached picture: mapped as a stream it becomes a video track, and after a
            // font it fails the muxer outright ("a packet for an attachment stream"). A television
            // shows no cover, so it stays out.
            Type::Video if s.disposition().contains(ffmpeg::format::stream::Disposition::ATTACHED_PIC) => {}
            Type::Video | Type::Attachment => plan.maps.push(s.index()),
            Type::Audio => {
                if codec_id == ffmpeg::ffi::AVCodecID::NONE || rate <= 0 || channels <= 0 {
                    continue;
                }
                plan.maps.push(s.index());
                if codecs.iter().any(|c| c == name) {
                    plan.encode.push((audio, channels as u32));
                }
                audio += 1;
            }
            Type::Subtitle => {
                let to_text = name == "mov_text";
                // SAFETY: the muxer found above, and a codec id read from the file; the query only reads.
                let fits = mkv.is_null() || unsafe { ffmpeg::ffi::avformat_query_codec(mkv, codec_id, 0) } != 0;
                if codec_id == ffmpeg::ffi::AVCodecID::NONE || !(fits || to_text) {
                    continue;
                }
                plan.maps.push(s.index());
                if to_text {
                    plan.text_subs.push(subs);
                }
                subs += 1;
            }
            _ => {}
        }
    }
    Ok(plan)
}

/// Pure, so the argument list is pinned by a test. One `-map` per kept stream, in the file's order,
/// so a kind's `k`-th kept stream is the output's `a:k`/`s:k`; `+genpts` because an AVI's packets
/// may come without the times Matroska needs.
pub(super) fn dlna_sound_args(src: &str, tmp: &str, plan: &DlnaSoundPlan) -> Vec<String> {
    let mut a: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-fflags", "+genpts", "-i"]
        .map(String::from)
        .to_vec();
    a.push(src.to_string());
    for i in &plan.maps {
        a.extend(["-map".into(), format!("0:{i}")]);
    }
    a.extend(["-c".into(), "copy".into()]);
    for &(k, channels) in &plan.encode {
        a.extend([format!("-c:a:{k}"), DLNA_SOUND_CODEC.into(), format!("-b:a:{k}"), DLNA_SOUND_BITRATE.into()]);
        // AC-3 tops out at 5.1; a stereo source must not be upmixed.
        if channels > 6 {
            a.extend([format!("-ac:a:{k}"), "6".into()]);
        }
    }
    for &k in &plan.text_subs {
        // `text`, not `srt`: the encoder version 2's Windows build carries (`build-windows-libs.ps1`),
        // which Matroska writes as the same S_TEXT/UTF8.
        a.extend([format!("-c:s:{k}"), "text".into()]);
    }
    // A film's video copied beside a sound being encoded can run ahead of it by more than the muxer's
    // default queue, which then stops the copy with "too many packets buffered".
    a.extend(["-max_muxing_queue_size", "4096", "-f", "matroska"].map(String::from));
    a.push(tmp.to_string());
    a
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run_prepare(
    service: &Arc<CastService>,
    ffmpeg: &std::path::Path,
    src: &std::path::Path,
    tmp: &std::path::Path,
    out: &std::path::Path,
    audio_index: i64,
    transcode_audio: bool,
    channels: i64,
    hevc_tag: bool,
    duration: f64,
    cap_bytes: u64,
    generation: u64,
) -> Result<(), String> {
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.arg("-y")
        .args(["-hide_banner", "-loglevel", "error", "-nostats"])
        .args(["-progress", "pipe:1"])
        .arg("-i")
        .arg(src)
        .args(["-map", "0:v:0"])
        .args(["-map", &audio_map(audio_index)])
        .args(["-c:v", "copy"]);
    if hevc_tag {
        // The tag the receiver's MP4 parser expects for HEVC; wrong on H.264,
        // hence conditional.
        cmd.args(["-tag:v", "hvc1"]);
    }
    if transcode_audio {
        cmd.args(["-c:a", "eac3", "-b:a", "640k"]);
        // E-AC-3 tops out at 5.1: a 7.1 TrueHD/DTS-HD core folds down, a
        // stereo source must NOT be upmixed — hence conditional.
        if channels > 6 {
            cmd.args(["-ac", "6"]);
        }
    } else {
        cmd.args(["-c:a", "copy"]);
    }
    cmd.args(["-movflags", "+faststart", "-f", "mp4"]).arg(tmp);
    finish_prepare(service, cmd, tmp, out, duration, cap_bytes, generation)
}

/// The audio `-map` of a prepare. The first track is what the page asks for when a file has no
/// sound at all (it names no track), so that one is optional: a film without sound is copied
/// without it. Any other is a track somebody chose, and a file without it is an error.
pub(super) fn audio_map(audio_index: i64) -> String {
    match audio_index.max(0) {
        0 => "0:a:0?".to_string(),
        n => format!("0:a:{n}"),
    }
}

/// Spawn one ffmpeg, park it for cancellation, forward its progress, reap it.
/// Shared by the MP4 prepare and the HLS generation: one place for the child
/// bookkeeping, the stderr drain and the µs-progress quirk.
///
/// One job at a time is what the page asks for, and what is kept when it does not: a job that
/// starts while another runs ends the other (its child is killed, and it answers "canceled"), and a
/// job that ends takes back the child with its own number only.
///
/// `generation` is the cancel generation the job was asked for in (`claim_prepare`): a
/// cancel since then ends it wherever it is — before its ffmpeg starts, once it is parked, and
/// after it has finished, before the caller puts its output in place.
pub(crate) fn run_ffmpeg_job(
    service: &Arc<CastService>,
    mut cmd: std::process::Command,
    duration: f64,
    generation: u64,
) -> Result<(), String> {
    use std::io::BufRead as _;

    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let canceled = || {
        service.closing.load(std::sync::atomic::Ordering::Relaxed)
            || service.cancels.load(std::sync::atomic::Ordering::SeqCst) != generation
    };
    // The service is going away (the player is quitting), or the job was canceled while it waited
    // to start: nothing new starts.
    if canceled() {
        return Err("canceled".into());
    }
    let mut child = cmd.spawn().map_err(|e| format!("ffmpeg: {e}"))?;
    #[cfg(windows)]
    end_with_the_player(&child);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    // Parked in the service so `cast_prepare_cancel` can kill it.
    let job = service.jobs.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let displaced = {
        let mut parked = service.prepare.lock().unwrap_or_else(|p| p.into_inner());
        // A cancel since the check above: this attempt is stale, and it ends its own child rather
        // than displace one a start after the cancel parked there.
        if canceled() {
            drop(parked);
            let _ = child.kill();
            let _ = child.wait();
            return Err("canceled".into());
        }
        parked.replace((job, child))
    };
    if let Some((_, mut old)) = displaced {
        let _ = old.kill();
        let _ = old.wait();
    }
    // A quit or a cancel that came between the check above and the parking has already looked
    // for a child to kill and found none: this one, if it is still the parked one, is ended here.
    if canceled() {
        let mine = {
            let mut parked = service.prepare.lock().unwrap_or_else(|p| p.into_inner());
            if parked.as_ref().is_some_and(|(id, _)| *id == job) { parked.take() } else { None }
        };
        if let Some((_, mut child)) = mine {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    // Drain stderr on its own thread: `-loglevel error` keeps it tiny, but a
    // filling pipe would deadlock the progress loop below.
    let err_buf = std::sync::Arc::new(Mutex::new(String::new()));
    let err_sink = err_buf.clone();
    let err_thread = std::thread::spawn(move || {
        if let Some(stderr) = stderr {
            let reader = std::io::BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let mut buf = err_sink.lock().unwrap_or_else(|p| p.into_inner());
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(&line);
            }
        }
    });

    // ffmpeg's `-progress` blocks: `out_time_us` is microseconds (as is the
    // misnamed `out_time_ms`, a known quirk: both are µs).
    if let Some(stdout) = stdout {
        let reader = std::io::BufReader::new(stdout);
        let mut last_pct = -1i64;
        for line in reader.lines().map_while(Result::ok) {
            let Some(value) = line
                .strip_prefix("out_time_us=")
                .or_else(|| line.strip_prefix("out_time_ms="))
            else {
                continue;
            };
            let Ok(us) = value.trim().parse::<i64>() else {
                continue;
            };
            if duration <= 0.0 {
                continue;
            }
            let frac = (us as f64 / 1_000_000.0 / duration).clamp(0.0, 1.0);
            let pct = (frac * 100.0) as i64;
            if pct != last_pct {
                last_pct = pct;
                service.report_progress(frac);
            }
        }
    }

    let status = {
        let mut parked = service.prepare.lock().unwrap_or_else(|p| p.into_inner());
        match parked.take() {
            Some((id, mut child)) if id == job => {
                drop(parked);
                child.wait().map_err(|e| format!("ffmpeg: {e}"))?
            }
            other => {
                // Canceled from the outside (the canceler killed and reaped it), or displaced by a
                // later job, whose child goes back where it was. The caller removes whatever
                // partial output its mode produced.
                *parked = other;
                let _ = err_thread.join();
                return Err("canceled".into());
            }
        }
    };
    let _ = err_thread.join();

    if !status.success() {
        let err = err_buf.lock().unwrap_or_else(|p| p.into_inner());
        let tail = err.lines().last().unwrap_or("ffmpeg failed").to_string();
        return Err(tail);
    }
    // A cancel after the child left the slot found nothing to kill: the output it made is not put
    // in place (a private file's copy must not outlive the session that ended).
    if canceled() {
        return Err("canceled".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The kept streams mapped one by one, the named audio tracks to AC-3 at their places among the
    /// kept ones, 7.1 folded to 5.1 and stereo left as it is, MP4's text subtitles as plain text.
    #[test]
    fn a_dlna_sound_copy_changes_only_what_the_plan_names() {
        let plan = DlnaSoundPlan { maps: vec![0, 1, 2, 4, 5], encode: vec![(1, 8), (2, 2)], text_subs: vec![0] };
        let s = dlna_sound_args("in.mkv", "out.part", &plan).join(" ");
        assert!(s.contains("-fflags +genpts -i in.mkv -map 0:0 -map 0:1 -map 0:2 -map 0:4 -map 0:5 -c copy"), "{s}");
        assert!(s.contains("-c:a:1 ac3 -b:a:1 640k -ac:a:1 6 -c:a:2 ac3 -b:a:2 640k -c:s:0 text"), "{s}");
        assert!(!s.contains("-ac:a:2") && !s.contains("-c:a:0") && !s.contains("0:3"), "{s}");
        assert!(s.ends_with("-max_muxing_queue_size 4096 -f matroska out.part"), "{s}");
    }

    /// A run's partial file is spared while it is being written, and pruned once it is a leftover.
    #[test]
    fn the_prune_spares_a_partial_file_being_written() {
        let dir = std::env::temp_dir().join(format!("frameplayer2-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let keep = dir.join("new.mp4");
        std::fs::write(&keep, b"new").unwrap();
        let old = dir.join("old.mp4");
        std::fs::write(&old, b"old").unwrap();
        let running = dir.join("k.7.part");
        std::fs::write(&running, b"part").unwrap();
        let left = dir.join("k.3.part");
        std::fs::write(&left, b"part").unwrap();
        let day_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
        std::fs::File::options().write(true).open(&left).unwrap().set_modified(day_ago).unwrap();
        prune_cast_cache(&dir, &keep, 0);
        assert!(keep.exists() && running.exists());
        assert!(!old.exists() && !left.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The cap is one over the cache and its private copies: a copy written to either folder
    /// prunes the oldest of both.
    #[test]
    fn the_prune_counts_both_folders_of_copies() {
        let dir = std::env::temp_dir().join(format!("fp-prune-both-{}", std::process::id()));
        let private = dir.join(PRIVATE_DIR);
        std::fs::create_dir_all(&private).unwrap();
        let day_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
        let public = dir.join("old.mp4");
        std::fs::write(&public, vec![0u8; 600]).unwrap();
        std::fs::File::options().write(true).open(&public).unwrap().set_modified(day_ago).unwrap();
        let fresh = private.join("new.mp4");
        std::fs::write(&fresh, vec![0u8; 600]).unwrap();
        prune_cast_cache(&private, &fresh, 1000);
        assert!(fresh.exists() && !public.exists());

        let older_private = private.join("older.mp4");
        std::fs::write(&older_private, vec![0u8; 600]).unwrap();
        std::fs::File::options().write(true).open(&older_private).unwrap().set_modified(day_ago).unwrap();
        let next = dir.join("next.mp4");
        std::fs::write(&next, vec![0u8; 600]).unwrap();
        prune_cast_cache(&dir, &next, 1300);
        assert!(next.exists() && !older_private.exists() && fresh.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tracks_args_map_every_track_and_dedupe_inputs() {
        let t = |file: Option<&str>, index: i64, transcode: bool, channels: i64| TrackSource {
            file: file.map(String::from),
            index,
            lang: file.map(|_| "rus".to_string()),
            title: None,
            transcode,
            channels,
        };
        let audio = vec![t(None, 0, false, 2), t(Some("/r/dub.mka"), 0, true, 8), t(None, 1, true, 2)];
        let subs = vec![t(None, 2, false, 0), t(Some("/r/dub.mka"), 0, false, 0), t(Some("/r/e.srt"), 0, false, 0)];
        let a = tracks_args("/r/film.mkv", "/c/x.part", &audio, &subs, true);
        let s = a.join(" ");
        // The external file shared by a dub and a subtitle is one input.
        assert_eq!(a.iter().filter(|x| *x == "-i").count(), 3);
        assert!(s.contains("-i /r/film.mkv -i /r/dub.mka -i /r/e.srt"));
        assert!(s.contains("-map 0:v:0 -map 0:a:0 -map 1:a:0 -map 0:a:1 -map 0:s:2 -map 1:s:0 -map 2:s:0"));
        assert!(s.contains("-tag:v hvc1"));
        assert!(s.contains("-c:a:0 copy"));
        assert!(s.contains("-c:a:1 eac3 -b:a:1 640k -ac:a:1 6"));
        // A stereo source transcoded is not upmixed.
        assert!(s.contains("-c:a:2 eac3 -b:a:2 640k"));
        assert!(!s.contains("-ac:a:2"));
        assert!(s.contains("-c:s mov_text"));
        // Metadata only for streams from external files.
        assert!(s.contains("-metadata:s:a:1 language=rus"));
        assert!(!s.contains("-metadata:s:a:0"));
        assert!(s.contains("-metadata:s:s:2 language=rus"));
        assert!(s.contains("-disposition:a 0 -disposition:a:0 default -disposition:s 0"));
        assert!(s.ends_with("-movflags +faststart -f mp4 /c/x.part"));
    }

    #[test]
    fn tracks_args_without_subtitles_leave_them_out() {
        let audio = vec![TrackSource { file: None, index: 0, lang: None, title: None, transcode: false, channels: 2 }];
        let s = tracks_args("/f.mp4", "/t", &audio, &[], false).join(" ");
        assert!(!s.contains("mov_text"));
        assert!(!s.contains("-disposition:s"));
        // The one audio track is the default one, for a receiver that cannot
        // be told which to play.
        assert!(s.contains("-disposition:a 0 -disposition:a:0 default"));
        assert!(!s.contains("hvc1"));
    }

    fn sound(ext: &str, codec: &str, channels: i64) -> SoundOut {
        SoundOut { ext: ext.into(), codec: codec.into(), channels }
    }

    #[test]
    fn sound_args_pair_each_codec_with_its_container() {
        let s = |o: SoundOut, ch: i64| sound_args(&SoundOut { channels: ch, ..o }).map(|a| a.join(" "));
        assert_eq!(s(sound("m4a", "copy", 44_100), 2).unwrap(), "-c:a copy -movflags +faststart -f mp4");
        assert_eq!(s(sound("ogg", "copy", 48_000), 2).unwrap(), "-c:a copy -f ogg");
        let rates = format!("-af {SOUND_RATES}");
        assert_eq!(s(sound("m4a", "aac", 44_100), 2).unwrap(), format!("-c:a aac -b:a 256k {rates} -movflags +faststart -f mp4"));
        assert_eq!(s(sound("m4a", "aac", 48_000), 6).unwrap(), format!("-c:a aac -b:a 448k {rates} -movflags +faststart -f mp4"));
        assert_eq!(s(sound("m4a", "alac", 44_100), 2).unwrap(), format!("-c:a alac {rates} -movflags +faststart -f mp4"));
        // A re-encode is held to the rates a receiver takes; a copy is never touched.
        assert_eq!(s(sound("flac", "flac", 192_000), 2).unwrap(), format!("-c:a flac {rates} -f flac"));
        assert_eq!(s(sound("flac", "copy", 192_000), 2).unwrap(), "-c:a copy -f flac");
        assert!(s(sound("flac", "aac", 0), 2).is_err());
        assert!(s(sound("mkv", "copy", 0), 2).is_err());
        assert!(s(sound("m4a", "eac3", 0), 2).is_err());
    }

    #[test]
    fn sound_key_follows_the_track_the_shape_and_the_tier() {
        let (path, meta) = scratch("song.mka", b"sound");
        let key = sound_key(&path, &meta, 0, &sound("flac", "flac", 2));
        assert_eq!(key, sound_key(&path, &meta, 0, &sound("flac", "flac", 1)));
        assert_ne!(key, sound_key(&path, &meta, 1, &sound("flac", "flac", 2)));
        assert_ne!(key, sound_key(&path, &meta, 0, &sound("flac", "copy", 2)));
        assert_ne!(key, sound_key(&path, &meta, 0, &sound("m4a", "aac", 2)));
        assert_ne!(key, sound_key(&path, &meta, 0, &sound("flac", "flac", 6)));
        assert_ne!(key, prepare_key(&path, &meta, 0, false));
    }

    #[test]
    fn a_shape_this_ffmpeg_cannot_write_becomes_one_it_can() {
        let full = SoundCaps {
            encoders: ["aac", "flac", "alac"].map(String::from).to_vec(),
            muxers: ["mp4", "flac", "mp3", "ogg", "wav"].map(String::from).to_vec(),
        };
        // Version 2's Windows build: AAC and MP4, no FLAC, ALAC, MP3, Ogg or WAV.
        let trimmed = SoundCaps { encoders: vec!["aac".into(), "eac3".into()], muxers: vec!["mp4".into(), "mov".into()] };
        for shape in [sound("flac", "flac", 0), sound("ogg", "copy", 0), sound("m4a", "alac", 0), sound("wav", "copy", 0)] {
            assert_eq!(resolve_sound(shape.clone(), &full), shape);
        }
        assert_eq!(resolve_sound(sound("flac", "flac", 0), &trimmed), sound("m4a", "aac", 0));
        assert_eq!(resolve_sound(sound("m4a", "alac", 0), &trimmed), sound("m4a", "aac", 0));
        assert_eq!(resolve_sound(sound("flac", "copy", 0), &trimmed), sound("m4a", "copy", 0));
        assert_eq!(resolve_sound(sound("mp3", "copy", 0), &trimmed), sound("m4a", "aac", 0));
        assert_eq!(resolve_sound(sound("ogg", "copy", 0), &trimmed), sound("m4a", "aac", 0));
        assert_eq!(resolve_sound(sound("wav", "copy", 0), &trimmed), sound("m4a", "aac", 0));
        assert_eq!(resolve_sound(sound("m4a", "copy", 0), &trimmed), sound("m4a", "copy", 0));
    }

    #[test]
    fn listed_names_reads_ffmpeg_s_listings() {
        let encoders = "Encoders:\n V..... = Video\n ------\n A....D aac   AAC (Advanced Audio Coding)\n A....D flac  FLAC\n";
        assert_eq!(listed_names(encoders), ["aac", "flac"]);
        let muxers = "File formats:\n D. = Demuxing\n --\n  E mov,mp4  QuickTime\n  E ogg   Ogg\n";
        assert_eq!(listed_names(muxers), ["mov", "mp4", "ogg"]);
    }

    /// A temporary file with the given bytes, for a key that reads metadata.
    fn scratch(name: &str, bytes: &[u8]) -> (PathBuf, std::fs::Metadata) {
        let dir = std::env::temp_dir().join("frameplayer-prepare-keys");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        let meta = std::fs::metadata(&path).unwrap();
        (path, meta)
    }

    /// The prepared copy is found again by this key, and a stale hit is silent:
    /// the television plays a copy made with another audio track, or the
    /// original audio a receiver cannot decode, and nothing says so. So
    /// everything that changes the output changes the key — the track, the
    /// transcode, the source itself — and nothing else does.
    #[test]
    fn prepare_key_changes_with_what_changes_the_copy() {
        let (path, meta) = scratch("film.mkv", b"one");
        let key = prepare_key(&path, &meta, 1, false);
        assert_eq!(key, prepare_key(&path, &meta, 1, false));
        assert_ne!(key, prepare_key(&path, &meta, 2, false));
        assert_ne!(key, prepare_key(&path, &meta, 1, true));
        assert_ne!(key, prepare_key(&path.with_file_name("other.mkv"), &meta, 1, false));
        // The same path holding another file — a season re-downloaded in place.
        let (_, longer) = scratch("film.mkv", b"one more");
        assert_ne!(key, prepare_key(&path, &longer, 1, false));
        let _ = std::fs::remove_file(&path);
    }

    /// The multi-track copy's key: the plan and every external file in it.
    /// A subtitle added beside the film, or edited, is a different copy.
    #[test]
    fn tracks_key_follows_the_plan_and_the_external_files() {
        let (src, meta) = scratch("show.mkv", b"video");
        let (srt, _) = scratch("show.ru.srt", b"1");
        let audio = vec![TrackSource { file: None, index: 0, lang: Some("ru".into()), title: None, transcode: false, channels: 2 }];
        let sub = TrackSource { file: Some(srt.to_string_lossy().into_owned()), index: 0, lang: Some("ru".into()), title: None, transcode: false, channels: 0 };

        let bare = tracks_key(&src, &meta, &audio, &[], false);
        let with_sub = tracks_key(&src, &meta, &audio, std::slice::from_ref(&sub), false);
        assert_eq!(bare, tracks_key(&src, &meta, &audio, &[], false));
        assert_ne!(bare, with_sub);
        assert_ne!(bare, tracks_key(&src, &meta, &audio, &[], true));
        let mut eac3 = audio.clone();
        eac3[0].transcode = true;
        assert_ne!(bare, tracks_key(&src, &meta, &eac3, &[], false));
        // A track moved from the audio list to the subtitle list is another plan.
        assert_ne!(
            tracks_key(&src, &meta, &[audio[0].clone(), audio[0].clone()], &[], false),
            tracks_key(&src, &meta, &audio, std::slice::from_ref(&audio[0]), false),
        );

        std::fs::write(&srt, b"1 edited").unwrap();
        assert_ne!(with_sub, tracks_key(&src, &meta, &audio, std::slice::from_ref(&sub), false));

        // Never mistaken for a single-track copy's key in the same cache.
        assert!(bare.starts_with('t'));
        assert_ne!(bare, prepare_key(&src, &meta, -1, false));
        let _ = std::fs::remove_file(&src);
        let _ = std::fs::remove_file(&srt);
    }
}
