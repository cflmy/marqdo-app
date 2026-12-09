//! Tauri build glue.
//!
//! The product version is owned by `packages/marqdo/harness/package.json`; it
//! is embedded here only as a diagnostic (`--version`) value. The bundle
//! version is supplied by `scripts/tauri/build-linux.sh` through `--config`,
//! so there is no second version authority to maintain.
use std::{env, fs, path::Path};

fn main() {
    let manifest = Path::new("../packages/marqdo/harness/package.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let text = fs::read_to_string(manifest).expect("read packages/marqdo/harness/package.json");
    let version = text
        .split("\"version\"")
        .nth(1)
        .and_then(|rest| rest.split('"').nth(1))
        .expect("product manifest has no version");
    assert!(!version.is_empty(), "product version is empty");
    println!("cargo:rustc-env=MQDH_PRODUCT_VERSION={version}");
    let hostVersionPath = Path::new("host-version.json");
    println!("cargo:rerun-if-changed={}", hostVersionPath.display());
    let hostVersion = fs::read_to_string(hostVersionPath)
        .ok()
        .and_then(|text| {
            text.split("\"version\"")
                .nth(1)
                .and_then(|rest| rest.split('"').nth(1))
                .map(str::to_string)
        })
        .unwrap_or_else(|| version.to_string());
    assert!(!hostVersion.is_empty(), "host version is empty");
    println!("cargo:rustc-env=MQDH_HOST_VERSION={hostVersion}");
    if let Ok(source) = env::var("MQDH_SOURCE_SHA") {
        println!("cargo:rustc-env=MQDH_EMBEDDED_SOURCE_SHA={source}");
    }
    let runtime = Path::new("runtime-dependency.json");
    println!("cargo:rerun-if-changed={}", runtime.display());
    if let Ok(descriptor) = fs::read_to_string(runtime) {
        println!("cargo:rustc-env=MQDH_RUNTIME_DEPENDENCY={}", descriptor.trim());
    }
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    let attributes = tauri_build::Attributes::new().windows_attributes(
        tauri_build::WindowsAttributes::new().window_icon_path("icons/icon.ico"),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
