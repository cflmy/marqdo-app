# Verify that the Windows NSIS installer, installed executable, uninstaller,
# hashed shortcut `.ico` asset, Start Menu shortcut, and Desktop shortcut all
# carry the Marqdo brand icon with explicit icon source and resource index 0
# (and never the default Tauri cyan/yellow icon). Runs on Windows PowerShell 5.1.
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$Installed,
  [string]$OutDir = '.ci',
  [string]$SourceIcon = 'src-tauri/icons/icon.ico',
  [switch]$RequireDesktopShortcut
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

if (-not ('MqdhNativeIcon' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class MqdhNativeIcon {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern uint ExtractIconExW(
    string lpszFile,
    int nIconIndex,
    IntPtr[] phiconLarge,
    IntPtr[] phiconSmall,
    uint nIcons
  );

  [DllImport("user32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool DestroyIcon(IntPtr hIcon);
}
"@
}

function Assert-MarqdoBitmap {
  param(
    [System.Drawing.Bitmap]$Bitmap,
    [string]$Label
  )
  $total = $Bitmap.Width * $Bitmap.Height
  if ($total -le 0) {
    throw "verify-windows-icons: empty bitmap for $Label"
  }
  $white = 0
  $dark = 0
  $tauri = 0
  for ($y = 0; $y -lt $Bitmap.Height; $y++) {
    for ($x = 0; $x -lt $Bitmap.Width; $x++) {
      $c = $Bitmap.GetPixel($x, $y)
      if ($c.A -lt 128) { continue }
      if ($c.R -ge 230 -and $c.G -ge 230 -and $c.B -ge 230) { $white++ }
      if ($c.R -le 90 -and $c.G -le 90 -and $c.B -le 90) { $dark++ }
      # Tauri default icon signature: saturated cyan (#24C8DB) or yellow (#FFC131)
      if (($c.G -ge 150 -and $c.B -ge 160 -and $c.R -le 90) -or ($c.R -ge 200 -and $c.G -ge 150 -and $c.B -le 90)) {
        $tauri++
      }
    }
  }
  $whiteRatio = $white / $total
  $darkRatio = $dark / $total
  if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  }
  $Bitmap.Save((Join-Path $OutDir "verified-icon-$Label.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  Write-Output ("verify-windows-icons: {0} ({1}x{2}) white={3} ({4:P1}) dark={5} ({6:P1}) tauri={7}" -f $Label, $Bitmap.Width, $Bitmap.Height, $white, $whiteRatio, $dark, $darkRatio, $tauri)
  if ($tauri -gt 0) {
    throw "verify-windows-icons: $Label appears to contain default Tauri cyan/yellow icon pixels ($tauri)"
  }
  if ($whiteRatio -lt 0.30 -or $darkRatio -lt 0.04) {
    throw "verify-windows-icons: $Label icon does not match Marqdo white-tile + dark-mark profile (white=$white/$total, dark=$dark/$total)"
  }
}

function Assert-MarqdoIcon {
  param(
    [string]$Path,
    [int]$Index = 0,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $Path)) {
    throw "verify-windows-icons: missing binary or icon file for $Label at $Path"
  }
  $resolved = (Resolve-Path -LiteralPath $Path).Path
  $large = New-Object IntPtr[] 1
  $small = New-Object IntPtr[] 1
  $extracted = [MqdhNativeIcon]::ExtractIconExW($resolved, $Index, $large, $small, 1)
  if ($extracted -eq 0 -or $large[0] -eq [IntPtr]::Zero) {
    if ($small[0] -ne [IntPtr]::Zero) { [void][MqdhNativeIcon]::DestroyIcon($small[0]) }
    throw "verify-windows-icons: ExtractIconExW failed for $Label ($resolved,$Index)"
  }
  $icon = $null
  $bmp = $null
  try {
    $icon = [System.Drawing.Icon]::FromHandle($large[0])
    $bmp = $icon.ToBitmap()
    Assert-MarqdoBitmap -Bitmap $bmp -Label $Label
  } finally {
    if ($null -ne $bmp) { $bmp.Dispose() }
    if ($null -ne $icon) { $icon.Dispose() }
    if ($large[0] -ne [IntPtr]::Zero) { [void][MqdhNativeIcon]::DestroyIcon($large[0]) }
    if ($small[0] -ne [IntPtr]::Zero) { [void][MqdhNativeIcon]::DestroyIcon($small[0]) }
  }
}

$resolvedInstalled = (Resolve-Path -LiteralPath $Installed).Path
$installDir = Split-Path -Parent $resolvedInstalled
$uninstallExe = Join-Path $installDir 'uninstall.exe'

Assert-MarqdoIcon -Path $Installer -Index 0 -Label 'installer'
Assert-MarqdoIcon -Path $resolvedInstalled -Index 0 -Label 'installed'
Assert-MarqdoIcon -Path $uninstallExe -Index 0 -Label 'uninstaller'

$expectedIconPath = $null
if (Test-Path -LiteralPath $SourceIcon) {
  $expectedSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $SourceIcon).Hash.ToLowerInvariant()
  $expectedIconName = "mqdh-icon-$($expectedSha.Substring(0, 8)).ico"
  $expectedIconPath = Join-Path $installDir $expectedIconName
  if (-not (Test-Path -LiteralPath $expectedIconPath)) {
    throw "verify-windows-icons: expected hashed shortcut icon '$expectedIconPath' not installed"
  }
  $actualSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $expectedIconPath).Hash.ToLowerInvariant()
  if ($actualSha -ne $expectedSha) {
    throw "verify-windows-icons: installed shortcut icon SHA-256 '$actualSha' != expected '$expectedSha'"
  }
  $staleIcons = @(Get-ChildItem -Path $installDir -Filter 'mqdh-icon-*.ico' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ine $expectedIconName })
  if ($staleIcons.Count -gt 0) {
    throw "verify-windows-icons: stale shortcut icons left in install dir: $($staleIcons.Name -join ', ')"
  }
  Assert-MarqdoIcon -Path $expectedIconPath -Index 0 -Label 'installed-ico'
}

$shell = New-Object -ComObject WScript.Shell
$startMenuRoot = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$startMenuLinks = @(Get-ChildItem -Path $startMenuRoot -Filter 'MQDH*.lnk' -Recurse -ErrorAction SilentlyContinue)
if ($startMenuLinks.Count -eq 0) {
  throw "verify-windows-icons: Start Menu shortcut MQDH*.lnk not found under $startMenuRoot"
}
$desktopLink = Join-Path $env:USERPROFILE 'Desktop\MQDH.lnk'
$linksToCheck = @($startMenuLinks | ForEach-Object { @{ Label = "StartMenu($($_.Name))"; Path = $_.FullName } })
if (Test-Path -LiteralPath $desktopLink) {
  $linksToCheck += @{ Label = 'Desktop(MQDH.lnk)'; Path = $desktopLink }
} elseif ($RequireDesktopShortcut) {
  throw "verify-windows-icons: required Desktop shortcut missing at $desktopLink"
} else {
  Write-Output "verify-windows-icons: Desktop shortcut not present on headless runner (Start Menu shortcut verified)"
}

foreach ($entry in $linksToCheck) {
  $lnk = $shell.CreateShortcut($entry.Path)
  $target = $lnk.TargetPath
  $iconLoc = $lnk.IconLocation
  $workDir = $lnk.WorkingDirectory
  Write-Output ("verify-windows-icons: shortcut {0} -> Target={1} WorkingDirectory={2} IconLocation={3}" -f $entry.Label, $target, $workDir, $iconLoc)
  if (-not $target -or ([System.IO.Path]::GetFullPath($target) -ine $resolvedInstalled)) {
    throw "verify-windows-icons: $($entry.Label) target '$target' does not match installed '$resolvedInstalled'"
  }
  if (-not $iconLoc -or $iconLoc -match '^\s*,\s*0\s*$') {
    throw "verify-windows-icons: $($entry.Label) has implicit/empty IconLocation '$iconLoc' (must explicitly reference hashed .ico to bust Explorer icon cache)"
  }
  $lastComma = $iconLoc.LastIndexOf(',')
  if ($lastComma -lt 1) {
    throw "verify-windows-icons: $($entry.Label) IconLocation '$iconLoc' missing resource index"
  }
  $iconFileRaw = $iconLoc.Substring(0, $lastComma).Trim().Trim('"')
  $iconIndexRaw = $iconLoc.Substring($lastComma + 1).Trim()
  $iconIndex = 0
  if (-not [int]::TryParse($iconIndexRaw, [ref]$iconIndex) -or $iconIndex -ne 0) {
    throw "verify-windows-icons: $($entry.Label) IconLocation resource index must be 0, got '$iconIndexRaw'"
  }
  $expandedIconFile = [System.Environment]::ExpandEnvironmentVariables($iconFileRaw)
  if (-not (Test-Path -LiteralPath $expandedIconFile)) {
    throw "verify-windows-icons: $($entry.Label) IconLocation file does not exist: '$expandedIconFile'"
  }
  $resolvedIconFile = (Resolve-Path -LiteralPath $expandedIconFile).Path
  if ($null -ne $expectedIconPath -and ([System.IO.Path]::GetFullPath($resolvedIconFile) -ine [System.IO.Path]::GetFullPath($expectedIconPath))) {
    throw "verify-windows-icons: $($entry.Label) IconLocation '$resolvedIconFile' does not match hashed icon '$expectedIconPath'"
  }
  Assert-MarqdoIcon -Path $resolvedIconFile -Index $iconIndex -Label ("shortcut-" + ($entry.Label -replace '[^a-zA-Z0-9]+', '-'))
}

Write-Output "verify-windows-icons: OK installer+installed+uninstaller+hashed-ico+shortcuts verified"
