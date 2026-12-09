//! The active application + Node combination under `MQDH_INSTALL_ROOT`.
//!
//! The desktop host starts the verified combination the updater committed, not
//! whatever an embedded installer descriptor names. Every path is resolved
//! under the install root and checked after canonicalization, so a corrupted
//! pointer or a symlink escape cannot choose an arbitrary executable. The
//! embedded descriptor remains the first-install and recovery seed only.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Active pointer schema id.
const APP_CURRENT_SCHEMA: &str = "marqdo.mqdh.app-current";
/// Active pointer schema revision.
const APP_CURRENT_SCHEMA_VERSION: u32 = 1;

/// One immutable Node runtime layer identity.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct NodeLayerIdentity {
    pub version: String,
    pub target: String,
    pub sha256: String,
    pub install_id: String,
}

/// The active application + Node pointer, as written by the updater and seed install.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct CurrentPointer {
    schema: String,
    schema_version: u32,
    version: String,
    install_id: String,
    source_sha: String,
    #[serde(default)]
    node: Option<NodeLayerIdentity>,
    #[serde(default)]
    plan_id: Option<String>,
    #[serde(default)]
    previous: Option<String>,
    #[serde(default)]
    previous_version: Option<String>,
    #[serde(default)]
    previous_node: Option<NodeLayerIdentity>,
    updated_at: String,
}

/// One usable active combination.
#[derive(Debug)]
pub(super) struct ActiveApp {
    pub tree: PathBuf,
    pub node: PathBuf,
}

/// Resolve `MQDH_INSTALL_ROOT` with the same precedence as the product launcher.
pub(super) fn install_root() -> PathBuf {
    if let Some(value) = std::env::var_os("MQDH_INSTALL_ROOT") {
        if !value.is_empty() {
            return PathBuf::from(value);
        }
    }
    #[cfg(windows)]
    {
        if let Some(value) = std::env::var_os("LOCALAPPDATA") {
            if !value.is_empty() {
                return PathBuf::from(value).join("MQDH");
            }
        }
        if let Some(home) = dirs::home_dir() {
            return home.join("AppData").join("Local").join("MQDH");
        }
    }
    if let Some(home) = dirs::home_dir() {
        return home.join(".local").join("opt").join("mqdh");
    }
    PathBuf::from("mqdh")
}

fn is_safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && !value.contains("..")
        && !value.contains('/')
        && !value.contains('\\')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && value.as_bytes()[0].is_ascii_alphanumeric()
}

fn is_source_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_node_identity(identity: &NodeLayerIdentity) -> bool {
    !identity.version.is_empty()
        && identity.version.len() <= 64
        && identity.version.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
        && !identity.version.contains("..")
        && !identity.target.is_empty()
        && identity.target.len() <= 64
        && identity.target.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-'))
        && identity.sha256.len() == 64
        && identity.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        && is_safe_id(&identity.install_id)
        && identity.install_id == format!(
            "node-{}-{}-{}",
            identity.version,
            identity.target,
            &identity.sha256[..12]
        )
}

/// Whether `target` is an existing path whose canonical location stays under `root`.
fn canonical_within(root: &Path, target: &Path) -> Result<PathBuf, String> {
    let canonical_root = fs::canonicalize(root)
        .map_err(|error| format!("cannot resolve {}: {error}", root.display()))?;
    let canonical = fs::canonicalize(target)
        .map_err(|error| format!("cannot resolve {}: {error}", target.display()))?;
    if !canonical.starts_with(&canonical_root) {
        return Err(format!(
            "{} escapes {} after resolving links",
            target.display(),
            canonical_root.display()
        ));
    }
    Ok(canonical)
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

fn node_binary(layer: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let direct = layer.join(name);
    if is_executable(&direct) {
        return Some(direct);
    }
    let nested = layer.join("runtime").join(name);
    is_executable(&nested).then_some(nested)
}

fn usable(tree: &Path, node: Option<&Path>) -> bool {
    tree.join("scripts").join("mqdh.mjs").is_file() && node.is_some_and(is_executable)
}

fn read_pointer(root: &Path) -> Result<CurrentPointer, String> {
    let path = root.join("current.json");
    let text = fs::read_to_string(&path)
        .map_err(|error| format!("no active application pointer at {}: {error}", path.display()))?;
    let pointer: CurrentPointer = serde_json::from_str(&text)
        .map_err(|error| format!("invalid active application pointer: {error}"))?;
    if pointer.schema != APP_CURRENT_SCHEMA || pointer.schema_version != APP_CURRENT_SCHEMA_VERSION {
        return Err("unsupported active application pointer schema".to_string());
    }
    if pointer.version.trim().is_empty() || !is_safe_id(&pointer.install_id) {
        return Err("active application pointer has an invalid version or install id".to_string());
    }
    if !is_source_sha(&pointer.source_sha) {
        return Err("active application pointer has an invalid source SHA".to_string());
    }
    if let Some(node) = &pointer.node {
        if !is_node_identity(node) {
            return Err("active application pointer has an invalid Node identity".to_string());
        }
    }
    if let Some(previous) = &pointer.previous {
        if !is_safe_id(previous) {
            return Err("active application pointer has an invalid previous id".to_string());
        }
    }
    if let Some(previous_node) = &pointer.previous_node {
        if !is_node_identity(previous_node) {
            return Err("active application pointer has an invalid previous Node identity".to_string());
        }
    }
    Ok(pointer)
}

fn resolve_one(root: &Path, install_id: &str, node: Option<&NodeLayerIdentity>) -> Result<ActiveApp, String> {
    if !is_safe_id(install_id) {
        return Err(format!("unsafe application install id: {install_id}"));
    }
    let app = canonical_within(&root.join("versions"), &root.join("versions").join(install_id))?;
    if !app.join("scripts").join("mqdh.mjs").is_file() {
        return Err(format!("application tree {} has no launcher", app.display()));
    }
    let Some(identity) = node else {
        return Err("the active application pointer names no verified Node layer".to_string());
    };
    if !is_node_identity(identity) {
        return Err("the active application pointer has an invalid Node identity".to_string());
    }
    let layer = canonical_within(&root.join("node"), &root.join("node").join(&identity.install_id))?;
    let binary = node_binary(&layer).ok_or_else(|| format!("Node layer {} has no executable", layer.display()))?;
    let binary = canonical_within(&layer, &binary)?;
    if !usable(&app, Some(&binary)) {
        return Err(format!("application or Node layer is incomplete: {}", app.display()));
    }
    Ok(ActiveApp { tree: app, node: binary })
}

/// Resolve the committed combination, falling back to the previous one.
pub(super) fn resolve_active(root: &Path) -> Result<ActiveApp, String> {
    let pointer = read_pointer(root)?;
    match resolve_one(root, &pointer.install_id, pointer.node.as_ref()) {
        Ok(active) => return Ok(active),
        Err(active_error) => {
            let Some(previous) = pointer.previous.as_deref() else {
                return Err(active_error);
            };
            match resolve_one(root, previous, pointer.previous_node.as_ref()) {
                Ok(active) => Ok(active),
                Err(previous_error) => Err(format!("{active_error}; previous: {previous_error}")),
            }
        }
    }
}

/// A verified legacy tree under `MQDH_HOME/runtime`, used once for migration.
pub(super) fn legacy_home_tree(home: &Path) -> Option<ActiveApp> {
    let entries = fs::read_dir(home.join("runtime")).ok()?;
    let mut candidates: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.path().is_dir())
        .filter(|entry| entry.path().join("scripts").join("mqdh.mjs").is_file())
        .map(|entry| entry.path())
        .collect();
    candidates.sort();
    candidates.reverse();
    for tree in candidates {
        if let Some(node) = node_binary(&tree.join("runtime")) {
            if usable(&tree, Some(&node)) {
                return Some(ActiveApp { tree, node });
            }
        }
    }
    None
}

/// Commit the seed installation as the active pointer.
pub(super) fn commit_pointer(
    root: &Path,
    tree: &Path,
    node: &Path,
    dependency: Option<&crate::runtime::RuntimeDependency>,
) -> Result<(), String> {
    let install_id = tree
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "seed application tree has no install id".to_string())?
        .to_string();
    if !is_safe_id(&install_id) {
        return Err(format!("unsafe seed application install id: {install_id}"));
    }
    let package = tree.join("packages").join("marqdo").join("harness").join("package.json");
    let text = fs::read_to_string(&package)
        .map_err(|error| format!("cannot read {}: {error}", package.display()))?;
    let manifest: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("invalid {}: {error}", package.display()))?;
    let version = manifest
        .get("version")
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "seed package has no version".to_string())?;
    let source_sha = fs::read_to_string(tree.join("SOURCE_SHA"))
        .map_err(|error| format!("cannot read SOURCE_SHA: {error}"))?
        .trim()
        .to_string();
    if !is_source_sha(&source_sha) {
        return Err("seed application has an invalid SOURCE_SHA".to_string());
    }
    let node_identity = match dependency.and_then(|value| value.node.as_ref()) {
        Some(node_dep) => {
            let sha256 = node_dep.archive.sha256.to_ascii_lowercase();
            if sha256.len() != 64 {
                return Err("seed descriptor Node SHA-256 is invalid".to_string());
            }
            let target = dependency
                .and_then(|value| value.target.clone())
                .ok_or_else(|| "seed descriptor has no target".to_string())?;
            let version = node_dep.version.trim_start_matches('v').to_string();
            let identity = NodeLayerIdentity {
                version: version.clone(),
                target: target.clone(),
                install_id: format!("node-{version}-{target}-{}", &sha256[..12]),
                sha256,
            };
            if !is_node_identity(&identity) {
                return Err("seed descriptor has an invalid Node identity".to_string());
            }
            Some(identity)
        }
        None => None,
    };
    if node_identity.is_some() && !node.is_file() {
        return Err("seed Node binary is missing".to_string());
    }
    let pointer = CurrentPointer {
        schema: APP_CURRENT_SCHEMA.to_string(),
        schema_version: APP_CURRENT_SCHEMA_VERSION,
        version: version.to_string(),
        install_id,
        source_sha,
        node: node_identity,
        plan_id: None,
        previous: None,
        previous_version: None,
        previous_node: None,
        updated_at: iso_now(),
    };
    let text = serde_json::to_string_pretty(&pointer).map_err(|error| error.to_string())?;
    write_atomic(&root.join("current.json"), format!("{text}\n").as_bytes())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("cannot create {}: {error}", parent.display()))?;
    }
    let temporary = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temporary, bytes).map_err(|error| format!("cannot write {}: {error}", temporary.display()))?;
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("cannot replace {}: {error}", path.display())
    })
}

/// UTC timestamp in RFC 3339 form without a date-time dependency.
fn iso_now() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let days = (seconds / 86_400) as i64;
    let time = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        time / 3600,
        (time % 3600) / 60,
        time % 60
    )
}

/// Convert days since 1970-01-01 to a Gregorian date.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mqdh-install-state-{label}-{unique}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn executable(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::write(path, b"#!/bin/sh\nexit 0\n").unwrap();
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).unwrap();
    }

    #[cfg(not(unix))]
    fn executable(path: &Path) {
        fs::write(path, b"stub").unwrap();
    }

    fn write_pointer(root: &Path, install_id: &str, node: Option<NodeLayerIdentity>) {
        let pointer = CurrentPointer {
            schema: APP_CURRENT_SCHEMA.to_string(),
            schema_version: APP_CURRENT_SCHEMA_VERSION,
            version: "1.0.0".to_string(),
            install_id: install_id.to_string(),
            source_sha: "a".repeat(40),
            node,
            plan_id: None,
            previous: None,
            previous_version: None,
            previous_node: None,
            updated_at: iso_now(),
        };
        fs::write(
            root.join("current.json"),
            serde_json::to_string_pretty(&pointer).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn resolves_the_committed_application_and_node_layers() {
        let root = temp_dir("active");
        let app = root.join("versions").join("1.0.0-abcdef123456");
        fs::create_dir_all(app.join("scripts")).unwrap();
        fs::write(app.join("scripts/mqdh.mjs"), b"// app").unwrap();
        let sha = "b".repeat(64);
        let identity = NodeLayerIdentity {
            version: "24.22.3".to_string(),
            target: "x86_64-unknown-linux-gnu".to_string(),
            sha256: sha.clone(),
            install_id: format!("node-24.22.3-x86_64-unknown-linux-gnu-{}", &sha[..12]),
        };
        let layer = root.join("node").join(&identity.install_id);
        fs::create_dir_all(&layer).unwrap();
        executable(&layer.join(if cfg!(windows) { "node.exe" } else { "node" }));
        write_pointer(&root, "1.0.0-abcdef123456", Some(identity.clone()));

        let active = resolve_active(&root).unwrap();
        assert_eq!(active.tree, app.canonicalize().unwrap());
        assert!(active.node.is_file());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_pointer_that_escapes_the_install_root() {
        let root = temp_dir("escape");
        let outside = temp_dir("outside");
        fs::create_dir_all(outside.join("scripts")).unwrap();
        fs::write(outside.join("scripts/mqdh.mjs"), b"// outside").unwrap();
        fs::create_dir_all(root.join("versions")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("versions").join("evil")).unwrap();
        write_pointer(&root, "evil", None);

        let error = resolve_active(&root).unwrap_err();
        assert!(error.contains("escapes"), "unexpected error: {error}");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn rejects_an_unsafe_install_id() {
        let root = temp_dir("unsafe");
        write_pointer(&root, "../escape", None);
        assert!(resolve_active(&root).unwrap_err().contains("invalid version or install id"));
        let _ = fs::remove_dir_all(&root);
    }
}
