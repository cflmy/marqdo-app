# MQDH Tauri Windows NSIS build (native Windows only).
#
# Runs on a real Windows build agent, not under Wine and not cross-compiled from
# Linux. Installation/uninstallation smoke must run on a clean Windows target.
#
# The Tauri runtime archive is staged by stage-tree-windows.ps1 as a flat,
# reparse-point-free production tree: pnpm's default link farm cannot be
# extracted on a clean Windows host without symlink privileges. Type checking is
# covered by the same-SHA Linux lane, so this lane only builds artifacts.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'build-windows.ps1 requires a native Windows agent' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node 24 is required' }
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) { throw 'pnpm 11 is required' }

$version = (Get-Content packages/marqdo/harness/package.json -Raw | ConvertFrom-Json).version
# pnpm/action-setup already provides the pinned pnpm on GitHub-hosted runners;
# only fall back to corepack on a bare build host.
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  corepack enable
  corepack prepare pnpm@11.28.5 --activate
}
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "workspace dependency install failed: $LASTEXITCODE" }
$env:DSH_CLIENT_TITLE = if ($env:DSH_CLIENT_TITLE) { $env:DSH_CLIENT_TITLE } else { 'Marqdo Harness' }
pnpm run build:artifacts
if ($LASTEXITCODE -ne 0) { throw "workspace build failed: $LASTEXITCODE" }
$target = 'x86_64-pc-windows-msvc'
$out = if ($env:MARQDO_CI_OUT) { $env:MARQDO_CI_OUT } else { '.ci' }
& pwsh -NoProfile -File scripts/tauri/stage-tree-windows.ps1
if ($LASTEXITCODE -ne 0) { throw "Windows runtime staging failed: $LASTEXITCODE" }
$stageJson = Get-Content (Join-Path $out "runtime-stage-$target.json") -Raw | ConvertFrom-Json
node scripts/tauri/runtime-dependency.mjs --app $stageJson.app.path --node $stageJson.node.path --node-version $stageJson.nodeVersion --target $target
if ($LASTEXITCODE -ne 0) { throw "Windows runtime descriptor failed: $LASTEXITCODE" }
$depJson = Get-Content (Join-Path $out "runtime-dependency-$target.json") -Raw | ConvertFrom-Json
$appArchive = $depJson.app.archive
$nodeArchive = $depJson.node.archive
node scripts/tauri/verify-runtime-budget.mjs $appArchive $nodeArchive --out (Join-Path $out "runtime-budget-$target.json")
if ($LASTEXITCODE -ne 0) { throw "Windows runtime budget check failed: $LASTEXITCODE" }
Remove-Item -Recurse -Force src-tauri/resources -ErrorAction SilentlyContinue
# The staged runtime archive is distributed separately;
# dropping the install tree keeps the 2-core runner inside its disk budget.
Remove-Item -Recurse -Force node_modules -ErrorAction SilentlyContinue
if (-not (Test-Path src-tauri/icons/icon.ico)) { tauri icon src-tauri/icons/icon.png --output src-tauri/icons }
$env:MQDH_SOURCE_SHA = if ($env:MQDH_SOURCE_SHA) { $env:MQDH_SOURCE_SHA } else { (git rev-parse HEAD) }
# Pass the version override as a config file: the npm tauri.cmd shim rewrites
# quotes inconsistently with inline JSON on cmd.exe.
$runnerTemp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$tauriConfig = Join-Path $runnerTemp 'mqdh-tauri-config.json'
Set-Content -Path $tauriConfig -Value ("{`"version`":`"$version`"}") -Encoding utf8NoBOM
tauri build --bundles nsis --config $tauriConfig
if ($LASTEXITCODE -ne 0) { throw "NSIS build failed: $LASTEXITCODE" }
# A reused build tree can hold installers from other product versions. Select
# the one this build just produced; an older package must never be published
# under the current version name (marqdo-app-harness#57).
$setup = Get-ChildItem src-tauri/target/release/bundle/nsis -Filter "*$version*setup.exe" | Select-Object -First 1
if (-not $setup) { throw 'NSIS installer was not produced' }
New-Item -ItemType Directory -Force .ci | Out-Null
$final = ".ci/mqdh-$version-windows-x86_64-setup.exe"
Copy-Item $setup.FullName $final
$sigState = 'unsigned'
if (Get-Command Get-AuthenticodeSignature -ErrorAction SilentlyContinue) {
  $authSig = Get-AuthenticodeSignature -FilePath $final
  if ($authSig.Status -eq 'Valid') { $sigState = 'signed' }
}
node scripts/tauri/collect-installer.mjs --installer $final nsis x86_64-pc-windows-msvc --signature $sigState
Write-Output "build-windows: silent install (signature=$sigState)"
$install = Start-Process -FilePath $final -ArgumentList '/S' -PassThru
if (-not $install.WaitForExit(240000)) { $install.Kill(); throw 'NSIS silent install timed out' }
if ($install.ExitCode -ne 0) { throw "NSIS silent install failed: $($install.ExitCode)" }
# The Cargo binary keeps its package name (`mqdh-desktop`), so locate whatever
# executable the NSIS bundle installed instead of assuming a product-named one.
$installRoot = Join-Path $env:LOCALAPPDATA 'MQDH'
if (-not (Test-Path $installRoot)) {
  $installRoot = Get-ChildItem $env:LOCALAPPDATA -Directory -Filter 'MQDH' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $installRoot -or -not (Test-Path $installRoot)) { throw "per-user NSIS install directory not found under $env:LOCALAPPDATA" }
$installed = Get-ChildItem $installRoot -Filter '*.exe' -Recurse |
  Where-Object { $_.Name -notmatch '^uninstall' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $installed) { throw "per-user NSIS install has no application executable under $installRoot" }
Write-Output "build-windows: installed $installed"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tauri/verify-windows-icons.ps1 -Installer $final -Installed $installed -OutDir $out
if ($LASTEXITCODE -ne 0) { throw "Windows icon and shortcut verification failed: $LASTEXITCODE" }
$versionProcess = Start-Process -FilePath $installed -ArgumentList '--version' -PassThru -NoNewWindow
if (-not $versionProcess.WaitForExit(90000)) { $versionProcess.Kill(); throw 'installed --version timed out' }
if ($versionProcess.ExitCode -ne 0) { throw "installed --version failed: $($versionProcess.ExitCode)" }
Write-Output "build-windows: installed version command passed"
$smokeHome = Join-Path $runnerTemp ("MQDH Smoke " + [guid]::NewGuid().ToString('N').Substring(0, 8))
$env:MQDH_HOME = $smokeHome
$env:MQDH_TAURI_APP_ARCHIVE = $appArchive
$env:MQDH_TAURI_NODE_ARCHIVE = $nodeArchive
$smoke = Start-Process -FilePath $installed -ArgumentList '--smoke' -PassThru -NoNewWindow
if (-not $smoke.WaitForExit(420000)) { $smoke.Kill(); throw 'installed backend --smoke timed out' }
if ($smoke.ExitCode -ne 0) {
  $logPath = Join-Path $smokeHome 'logs/mqdh-desktop.log'
  if (Test-Path $logPath) { Get-Content $logPath | Write-Error }
  throw "installed backend --smoke failed: $($smoke.ExitCode)"
}
Write-Output "build-windows: installed backend smoke passed"
# Seed user config and private knowledge, then prove overwrite upgrade preserves MQDH_HOME
# and reuses the cached Node runtime layer without re-supplying MQDH_TAURI_NODE_ARCHIVE.
$sentinelConfigDir = Join-Path $smokeHome 'config'
$sentinelKnowDir = Join-Path $smokeHome 'knowledge/sources'
New-Item -ItemType Directory -Force $sentinelConfigDir, $sentinelKnowDir | Out-Null
$sentinelConfig = Join-Path $sentinelConfigDir 'user-sentinel.json'
$sentinelNote = Join-Path $sentinelKnowDir 'sentinel.md'
Set-Content -Path $sentinelConfig -Value '{"sentinel":"preserve-windows"}' -Encoding utf8NoBOM
Set-Content -Path $sentinelNote -Value '# Private Note' -Encoding utf8NoBOM
Write-Output "build-windows: overwrite upgrade"
# Seed a stale hashed icon and legacy Desktop shortcut pointing to the exe icon
# (pre-#52 behavior) to verify overwrite upgrade cleans stale icons and rebinds
# both Start Menu and Desktop shortcuts to the current content-hashed `.ico`.
$staleIcon = Join-Path $installRoot 'mqdh-icon-00000000.ico'
Set-Content -Path $staleIcon -Value 'stale' -Encoding ascii
$legacyDesktopDir = Join-Path $env:USERPROFILE 'Desktop'
New-Item -ItemType Directory -Force $legacyDesktopDir | Out-Null
$legacyDesktopLink = Join-Path $legacyDesktopDir 'MQDH.lnk'
$wsh = New-Object -ComObject WScript.Shell
$legacyShortcut = $wsh.CreateShortcut($legacyDesktopLink)
$legacyShortcut.TargetPath = $installed
$legacyShortcut.IconLocation = "$installed,0"
$legacyShortcut.Save()
$upgrade = Start-Process -FilePath $final -ArgumentList '/S' -PassThru
if (-not $upgrade.WaitForExit(240000)) { $upgrade.Kill(); throw 'NSIS overwrite upgrade timed out' }
if ($upgrade.ExitCode -ne 0) { throw "NSIS overwrite upgrade failed: $($upgrade.ExitCode)" }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tauri/verify-windows-icons.ps1 -Installer $final -Installed $installed -OutDir $out -RequireDesktopShortcut
if ($LASTEXITCODE -ne 0) { throw "Windows post-upgrade icon and shortcut verification failed: $LASTEXITCODE" }
Remove-Item Env:MQDH_TAURI_NODE_ARCHIVE -ErrorAction SilentlyContinue
$smoke2 = Start-Process -FilePath $installed -ArgumentList '--smoke' -PassThru -NoNewWindow
if (-not $smoke2.WaitForExit(420000)) { $smoke2.Kill(); throw 'post-upgrade backend --smoke timed out' }
if ($smoke2.ExitCode -ne 0) { throw "post-upgrade backend --smoke failed: $($smoke2.ExitCode)" }
if ((Get-Content $sentinelConfig -Raw).Trim() -ne '{"sentinel":"preserve-windows"}') { throw 'overwrite upgrade altered user config' }
if ((Get-Content $sentinelNote -Raw).Trim() -ne '# Private Note') { throw 'overwrite upgrade altered private knowledge' }
Write-Output "build-windows: overwrite upgrade & user data preservation passed"
$uninstall = Join-Path (Split-Path $installed) 'uninstall.exe'
if (-not (Test-Path $uninstall)) { throw 'NSIS uninstaller not found' }
$remove = Start-Process -FilePath $uninstall -ArgumentList '/S' -PassThru
if (-not $remove.WaitForExit(120000)) { $remove.Kill(); throw 'NSIS uninstall timed out' }
if ($remove.ExitCode -ne 0) { throw "NSIS uninstall failed: $($remove.ExitCode)" }
for ($second = 0; $second -lt 20 -and (Test-Path $installed); $second++) {
  Start-Sleep -Seconds 1
}
if (Test-Path $installed) { throw 'NSIS uninstall left the application executable in place' }
if ((Get-Content $sentinelConfig -Raw).Trim() -ne '{"sentinel":"preserve-windows"}') { throw 'uninstall altered user config' }
if ((Get-Content $sentinelNote -Raw).Trim() -ne '# Private Note') { throw 'uninstall altered private knowledge' }
Write-Output "build-windows: OK $final (signature=$sigState)"
