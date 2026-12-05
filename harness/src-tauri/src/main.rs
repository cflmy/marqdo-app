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

use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

mod runtime;
use runtime::{RuntimeDependency, ensure_runtime};

/// Product version embedded from the package manifest at compile time.
const VERSION: &str = env!("MQDH_PRODUCT_VERSION");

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
    home: PathBuf,
    stopping: AtomicBool,
}

impl ShellState {
    /// Stop only the process tree this shell started, never unrelated services.
    fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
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

/// Redact the readiness token before persisting diagnostics.
fn redact(line: &str) -> String {
    let mut value = line.to_string();
    if let Some(index) = value.find("token=") {
        let start = index + "token=".len();
        let end = value[start..]
            .find(|character: char| character == '&' || character.is_whitespace())
            .map(|offset| start + offset)
            .unwrap_or(value.len());
        value.replace_range(start..end, "<redacted>");
    }
    value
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
        redact(message)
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

/// Locate a bundled runtime archive beside the executable (deb/windows layout).
fn resolve_runtime(
    home: &Path,
    app: Option<&tauri::AppHandle>,
    executable: &Path,
    on_status: &dyn Fn(&str),
) -> Result<(PathBuf, PathBuf), String> {
    if let Some(value) = std::env::var_os("MQDH_TAURI_TREE") {
        let tree = PathBuf::from(value);
        let node = if cfg!(windows) { tree.join("runtime").join("node.exe") } else { tree.join("runtime").join("node") };
        if tree.join("scripts").join("mqdh.mjs").is_file() && node.is_file() {
            return Ok((tree, node));
        }
    }
    if let Some(value) = option_env!("MQDH_RUNTIME_DEPENDENCY") {
        let dependency = RuntimeDependency::parse(value)?;
        let local = std::env::var_os("MQDH_TAURI_RUNTIME_ARCHIVE").map(PathBuf::from);
        return ensure_runtime(local.as_deref(), Some(&dependency), home, on_status);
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
            return ensure_runtime(Some(&archive), None, home, on_status);
        }
    }
    Err("bundled MQDH runtime archive is missing from the installation".to_string())
}

/// Locate the local workbench URL in the launcher's readiness output.
fn extract_url(line: &str) -> Option<String> {
    let marker = format!("http://{LOOPBACK}:");
    let start = line.find(&marker)?;
    let tail = line.get(start..)?;
    let end = tail
        .find(|character: char| character.is_whitespace())
        .unwrap_or(tail.len());
    let url = tail.get(..end)?.trim();
    if url.contains("token=") {
        Some(url.to_string())
    } else {
        None
    }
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

/// Update the static startup splash with the current bootstrap stage.
fn show_status(window: &tauri::WebviewWindow, message: &str) {
    let escaped = serde_json::to_string(message).unwrap_or_else(|_| "\"正在准备 MQDH…\"".to_string());
    let script = format!(
        "var el = document.querySelector('#status') || document.querySelector('p'); if (el) el.textContent = {escaped};"
    );
    let _ = window.eval(&script);
}

/// Render a static startup error inside the window without a second page build.
fn show_error(window: &tauri::WebviewWindow, detail: &str) {
    let escaped = serde_json::to_string(detail).unwrap_or_else(|_| "\"启动失败\"".to_string());
    let script = format!(
        "document.body.innerHTML = '<main style=\"max-width:36rem;padding:2rem;font:14px/1.7 system-ui,sans-serif\"><h1 style=\"font-size:1.15rem\">MQDH 未能启动本地工作台</h1><p>本地 Harness 服务启动超时或异常退出。应用只使用本机回环服务。</p><p style=\"opacity:.7\">请退出后重新打开；诊断日志位于用户数据目录的 logs/mqdh-desktop.log。</p><p style=\"opacity:.5;font-size:.85em\"></p></main>'; document.querySelector('p:last-child').textContent = {escaped};"
    );
    let _ = window.eval(&script);
}

/// Test-only smoke: start the real bundled backend through the packaged tree
/// without creating a window, so CI can prove resources + launcher + readiness
/// on a headless Linux host. It never connects to a non-loopback origin.
fn run_smoke() -> ! {
    let home = resolve_home();
    let _ = fs::create_dir_all(&home);
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("mqdh-desktop"));
    let (tree, node) = match resolve_runtime(&home, None, &exe, &|msg| {
        eprintln!("mqdh-desktop-smoke: {msg}");
    }) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("mqdh-desktop-smoke: FAIL {error}");
            std::process::exit(1);
        }
    };
    log_line(&home, &format!("smoke: tree={} version={VERSION}", tree.display()));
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
            if let Some(url) = extract_url(&line) {
                if let Ok(parsed) = Url::parse(&url) {
                    if let Some(port) = parsed.port() {
                        let _ = ready_tx.send(port);
                        return;
                    }
                }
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
    fs::create_dir_all(&state.home).map_err(|error| error.to_string())?;
    let (tree, node) = resolve_runtime(&state.home, Some(app), &executable, &|msg| {
        show_status(window, msg);
    })?;
    let (stdout, stderr) = {
        let mut slot = state.child.lock().map_err(|error| error.to_string())?;
        if state.stopping.load(Ordering::SeqCst) {
            return Ok(());
        }
        let mut child = backend_command(&node, &tree, &state.home).spawn()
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
                    if let Some(port) = Url::parse(&url).ok().and_then(|url| url.port()) {
                        let _ = ready.send((url, port));
                    }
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
    let (url, port) = signal.recv_timeout(READY_TIMEOUT).map_err(|_| "本地服务在 120 秒内未就绪")?;
    state.port.store(port, Ordering::SeqCst);
    log_line(&state.home, &format!("ready: origin=http://{LOOPBACK}:{port}"));
    let url = serde_json::to_string(&url).map_err(|error| error.to_string())?;
    window.eval(&format!("window.location.replace({url});")).map_err(|error| error.to_string())
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.iter().any(|argument| argument == "--version" || argument == "-V") {
        println!("mqdh {VERSION}");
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
                home: resolve_home(),
                stopping: AtomicBool::new(false),
            });
            app.manage(state.clone());

            let navigation_state = state.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("MQDH")
                .inner_size(1280.0, 860.0)
                .min_inner_size(760.0, 560.0)
                .center()
                .on_navigation(move |url| {
                    let allowed = match url.scheme() {
                        "tauri" => true,
                        "about" => true,
                        "http" | "https" => {
                            let host = url.host_str().unwrap_or_default();
                            let port = url.port().unwrap_or(0);
                            (host == LOOPBACK && port != 0 && port == navigation_state.port.load(Ordering::SeqCst))
                                || host == "tauri.localhost"
                        }
                        _ => false,
                    };
                    if !allowed {
                        let _ = open::that(url.as_str());
                        log_line(&navigation_state.home, &format!("blocked navigation: {url}"));
                    }
                    allowed
                })
                .build()?;

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                if let Err(error) = start_workbench(&handle, &window, &state) {
                    log_line(&state.home, &format!("startup: {error}"));
                    show_error(&window, &error);
                }
            });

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
