//! MQDH desktop shell (Tauri 2).
//!
//! This crate contains desktop adaptation only. The product UI, routes,
//! business state and Harness service stay in the existing MQDH workbench. The
//! shell:
//!
//! 1. resolves the bundled, prebuilt MQDH tree and its Node runtime;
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
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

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
    tree: PathBuf,
}

impl ShellState {
    /// Stop only the process tree this shell started, never unrelated services.
    fn stop(&self) {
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

/// Extract the verified portable tree into the user data directory once.
///
/// Tauri's Linux deb walker drops symlinks, and the pnpm `node_modules` tree is
/// symlink-based. The installer therefore ships the cold-install-verified
/// `.tar.gz` as one resource and the shell materialises it here, preserving the
/// exact bytes and symlinks. Later starts reuse the completed tree.
fn ensure_runtime(archive: &Path, home: &Path) -> Result<(PathBuf, PathBuf), String> {
    let root = home.join("runtime");
    let tree = root.join("mqdh");
    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let marked = tree.join(".complete");
    if marked.is_file()
        && tree.join("scripts").join("mqdh.mjs").is_file()
        && tree.join("runtime").join(node_name).is_file()
    {
        return Ok((tree.clone(), tree.join("runtime").join(node_name)));
    }
    fs::create_dir_all(&root).map_err(|error| format!("cannot create {}: {error}", root.display()))?;
    let temporary = root.join(format!("extract-{}", std::process::id()));
    let _ = fs::remove_dir_all(&temporary);
    fs::create_dir_all(&temporary).map_err(|error| format!("cannot create extraction dir: {error}"))?;
    log_line(home, &format!("runtime: extracting {}", archive.display()));
    // Extract with the platform `tar` (GNU tar / bsdtar / Windows tar), which
    // preserves the pnpm symlink tree exactly. The bundled archive is trusted
    // release content; the extraction target is a fresh app-owned directory.
    let status = Command::new("tar")
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(&temporary)
        .status()
        .map_err(|error| format!("cannot run tar for {}: {error}", archive.display()))?;
    if !status.success() {
        return Err(format!("runtime archive extraction failed: {status}"));
    }
    let top = fs::read_dir(&temporary)
        .map_err(|error| format!("cannot inspect extraction dir: {error}"))?
        .filter_map(Result::ok)
        .find(|entry| entry.path().is_dir())
        .map(|entry| entry.path())
        .ok_or_else(|| "runtime archive has no tree directory".to_string())?;
    let _ = fs::remove_dir_all(&tree);
    fs::rename(&top, &tree).map_err(|error| format!("cannot activate runtime tree: {error}"))?;
    let _ = fs::remove_dir_all(&temporary);
    let node = tree.join("runtime").join(node_name);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = fs::metadata(&node) {
            let mut permissions = metadata.permissions();
            permissions.set_mode(0o755);
            let _ = fs::set_permissions(&node, permissions);
        }
    }
    fs::write(&marked, b"ok\n").map_err(|error| format!("cannot mark runtime tree: {error}"))?;
    if !tree.join("scripts").join("mqdh.mjs").is_file() || !node.is_file() {
        return Err("extracted runtime tree is incomplete".to_string());
    }
    log_line(home, &format!("runtime: ready {}", tree.display()));
    Ok((tree, node))
}

/// Locate a bundled runtime archive beside the executable (deb/windows layout).
fn resolve_runtime(home: &Path, app: Option<&tauri::AppHandle>, executable: &Path) -> Result<(PathBuf, PathBuf), String> {
    if let Some(value) = std::env::var_os("MQDH_TAURI_TREE") {
        let tree = PathBuf::from(value);
        let node = if cfg!(windows) { tree.join("runtime").join("node.exe") } else { tree.join("runtime").join("node") };
        if tree.join("scripts").join("mqdh.mjs").is_file() && node.is_file() {
            return Ok((tree, node));
        }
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
            return ensure_runtime(&archive, home);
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
    let (tree, node) = match resolve_runtime(&home, None, &exe) {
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

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.iter().any(|argument| argument == "--version" || argument == "-V") {
        println!("mqdh {VERSION}");
        return;
    }
    if arguments.iter().any(|argument| argument == "--smoke") {
        run_smoke();
    }
    // Window startup never handles smoke; the branch is kept false so the
    // shared setup below has one code path.
    let smoke = false;

    let builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));

    let app = builder
        .setup(move |app| {
            let home = resolve_home();
            let executable = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("mqdh-desktop"));
            let (tree, node) = match resolve_runtime(&home, Some(app.handle()), &executable) {
                Ok(value) => value,
                Err(error) => {
                    log_line(&home, &format!("startup: {error}"));
                    if smoke {
                        eprintln!("mqdh-desktop-smoke: FAIL {error}");
                        std::process::exit(1);
                    }
                    return Err(std::io::Error::new(std::io::ErrorKind::Other, error).into());
                }
            };
            if let Err(error) = fs::create_dir_all(&home) {
                return Err(std::io::Error::new(std::io::ErrorKind::Other, format!("cannot create MQDH_HOME {}: {error}", home.display())).into());
            }

            let state = Arc::new(ShellState {
                child: Mutex::new(None),
                port: AtomicU16::new(0),
                home: home.clone(),
                tree: tree.clone(),
            });
            app.manage(state.clone());
            log_line(
                &home,
                &format!("startup: version={VERSION} tree={} node={}", tree.display(), node.display()),
            );

            let mut command = backend_command(&node, &tree, &home);
            let mut child = match command.spawn() {
                Ok(child) => child,
                Err(error) => {
                    log_line(&home, &format!("spawn failed: {error}"));
                    if smoke {
                        eprintln!("mqdh-desktop-smoke: FAIL spawn {error}");
                        std::process::exit(1);
                    }
                    return Err(std::io::Error::new(std::io::ErrorKind::Other, format!("cannot start the MQDH backend: {error}")).into());
                }
            };
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            *state.child.lock().expect("backend mutex") = Some(child);

            let (ready_tx, ready_rx) = mpsc::channel::<String>();
            let state_for_stdout = state.clone();
            if let Some(stdout) = stdout {
                std::thread::spawn(move || {
                    let reader = BufReader::new(stdout);
                    for line in reader.lines() {
                        let Ok(line) = line else { break };
                        let home = state_for_stdout.home.clone();
                        log_line(&home, &format!("backend: {line}"));
                        if let Some(url) = extract_url(&line) {
                            if let Ok(parsed) = Url::parse(&url) {
                                if let Some(port) = parsed.port() {
                                    state_for_stdout.port.store(port, Ordering::SeqCst);
                                    log_line(&home, &format!("ready: origin=http://{LOOPBACK}:{port}"));
                                    let _ = ready_tx.send(url);
                                    return;
                                }
                            }
                        }
                    }
                });
            }
            let state_for_stderr = state.clone();
            if let Some(stderr) = stderr {
                std::thread::spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        log_line(&state_for_stderr.home, &format!("backend stderr: {line}"));
                    }
                });
            }

            if smoke {
                let state = state.clone();
                std::thread::spawn(move || match ready_rx.recv_timeout(READY_TIMEOUT) {
                    Ok(_url) => {
                        println!("mqdh-desktop-smoke: ready origin=http://{LOOPBACK}:{}", state.port.load(Ordering::SeqCst));
                        state.stop();
                        std::process::exit(0);
                    }
                    Err(_) => {
                        log_line(&state.home, "smoke: readiness timeout");
                        eprintln!("mqdh-desktop-smoke: FAIL readiness timeout");
                        state.stop();
                        std::process::exit(1);
                    }
                });
                return Ok(());
            }

            let navigation_state = state.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("ui/index.html".into()))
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

            let window_for_ready = window.clone();
            let state_for_ready = state.clone();
            std::thread::spawn(move || {
                match ready_rx.recv_timeout(READY_TIMEOUT) {
                    Ok(url) => {
                        let json = serde_json::to_string(&url).unwrap_or_default();
                        let script = format!("window.location.replace({json});");
                        let _ = window_for_ready.eval(&script);
                    }
                    Err(_) => {
                        log_line(&state_for_ready.home, "startup: readiness timeout");
                        show_error(&window_for_ready, "本地服务在 120 秒内未就绪");
                    }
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
