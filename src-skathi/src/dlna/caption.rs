//! An external subtitle sent along with a load, registered on the casting server beside the video.

use std::sync::Arc;

/// What the renderer is handed for an external subtitle, and whether it is a copy we made (`true`).
/// SubRip and SAMI go byte for byte; other text (ASS, WebVTT, MicroDVD…) is turned into SubRip, which
/// every renderer that takes a subtitle reads. The copy lives in the casting cache under a name that
/// says nothing about the file, and only for the session: it holds what a private file contains.
async fn caption_file(cast_service: &Arc<crate::cast::CastService>, sub: &std::path::Path) -> Option<(std::path::PathBuf, bool)> {
    if !sub.is_file() {
        return None;
    }
    let ext = sub.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if matches!(ext.as_str(), "srt" | "smi" | "sami") {
        return Some((sub.to_path_buf(), false));
    }
    let ffmpeg = crate::cast::ffmpeg_bin()?;
    let dir = caption_dir(cast_service);
    std::fs::create_dir_all(&dir).ok()?;
    let out = dir.join(format!("{}.srt", caption_key(sub)));
    if out.is_file() {
        return Some((out, true));
    }
    // One session's worth at a time, except the copy the current registration serves, which a newer
    // load may have made while this one was still on its way.
    crate::cast::clear_unregistered_captions(cast_service, &dir);
    let src = sub.to_path_buf();
    let target = out.clone();
    let made = crate::net_runtime::spawn_blocking(move || {
        let partial = target.with_extension("part.srt");
        let mut cmd = crate::cast::ffmpeg_command(&ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(&src)
            // `text`, not `srt`: the SubRip encoder carries an ASS style over as `<font size="20">`,
            // which a television draws as it likes or prints as written.
            .args(["-map", "0:s:0", "-c:s", "text", "-f", "srt"])
            .arg(&partial)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());
        let output = cmd.output().ok()?;
        if !output.status.success() {
            eprintln!(
                "[dlna] subtitle conversion failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
            let _ = std::fs::remove_file(&partial);
            return None;
        }
        std::fs::rename(&partial, &target).ok()
    })
    .await
    .ok()
    .flatten();
    made.map(|_| (out, true))
}

fn caption_dir(cast_service: &Arc<crate::cast::CastService>) -> std::path::PathBuf {
    cast_service.cache_dir().join(crate::cast::CAPTION_DIR)
}

/// The source's identity: path, size, mtime.
fn caption_key(path: &std::path::Path) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.to_string_lossy().hash(&mut h);
    if let Ok(meta) = std::fs::metadata(path) {
        meta.len().hash(&mut h);
        if let Ok(d) = meta.modified().map(|m| m.duration_since(std::time::UNIX_EPOCH)) {
            d.map(|d| d.as_secs()).unwrap_or(0).hash(&mut h);
        }
    }
    format!("{:016x}", h.finish())
}

/// The subtitle beside the registration that was just made, if it can be sent: its URL and type.
pub(super) async fn attach_subtitle(
    cast_service: &Arc<crate::cast::CastService>,
    subtitle: Option<String>,
    video: &str,
) -> Option<(String, &'static str)> {
    let made = match subtitle {
        Some(sub) => caption_file(cast_service, std::path::Path::new(&sub)).await,
        None => None,
    };
    // This load's registration replaced the one before and the copy that one may have sent. A load
    // that made a copy cleared the folder then; otherwise it is emptied here, except of the copy the
    // current registration serves, which may be a newer load's.
    if !made.as_ref().is_some_and(|(_, owned)| *owned) {
        crate::cast::clear_unregistered_captions(cast_service, &caption_dir(cast_service));
    }
    let (file, owned) = made?;
    let Some(url) = crate::cast::attach_caption(cast_service, &file, owned, video) else {
        // The registration it was for was replaced meanwhile: the copy goes too, unless the newer
        // one serves this very file.
        if owned {
            crate::cast::forget_unattached_caption(cast_service, &file);
        }
        return None;
    };
    Some((url, crate::cast::caption_mime(&file)))
}
