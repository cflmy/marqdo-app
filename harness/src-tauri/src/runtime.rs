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

/// Compile-time allowlist of trusted HTTPS origins for MQDH runtime downloads.
/// Every primary URL and mirror URL must start with one of these prefixes.
const TRUSTED_RUNTIME_PREFIXES: [&str; 3] = [
    "https://github.com/cflmy/marqdo-app/releases/download/",
    "https://gitee.com/cflmy/marqdo-app/releases/download/",
    "https://s3.cflmy.cn/marqdo/releases/mqdh/",
];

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

/// Optional local archive overrides used by offline installer smoke lanes.
#[derive(Clone, Copy, Default)]
pub(super) struct LocalArchiveOverrides<'a> {
    pub app: Option<&'a Path>,
    pub node: Option<&'a Path>,
}

/// One verifiable downloadable archive (primary URL + trusted mirrors + SHA-256 + exact size).
#[derive(Clone, Debug, serde::Deserialize)]
pub(super) struct ArchiveSpec {
    pub url: String,
    #[serde(default)]
    pub mirrors: Vec<String>,
    pub sha256: String,
    pub bytes: u64,
}

/// Optional decoupled Node runtime layer cached by version & SHA-256 across app upgrades.
#[derive(Clone, Debug, serde::Deserialize)]
pub(super) struct NodeRuntimeDependency {
    pub version: String,
    #[serde(flatten)]
    pub archive: ArchiveSpec,
}

/// The build embeds one dependency descriptor for the installer's platform.
/// Supports both legacy single-archive (v1) and layered app + Node (v2) descriptors.
#[derive(Clone, Debug, serde::Deserialize)]
pub(super) struct RuntimeDependency {
    #[serde(flatten)]
    pub archive: ArchiveSpec,
    #[serde(default)]
    pub node: Option<NodeRuntimeDependency>,
}

fn is_trusted_runtime_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.contains('@')
        || trimmed.contains("..")
        || trimmed.bytes().any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return false;
    }
    TRUSTED_RUNTIME_PREFIXES.iter().any(|prefix| {
        trimmed
            .strip_prefix(prefix)
            .is_some_and(|rest| !rest.is_empty() && !rest.starts_with('/'))
    })
}

fn normalize_and_validate_archive(spec: &mut ArchiveSpec) -> Result<(), String> {
    spec.url = spec.url.trim().to_string();
    spec.sha256 = spec.sha256.trim().to_ascii_lowercase();
    for mirror in &mut spec.mirrors {
        *mirror = mirror.trim().to_string();
    }
    if spec.sha256.len() != 64
        || !spec.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        || spec.bytes == 0
        || !is_trusted_runtime_url(&spec.url)
        || !spec.mirrors.iter().all(|m| is_trusted_runtime_url(m))
    {
        return Err("invalid MQDH dependency URL, mirror, size or SHA-256".to_string());
    }
    Ok(())
}

fn is_valid_node_version(version: &str) -> bool {
    let trimmed = version.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        && !trimmed.contains("..")
}

impl ArchiveSpec {
    fn candidate_urls(&self) -> Vec<String> {
        let mut urls = Vec::with_capacity(1 + self.mirrors.len());
        urls.push(self.url.clone());
        for mirror in &self.mirrors {
            if !urls.iter().any(|existing| existing == mirror) {
                urls.push(mirror.clone());
            }
        }
        urls
    }
}

impl RuntimeDependency {
    pub(super) fn parse(value: &str) -> Result<Self, String> {
        let mut dependency: Self = serde_json::from_str(value)
            .map_err(|error| format!("invalid MQDH runtime descriptor: {error}"))?;
        normalize_and_validate_archive(&mut dependency.archive)?;
        if let Some(node) = dependency.node.as_mut() {
            node.version = node.version.trim().trim_start_matches('v').to_string();
            if !is_valid_node_version(&node.version) {
                return Err("invalid MQDH node runtime version".to_string());
            }
            normalize_and_validate_archive(&mut node.archive)?;
        }
        Ok(dependency)
    }
}

fn url_host_label(url: &str) -> String {
    let after_scheme = url.split("://").nth(1).unwrap_or(url);
    after_scheme
        .split('/')
        .next()
        .unwrap_or("unknown")
        .to_string()
}

fn archive_extension(url: &str) -> &'static str {
    let path = url.split('?').next().unwrap_or(url);
    if path.ends_with(".tar.xz") {
        "tar.xz"
    } else if path.ends_with(".tar.zst") {
        "tar.zst"
    } else if path.ends_with(".tar") {
        "tar"
    } else {
        "tar.gz"
    }
}

fn verify_archive_file(
    path: &Path,
    expected_bytes: u64,
    expected_sha256: &str,
    label: &str,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    let mut file =
        fs::File::open(path).map_err(|error| format!("cannot read MQDH dependency: {error}"))?;
    let bytes = file.metadata().map_err(|error| error.to_string())?.len();
    if bytes != expected_bytes {
        return Err(format!(
            "MQDH dependency size mismatch: expected {expected_bytes}, got {bytes}"
        ));
    }
    let mut hash = Sha256::new();
    let mut chunk = [0_u8; 64 * 1024];
    let mut verified: u64 = 0;
    let mut last_emit = Instant::now();
    on_status(StartupProgress::measured(
        "verify",
        label,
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
                label,
                "bytes",
                verified,
                Some(bytes),
            ));
        }
    }
    on_status(StartupProgress::measured(
        "verify",
        label,
        "bytes",
        verified,
        Some(bytes),
    ));
    let actual = hash.finalize();
    let digest: String = actual.iter().map(|byte| format!("{byte:02x}")).collect();
    if digest != expected_sha256 {
        return Err("MQDH dependency SHA-256 mismatch".to_string());
    }
    on_status(StartupProgress::done("verify", "校验安装文件"));
    Ok(())
}

/// Probe candidate URLs concurrently with a short HTTPS HEAD so reachable
/// domestic mirrors (S3/Gitee) are tried first without blocking on unreachable
/// endpoints. Unresponsive candidates remain at the tail as fallbacks.
fn order_candidates_by_probe(candidates: &[String]) -> Vec<String> {
    if candidates.len() <= 1 {
        return candidates.to_vec();
    }
    let executable = if cfg!(windows) { "curl.exe" } else { "curl" };
    let handles: Vec<_> = candidates
        .iter()
        .enumerate()
        .map(|(index, url)| {
            let url = url.clone();
            std::thread::spawn(move || {
                let start = Instant::now();
                let mut cmd = Command::new(executable);
                cmd.args([
                    "--disable",
                    "--head",
                    "--silent",
                    "--fail",
                    "--location",
                    "--proto",
                    "=https",
                    "--proto-redir",
                    "=https",
                    "--max-redirs",
                    "8",
                    "--connect-timeout",
                    "4",
                    "--max-time",
                    "6",
                ])
                .arg(&url)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
                (index, url, ok, start.elapsed())
            })
        })
        .collect();

    let mut reachable = Vec::new();
    let mut unreachable = Vec::new();
    for handle in handles {
        if let Ok((index, url, ok, elapsed)) = handle.join() {
            if ok {
                reachable.push((elapsed, index, url));
            } else {
                unreachable.push((index, url));
            }
        }
    }
    reachable.sort_by_key(|(elapsed, index, _)| (*elapsed, *index));
    unreachable.sort_by_key(|(index, _)| *index);
    reachable
        .into_iter()
        .map(|(_, _, url)| url)
        .chain(unreachable.into_iter().map(|(_, url)| url))
        .collect()
}

fn curl_download_single(
    url: &str,
    expected_bytes: u64,
    path: &Path,
    has_fallback: bool,
    label: &str,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    let executable = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(executable);
    let (connect_timeout, speed_limit, speed_time, retry) = if has_fallback {
        ("10", "32768", "20", "1")
    } else {
        ("20", "10240", "60", "3")
    };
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
        connect_timeout,
        "--max-time",
        "1800",
        "--speed-limit",
        speed_limit,
        "--speed-time",
        speed_time,
        "--retry",
        retry,
        "--retry-max-time",
        "1800",
        "--max-filesize",
    ])
    .arg(expected_bytes.to_string())
    .arg("--output")
    .arg(path)
    .arg(url)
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
            label,
            "bytes",
            received,
            Some(expected_bytes),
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
        let final_bytes = fs::metadata(path).map_or(expected_bytes, |metadata| metadata.len());
        report(final_bytes);
        Ok(())
    } else {
        Err(format!(
            "download failed: {}. {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

fn download_and_verify_with<F>(
    spec: &ArchiveSpec,
    ordered_urls: &[String],
    dest: &Path,
    home: &Path,
    download_label: &str,
    verify_label: &str,
    on_status: &dyn Fn(StartupProgress),
    mut fetcher: F,
) -> Result<String, String>
where
    F: FnMut(&str, u64, &Path, bool, &str) -> Result<(), String>,
{
    let mut failures = Vec::new();
    let total_candidates = ordered_urls.len();
    for (idx, url) in ordered_urls.iter().enumerate() {
        let host = url_host_label(url);
        let has_fallback = idx + 1 < total_candidates;
        let _ = fs::remove_file(dest);
        log_line(
            home,
            &format!("runtime: attempting download from {host} ({}/{total_candidates})", idx + 1),
        );
        let step_label = if idx == 0 {
            download_label.to_string()
        } else {
            format!("{download_label}（镜像 {host}）")
        };
        match fetcher(url, spec.bytes, dest, has_fallback, &step_label) {
            Ok(()) => {
                match verify_archive_file(dest, spec.bytes, &spec.sha256, verify_label, on_status) {
                    Ok(()) => {
                        on_status(StartupProgress::done("download", "下载运行依赖"));
                        log_line(home, &format!("runtime: verified download from {host}"));
                        return Ok(url.clone());
                    }
                    Err(verify_err) => {
                        let _ = fs::remove_file(dest);
                        log_line(
                            home,
                            &format!("runtime: mirror {host} failed verification: {verify_err}"),
                        );
                        failures.push(format!("{host}: {verify_err}"));
                    }
                }
            }
            Err(download_err) => {
                let _ = fs::remove_file(dest);
                log_line(
                    home,
                    &format!("runtime: source {host} failed: {download_err}"),
                );
                failures.push(format!("{host}: {download_err}"));
            }
        }
    }
    Err(format!(
        "MQDH dependency download failed across all trusted sources: {}",
        failures.join(" ; ")
    ))
}

fn download_and_verify_archive(
    spec: &ArchiveSpec,
    dest: &Path,
    home: &Path,
    download_label: &str,
    verify_label: &str,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    let candidates = spec.candidate_urls();
    let ordered = order_candidates_by_probe(&candidates);
    download_and_verify_with(
        spec,
        &ordered,
        dest,
        home,
        download_label,
        verify_label,
        on_status,
        |url, bytes, path, has_fallback, label| {
            curl_download_single(url, bytes, path, has_fallback, label, on_status)
        },
    )?;
    Ok(())
}

fn tar_command() -> Command {
    #[cfg(windows)]
    {
        // Always prefer Windows' native System32\tar.exe (bsdtar with built-in zlib) over
        // any GNU tar on PATH (such as Git Bash's /usr/bin/tar.exe), which misinterprets
        // Windows drive letters like `D:\...` as remote SSH hosts unless `--force-local` is passed.
        if let Some(system_root) = std::env::var_os("SystemRoot") {
            let bsdtar = PathBuf::from(system_root).join("System32").join("tar.exe");
            if bsdtar.is_file() {
                return Command::new(bsdtar);
            }
        }
        Command::new("tar.exe")
    }
    #[cfg(not(windows))]
    {
        Command::new("tar")
    }
}

/// Count real entries in a tar, tar.gz, tar.xz or tar.zst archive so extraction
/// can report a verified denominator; returns `None` when counting fails so
/// callers fall back to an indeterminate progress bar instead of guessing.
fn count_archive_entries(archive: &Path) -> Option<u64> {
    let mut file = fs::File::open(archive).ok()?;
    let mut magic = [0_u8; 6];
    let n = file.read(&mut magic).ok()?;
    let is_gzip = n >= 2 && magic[0..2] == [0x1f, 0x8b];
    let is_xz = n >= 6 && magic == [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
    let is_zst = n >= 4 && magic[0..4] == [0x28, 0xb5, 0x2f, 0xfd];

    if is_xz || is_zst {
        let mut cmd = tar_command();
        cmd.arg("-tf")
            .arg(archive)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let output = cmd.output().ok()?;
        if !output.status.success() {
            return None;
        }
        let count = BufReader::new(output.stdout.as_slice())
            .lines()
            .map_while(Result::ok)
            .filter(|line| !line.trim().is_empty())
            .count() as u64;
        return (count > 0).then_some(count);
    }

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
    label: &str,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(), String> {
    on_status(StartupProgress::running("extract", "正在检查归档内容…"));
    let total = count_archive_entries(archive);
    on_status(StartupProgress::measured(
        "extract", label, "items", 0, total,
    ));

    let mut tar_cmd = tar_command();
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
                label,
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
        label,
        "items",
        reported_count,
        total.filter(|limit| reported_count <= *limit),
    ));
    on_status(StartupProgress::done("extract", "解压运行环境"));
    Ok(())
}

fn node_binary_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

fn installed_runtime(tree: &Path) -> Option<PathBuf> {
    let node = tree.join("runtime").join(node_binary_name());
    (tree.join("scripts/mqdh.mjs").is_file() && node.is_file()).then_some(node)
}

fn installed_app_tree(tree: &Path) -> bool {
    tree.join("scripts/mqdh.mjs").is_file()
}

fn installed_node_layer(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join(node_binary_name());
    if direct.is_file() {
        return Some(direct);
    }
    let nested = dir.join("runtime").join(node_binary_name());
    nested.is_file().then_some(nested)
}

fn single_extracted_dir(extract_root: &Path) -> Result<PathBuf, String> {
    let mut children = fs::read_dir(extract_root).map_err(|error| error.to_string())?;
    let source = children
        .next()
        .ok_or("empty MQDH dependency archive")?
        .map_err(|error| error.to_string())?
        .path();
    if children.next().is_some() || !source.is_dir() {
        return Err("MQDH dependency requires exactly one top-level directory".to_string());
    }
    Ok(source)
}

fn activate_extracted_dir(source: &Path, target: &Path, temporary: &Path, complete_ok: impl Fn(&Path) -> bool) -> Result<(), String> {
    fs::write(source.join(".complete"), b"ok\n").map_err(|error| error.to_string())?;
    if target.exists() && (!target.join(".complete").is_file() || !complete_ok(target)) {
        fs::rename(target, temporary.join("incomplete"))
            .map_err(|error| format!("cannot move incomplete MQDH runtime: {error}"))?;
    }
    if let Err(error) = fs::rename(source, target) {
        if !target.join(".complete").is_file() {
            return Err(format!("cannot activate MQDH runtime: {error}"));
        }
    }
    Ok(())
}

fn ensure_executable_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = fs::metadata(path) {
            let mut permissions = metadata.permissions();
            permissions.set_mode(0o755);
            let _ = fs::set_permissions(path, permissions);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn acquire_and_extract_archive(
    local_override: Option<&Path>,
    spec: Option<&ArchiveSpec>,
    home: &Path,
    temporary: &Path,
    download_label: &str,
    verify_label: &str,
    extract_label: &str,
    on_status: &dyn Fn(StartupProgress),
) -> Result<PathBuf, String> {
    let ext = spec.map(|s| archive_extension(&s.url)).unwrap_or("tar.gz");
    let download = temporary.join(format!("payload.{ext}"));
    let archive_path = match local_override {
        Some(path) => {
            on_status(StartupProgress::done("download", "下载运行依赖"));
            if let Some(descriptor) = spec {
                verify_archive_file(path, descriptor.bytes, &descriptor.sha256, verify_label, on_status)?;
            } else {
                on_status(StartupProgress::done("verify", "校验安装文件"));
            }
            path
        }
        None => {
            let descriptor = spec.ok_or("missing MQDH runtime descriptor")?;
            log_line(home, "runtime: downloading the declared MQDH dependency");
            download_and_verify_archive(
                descriptor,
                &download,
                home,
                download_label,
                verify_label,
                on_status,
            )?;
            &download
        }
    };
    let extract = temporary.join("tree");
    fs::create_dir(&extract).map_err(|error| error.to_string())?;
    log_line(home, "runtime: extracting the verified MQDH dependency");
    extract_runtime_archive(archive_path, &extract, extract_label, on_status)?;
    single_extracted_dir(&extract)
}

fn ensure_node_layer(
    node_dep: &NodeRuntimeDependency,
    local_archive: Option<&Path>,
    home: &Path,
    root: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<PathBuf, String> {
    let short_sha = &node_dep.archive.sha256[..12];
    let dir = root.join(format!("node-{}-{short_sha}", node_dep.version));
    if dir.join(".complete").is_file() {
        if let Some(node) = installed_node_layer(&dir) {
            log_line(
                home,
                &format!("runtime: reusing cached Node {} layer", node_dep.version),
            );
            return Ok(node);
        }
    }
    fs::create_dir_all(root)
        .map_err(|error| format!("cannot create runtime directory: {error}"))?;
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = root.join(format!("install-node-{}-{unique}", std::process::id()));
    fs::create_dir(&temporary)
        .map_err(|error| format!("cannot create staging directory: {error}"))?;
    let result = (|| {
        let source = acquire_and_extract_archive(
            local_archive,
            Some(&node_dep.archive),
            home,
            &temporary,
            "正在下载 Node 运行时…",
            "正在校验 Node 运行时…",
            "正在解压 Node 运行时",
            on_status,
        )?;
        let node = installed_node_layer(&source).ok_or("extracted Node runtime layer is incomplete")?;
        ensure_executable_permissions(&node);
        activate_extracted_dir(&source, &dir, &temporary, |p| installed_node_layer(p).is_some())?;
        installed_node_layer(&dir).ok_or_else(|| "activated Node runtime layer is incomplete".to_string())
    })();
    let _ = fs::remove_dir_all(&temporary);
    result
}

/// Verify and extract the application dependency before activating the tree.
pub(super) fn ensure_runtime(
    overrides: LocalArchiveOverrides<'_>,
    dependency: Option<&RuntimeDependency>,
    home: &Path,
    require_bootstrap: bool,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(PathBuf, PathBuf), String> {
    let root = home.join("runtime");
    let identity = dependency
        .map(|value| value.archive.sha256.as_str())
        .unwrap_or("legacy");
    let tree = root.join(format!("mqdh-{identity}"));

    // Layered mode: Node runtime layer is cached independently from the MQDH app layer.
    if let Some(dep) = dependency {
        if let Some(node_dep) = &dep.node {
            let node = ensure_node_layer(node_dep, overrides.node, home, &root, on_status)?;
            if tree.join(".complete").is_file() && installed_app_tree(&tree) {
                on_status(StartupProgress::done("download", "下载运行依赖"));
                on_status(StartupProgress::done("verify", "校验安装文件"));
                on_status(StartupProgress::done("extract", "解压运行环境"));
            } else {
                fs::create_dir_all(&root)
                    .map_err(|error| format!("cannot create runtime directory: {error}"))?;
                let unique = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos();
                let temporary = root.join(format!("install-app-{}-{unique}", std::process::id()));
                fs::create_dir(&temporary)
                    .map_err(|error| format!("cannot create staging directory: {error}"))?;
                let app_result = (|| {
                    let source = acquire_and_extract_archive(
                        overrides.app,
                        Some(&dep.archive),
                        home,
                        &temporary,
                        "正在下载 MQDH 应用层…",
                        "正在校验 MQDH 应用层…",
                        "正在解压 MQDH 应用层",
                        on_status,
                    )?;
                    if !installed_app_tree(&source) {
                        return Err("extracted MQDH app layer is incomplete".to_string());
                    }
                    activate_extracted_dir(&source, &tree, &temporary, installed_app_tree)?;
                    if !installed_app_tree(&tree) {
                        return Err("activated MQDH app layer is incomplete".to_string());
                    }
                    Ok(())
                })();
                let _ = fs::remove_dir_all(&temporary);
                app_result?;
            }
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
            on_status(StartupProgress::running("launch", "正在启动并打开工作台…"));
            log_line(home, "runtime: ready (layered)");
            return Ok((tree, node));
        }
    }

    // Legacy single-archive mode (Node bundled inside the app tree).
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
    let result = install_single_runtime(
        overrides.app,
        dependency.map(|d| &d.archive),
        home,
        &temporary,
        &tree,
        on_status,
    );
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

fn install_single_runtime(
    archive: Option<&Path>,
    spec: Option<&ArchiveSpec>,
    home: &Path,
    temporary: &Path,
    tree: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<PathBuf, String> {
    let source = acquire_and_extract_archive(
        archive,
        spec,
        home,
        temporary,
        "正在下载运行依赖…",
        "正在校验安装文件…",
        "正在解压运行环境",
        on_status,
    )?;
    let node = installed_runtime(&source).ok_or("extracted MQDH dependency is incomplete")?;
    ensure_executable_permissions(&node);
    activate_extracted_dir(&source, tree, temporary, |p| installed_runtime(p).is_some())?;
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

    fn sha256_of(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    #[test]
    fn parse_validates_official_urls_mirrors_layered_node_and_digest() {
        let ok = format!(
            r#"{{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.4/mqdh-runtime.tar.xz","mirrors":["https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.4/mqdh-runtime.tar.xz","https://gitee.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.4/mqdh-runtime.tar.xz"],"sha256":"{}","bytes":42}}"#,
            "a".repeat(64)
        );
        let parsed = RuntimeDependency::parse(&ok).unwrap();
        assert_eq!(parsed.archive.candidate_urls().len(), 3);

        // Layered v2 descriptor with separate Node layer.
        let layered = format!(
            r#"{{"schemaVersion":2,"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.5/app.tar.xz","mirrors":["https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.5/app.tar.xz"],"sha256":"{}","bytes":100,"node":{{"version":"24.22.3","url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.5/node.tar.xz","mirrors":["https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.5/node.tar.xz"],"sha256":"{}","bytes":200}}}}"#,
            "a".repeat(64),
            "b".repeat(64)
        );
        let parsed_layered = RuntimeDependency::parse(&layered).unwrap();
        assert_eq!(parsed_layered.node.as_ref().unwrap().version, "24.22.3");

        // Untrusted mirror host must be rejected.
        let bad_mirror = format!(
            r#"{{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.4/x.tar.gz","mirrors":["https://evil.invalid/x.tar.gz"],"sha256":"{}","bytes":42}}"#,
            "a".repeat(64)
        );
        assert!(RuntimeDependency::parse(&bad_mirror).is_err());

        // Plain HTTP mirror must be rejected.
        let http_mirror = format!(
            r#"{{"url":"https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.4/x.tar.gz","mirrors":["http://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.4/x.tar.gz"],"sha256":"{}","bytes":42}}"#,
            "a".repeat(64)
        );
        assert!(RuntimeDependency::parse(&http_mirror).is_err());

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
    fn mirror_fallback_fails_closed_on_tampered_bytes_and_accepts_verified_mirror() {
        let dir = temp_dir("mirror-fallback");
        let home = dir.join("home");
        let dest = dir.join("download.tar.xz");
        let good_payload = b"verified-mqdh-runtime-archive-bytes";
        let spec = ArchiveSpec {
            url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.5/app.tar.xz".to_string(),
            mirrors: vec![
                "https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.5/app.tar.xz".to_string(),
                "https://gitee.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.5/app.tar.xz".to_string(),
            ],
            sha256: sha256_of(good_payload),
            bytes: good_payload.len() as u64,
        };
        let urls = spec.candidate_urls();
        let mut tried = Vec::new();
        let chosen = download_and_verify_with(
            &spec,
            &urls,
            &dest,
            &home,
            "正在下载运行依赖…",
            "正在校验安装文件…",
            &|_| {},
            |url, _bytes, path, _has_fallback, _label| {
                tried.push(url.to_string());
                if url.contains("github.com") {
                    Err("connection reset by peer".to_string())
                } else if url.contains("s3.cflmy.cn") {
                    // Simulate corrupted/tampered payload with same size: must fail-closed!
                    fs::write(path, vec![b'X'; good_payload.len()]).unwrap();
                    Ok(())
                } else {
                    fs::write(path, good_payload).unwrap();
                    Ok(())
                }
            },
        )
        .unwrap();
        assert!(chosen.contains("gitee.com"));
        assert_eq!(tried.len(), 3);
        assert_eq!(fs::read(&dest).unwrap(), good_payload);

        // If every mirror serves wrong bytes, must return Err and leave no corrupt file.
        let err = download_and_verify_with(
            &spec,
            &urls,
            &dest,
            &home,
            "正在下载运行依赖…",
            "正在校验安装文件…",
            &|_| {},
            |_url, _bytes, path, _has_fallback, _label| {
                fs::write(path, vec![b'Z'; good_payload.len()]).unwrap();
                Ok(())
            },
        )
        .unwrap_err();
        assert!(err.contains("SHA-256 mismatch"), "unexpected error: {err}");
        assert!(!dest.exists());
        let _ = fs::remove_dir_all(&dir);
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
            archive: ArchiveSpec {
                url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/bad.tar.gz".to_string(),
                mirrors: vec![],
                sha256: "b".repeat(64),
                bytes: 17,
            },
            node: None,
        };
        let events = RefCell::new(Vec::<StartupProgress>::new());
        let err = ensure_runtime(
            LocalArchiveOverrides { app: Some(&archive), node: None },
            Some(&dep),
            &home,
            true,
            &|status| {
                events.borrow_mut().push(status);
            },
        )
        .unwrap_err();
        assert!(err.contains("SHA-256 mismatch"), "unexpected error: {err}");
        assert!(events.borrow().iter().any(|event| {
            event.phase == "verify" && event.unit == Some("bytes") && event.total == Some(17)
        }));
        assert!(!home
            .join("runtime")
            .join(format!("mqdh-{}", dep.archive.sha256))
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
        let node = tree.join("runtime").join(node_binary_name());
        fs::write(&node, b"stub").unwrap();
        fs::write(tree.join("scripts/mqdh.mjs"), b"// stub").unwrap();
        fs::write(tree.join(".complete"), b"ok\n").unwrap();
        let dep = RuntimeDependency {
            archive: ArchiveSpec {
                url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/cached.tar.gz".to_string(),
                mirrors: vec![],
                sha256: digest,
                bytes: 100,
            },
            node: None,
        };
        let (resolved_tree, resolved_node) = ensure_runtime(
            LocalArchiveOverrides::default(),
            Some(&dep),
            &home,
            false,
            &|_| {},
        )
        .unwrap();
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
        assert_eq!(parsed.archive.sha256, "a".repeat(64));

        let dir = temp_dir("size");
        let archive = dir.join("small.tar.gz");
        fs::write(&archive, b"123").unwrap();
        let err = verify_archive_file(
            &archive,
            parsed.archive.bytes,
            &parsed.archive.sha256,
            "正在校验安装文件…",
            &|_| {},
        )
        .unwrap_err();
        assert!(err.contains("size mismatch"), "unexpected error: {err}");
        let _ = fs::remove_dir_all(&dir);
    }

    fn runtime_archive(dir: &Path, node_contents: &[u8]) -> PathBuf {
        let source = dir.join("source");
        fs::create_dir_all(source.join("runtime")).unwrap();
        fs::create_dir_all(source.join("scripts")).unwrap();
        fs::write(source.join("scripts/mqdh.mjs"), b"// fixture").unwrap();
        fs::write(source.join("runtime").join(node_binary_name()), node_contents).unwrap();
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

    fn app_only_archive(dir: &Path, name: &str, marker: &[u8]) -> PathBuf {
        let stage = dir.join(format!("stage-{name}"));
        let source = stage.join("mqdh-app");
        fs::create_dir_all(source.join("scripts")).unwrap();
        fs::write(source.join("scripts/mqdh.mjs"), marker).unwrap();
        let archive = dir.join(format!("{name}.tar"));
        let status = Command::new("tar")
            .args(["-cf"])
            .arg(&archive)
            .arg("-C")
            .arg(&stage)
            .arg("mqdh-app")
            .status()
            .expect("create app tar archive");
        assert!(status.success());
        archive
    }

    fn node_only_archive(dir: &Path, node_contents: &[u8]) -> PathBuf {
        let stage = dir.join("stage-node");
        let source = stage.join("mqdh-node");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join(node_binary_name()), node_contents).unwrap();
        fs::write(source.join("VERSION"), b"v24.22.3\n").unwrap();
        let archive = dir.join("node.tar");
        let status = Command::new("tar")
            .args(["-cf"])
            .arg(&archive)
            .arg("-C")
            .arg(&stage)
            .arg("mqdh-node")
            .status()
            .expect("create node tar archive");
        assert!(status.success());
        archive
    }

    #[cfg(unix)]
    #[test]
    fn layered_runtime_reuses_cached_node_across_app_upgrades() {
        let dir = temp_dir("layered-upgrade");
        let home = dir.join("home");
        let node_arc = node_only_archive(&dir, b"#!/bin/sh\nexit 0\n");
        let app_v1 = app_only_archive(&dir, "app-v1", b"// v1");
        let app_v2 = app_only_archive(&dir, "app-v2", b"// v2");

        let node_bytes = fs::read(&node_arc).unwrap();
        let node_spec = NodeRuntimeDependency {
            version: "24.22.3".to_string(),
            archive: ArchiveSpec {
                url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.5/node.tar".to_string(),
                mirrors: vec!["https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.5/node.tar".to_string()],
                sha256: sha256_of(&node_bytes),
                bytes: node_bytes.len() as u64,
            },
        };

        let v1_bytes = fs::read(&app_v1).unwrap();
        let dep_v1 = RuntimeDependency {
            archive: ArchiveSpec {
                url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.5/app-v1.tar".to_string(),
                mirrors: vec![],
                sha256: sha256_of(&v1_bytes),
                bytes: v1_bytes.len() as u64,
            },
            node: Some(node_spec.clone()),
        };

        let (tree1, node1) = ensure_runtime(
            LocalArchiveOverrides { app: Some(&app_v1), node: Some(&node_arc) },
            Some(&dep_v1),
            &home,
            false,
            &|_| {},
        )
        .unwrap();
        assert_eq!(fs::read(tree1.join("scripts/mqdh.mjs")).unwrap(), b"// v1");
        assert!(node1.is_file());

        // Upgrade to v2 WITHOUT supplying a node archive: must reuse cached Node layer!
        let v2_bytes = fs::read(&app_v2).unwrap();
        let dep_v2 = RuntimeDependency {
            archive: ArchiveSpec {
                url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.6/app-v2.tar".to_string(),
                mirrors: vec![],
                sha256: sha256_of(&v2_bytes),
                bytes: v2_bytes.len() as u64,
            },
            node: Some(node_spec),
        };
        let (tree2, node2) = ensure_runtime(
            LocalArchiveOverrides { app: Some(&app_v2), node: None },
            Some(&dep_v2),
            &home,
            false,
            &|_| {},
        )
        .unwrap();
        assert_ne!(tree1, tree2);
        assert_eq!(node1, node2, "upgrade must reuse the cached Node layer");
        assert_eq!(fs::read(tree2.join("scripts/mqdh.mjs")).unwrap(), b"// v2");
        let _ = fs::remove_dir_all(&dir);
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
        let (tree, node) = ensure_runtime(
            LocalArchiveOverrides { app: Some(&archive), node: None },
            None,
            &home,
            false,
            &|status| {
                events.borrow_mut().push(status);
            },
        )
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
        let dep = RuntimeDependency {
            archive: ArchiveSpec {
                url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.2/runtime.tar".to_string(),
                mirrors: vec![],
                sha256: sha256_of(&data),
                bytes: data.len() as u64,
            },
            node: None,
        };
        let events = RefCell::new(Vec::<StartupProgress>::new());
        let (tree, node) = ensure_runtime(
            LocalArchiveOverrides { app: Some(&archive), node: None },
            Some(&dep),
            &home,
            false,
            &|status| {
                events.borrow_mut().push(status);
            },
        )
        .unwrap();
        assert!(tree.join(".complete").is_file());
        assert_eq!(fs::metadata(&node).unwrap().permissions().mode() & 0o111, 0o111);
        assert!(events
            .borrow()
            .iter()
            .any(|e| e.phase == "bootstrap" && e.state == "degraded"));

        let smoke_err = ensure_runtime(
            LocalArchiveOverrides { app: Some(&archive), node: None },
            Some(&dep),
            &home,
            true,
            &|_| {},
        )
        .unwrap_err();
        assert!(smoke_err.contains("Marqdo bootstrap failed"), "unexpected error: {smoke_err}");
        let _ = fs::remove_dir_all(&dir);
    }
}
