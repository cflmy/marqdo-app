# MQDH runtime archive staging for the Windows NSIS bundle (native Windows only).
#
# The Tauri shell extracts this archive into MQDH_HOME/runtime on first start.
# pnpm's default link farm cannot be extracted on a clean Windows host without
# symlink privileges, so this lane installs a production-only hoisted
# node_modules, replaces the remaining workspace links with real copies and
# writes one plain gzip archive. Installation smoke runs the installed app.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$resources = Join-Path $root 'src-tauri\resources'
Remove-Item -LiteralPath $resources -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $resources | Out-Null
$workRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$stage = Join-Path $workRoot ("mqdh-runtime-stage-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$app = Join-Path $stage 'mqdh'
New-Item -ItemType Directory -Force -Path $app | Out-Null
$sha = (& git -C $root rev-parse HEAD).Trim()
if ($sha -notmatch '^[0-9a-f]{40}$') { throw "invalid source SHA: $sha" }
try {
    # 1. Copy the built tree without VCS data, scratch or any workspace
    #    node_modules. The tar copy avoids following pnpm links.
    #    GNU tar reads an absolute `D:\...` archive name as a `host:path`
    #    remote, so create the archive by a relative name inside $workRoot.
    $sourceTarName = "mqdh-runtime-src-" + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.tar'
    $excludes = @(
        '--exclude=.git', '--exclude=node_modules', '--exclude=.ci', '--exclude=.build',
        '--exclude=.scratch', '--exclude=.issue-work', '--exclude=.app-verify',
        '--exclude=.integration-work', '--exclude=.migration-work', '--exclude=.dsh-build',
        '--exclude=__pycache__', '--exclude=.pytest_cache', '--exclude=*.log',
        '--exclude=*.tsbuildinfo', '--exclude=.DS_Store',
        '--exclude=src-tauri/target', '--exclude=src-tauri/resources', '--exclude=src-tauri/runtime-dependency.json'
    )
    # GNU tar on the Windows runner reads `D:\...` as a remote `host:path`;
    # --force-local keeps the archive local and forward slashes keep every path
    # portable across the Git-Bash tar and the Tauri toolchain.
    $tarPath = (Join-Path $workRoot $sourceTarName).Replace('\', '/')
    $rootPath = $root.Replace('\', '/')
    $appPath = $app.Replace('\', '/')
    & tar.exe --force-local -cf $tarPath @excludes -C $rootPath .
    if ($LASTEXITCODE -ne 0) { throw "source staging tar failed: $LASTEXITCODE" }
    & tar.exe --force-local -xf $tarPath -C $appPath
    if ($LASTEXITCODE -ne 0) { throw "source staging extraction failed: $LASTEXITCODE" }
    Remove-Item -LiteralPath (Join-Path $workRoot $sourceTarName) -Force -ErrorAction SilentlyContinue

    # 2. Production-only flat dependency tree (no link farm). Lifecycle scripts
    #    are skipped because build artifacts already exist and Windows runtime
    #    needs no symlink privilege after extraction.
    Push-Location $app
    try {
        $installLog = & pnpm install --frozen-lockfile --prod --node-linker=hoisted --ignore-scripts 2>&1
        if ($LASTEXITCODE -ne 0) { throw ("production dependency install failed: " + ($installLog -join "`n")) }
    } finally {
        Pop-Location
    }

    # 3. Drop nested workspace node_modules: the hoisted root resolves everything.
    $nested = @()
    $nested += Get-ChildItem -LiteralPath (Join-Path $app 'apps') -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'node_modules' }
    $nested += Get-ChildItem -LiteralPath (Join-Path $app 'packages') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        Get-ChildItem -LiteralPath $_.FullName -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'node_modules' }
    }
    $nested += Get-ChildItem -LiteralPath (Join-Path $app 'vendor') -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'node_modules' }
    $nested += Join-Path $app 'native\system\node_modules'
    foreach ($nestedPath in $nested) {
        if (Test-Path -LiteralPath $nestedPath) { & cmd.exe /c "rmdir /s /q `"$nestedPath`"" | Out-Null }
    }

    # 4. Replace remaining workspace links with real copies so a clean Windows
    #    host can extract the archive without creating symlinks.
    # Replacing one link can expose deeper links inside the copied target, so
    # iterate until the tree is link-free instead of assuming a fixed depth.
    for ($pass = 0; $pass -lt 25; $pass++) {
        $links = @(Get-ChildItem -LiteralPath $app -Recurse -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint })
        if ($links.Count -eq 0) { break }
        foreach ($link in $links) {
            $linkTarget = $link.Target
            if ($linkTarget -is [array]) { $linkTarget = $linkTarget[0] }
            if ([string]::IsNullOrEmpty($linkTarget)) { throw "reparse point has no target: $($link.FullName)" }
            # Directory reparse points are DirectoryInfo (no DirectoryName).
            $linkDir = [System.IO.Path]::GetDirectoryName($link.FullName)
            if (-not [System.IO.Path]::IsPathRooted($linkTarget)) { $linkTarget = Join-Path $linkDir $linkTarget }
            $linkTarget = [System.IO.Path]::GetFullPath($linkTarget)
            if ((Test-Path -LiteralPath $linkTarget) -and (Get-Item -LiteralPath $linkTarget).PSIsContainer) {
                $copy = "$($link.FullName).workspace-copy"
                Remove-Item -LiteralPath $copy -Recurse -Force -ErrorAction SilentlyContinue
                & robocopy $linkTarget $copy /E /XJ /XD (Join-Path $linkTarget 'node_modules') /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
                if ($LASTEXITCODE -ge 8) { throw "workspace link copy failed: $($link.FullName)" }
                [System.IO.Directory]::Delete($link.FullName)
                Move-Item -LiteralPath $copy -Destination $link.FullName
            } else {
                $bytes = [System.IO.File]::ReadAllBytes($linkTarget)
                [System.IO.File]::Delete($link.FullName)
                [System.IO.File]::WriteAllBytes($link.FullName, $bytes)
            }
        }
    }
    $links = @(Get-ChildItem -LiteralPath $app -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint })
    if ($links.Count -gt 0) {
        $sample = ($links | Select-Object -First 10 | ForEach-Object { $_.FullName }) -join '; '
        throw "runtime tree still has $($links.Count) reparse points (first: $sample)"
    }

    # 5. Drop repository-only material from the runtime tree.
    foreach ($prune in @('docs', 'website', 'benchmarks', 'python', 'examples', 'tools', 'stdlib',
                         'extensions', '.agents', '.claude', '.github', '.build', '.dsh-build',
                         'snapshots', 'patches')) {
        Remove-Item -LiteralPath (Join-Path $app $prune) -Recurse -Force -ErrorAction SilentlyContinue
    }

    # 6. Bundled Node runtime and application identity.
    $nodeExe = (Get-Command node).Source
    New-Item -ItemType Directory -Force -Path (Join-Path $app 'runtime') | Out-Null
    Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $app 'runtime\node.exe')
    (& node --version).Trim() | Set-Content -LiteralPath (Join-Path $app 'runtime\VERSION') -Encoding ASCII
    Set-Content -LiteralPath (Join-Path $app 'SOURCE_SHA') -Value $sha -Encoding ASCII
    foreach ($required in @('scripts\mqdh.mjs', 'runtime\node.exe', 'apps\cli\lib\bin.js', 'apps\web\dist\index.html')) {
        if (-not (Test-Path -LiteralPath (Join-Path $app $required))) { throw "runtime tree is missing $required" }
    }

    # 7. One gzip archive; the Tauri shell extracts it with the platform tar.
    #    Relative archive name for the same GNU tar `D:\...` reason as step 1.
    $archiveName = 'mqdh-runtime.archive'
    $archivePath = (Join-Path $resources $archiveName).Replace('\', '/')
    $stagePath = $stage.Replace('\', '/')
    & tar.exe --force-local -czf $archivePath -C $stagePath mqdh
    if ($LASTEXITCODE -ne 0) { throw "runtime archive creation failed: $LASTEXITCODE" }
    $archive = Join-Path $resources $archiveName
    Write-Output ("stage-tree-windows: OK " + $archive + " " + (Get-Item -LiteralPath $archive).Length + " bytes")
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
