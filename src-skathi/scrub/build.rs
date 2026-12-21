// The system frameworks, and the FFmpeg the player links (FFMPEG_DIR) found at run time by its path.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    for fw in ["VideoToolbox", "CoreMedia", "CoreVideo", "CoreFoundation"] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
    println!("cargo:rerun-if-env-changed=FFMPEG_DIR");
    if let Ok(dir) = std::env::var("FFMPEG_DIR") {
        let link = std::path::Path::new(&dir).join("lib/libavutil.dylib");
        if let Some(lib) = std::fs::canonicalize(link).ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
            println!("cargo:rustc-link-arg=-Wl,-rpath,{}", lib.display());
        }
    }
}
