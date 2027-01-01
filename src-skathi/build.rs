// Per platform: what the skathi crate cannot add to an executable it does not own, and our own
// native pieces.
fn main() {
    // Skathi reports the linker arguments its executable needs (macOS: -ObjC, the Swift rpath, weak
    // JSC symbols; Windows: the 8 MiB stack, the ICF rule).
    for arg in std::env::var("DEP_SKATHI_LINK_ARGS").unwrap_or_default().split_whitespace() {
        println!("cargo:rustc-link-arg={arg}");
    }
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => macos(),
        Ok("windows") => windows(),
        _ => {}
    }
}

fn macos() {
    for fw in ["OpenGL", "IOSurface", "Metal", "AppKit", "QuartzCore", "CoreGraphics", "CoreFoundation", "CoreVideo"] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
    // A development build finds the thumbnail decoder's FFmpeg by an rpath to the directory
    // FFMPEG_DIR's links point into.
    println!("cargo:rerun-if-env-changed=FFMPEG_DIR");
    if let Ok(dir) = std::env::var("FFMPEG_DIR") {
        let link = std::path::Path::new(&dir).join("lib/libavutil.dylib");
        if let Some(lib) = std::fs::canonicalize(&link).ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
            println!("cargo:rustc-link-arg=-Wl,-rpath,{}", lib.display());
        }
    }
    // Fullscreen's one path and its custom transition (fullscreen.rs).
    println!("cargo:rerun-if-changed=src/macos/fullscreen.m");
    cc::Build::new().file("src/macos/fullscreen.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_fullscreen");
    // The mini player's way in and out, animated (morph.rs).
    println!("cargo:rerun-if-changed=src/macos/morph.m");
    cc::Build::new().file("src/macos/morph.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_morph");
    // The blur of the mini player's way into its tab and back (way_blur.m).
    println!("cargo:rerun-if-changed=src/macos/way_blur.m");
    cc::Build::new().file("src/macos/way_blur.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_way_blur");
    // The mini player moved by hand (mini_drag.m).
    println!("cargo:rerun-if-changed=src/macos/mini_drag.m");
    cc::Build::new().file("src/macos/mini_drag.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_mini_drag");
    // The Wi-Fi link's rate and signal, while casting (net_route.rs).
    println!("cargo:rerun-if-changed=src/macos/wifi.m");
    cc::Build::new().file("src/macos/wifi.m").flag("-fobjc-arc").compile("fp_wifi");
    println!("cargo:rustc-link-lib=framework=CoreWLAN");
    // The window's corners (corners.m).
    println!("cargo:rerun-if-changed=src/macos/corners.m");
    cc::Build::new().file("src/macos/corners.m").flag("-fobjc-arc").compile("fp_corners");
    // The mini player's resize cursor while another application is active (edges.m).
    println!("cargo:rerun-if-changed=src/macos/edges.m");
    cc::Build::new().file("src/macos/edges.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_edges");
    // FPUI_GLASS_STATS=1: the present command buffers' GPU time and the presented-time gaps (glass.rs).
    println!("cargo:rerun-if-changed=src/macos/present_stats.m");
    cc::Build::new().file("src/macos/present_stats.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_present_stats");
    // glass2 part C: mpv's drawable as a Skathi backdrop source (backdrop.rs).
    println!("cargo:rerun-if-changed=src/macos/backdrop.m");
    cc::Build::new().file("src/macos/backdrop.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_backdrop");
    println!("cargo:rustc-link-lib=framework=IOSurface");
    // glass3: video latency against mpv's intended time (mpv.rs `bench`).
    println!("cargo:rerun-if-changed=src/macos/bench.m");
    cc::Build::new().file("src/macos/bench.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_bench");
    // A trackpad pinch is the window's size (pinch.rs).
    println!("cargo:rerun-if-changed=src/macos/pinch.m");
    cc::Build::new().file("src/macos/pinch.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_pinch");
    // FPUI_PTR_TEST=1: the pointer fed in process and the window's cursor read back (ptrtest.m).
    println!("cargo:rerun-if-changed=src/macos/ptrtest.m");
    cc::Build::new().file("src/macos/ptrtest.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_ptrtest");
    // AirPlay: the player, the route picker over the cast button, the detector (macos/airplay.rs).
    println!("cargo:rerun-if-changed=src/macos/airplay.m");
    cc::Build::new().file("src/macos/airplay.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_airplay");
    for fw in ["AVFoundation", "AVKit", "CoreMedia", "SystemConfiguration"] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
    println!("cargo:rerun-if-changed=src/macos/app_menu.m");
    cc::Build::new().file("src/macos/app_menu.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_app_menu");
    // The default app for the player's file types (default_app.rs).
    println!("cargo:rerun-if-changed=src/macos/default_app.m");
    cc::Build::new().file("src/macos/default_app.m").flag("-fobjc-arc").compile("fp_default_app");
    println!("cargo:rustc-link-lib=framework=UniformTypeIdentifiers");
    // The verbose log's view of activation and presses while a context menu is open (menu_watch.rs).
    println!("cargo:rerun-if-changed=src/macos/menu_watch.m");
    cc::Build::new().file("src/macos/menu_watch.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_menu_watch");
    println!("cargo:rerun-if-changed=src/macos/quit.m");
    cc::Build::new().file("src/macos/quit.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_quit");
    // The overlay's un-premultiply pass (Metal compute between mpv's release and Skathi's copy).
    println!("cargo:rerun-if-changed=src/macos/unpremul.m");
    cc::Build::new()
        .file("src/macos/unpremul.m")
        .flag("-fobjc-arc")
        .flag("-fmodules")
        .compile("fp_unpremul");
    // The scrub engine's picture (scrub.rs).
    println!("cargo:rerun-if-changed=src/macos/scrub.m");
    cc::Build::new().file("src/macos/scrub.m").flag("-fobjc-arc").flag("-Wno-unused-parameter").compile("fp_scrub");
    // The host's own Metal kernels, compiled here rather than at start, for the oldest macOS the app runs on:
    // a library built for a newer one is refused there.
    println!("cargo:rerun-if-changed=src/macos/metal_library.m");
    cc::Build::new().file("src/macos/metal_library.m").flag("-fobjc-arc").compile("fp_metal_library");
    println!("cargo:rerun-if-changed=src/macos/kernels.metal");
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    let floor = std::env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "15.0".into());
    let lib = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("kernels.metallib");
    let built = std::process::Command::new("xcrun")
        .args(["-sdk", "macosx", "metal", &format!("-mmacosx-version-min={floor}"), "src/macos/kernels.metal", "-o"])
        .arg(&lib)
        .status();
    assert!(
        built.is_ok_and(|s| s.success()),
        "src/macos/kernels.metal did not compile; Xcode 26 ships the Metal toolchain apart: xcodebuild -downloadComponent MetalToolchain"
    );
}

fn windows() {
    // The host's own D3D11 passes, compiled here rather than at their first use.
    for (file, pass) in [("src/windows/unpremul.hlsl", "unpremul"), ("src/windows/picture.hlsl", "picture")] {
        println!("cargo:rerun-if-changed={file}");
        let source = std::fs::read(file).unwrap();
        for entry in ["vs", "ps"] {
            let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join(format!("{pass}.{entry}.dxbc"));
            std::fs::write(out, hlsl(&source, file, entry)).unwrap();
        }
    }
    // The manifest with Common Controls 6, without which Windows refuses to start the exe.
    if let Ok(dir) = std::env::var("DEP_SKATHI_WINDOWS_RESOURCES") {
        let rc = std::path::Path::new(&dir).join("gpui.rc");
        embed_resource::compile(rc, embed_resource::ParamsIncludeDirs([&dir]))
            .manifest_required()
            .unwrap();
    }
    // The exe's icon: icons/icon.ico, this folder's own copy.
    println!("cargo:rerun-if-changed=src/windows/app.rc");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    embed_resource::compile("src/windows/app.rc", embed_resource::ParamsIncludeDirs(["icons"]))
        .manifest_optional()
        .unwrap();
}

/// One entry point of `source` as shader model 5 bytecode, by the system's own compiler.
#[cfg(windows)]
fn hlsl(source: &[u8], file: &str, entry: &str) -> Vec<u8> {
    use windows::Win32::Graphics::Direct3D::{Fxc, ID3DBlob};
    use windows::core::PCSTR;
    let (name, target) = (format!("{entry}\0"), format!("{entry}_5_0\0"));
    let bytes = |b: &ID3DBlob| unsafe { std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec() };
    let (mut code, mut errors) = (None, None);
    let built = unsafe {
        Fxc::D3DCompile(
            source.as_ptr().cast(),
            source.len(),
            PCSTR::null(),
            None,
            None,
            PCSTR(name.as_ptr()),
            PCSTR(target.as_ptr()),
            Fxc::D3DCOMPILE_OPTIMIZATION_LEVEL3,
            0,
            &mut code,
            Some(&mut errors),
        )
    };
    match (built, code) {
        (Ok(()), Some(code)) => bytes(&code),
        (e, _) => panic!("{file}, {entry}: {e:?} {}", errors.as_ref().map(|b| String::from_utf8_lossy(&bytes(b)).into_owned()).unwrap_or_default()),
    }
}

#[cfg(not(windows))]
fn hlsl(_source: &[u8], file: &str, _entry: &str) -> Vec<u8> {
    panic!("{file}: the Windows host is built on Windows")
}
