fn main() {
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => link_libmpv(),
        Ok("android") => link_android_libraries(),
        _ => {}
    }
    tauri_build::build()
}

/// Android loads libmpv and FFmpeg from the APK; scripts/android-libs/build.sh puts them in resources/bin/android.
fn link_android_libraries() {
    let root = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let abi = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64-v8a",
        Ok("x86_64") => "x86_64",
        other => panic!("there is no libmpv build for {other:?}"),
    };
    let libraries = root.join("resources/bin/android").join(abi);
    println!("cargo:rerun-if-changed={}", libraries.display());
    if !libraries.join("libmpv.so").is_file() {
        panic!("libmpv for {abi} is missing: run scripts/android-libs/build.sh first");
    }
    println!("cargo:rustc-link-search=native={}", libraries.display());
    // NDK 27 aligns to 4 KB by itself, and Android 15 devices may use 16 KB memory pages.
    println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
}

/// macOS plays through libmpv inside the app: compile the video layer and link the pinned LGPL libmpv
/// that `npm run prepare:libmpv` puts in resources/bin/libmpv.
fn link_libmpv() {
    let root = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let libmpv = root.join("resources/bin/libmpv");
    let lib = libmpv.join("lib");
    println!("cargo:rerun-if-changed=src/mpv/macos_video.m");
    println!("cargo:rerun-if-changed=resources/bin/libmpv/version.txt");
    if !lib.join("libmpv.dylib").is_file() {
        panic!("libmpv is missing: run `npm run prepare:libmpv` first");
    }

    cc::Build::new()
        .file("src/mpv/macos_video.m")
        .include(libmpv.join("include"))
        .flag("-fobjc-arc")
        .define("GL_SILENCE_DEPRECATION", None)
        .compile("kinuza_video");

    println!("cargo:rustc-link-search=native={}", lib.display());
    for framework in ["AppKit", "QuartzCore", "OpenGL", "IOKit"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    // The bundle carries the dylibs in Contents/Frameworks; debug builds run straight from target/ and use the downloaded copy.
    println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
    if std::env::var("PROFILE").as_deref() == Ok("debug") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,{}", lib.display());
    }
}
