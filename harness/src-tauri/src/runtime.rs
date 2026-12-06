use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{log_line, VERSION};

/// Unified progress event sent from the desktop shell to the startup view.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StartupProgress {
    pub phase: &'static str,
    pub label: String,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl StartupProgress {
    pub(super) fn running(phase: &'static str, label: impl Into<String>) -> Self {
        Self {
            phase,
            label: label.into(),
            state: "running",
            unit: None,
            current: None,
            total: None,
            detail: None,
        }
    }

    pub(super) fn measured(
        phase: &'static str,
        label: impl Into<String>,
        unit: &'static str,
        current: u64,
        total: Option<u64>,
    ) -> Self {
        Self {
            phase,
            label: label.into(),
            state: "running",
            unit: Some(unit),
            current: Some(current),
            total,
            detail: None,
        }
    }

    pub(super) fn done(phase: &'static str, label: impl Into<String>) -> Self {
        Self {
            phase,
            label: label.into(),
            state: "done",
            unit: None,
            current: None,
            total: None,
            detail: None,
        }
    }

    pub(super) fn degraded(
        phase: &'static str,
        label: impl Into<String>,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            phase,
            label: label.into(),
            state: "degraded",
            unit: None,
            current: None,
            total: None,
            detail: Some(detail.into()),
        }
    }
}

#[derive(serde::Deserialize)]
struct BootstrapProgress {
    phase: String,
    transfer: Option<BootstrapTransfer>,
    error: Option<String>,
}

#[derive(serde::Deserialize)]
struct BootstrapTransfer {
    received: u64,
    total: Option<u64>,
}

/// The build embeds exactly one dependency for the installer’s platform.
#[derive(serde::Deserialize)]
pub(super) struct RuntimeDependency {
    url: String,
    sha256: String,
    bytes: u64,
}

impl RuntimeDependency {
    pub(super) fn parse(value: &str) -> Result<Self, String> {
        let mut dependency: Self = serde_json::from_str(value)
            .map_err(|error| format!("invalid MQDH runtime descriptor: {error}"))?;
        dependency.sha256 = dependency.sha256.trim().to_ascii_lowercase();
        if dependency.sha256.len() != 64
            || !dependency
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
            || dependency.bytes == 0
            || !dependency
                .url
                .starts_with("https://github.com/cflmy/marqdo-app/releases/download/")
        {
            return Err("invalid MQDH dependency URL, size or SHA-256".to_string());
        }
        Ok(dependency)
    }
}

fn verify_runtime_archive(
    path: &Path,
    dependency: &RuntimeDependency,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    let mut file =
        fs::File::open(path).map_err(|error| format!("cannot read MQDH dependency: {error}"))?;
    let bytes = file.metadata().map_err(|error| error.to_string())?.len();
    if bytes != dependency.bytes {
        return Err(format!(
            "MQDH dependency size mismatch: expected {}, got {bytes}",
            dependency.bytes
        ));
    }
    let mut hash = Sha256::new();
    let mut chunk = [0_u8; 64 * 1024];
    let mut verified: u64 = 0;
    let mut last_emit = Instant::now();
    on_status(StartupProgress::measured(
        "verify",
        "正在校验安装文件…",
        "bytes",
        0,
        Some(bytes),
    ));
    loop {
        let count = file
            .read(&mut chunk)
            .map_err(|error| format!("cannot hash MQDH dependency: {error}"))?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
        verified = verified.saturating_add(count as u64);
        if last_emit.elapsed() >= Duration::from_millis(80) {
            last_emit = Instant::now();
            on_status(StartupProgress::measured(
                "verify",
                "正在校验安装文件…",
                "bytes",
                verified,
                Some(bytes),
            ));
        }
    }
    on_status(StartupProgress::measured(
        "verify",
        "正在校验安装文件…",
        "bytes",
        verified,
        Some(bytes),
    ));
    let actual = hash.finalize();
    let digest: String = actual.iter().map(|byte| format!("{byte:02x}")).collect();
    if digest != dependency.sha256 {
        return Err("MQDH dependency SHA-256 mismatch".to_string());
    }
    on_status(StartupProgress::done("verify", "校验安装文件"));
    Ok(())
}

fn download_runtime(
    dependency: &RuntimeDependency,
    path: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    let executable = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(executable);
    cmd.args([
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-redirs",
        "8",
        "--connect-timeout",
        "20",
        "--max-time",
        "1800",
        "--speed-limit",
        "10240",
        "--speed-time",
        "60",
        "--retry",
        "3",
        "--retry-max-time",
        "1800",
        "--max-filesize",
    ])
    .arg(dependency.bytes.to_string())
    .arg("--output")
    .arg(path)
    .arg(&dependency.url)
    .stdin(Stdio::null())
    .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let report = |received| {
        on_status(StartupProgress::measured(
            "download",
            "正在下载运行依赖…",
            "bytes",
            received,
            Some(dependency.bytes),
        ))
    };
    report(0);
    let mut child = cmd
        .spawn()
        .map_err(|error| format!("cannot start MQDH dependency download: {error}"))?;
    let mut previous = 0;
    loop {
        let received = fs::metadata(path).map_or(0, |metadata| metadata.len());
        if received != previous {
            previous = received;
            report(received);
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("cannot monitor MQDH dependency download: {error}"));
            }
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|error| format!("cannot read MQDH dependency download result: {error}"))?;
    if output.status.success() {
        let final_bytes = fs::metadata(path).map_or(dependency.bytes, |metadata| metadata.len());
        report(final_bytes);
        on_status(StartupProgress::done("download", "下载运行依赖"));
        Ok(())
    } else {
        Err(format!(
            "MQDH dependency download failed: {}. {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

/// Count real entries in a tar or tar.gz archive so extraction can report a
/// verified denominator; returns `None` when counting fails so callers fall
/// back to an indeterminate progress bar instead of guessing.
fn count_archive_entries(archive: &Path) -> Option<u64> {
    let mut file = fs::File::open(archive).ok()?;
    let mut magic = [0_u8; 2];
    let is_gzip = file.read_exact(&mut magic).is_ok() && magic == [0x1f, 0x8b];
    let file = fs::File::open(archive).ok()?;
    let count = if is_gzip {
        let mut tar = tar::Archive::new(GzDecoder::new(BufReader::new(file)));
        let entries = tar.entries().ok()?;
        let mut total = 0_u64;
        for entry in entries {
            entry.ok()?;
            total += 1;
        }
        total
    } else {
        let mut tar = tar::Archive::new(BufReader::new(file));
        let entries = tar.entries().ok()?;
        let mut total = 0_u64;
        for entry in entries {
            entry.ok()?;
            total += 1;
        }
        total
    };
    (count > 0).then_some(count)
}

fn is_verbose_tar_entry(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    // bsdtar prints `x <path>` to stderr; GNU tar prints `<path>` to stdout.
    if trimmed.starts_with("tar:") || trimmed.starts_with("tar.exe:") {
        return false;
    }
    true
}

fn extract_runtime_archive(
    archive: &Path,
    destination: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    on_status(StartupProgress::running("extract", "正在检查归档内容…"));
    let total = count_archive_entries(archive);
    on_status(StartupProgress::measured(
        "extract",
        "正在解压运行环境",
        "items",
        0,
        total,
    ));

    let mut tar_cmd = Command::new("tar");
    tar_cmd
        .arg("-xvf")
        .arg(archive)
        .arg("-C")
        .arg(destination)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        tar_cmd.creation_flags(0x08000000);
    }

    let mut child = tar_cmd
        .spawn()
        .map_err(|error| format!("cannot extract MQDH dependency: {error}"))?;

    let extracted = Arc::new(AtomicU64::new(0));
    let diagnostics = Arc::new(Mutex::new(Vec::<String>::new()));

    let stdout_handle = child.stdout.take().map(|stdout| {
        let extracted = Arc::clone(&extracted);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if is_verbose_tar_entry(&line) {
                    extracted.fetch_add(1, Ordering::Relaxed);
                }
            }
        })
    });
    let stderr_handle = child.stderr.take().map(|stderr| {
        let extracted = Arc::clone(&extracted);
        let diagnostics = Arc::clone(&diagnostics);
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.starts_with("x ") {
                    extracted.fetch_add(1, Ordering::Relaxed);
                } else if !trimmed.is_empty() {
                    if let Ok(mut buf) = diagnostics.lock() {
                        if buf.len() >= 12 {
                            buf.remove(0);
                        }
                        buf.push(trimmed.to_string());
                    }
                }
            }
        })
    });

    let mut last_count = 0_u64;
    let mut last_emit = Instant::now();
    let status = loop {
        let current = extracted.load(Ordering::Relaxed);
        if current != last_count && last_emit.elapsed() >= Duration::from_millis(80) {
            last_count = current;
            last_emit = Instant::now();
            // Never report more items than the verified total; fall back to indeterminate if exceeded.
            let bounded_total = total.filter(|limit| current <= *limit);
            on_status(StartupProgress::measured(
                "extract",
                "正在解压运行环境",
                "items",
                current,
                bounded_total,
            ));
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("cannot monitor MQDH dependency extraction: {error}"));
            }
        }
    };

    if let Some(handle) = stdout_handle {
        let _ = handle.join();
    }
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }

    if !status.success() {
        let detail = diagnostics
            .lock()
            .ok()
            .map(|lines| lines.join(" | "))
            .unwrap_or_default();
        if detail.is_empty() {
            return Err(format!("MQDH dependency extraction failed: {status}"));
        }
        return Err(format!(
            "MQDH dependency extraction failed: {status}. {detail}"
        ));
    }

    let final_count = extracted.load(Ordering::Relaxed);
    let reported_count = match total {
        Some(limit) if final_count == 0 || final_count >= limit => limit,
        _ => final_count,
    };
    on_status(StartupProgress::measured(
        "extract",
        "正在解压运行环境",
        "items",
        reported_count,
        total.filter(|limit| reported_count <= *limit),
    ));
    on_status(StartupProgress::done("extract", "解压运行环境"));
    Ok(())
}

fn installed_runtime(tree: &Path) -> Option<PathBuf> {
    let node = tree
        .join("runtime")
        .join(if cfg!(windows) { "node.exe" } else { "node" });
    (tree.join("scripts/mqdh.mjs").is_file() && node.is_file()).then_some(node)
}

/// Verify and extract the application dependency before activating the tree.
pub(super) fn ensure_runtime(
    archive: Option<&Path>,
    dependency: Option<&RuntimeDependency>,
    home: &Path,
    require_bootstrap: bool,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(PathBuf, PathBuf), String> {
    let root = home.join("runtime");
    let identity = dependency
        .map(|value| value.sha256.as_str())
        .unwrap_or("legacy");
    let tree = root.join(format!("mqdh-{identity}"));
    if tree.join(".complete").is_file() {
        if let Some(node) = installed_runtime(&tree) {
            on_status(StartupProgress::done("download", "下载运行依赖"));
            on_status(StartupProgress::done("verify", "校验安装文件"));
            on_status(StartupProgress::done("extract", "解压运行环境"));
            if require_bootstrap && dependency.is_some() {
                bootstrap_marqdo(&node, &tree, home, on_status)?;
            }
            on_status(StartupProgress::running("launch", "正在启动并打开工作台…"));
            return Ok((tree, node));
        }
    }
    fs::create_dir_all(&root)
        .map_err(|error| format!("cannot create runtime directory: {error}"))?;
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = root.join(format!("install-{}-{unique}", std::process::id()));
    fs::create_dir(&temporary)
        .map_err(|error| format!("cannot create staging directory: {error}"))?;
    let result = install_runtime(archive, dependency, home, &temporary, &tree, on_status);
    let _ = fs::remove_dir_all(&temporary);
    let node = result?;
    if dependency.is_some() {
        if let Err(error) = bootstrap_marqdo(&node, &tree, home, on_status) {
            log_line(home, &format!("runtime: {error}"));
            if require_bootstrap {
                return Err(error);
            }
            on_status(StartupProgress::degraded(
                "bootstrap",
                "Marqdo 运行时暂未就绪",
                "已继续启动工作台，进入后可在「应用维护 → 首次启动」查看原因并重试。",
            ));
        }
    }
    on_status(StartupProgress::running("launch", "正在启动并打开工作台…"));
    log_line(home, "runtime: ready");
    Ok((tree, node))
}

fn install_runtime(
    archive: Option<&Path>,
    dependency: Option<&RuntimeDependency>,
    home: &Path,
    temporary: &Path,
    tree: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<PathBuf, String> {
    let download = temporary.join("runtime.tar.gz");
    let archive = match archive {
        Some(path) => {
            on_status(StartupProgress::done("download", "下载运行依赖"));
            path
        }
        None => {
            let descriptor = dependency.ok_or("missing MQDH runtime descriptor")?;
            log_line(home, "runtime: downloading the declared MQDH dependency");
            download_runtime(descriptor, &download, on_status)?;
            &download
        }
    };
    if let Some(descriptor) = dependency {
        verify_runtime_archive(archive, descriptor, on_status)?;
    } else {
        on_status(StartupProgress::done("verify", "校验安装文件"));
    }
    let extract = temporary.join("tree");
    fs::create_dir(&extract).map_err(|error| error.to_string())?;
    log_line(home, "runtime: extracting the verified MQDH dependency");
    extract_runtime_archive(archive, &extract, on_status)?;
    let mut children = fs::read_dir(&extract).map_err(|error| error.to_string())?;
    let source = children
        .next()
        .ok_or("empty MQDH dependency archive")?
        .map_err(|error| error.to_string())?
        .path();
    if children.next().is_some() || !source.is_dir() {
        return Err("MQDH dependency requires exactly one top-level directory".to_string());
    }
    let node = installed_runtime(&source).ok_or("extracted MQDH dependency is incomplete")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = fs::metadata(&node) {
            let mut permissions = metadata.permissions();
            permissions.set_mode(0o755);
            let _ = fs::set_permissions(&node, permissions);
        }
    }
    fs::write(source.join(".complete"), b"ok\n").map_err(|error| error.to_string())?;
    if tree.exists() && (!tree.join(".complete").is_file() || installed_runtime(tree).is_none()) {
        fs::rename(tree, temporary.join("incomplete"))
            .map_err(|error| format!("cannot move incomplete MQDH runtime: {error}"))?;
    }
    if let Err(error) = fs::rename(&source, tree) {
        if !tree.join(".complete").is_file() {
            return Err(format!("cannot activate MQDH runtime: {error}"));
        }
    }
    installed_runtime(tree).ok_or_else(|| "activated MQDH runtime is incomplete".to_string())
}

fn bootstrap_marqdo(
    node: &Path,
    tree: &Path,
    home: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    on_status(StartupProgress::running(
        "bootstrap",
        "正在准备 Marqdo CLI、Worker 与标准库…",
    ));
    let mut command = Command::new(node);
    command
        .arg(tree.join("scripts/mqdh.mjs"))
        .arg("bootstrap")
        .arg("--json")
        .arg("--channel")
        .arg(if VERSION.contains('-') {
            "beta"
        } else {
            "stable"
        })
        .current_dir(tree)
        .env("MQDH_HOME", home)
        .env("MQDH_BOOTSTRAP_PROGRESS", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("cannot run Marqdo bootstrap: {error}"))?;
    if let Some(stderr) = child.stderr.take() {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            match serde_json::from_str::<BootstrapProgress>(&line) {
                Ok(progress) => {
                    if let Some(error) = progress.error {
                        log_line(home, &format!("bootstrap: {}: {error}", progress.phase));
                    }
                    if let Some(transfer) = progress.transfer {
                        on_status(StartupProgress::measured(
                            "bootstrap",
                            "正在下载 Marqdo 运行时制品…",
                            "bytes",
                            transfer.received,
                            transfer.total,
                        ));
                    } else {
                        let label = match progress.phase.as_str() {
                            "install" => "正在校验并安装 Marqdo 运行时…",
                            "tools" => "正在准备默认工具…",
                            "smoke" => "正在检查 Marqdo 运行环境…",
                            _ => "正在准备 Marqdo CLI、Worker 与标准库…",
                        };
                        on_status(StartupProgress::running("bootstrap", label));
                    }
                }
                Err(_) => log_line(home, &format!("bootstrap: {line}")),
            }
        }
    }
    let status = child
        .wait()
        .map_err(|error| format!("cannot wait for Marqdo bootstrap: {error}"))?;
    if !status.success() {
        return Err(format!("Marqdo bootstrap failed: {status}"));
    }
    on_status(StartupProgress::done("bootstrap", "准备 Marqdo 运行时"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn temp_dir(label: &str) -> PathBuf {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mqdh-runtime-test-{label}-{unique}"));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn parse_validates_official_url_size_and_digest() {
        let ok = format!(
            r#"{{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/mqdh-runtime.tar.gz","sha256":"{}","bytes":42}}"#,
            "a".repeat(64)
        );
        assert!(RuntimeDependency::parse(&ok).is_ok());

        let bad_url = format!(
            r#"{{"url":"https://evil.invalid/mqdh-runtime.tar.gz","sha256":"{}","bytes":42}}"#,
            "a".repeat(64)
        );
        assert!(RuntimeDependency::parse(&bad_url).is_err());

        let bad_digest = r#"{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/x.tar.gz","sha256":"xyz","bytes":42}"#;
        assert!(RuntimeDependency::parse(bad_digest).is_err());

        let zero_bytes = format!(
            r#"{{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/x.tar.gz","sha256":"{}","bytes":0}}"#,
            "a".repeat(64)
        );
        assert!(RuntimeDependency::parse(&zero_bytes).is_err());
    }

    #[test]
    fn verify_rejects_corrupted_archive_and_preserves_user_data() {
        let dir = temp_dir("corrupt");
        let home = dir.join("home");
        fs::create_dir_all(home.join("knowledge")).unwrap();
        fs::write(home.join("knowledge/note.md"), b"keep-me").unwrap();
        let archive = dir.join("bad.tar.gz");
        fs::write(&archive, b"corrupted payload").unwrap();
        let dep = RuntimeDependency {
            url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/bad.tar.gz".to_string(),
            sha256: "b".repeat(64),
            bytes: 17,
        };
        let events = RefCell::new(Vec::<StartupProgress>::new());
        let err = ensure_runtime(Some(&archive), Some(&dep), &home, true, &|status| {
            events.borrow_mut().push(status);
        })
        .unwrap_err();
        assert!(err.contains("SHA-256 mismatch"), "unexpected error: {err}");
        assert!(events.borrow().iter().any(|event| {
            event.phase == "verify" && event.unit == Some("bytes") && event.total == Some(17)
        }));
        assert!(!home
            .join("runtime")
            .join(format!("mqdh-{}", dep.sha256))
            .exists());
        assert_eq!(fs::read(home.join("knowledge/note.md")).unwrap(), b"keep-me");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_runtime_reuses_completed_cache() {
        let dir = temp_dir("cache");
        let home = dir.join("home");
        let digest = "c".repeat(64);
        let tree = home.join("runtime").join(format!("mqdh-{digest}"));
        fs::create_dir_all(tree.join("runtime")).unwrap();
        fs::create_dir_all(tree.join("scripts")).unwrap();
        let node = tree
            .join("runtime")
            .join(if cfg!(windows) { "node.exe" } else { "node" });
        fs::write(&node, b"stub").unwrap();
        fs::write(tree.join("scripts/mqdh.mjs"), b"// stub").unwrap();
        fs::write(tree.join(".complete"), b"ok\n").unwrap();
        let dep = RuntimeDependency {
            url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/cached.tar.gz".to_string(),
            sha256: digest,
            bytes: 100,
        };
        let (resolved_tree, resolved_node) =
            ensure_runtime(None, Some(&dep), &home, false, &|_| {}).unwrap();
        assert_eq!(resolved_tree, tree);
        assert_eq!(resolved_node, node);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_normalizes_uppercase_sha256_and_verify_rejects_size_mismatch() {
        let upper = format!(
            r#"{{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.2/mqdh-runtime.tar.gz","sha256":"{}","bytes":5}}"#,
            "A".repeat(64)
        );
        let parsed = RuntimeDependency::parse(&upper).unwrap();
        assert_eq!(parsed.sha256, "a".repeat(64));

        let dir = temp_dir("size");
        let archive = dir.join("small.tar.gz");
        fs::write(&archive, b"123").unwrap();
        let err = verify_runtime_archive(&archive, &parsed, &|_| {}).unwrap_err();
        assert!(err.contains("size mismatch"), "unexpected error: {err}");
        let _ = fs::remove_dir_all(&dir);
    }

    fn runtime_archive(dir: &Path, node_contents: &[u8]) -> PathBuf {
        let source = dir.join("source");
        fs::create_dir_all(source.join("runtime")).unwrap();
        fs::create_dir_all(source.join("scripts")).unwrap();
        fs::write(source.join("scripts/mqdh.mjs"), b"// fixture").unwrap();
        fs::write(
            source
                .join("runtime")
                .join(if cfg!(windows) { "node.exe" } else { "node" }),
            node_contents,
        )
        .unwrap();
        let archive = dir.join("runtime.tar");
        let status = Command::new("tar")
            .args(["-cf"])
            .arg(&archive)
            .arg("-C")
            .arg(dir)
            .arg("source")
            .status()
            .expect("create tar archive");
        assert!(status.success());
        archive
    }

    #[test]
    fn ensure_runtime_reports_verified_extraction_counts_and_replaces_incomplete_cache() {
        let dir = temp_dir("recover");
        let home = dir.join("home");
        let incomplete = home.join("runtime/mqdh-legacy");
        fs::create_dir_all(&incomplete).unwrap();
        fs::write(incomplete.join(".complete"), b"ok\n").unwrap();
        fs::write(home.join("user-note.md"), b"keep-me").unwrap();
        let archive = runtime_archive(&dir, b"replacement");

        let events = RefCell::new(Vec::<StartupProgress>::new());
        let (tree, node) = ensure_runtime(Some(&archive), None, &home, false, &|status| {
            events.borrow_mut().push(status);
        })
        .unwrap();
        assert_eq!(tree, incomplete);
        assert_eq!(fs::read(node).unwrap(), b"replacement");
        assert_eq!(fs::read(home.join("user-note.md")).unwrap(), b"keep-me");
        assert_eq!(fs::read_dir(home.join("runtime")).unwrap().count(), 1);

        let recorded = events.borrow();
        let measured_extract: Vec<&StartupProgress> = recorded
            .iter()
            .filter(|e| e.phase == "extract" && e.unit == Some("items"))
            .collect();
        assert!(!measured_extract.is_empty(), "expected measured extract events");
        let final_extract = measured_extract.last().unwrap();
        assert!(final_extract.total.unwrap_or(0) >= 4);
        assert_eq!(final_extract.current, final_extract.total);
        assert!(recorded
            .iter()
            .any(|e| e.phase == "extract" && e.state == "done"));
        assert!(recorded
            .iter()
            .any(|e| e.phase == "launch" && e.state == "running"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn failed_marqdo_bootstrap_allows_the_workbench_but_fails_release_smoke() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("bootstrap-failure");
        let home = dir.join("home");
        let archive = runtime_archive(&dir, b"#!/bin/sh\nexit 1\n");
        let data = fs::read(&archive).unwrap();
        let digest: String = Sha256::digest(&data)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let dep = RuntimeDependency {
            url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.2/runtime.tar".to_string(),
            sha256: digest,
            bytes: data.len() as u64,
        };
        let events = RefCell::new(Vec::<StartupProgress>::new());
        let (tree, node) = ensure_runtime(Some(&archive), Some(&dep), &home, false, &|status| {
            events.borrow_mut().push(status);
        })
        .unwrap();
        assert!(tree.join(".complete").is_file());
        assert_eq!(fs::metadata(&node).unwrap().permissions().mode() & 0o111, 0o111);
        assert!(events
            .borrow()
            .iter()
            .any(|e| e.phase == "bootstrap" && e.state == "degraded"));

        let smoke_err = ensure_runtime(Some(&archive), Some(&dep), &home, true, &|_| {}).unwrap_err();
        assert!(smoke_err.contains("Marqdo bootstrap failed"), "unexpected error: {smoke_err}");
        let _ = fs::remove_dir_all(&dir);
    }
}
