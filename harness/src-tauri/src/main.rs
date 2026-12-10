//! MQDH desktop shell (Tauri 2).
//!
//! This crate contains desktop adaptation only. The product UI, routes,
//! business state and Harness service stay in the existing MQDH workbench. The
//! shell:
//!
//! 1. retrieves and verifies the released MQDH tree and its Node runtime;
//! 2. starts the existing `scripts/mqdh.mjs` launcher on loopback with an
//!    OS-assigned port;
//! 3. waits for the readiness line printed by the existing DSH web server and
//!    loads the one workbench URL in the system WebView;
//! 4. closes only the process tree it started.
//!
//! There is no generic shell/process/filesystem IPC: the WebView can only
//! navigate inside the local origin this process started. No updater lives in
//! the shell; update discovery remains in the existing MQDH distribution code.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

mod install_state;
mod runtime;
use runtime::{ensure_runtime, prepare_marqdo, LocalArchiveOverrides, RuntimeDependency, StartupProgress};

/// Product version embedded from the package manifest at compile time.
const VERSION: &str = env!("MQDH_PRODUCT_VERSION");

/// Host version embedded from `src-tauri/host-version.json`.
///
/// The host is a low-frequency artifact: ordinary application releases keep
/// the same host version and binary. The installer is still named with the
/// product version in this release line so existing download paths remain
/// stable; the host identity is recorded separately in the release evidence.
const HOST_VERSION: &str = env!("MQDH_HOST_VERSION");

/// Source SHA embedded by the release build when available.
const SOURCE_SHA: &str = match option_env!("MQDH_EMBEDDED_SOURCE_SHA") {
    Some(value) => value,
    None => "",
};

/// Loopback host used by the existing MQDH launcher.
const LOOPBACK: &str = "127.0.0.1";

/// Readiness budget for a cold first start (resource extraction, profile setup).
const READY_TIMEOUT: Duration = Duration::from_secs(120);

/// One owned backend process tree.
struct ShellState {
    child: Mutex<Option<Child>>,
    port: AtomicU16,
    pending_login: Mutex<Option<Url>>,
    home: PathBuf,
    starting: AtomicBool,
    stopping: AtomicBool,
}

impl ShellState {
    /// Stop only the process tree this shell started, never unrelated services.
    fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.stop_backend();
    }

    fn stop_backend(&self) {
        let Some(mut child) = self.child.lock().ok().and_then(|mut guard| guard.take()) else {
            return;
        };
        #[cfg(unix)]
        {
            let pid = child.id() as i32;
            // The child was started as its own process group, so the negative
            // pid targets the launcher and every descendant it owns.
            unsafe { libc::kill(-pid, libc::SIGTERM) };
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            unsafe { libc::kill(-pid, libc::SIGKILL) };
            let _ = child.wait();
        }
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &child.id().to_string(), "/T", "/F"])
                .output();
            let _ = child.kill();
            let _ = child.wait();
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ShellState {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Whether `url` belongs to the loopback backend started by this shell or the
/// Tauri bundle origin.
fn is_local_origin(url: &Url, port: u16) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let host = url.host_str().unwrap_or_default();
    (host == LOOPBACK && port != 0 && url.port() == Some(port)) || host == "tauri.localhost"
}

/// Whether the main WebView may navigate to `url` directly.
fn is_allowed_navigation(url: &Url, port: u16) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => is_local_origin(url, port),
        _ => false,
    }
}

/// Whether `url` is an external `http(s)` destination that may be handed off to
/// the user's system browser (for example DeepSeek OAuth authorization).
fn is_external_web_url(url: &Url, port: u16) -> bool {
    matches!(url.scheme(), "http" | "https") && !is_local_origin(url, port)
}

fn is_secret_delimiter(character: char) -> bool {
    character.is_whitespace()
        || matches!(character, '&' | '#' | '"' | '\'' | ')' | ']' | '}' | ',' | ';')
}

fn redact_key_values(input: &str) -> String {
    const KEYS: [&str; 14] = [
        "access_token=",
        "refresh_token=",
        "client_secret=",
        "id_token=",
        "api_key=",
        "apikey=",
        "secret=",
        "token=",
        "state=",
        "code=",
        "key=",
        // Signed object-storage redirect parameters: never persist them.
        "x-amz-signature=",
        "x-amz-credential=",
        "x-amz-security-token=",
    ];
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;
    while cursor < input.len() {
        let rest = &input[cursor..];
        let lower = rest.to_ascii_lowercase();
        let matched = KEYS.iter().find_map(|key| {
            if !lower.starts_with(key) {
                return None;
            }
            if cursor > 0 {
                let prev = input[..cursor].chars().next_back()?;
                if prev.is_ascii_alphanumeric() || prev == '_' || prev == '-' {
                    return None;
                }
            }
            Some(key.len())
        });
        if let Some(key_len) = matched {
            output.push_str(&rest[..key_len]);
            let value_rest = &rest[key_len..];
            let end = value_rest
                .find(is_secret_delimiter)
                .unwrap_or(value_rest.len());
            if end > 0 {
                output.push_str("<redacted>");
            }
            cursor += key_len + end;
            continue;
        }
        let Some(ch) = rest.chars().next() else {
            break;
        };
        output.push(ch);
        cursor += ch.len_utf8();
    }
    output
}

fn redact_bearer_and_api_keys(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;
    while cursor < input.len() {
        let rest = &input[cursor..];
        let lower = rest.to_ascii_lowercase();
        if lower.starts_with("bearer ") {
            let boundary_ok = cursor == 0
                || input[..cursor]
                    .chars()
                    .next_back()
                    .map(|c| !c.is_ascii_alphanumeric())
                    .unwrap_or(true);
            if boundary_ok {
                output.push_str(&rest[..7]);
                let value_rest = &rest[7..];
                let end = value_rest
                    .find(is_secret_delimiter)
                    .unwrap_or(value_rest.len());
                if end > 0 {
                    output.push_str("<redacted>");
                }
                cursor += 7 + end;
                continue;
            }
        }
        if rest.starts_with("sk-") {
            let boundary_ok = cursor == 0
                || input[..cursor]
                    .chars()
                    .next_back()
                    .map(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                    .unwrap_or(true);
            if boundary_ok {
                let value_rest = &rest[3..];
                let token_len = value_rest
                    .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                    .unwrap_or(value_rest.len());
                if token_len >= 8 {
                    output.push_str("sk-<redacted>");
                    cursor += 3 + token_len;
                    continue;
                }
            }
        }
        let Some(ch) = rest.chars().next() else {
            break;
        };
        output.push(ch);
        cursor += ch.len_utf8();
    }
    output
}

/// Redact launch tokens, OAuth callback secrets, bearer tokens and API keys
/// before persisting diagnostics.
fn redact(line: &str) -> String {
    redact_bearer_and_api_keys(&redact_key_values(line))
}

/// Replace the resolved user data directory with a stable marker so a log line
/// never carries a local username or home layout. Both the display form and a
/// canonicalized form are replaced; the canonical path helps when a diagnostic
/// echoes a symlink-resolved location.
fn redact_paths(line: &str, home: &Path) -> String {
    let mut output = line.to_string();
    let mut values = vec![home.display().to_string()];
    if let Ok(canonical) = home.canonicalize() {
        let canonical = canonical.display().to_string();
        if canonical != values[0] {
            values.push(canonical);
        }
    }
    for value in values {
        if value.is_empty() || value == "/" || value == "\\" {
            continue;
        }
        output = output.replace(&value, "<MQDH_HOME>");
    }
    output
}

/// Append one line to the shell log; never fail startup because logging failed.
fn log_line(home: &Path, message: &str) {
    let directory = home.join("logs");
    if fs::create_dir_all(&directory).is_err() {
        return;
    }
    let line = format!(
        "{} {} {}\n",
        chrono_like_now(),
        if SOURCE_SHA.is_empty() { "-" } else { SOURCE_SHA },
        redact_paths(&redact(message), home)
    );
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(directory.join("mqdh-desktop.log")) {
        let _ = file.write_all(line.as_bytes());
    }
}

/// UTC timestamp without pulling a date-time dependency into the shell.
fn chrono_like_now() -> String {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    format!("unix:{seconds}")
}

/// Resolve the same `MQDH_HOME` the CLI and the portable launch use, so an
/// existing user keeps their knowledge, configuration and runtime.
fn resolve_home() -> PathBuf {
    if let Some(value) = std::env::var_os("MQDH_HOME") {
        if !value.is_empty() {
            return PathBuf::from(value);
        }
    }
    if let Some(value) = std::env::var_os("XDG_DATA_HOME") {
        if !value.is_empty() {
            return PathBuf::from(value).join("marqdo-harness");
        }
    }
    if let Some(home) = dirs::home_dir() {
        return home.join(".local").join("share").join("marqdo-harness");
    }
    PathBuf::from(".mqdh")
}

fn prepare_home() -> Result<PathBuf, String> {
    let home = std::path::absolute(resolve_home()).map_err(|error| error.to_string())?;
    fs::create_dir_all(&home).map_err(|error| format!("cannot create MQDH_HOME: {error}"))?;
    // The bootstrap checks canonical path boundaries on Unix (e.g. /var on macOS).
    #[cfg(unix)]
    let home = home.canonicalize().map_err(|error| format!("cannot resolve MQDH_HOME: {error}"))?;
    Ok(home)
}

/// Locate the verified runtime combination, falling back to the seed.
///
/// Startup order is deliberate: the committed application + Node combination
/// the updater installed, then the embedded seed descriptor, then a legacy
/// `MQDH_HOME/runtime` tree. The seed is the installer's own application layer;
/// preferring the legacy tree over it would silently run an old beta tree after
/// a reinstall and leave the new launcher with an ancient plugin composition.
fn resolve_runtime(
    home: &Path,
    app: Option<&tauri::AppHandle>,
    executable: &Path,
    on_status: &dyn Fn(StartupProgress),
) -> Result<(PathBuf, PathBuf), String> {
    if let Some(value) = std::env::var_os("MQDH_TAURI_TREE") {
        let tree = PathBuf::from(value);
        let node = if cfg!(windows) { tree.join("runtime").join("node.exe") } else { tree.join("runtime").join("node") };
        if tree.join("scripts").join("mqdh.mjs").is_file() && node.is_file() {
            on_status(StartupProgress::done("download", "下载运行依赖"));
            on_status(StartupProgress::done("verify", "校验安装文件"));
            on_status(StartupProgress::done("extract", "解压运行环境"));
            on_status(StartupProgress::running("launch", "正在启动并打开工作台…"));
            return Ok((tree, node));
        }
    }
    let root = install_state::install_root();
    match install_state::resolve_active(&root) {
        Ok(active) => {
            log_line(home, &format!("runtime: active combination {}", active.tree.display()));
            prepare_marqdo(&active.node, &active.tree, home, app.is_none(), on_status)?;
            on_status(StartupProgress::done("download", "下载运行依赖"));
            on_status(StartupProgress::done("verify", "校验安装文件"));
            on_status(StartupProgress::done("extract", "解压运行环境"));
            on_status(StartupProgress::running("launch", "正在启动并打开工作台…"));
            return Ok((active.tree, active.node));
        }
        Err(error) => log_line(home, &format!("runtime: active combination unavailable: {error}")),
    }
    if let Some(value) = option_env!("MQDH_RUNTIME_DEPENDENCY") {
        let dependency = RuntimeDependency::parse(value)?;
        let local_app = std::env::var_os("MQDH_TAURI_APP_ARCHIVE")
            .or_else(|| std::env::var_os("MQDH_TAURI_RUNTIME_ARCHIVE"))
            .map(PathBuf::from);
        let local_node = std::env::var_os("MQDH_TAURI_NODE_ARCHIVE").map(PathBuf::from);
        let (tree, node) = ensure_runtime(
            LocalArchiveOverrides {
                app: local_app.as_deref(),
                node: local_node.as_deref(),
            },
            Some(&dependency),
            home,
            &root,
            app.is_none(),
            on_status,
        )?;
        if let Err(error) = install_state::commit_pointer(&root, &tree, &node, Some(&dependency)) {
            log_line(home, &format!("runtime: cannot commit the seed pointer: {error}"));
        }
        return Ok((tree, node));
    }
    let mut archives: Vec<PathBuf> = Vec::new();
    if let Some(app) = app {
        if let Ok(resource) = app.path().resource_dir() {
            archives.push(resource.join("mqdh-runtime.archive"));
            archives.push(resource.join("mqdh-runtime.tar.gz"));
        }
    }
    if let Some(value) = std::env::var_os("MQDH_TAURI_RUNTIME_ARCHIVE") {
        archives.push(PathBuf::from(value));
    }
    if let Some(directory) = executable.parent() {
        // Windows NSIS installs the bundled resource next to the executable and
        // `--smoke` runs without an AppHandle, so the direct sibling path must
        // be a candidate too.
        archives.push(directory.join("mqdh-runtime.archive"));
        archives.push(directory.join("mqdh-runtime.tar.gz"));
        archives.push(directory.join("..").join("lib").join("MQDH").join("mqdh-runtime.archive"));
        archives.push(directory.join("..").join("lib").join("MQDH").join("mqdh-runtime.tar.gz"));
        // macOS bundle layout: Contents/Resources next to Contents/MacOS.
        archives.push(directory.join("..").join("Resources").join("mqdh-runtime.archive"));
        archives.push(directory.join("..").join("Resources").join("mqdh-runtime.tar.gz"));
        archives.push(directory.join("resources").join("mqdh-runtime.archive"));
        archives.push(directory.join("resources").join("mqdh-runtime.tar.gz"));
    }
    archives.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("mqdh-runtime.archive"));
    archives.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("mqdh-runtime.tar.gz"));
    for archive in archives {
        if archive.is_file() {
            let (tree, node) = ensure_runtime(
                LocalArchiveOverrides { app: Some(&archive), node: None },
                None,
                home,
                &root,
                app.is_none(),
                on_status,
            )?;
            if let Err(error) = install_state::commit_pointer(&root, &tree, &node, None) {
                log_line(home, &format!("runtime: cannot commit the seed pointer: {error}"));
            }
            return Ok((tree, node));
        }
    }
    if let Some(active) = install_state::legacy_home_tree(home) {
        log_line(home, &format!("runtime: using legacy home tree {}", active.tree.display()));
        prepare_marqdo(&active.node, &active.tree, home, app.is_none(), on_status)?;
        on_status(StartupProgress::done("download", "下载运行依赖"));
        on_status(StartupProgress::done("verify", "校验安装文件"));
        on_status(StartupProgress::done("extract", "解压运行环境"));
        on_status(StartupProgress::running("launch", "正在启动并打开工作台…"));
        return Ok((active.tree, active.node));
    }
    Err("bundled MQDH runtime archive is missing from the installation".to_string())
}

/// Locate the local workbench URL in the launcher's readiness output.
fn extract_url(line: &str) -> Option<Url> {
    let url = Url::parse(line.strip_prefix("dsh web: ")?.trim()).ok()?;
    (url.scheme() == "http"
        && url.host_str() == Some(LOOPBACK)
        && url.port().is_some()
        && url.path() == "/"
        && url.query_pairs().any(|(key, value)| key == "token" && !value.is_empty()))
        .then_some(url)
}

/// Build the backend command with the existing launcher and product home.
fn backend_command(node: &Path, tree: &Path, home: &Path) -> Command {
    let script = tree.join("scripts").join("mqdh.mjs");
    let mut command = Command::new(node);
    command
        .arg(script)
        .arg("--host")
        .arg(LOOPBACK)
        .arg("--port")
        .arg("0")
        .arg("--no-open")
        .current_dir(tree)
        .env("MQDH_HOME", home)
        .env("MQDH_TAURI", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: the launcher is a helper, not a user-facing console.
        command.creation_flags(0x08000000);
    }
    command
}

/// Update the static startup splash with the current bootstrap stage and progress.
fn show_status(window: &tauri::WebviewWindow, status: StartupProgress) {
    if let Ok(payload) = serde_json::to_string(&status) {
        let _ = window.eval(&format!("window.mqdhProgress({payload});"));
    }
}

/// Render a static startup error inside the window without a second page build.
fn show_error(window: &tauri::WebviewWindow, home: &Path, detail: &str) {
    let payload = serde_json::json!({
        "detail": redact(detail),
        "logPath": home.join("logs").join("mqdh-desktop.log").display().to_string(),
    });
    let _ = window.eval(&format!("window.mqdhStartupError({payload});"));
}

/// Test-only smoke: start the real bundled backend through the packaged tree
/// without creating a window, so CI can prove resources + launcher + readiness
/// on a headless Linux host. It never connects to a non-loopback origin.
fn run_smoke() -> ! {
    let home = match prepare_home() {
        Ok(home) => home,
        Err(error) => {
            eprintln!("mqdh-desktop-smoke: FAIL {error}");
            std::process::exit(1);
        }
    };
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("mqdh-desktop"));
    let (tree, node) = match resolve_runtime(&home, None, &exe, &|status| {
        if status.current.is_none() {
            eprintln!("mqdh-desktop-smoke: [{}] {}", status.phase, status.label);
        }
    }) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("mqdh-desktop-smoke: FAIL {error}");
            std::process::exit(1);
        }
    };
    log_line(&home, &format!("smoke: tree={} version={VERSION}", tree.display()));
    // Verify critical runtime modules (notably koffi FFI bindings used by session
    // persistence and native directory picker) resolve cleanly under the staged Node.
    let probe_script = r#"
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
const tree = process.argv[1];
const req = createRequire(join(tree, 'package.json'));
if (existsSync(join(tree, 'node_modules', 'koffi'))) {
  const esm = await import('koffi');
  const cjs = req('koffi');
  const ver = esm.default?.version ?? esm.version ?? cjs.version;
  if (!ver) throw new Error('koffi loaded without version');
}
"#;
    let probe_status = Command::new(&node)
        .current_dir(&tree)
        .args(["--input-type=module", "-e", probe_script])
        .arg(&tree)
        .output();
    match probe_status {
        Ok(out) if out.status.success() => {
            log_line(&home, "smoke: runtime module probe (koffi ESM/CJS) OK");
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            log_line(&home, &format!("smoke: runtime module probe FAIL: {stderr}"));
            eprintln!("mqdh-desktop-smoke: FAIL runtime module probe: {stderr}");
            std::process::exit(1);
        }
        Err(error) => {
            log_line(&home, &format!("smoke: runtime module probe spawn FAIL: {error}"));
            eprintln!("mqdh-desktop-smoke: FAIL runtime module probe spawn: {error}");
            std::process::exit(1);
        }
    }
    let mut command = backend_command(&node, &tree, &home);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            eprintln!("mqdh-desktop-smoke: FAIL spawn {error}");
            std::process::exit(1);
        }
    };
    if let Some(stderr) = child.stderr.take() {
        let home = home.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                log_line(&home, &format!("smoke backend stderr: {line}"));
            }
        });
    }
    let Some(stdout) = child.stdout.take() else {
        eprintln!("mqdh-desktop-smoke: FAIL no backend stdout");
        let _ = child.kill();
        std::process::exit(1);
    };
    let (ready_tx, ready_rx) = mpsc::channel::<u16>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(port) = extract_url(&line).and_then(|url| url.port()) {
                let _ = ready_tx.send(port);
                return;
            }
        }
    });
    match ready_rx.recv_timeout(READY_TIMEOUT) {
        Ok(port) => {
            println!("mqdh-desktop-smoke: ready origin=http://{LOOPBACK}:{port}");
            let pid = child.id() as i32;
            #[cfg(unix)]
            unsafe { libc::kill(-pid, libc::SIGTERM) };
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).output();
            }
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            std::process::exit(0);
        }
        Err(_) => {
            log_line(&home, "smoke: readiness timeout or backend exited");
            eprintln!("mqdh-desktop-smoke: FAIL readiness timeout or backend exited");
            if let Ok(log) = fs::read_to_string(home.join("logs").join("mqdh-desktop.log")) {
                let tail: Vec<&str> = log.lines().rev().take(30).collect();
                for line in tail.into_iter().rev() {
                    eprintln!("log: {line}");
                }
            }
            let _ = child.kill();
            std::process::exit(1);
        }
    }
}

fn start_workbench(app: &tauri::AppHandle, window: &tauri::WebviewWindow, state: &ShellState) -> Result<(), String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let home = prepare_home()?;
    let (tree, node) = resolve_runtime(&home, Some(app), &executable, &|status| {
        show_status(window, status);
    })?;
    show_status(window, StartupProgress::running("launch", "正在启动本地服务并等待工作台就绪…"));
    let (stdout, stderr) = {
        let mut slot = state.child.lock().map_err(|error| error.to_string())?;
        if state.stopping.load(Ordering::SeqCst) {
            return Ok(());
        }
        let mut child = backend_command(&node, &tree, &home).spawn()
            .map_err(|error| format!("cannot start the MQDH backend: {error}"))?;
        let pipes = (child.stdout.take(), child.stderr.take());
        *slot = Some(child);
        pipes
    };
    let (ready, signal) = mpsc::channel();
    if let Some(stdout) = stdout {
        let home = state.home.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                log_line(&home, &format!("backend: {line}"));
                if let Some(url) = extract_url(&line) {
                    let _ = ready.send(url);
                }
            }
        });
    }
    if let Some(stderr) = stderr {
        let home = state.home.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                log_line(&home, &format!("backend stderr: {line}"));
            }
        });
    }
    let url = signal.recv_timeout(READY_TIMEOUT).map_err(|error| match error {
        mpsc::RecvTimeoutError::Disconnected => "本地服务在就绪前退出",
        mpsc::RecvTimeoutError::Timeout => "本地服务在 120 秒内未就绪",
    })?;
    let port = url.port().ok_or("本地服务没有提供就绪端口")?;
    state.port.store(port, Ordering::SeqCst);
    show_status(window, StartupProgress::done("launch", "启动并打开工作台"));
    log_line(&state.home, &format!("ready: origin=http://{LOOPBACK}:{port}"));
    let mut base = url.clone();
    base.set_query(None);
    // Start on the loopback origin before redeeming the launch token. WebKit
    // does not send the SameSite=Strict cookie on a cross-origin redirect.
    *state.pending_login.lock().map_err(|error| error.to_string())? = Some(url);
    window.navigate(base).map_err(|error| error.to_string())
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.iter().any(|argument| argument == "--version" || argument == "-V") {
        println!("mqdh-desktop {HOST_VERSION} (app {VERSION})");
        return;
    }
    if arguments.iter().any(|argument| argument == "--smoke") {
        run_smoke();
    }
    let builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));

    let app = builder
        .setup(move |app| {
            let state = Arc::new(ShellState {
                child: Mutex::new(None),
                port: AtomicU16::new(0),
                pending_login: Mutex::new(None),
                home: resolve_home(),
                starting: AtomicBool::new(false),
                stopping: AtomicBool::new(false),
            });
            app.manage(state.clone());

            let navigation_state = state.clone();
            let new_window_state = state.clone();
            let mut window_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("MQDH")
                .inner_size(1280.0, 860.0)
                .min_inner_size(760.0, 560.0)
                .center();
            if let Some(icon) = app.default_window_icon() {
                window_builder = window_builder.icon(icon.clone())?;
            }
            window_builder
                .on_navigation(move |url| {
                    let port = navigation_state.port.load(Ordering::SeqCst);
                    let allowed = is_allowed_navigation(url, port);
                    if !allowed {
                        if is_external_web_url(url, port) {
                            let _ = open::that(url.as_str());
                        }
                        log_line(&navigation_state.home, &format!("blocked navigation: {url}"));
                    }
                    allowed
                })
                .on_new_window(move |url, _features| {
                    let port = new_window_state.port.load(Ordering::SeqCst);
                    if is_external_web_url(&url, port) {
                        let _ = open::that(url.as_str());
                        log_line(&new_window_state.home, &format!("opened external window: {url}"));
                    } else if url.scheme() != "about" {
                        log_line(&new_window_state.home, &format!("blocked new window: {url}"));
                    }
                    NewWindowResponse::Deny
                })
                .on_page_load(move |window, payload| {
                    if payload.event() != PageLoadEvent::Finished || state.stopping.load(Ordering::SeqCst) {
                        return;
                    }
                    let url = payload.url();
                    if url.scheme() == "http"
                        && url.host_str() == Some(LOOPBACK)
                        && url.port() == Some(state.port.load(Ordering::SeqCst))
                        && url.path() == "/"
                        && url.query().is_none()
                    {
                        if let Some(login) = state.pending_login.lock().ok().and_then(|mut url| url.take()) {
                            let login = serde_json::json!(login.as_str());
                            if let Err(error) = window.eval(&format!("window.location.replace({login});")) {
                                log_line(&state.home, &format!("startup: cannot open the local sign-in URL: {error}"));
                            }
                        }
                        return;
                    }
                    if !(url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
                        || state.starting.swap(true, Ordering::SeqCst)
                    {
                        return;
                    }
                    let handle = window.app_handle().clone();
                    let state = state.clone();
                    std::thread::spawn(move || {
                        if let Err(error) = start_workbench(&handle, &window, &state) {
                            state.stop_backend();
                            state.port.store(0, Ordering::SeqCst);
                            if let Ok(mut login) = state.pending_login.lock() {
                                login.take();
                            }
                            log_line(&state.home, &format!("startup: {error}"));
                            state.starting.store(false, Ordering::SeqCst);
                            show_error(&window, &state.home, &error);
                        }
                    });
                })
                .build()?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the MQDH desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            if let Some(state) = app_handle.try_state::<Arc<ShellState>>() {
                state.stop();
            }
        }
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<Arc<ShellState>>() {
                state.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{extract_url, is_allowed_navigation, is_external_web_url, redact, redact_paths};
    use tauri::Url;

    #[test]
    fn readiness_accepts_only_the_announced_local_login_url() {
        assert!(extract_url("dsh web: http://127.0.0.1:1234/?token=fixture").is_some());
        assert!(extract_url("dsh web: http://127.0.0.1:1234/").is_none());
        assert!(extract_url("other: http://127.0.0.1:1234/?token=fixture").is_none());
    }

    #[test]
    fn redacts_tokens_oauth_params_and_api_keys() {
        let launch = redact("dsh web: http://127.0.0.1:4321/?token=secret123&next=/mqdh");
        assert_eq!(launch, "dsh web: http://127.0.0.1:4321/?token=<redacted>&next=/mqdh");

        let oauth = redact(
            "opened external window: https://platform.deepseek.com/dsh/authorize?code=abc123&state=xyz789&access_token=tok1",
        );
        assert_eq!(
            oauth,
            "opened external window: https://platform.deepseek.com/dsh/authorize?code=<redacted>&state=<redacted>&access_token=<redacted>"
        );

        let key = redact("Authorization: Bearer topsecret999 key=sk-live1234567890");
        assert_eq!(key, "Authorization: Bearer <redacted> key=<redacted>");

        let bare_key = redact("rejected sk-live1234567890 in body");
        assert_eq!(bare_key, "rejected sk-<redacted> in body");

        let signed = redact(
            "redirect: https://s3.cflmy.cn/x?X-Amz-Signature=abc123&X-Amz-Credential=cred456&X-Amz-Security-Token=tok789",
        );
        assert_eq!(
            signed,
            "redirect: https://s3.cflmy.cn/x?X-Amz-Signature=<redacted>&X-Amz-Credential=<redacted>&X-Amz-Security-Token=<redacted>"
        );
    }

    #[test]
    fn redacts_the_resolved_home_directory_from_diagnostics() {
        let home = std::env::temp_dir().join("mqdh-redact-home");
        let line = format!(
            "runtime: cannot read {}/runtime/mqdh-x/payload.tar.gz",
            home.display()
        );
        let redacted = redact_paths(&line, &home);
        assert!(redacted.contains("<MQDH_HOME>/runtime/mqdh-x/payload.tar.gz"));
        assert!(!redacted.contains(&home.display().to_string()));
        // A different path that merely shares a prefix must not be mangled.
        let sibling = format!("{}-other/file", home.display());
        assert!(redact_paths(&sibling, &home).contains("-other/file"));
    }

    #[test]
    fn classifies_local_navigation_and_external_oauth_urls() {
        let local = Url::parse("http://127.0.0.1:4321/mqdh?embedded=1#ecosystem").unwrap();
        let wrong_port = Url::parse("http://127.0.0.1:9999/").unwrap();
        let oauth = Url::parse("https://platform.deepseek.com/dsh/authorize?state=abc").unwrap();
        let blank = Url::parse("about:blank").unwrap();
        let file = Url::parse("file:///etc/passwd").unwrap();

        assert!(is_allowed_navigation(&local, 4321));
        assert!(!is_external_web_url(&local, 4321));

        assert!(!is_allowed_navigation(&wrong_port, 4321));
        assert!(is_external_web_url(&wrong_port, 4321));

        assert!(!is_allowed_navigation(&oauth, 4321));
        assert!(is_external_web_url(&oauth, 4321));

        assert!(is_allowed_navigation(&blank, 4321));
        assert!(!is_external_web_url(&blank, 4321));

        assert!(!is_allowed_navigation(&file, 4321));
        assert!(!is_external_web_url(&file, 4321));
    }
}
