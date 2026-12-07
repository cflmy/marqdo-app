# MQDH slim layered runtime staging for Windows (native Windows only).
#
# Uses the unified cross-platform minimal-closure stager (stage-runtime.mjs) to
# materialize a symlink-free, pruned MQDH app layer plus a decoupled Node layer,
# then enforces the <=95 MiB size budget and forbidden-package gate.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$out = if ($env:MARQDO_CI_OUT) { $env:MARQDO_CI_OUT } else { Join-Path $root '.ci' }
$target = if ($env:MQDH_STAGE_TARGET) { $env:MQDH_STAGE_TARGET } else { 'x86_64-pc-windows-msvc' }
# Windows ships native System32\tar.exe (bsdtar) with built-in zlib (.tar.gz)
# across Windows 10, Windows 11, and Server 2022, whereas older bsdtar builds
# lack liblzma and hang on .tar.xz. Slim .tar.gz stays well under the 95 MiB
# budget (~68 MiB layered) and lets mqdh-desktop count entries in-process via flate2.
$format = if ($env:MQDH_STAGE_FORMAT) { $env:MQDH_STAGE_FORMAT } else { 'gz' }

New-Item -ItemType Directory -Force -Path $out | Out-Null

Push-Location $root
try {
    & node scripts/tauri/stage-runtime.mjs --mode layered --format $format --target $target --out $out
    if ($LASTEXITCODE -ne 0) { throw "Windows slim runtime staging failed: $LASTEXITCODE" }

    $stageJsonPath = Join-Path $out "runtime-stage-$target.json"
    $stage = Get-Content -LiteralPath $stageJsonPath -Raw | ConvertFrom-Json
    $appArchive = $stage.app.path
    $nodeArchive = $stage.node.path

    & node scripts/tauri/verify-runtime-budget.mjs $appArchive $nodeArchive --out (Join-Path $out "runtime-budget-$target.json")
    if ($LASTEXITCODE -ne 0) { throw "Windows runtime budget/forbidden-list check failed: $LASTEXITCODE" }

    # Explicitly verify the staged app archive extracts with zero ReparsePoint entries
    # so clean Windows hosts without symlink privileges extract without error.
    $workRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
    $probeDir = Join-Path $workRoot ("mqdh-reparse-probe-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
    try {
        # Exercise the exact native System32\tar.exe binary that mqdh-desktop.exe uses
        # on end-user Windows hosts so archive format & extraction compatibility are
        # validated during staging rather than only inside --smoke.
        $systemTar = if ($env:SystemRoot) { Join-Path $env:SystemRoot 'System32\tar.exe' } else { '' }
        if ($systemTar -and (Test-Path -LiteralPath $systemTar)) {
            & $systemTar -xf $appArchive -C $probeDir
        } else {
            $arcUnix = $appArchive.Replace('\', '/')
            $probeUnix = $probeDir.Replace('\', '/')
            $tarVer = (& tar.exe --version 2>&1) -join ' '
            if ($tarVer -match 'GNU tar') {
                & tar.exe --force-local -xf $arcUnix -C $probeUnix
            } else {
                & tar.exe -xf $arcUnix -C $probeUnix
            }
        }
        if ($LASTEXITCODE -ne 0) { throw "Windows staged archive extraction probe failed: $LASTEXITCODE" }
        $links = @(Get-ChildItem -LiteralPath $probeDir -Recurse -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint })
        if ($links.Count -gt 0) {
            throw "Windows staged archive contains $($links.Count) ReparsePoint entries (first: $($links[0].FullName))"
        }
    } finally {
        Remove-Item -LiteralPath $probeDir -Recurse -Force -ErrorAction SilentlyContinue
    }

    Write-Output ("stage-tree-windows: OK app=" + $appArchive + " (" + $stage.app.bytes + " bytes) node=" + $nodeArchive + " (" + $stage.node.bytes + " bytes)")
} finally {
    Pop-Location
}
