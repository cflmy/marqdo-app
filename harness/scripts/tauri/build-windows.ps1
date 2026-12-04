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
$env:DSH_CLIENT_TITLE = if ($env:DSH_CLIENT_TITLE) { $env:DSH_CLIENT_TITLE } else { 'Marqdo Harness' }
pnpm run build:artifacts
if ($LASTEXITCODE -ne 0) { throw "workspace build failed: $LASTEXITCODE" }
& pwsh -NoProfile -File scripts/tauri/stage-tree-windows.ps1
if ($LASTEXITCODE -ne 0) { throw "Windows runtime staging failed: $LASTEXITCODE" }
# The staged runtime archive is the only workspace input the bundler needs;
# dropping the install tree keeps the 2-core runner inside its disk budget.
Remove-Item -Recurse -Force node_modules -ErrorAction SilentlyContinue
if (-not (Test-Path src-tauri/icons/icon.ico)) { tauri icon apps/desktop/resources/icon.png --output src-tauri/icons }
$env:MQDH_SOURCE_SHA = if ($env:MQDH_SOURCE_SHA) { $env:MQDH_SOURCE_SHA } else { (git rev-parse HEAD) }
# Pass the version override as a config file: the npm tauri.cmd shim rewrites
# quotes inconsistently with inline JSON on cmd.exe.
$tauriConfig = Join-Path $env:RUNNER_TEMP 'mqdh-tauri-config.json'
if (-not $env:RUNNER_TEMP) { $tauriConfig = Join-Path $env:TEMP 'mqdh-tauri-config.json' }
Set-Content -Path $tauriConfig -Value ("{`"version`":`"$version`"}") -Encoding utf8NoBOM
tauri build --bundles nsis --config $tauriConfig
if ($LASTEXITCODE -ne 0) { throw "NSIS build failed: $LASTEXITCODE" }
$setup = Get-ChildItem src-tauri/target/release/bundle/nsis -Filter '*.exe' | Select-Object -First 1
if (-not $setup) { throw 'NSIS installer was not produced' }
New-Item -ItemType Directory -Force .ci | Out-Null
$final = ".ci/mqdh-$version-windows-x86_64-setup.exe"
Copy-Item $setup.FullName $final
node scripts/tauri/collect-installer.mjs --installer $final nsis x86_64-pc-windows-msvc
Write-Output "build-windows: silent install"
$install = Start-Process -FilePath $final -ArgumentList '/S' -PassThru
if (-not $install.WaitForExit(240000)) { $install.Kill(); throw 'NSIS silent install timed out' }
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
$versionProcess = Start-Process -FilePath $installed -ArgumentList '--version' -PassThru -NoNewWindow
if (-not $versionProcess.WaitForExit(90000)) { $versionProcess.Kill(); throw 'installed --version timed out' }
Write-Output "build-windows: installed version command passed"
$smokeHome = Join-Path $env:RUNNER_TEMP ("mqdh-smoke-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
if (-not $env:RUNNER_TEMP) { $smokeHome = Join-Path $env:TEMP ("mqdh-smoke-" + [guid]::NewGuid().ToString('N').Substring(0, 8)) }
$env:MQDH_HOME = $smokeHome
$smoke = Start-Process -FilePath $installed -ArgumentList '--smoke' -PassThru -NoNewWindow
if (-not $smoke.WaitForExit(420000)) { $smoke.Kill(); throw 'installed backend --smoke timed out' }
if ($smoke.ExitCode -ne 0) { throw "installed backend --smoke failed: $($smoke.ExitCode)" }
Write-Output "build-windows: installed backend smoke passed"
$uninstall = Join-Path (Split-Path $installed) 'uninstall.exe'
if (Test-Path $uninstall) {
  $remove = Start-Process -FilePath $uninstall -ArgumentList '/S' -PassThru
  if (-not $remove.WaitForExit(120000)) { $remove.Kill(); throw 'NSIS uninstall timed out' }
}
Write-Output "build-windows: OK $final"
