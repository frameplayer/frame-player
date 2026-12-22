fn main() {
    println!("cargo:rerun-if-changed=src/macos/engine.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    cc::Build::new().file("src/macos/engine.m").flag("-fobjc-arc").flag("-Wall").flag("-Werror").flag("-mmacosx-version-min=15.0").compile("neural_macos");
    for fw in ["CoreML", "Metal", "CoreVideo", "Foundation", "IOSurface"] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
}
