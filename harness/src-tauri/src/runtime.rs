use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use super::{log_line, VERSION};

/// The build embeds exactly one dependency for the installer’s platform.
#[derive(serde::Deserialize)]
pub(super) struct RuntimeDependency {
    url: String,
    sha256: String,
    bytes: u64,
}

impl RuntimeDependency {
    pub(super) fn parse(value: &str) -> Result<Self, String> {
        let dependency: Self = serde_json::from_str(value)
            .map_err(|error| format!("invalid MQDH runtime descriptor: {error}"))?;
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

fn verify_runtime_archive(path: &Path, dependency: &RuntimeDependency) -> Result<(), String> {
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
    loop {
        let count = file
            .read(&mut chunk)
            .map_err(|error| format!("cannot hash MQDH dependency: {error}"))?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
    }
    let actual = hash.finalize();
    let digest: String = actual.iter().map(|byte| format!("{byte:02x}")).collect();
    if digest != dependency.sha256 {
        return Err("MQDH dependency SHA-256 mismatch".to_string());
    }
    Ok(())
}

fn download_runtime(dependency: &RuntimeDependency, path: &Path) -> Result<(), String> {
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
        .stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let status = cmd
        .status()
        .map_err(|error| format!("cannot start MQDH dependency download: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "MQDH dependency download failed: {status}. Check your network and start MQDH again."
        ))
    }
}

fn installed_runtime(tree: &Path) -> Option<PathBuf> {
    let node = tree
        .join("runtime")
        .join(if cfg!(windows) { "node.exe" } else { "node" });
    (tree.join("scripts/mqdh.mjs").is_file() && node.is_file()).then_some(node)
}

/// Extract next to the final directory and activate only after bootstrap.
pub(super) fn ensure_runtime(
    archive: Option<&Path>,
    dependency: Option<&RuntimeDependency>,
    home: &Path,
    on_status: &dyn Fn(&str),
) -> Result<(PathBuf, PathBuf), String> {
    let root = home.join("runtime");
    let identity = dependency
        .map(|value| value.sha256.as_str())
        .unwrap_or("legacy");
    let tree = root.join(format!("mqdh-{identity}"));
    if tree.join(".complete").is_file() {
        if let Some(node) = installed_runtime(&tree) {
            on_status("已命中本地校验通过的 MQDH 运行环境，正在启动工作台…");
            return Ok((tree, node));
        }
        return Err("installed MQDH runtime is incomplete".to_string());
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
    result
}

fn install_runtime(
    archive: Option<&Path>,
    dependency: Option<&RuntimeDependency>,
    home: &Path,
    temporary: &Path,
    tree: &Path,
    on_status: &dyn Fn(&str),
) -> Result<(PathBuf, PathBuf), String> {
    let download = temporary.join("runtime.tar.gz");
    let archive = match archive {
        Some(path) => path,
        None => {
            let descriptor = dependency.ok_or("missing MQDH runtime descriptor")?;
            on_status("正在从官方发行源下载 MQDH 运行依赖…");
            log_line(home, "runtime: downloading the declared MQDH dependency");
            download_runtime(descriptor, &download)?;
            &download
        }
    };
    if let Some(descriptor) = dependency {
        on_status("正在校验 MQDH 运行依赖的体积与 SHA-256 摘要…");
        verify_runtime_archive(archive, descriptor)?;
    }
    let extract = temporary.join("tree");
    fs::create_dir(&extract).map_err(|error| error.to_string())?;
    on_status("正在解压已校验的 MQDH 运行环境…");
    log_line(home, "runtime: extracting the verified MQDH dependency");
    let mut tar_cmd = Command::new("tar");
    tar_cmd
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(&extract)
        .stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        tar_cmd.creation_flags(0x08000000);
    }
    let status = tar_cmd
        .status()
        .map_err(|error| format!("cannot extract MQDH dependency: {error}"))?;
    if !status.success() {
        return Err(format!("MQDH dependency extraction failed: {status}"));
    }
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
    if dependency.is_some() {
        on_status("正在下载并校验 Marqdo CLI、Worker 与标准库 Bundle…");
        log_line(
            home,
            "runtime: installing Marqdo CLI, worker and Std Bundle",
        );
        let mut command = Command::new(node);
        command
            .arg(source.join("scripts/mqdh.mjs"))
            .arg("bootstrap")
            .arg("--channel")
            .arg(if VERSION.contains('-') {
                "beta"
            } else {
                "stable"
            })
            .current_dir(&source)
            .env("MQDH_HOME", home)
            .stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let status = command
            .status()
            .map_err(|error| format!("cannot install Marqdo runtime: {error}"))?;
        if !status.success() {
            return Err(format!(
                "Marqdo dependency installation failed: {status}. Start MQDH again to retry."
            ));
        }
    }
    fs::write(source.join(".complete"), b"ok\n").map_err(|error| error.to_string())?;
    if let Err(error) = fs::rename(&source, tree) {
        if !tree.join(".complete").is_file() {
            return Err(format!("cannot activate MQDH runtime: {error}"));
        }
    }
    let node = installed_runtime(tree).ok_or("activated MQDH runtime is incomplete")?;
    on_status("依赖已就绪，正在启动 MQDH 本地工作台…");
    log_line(home, "runtime: ready");
    Ok((tree.to_path_buf(), node))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let err = ensure_runtime(Some(&archive), Some(&dep), &home, &|_| {}).unwrap_err();
        assert!(err.contains("SHA-256 mismatch"), "unexpected error: {err}");
        assert!(!home.join("runtime").join(format!("mqdh-{}", dep.sha256)).exists());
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
        let node = tree.join("runtime").join(if cfg!(windows) { "node.exe" } else { "node" });
        fs::write(&node, b"stub").unwrap();
        fs::write(tree.join("scripts/mqdh.mjs"), b"// stub").unwrap();
        fs::write(tree.join(".complete"), b"ok\n").unwrap();
        let dep = RuntimeDependency {
            url: "https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.1/cached.tar.gz".to_string(),
            sha256: digest,
            bytes: 100,
        };
        let (resolved_tree, resolved_node) = ensure_runtime(None, Some(&dep), &home, &|_| {}).unwrap();
        assert_eq!(resolved_tree, tree);
        assert_eq!(resolved_node, node);
        let _ = fs::remove_dir_all(&dir);
    }
}
