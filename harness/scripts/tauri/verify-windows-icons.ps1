# Verify that the Windows NSIS installer, installed executable, uninstaller,
# Start Menu shortcut, and Desktop shortcut all carry the Marqdo brand icon
# (and never the default Tauri cyan/yellow icon). Runs on Windows PowerShell 5.1.
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$Installed,
  [string]$OutDir = '.ci'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Assert-MarqdoIcon {
  param(
    [string]$Path,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $Path)) {
    throw "verify-windows-icons: missing binary for $Label at $Path"
  }
  $resolved = (Resolve-Path -LiteralPath $Path).Path
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($resolved)
  if ($null -eq $icon) {
    throw "verify-windows-icons: ExtractAssociatedIcon returned null for $Label ($resolved)"
  }
  $bmp = $icon.ToBitmap()
  try {
    $total = $bmp.Width * $bmp.Height
    if ($total -le 0) {
      throw "verify-windows-icons: empty bitmap for $Label"
    }
    $white = 0
    $dark = 0
    $tauri = 0
    for ($y = 0; $y -lt $bmp.Height; $y++) {
      for ($x = 0; $x -lt $bmp.Width; $x++) {
        $c = $bmp.GetPixel($x, $y)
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
    $bmp.Save((Join-Path $OutDir "verified-icon-$Label.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    Write-Output ("verify-windows-icons: {0} ({1}x{2}) white={3} ({4:P1}) dark={5} ({6:P1}) tauri={7}" -f $Label, $bmp.Width, $bmp.Height, $white, $whiteRatio, $dark, $darkRatio, $tauri)
    if ($tauri -gt 0) {
      throw "verify-windows-icons: $Label appears to contain default Tauri cyan/yellow icon pixels ($tauri)"
    }
    if ($whiteRatio -lt 0.30 -or $darkRatio -lt 0.04) {
      throw "verify-windows-icons: $Label icon does not match Marqdo white-tile + dark-mark profile (white=$white/$total, dark=$dark/$total)"
    }
  } finally {
    $bmp.Dispose()
    $icon.Dispose()
  }
}

$resolvedInstalled = (Resolve-Path -LiteralPath $Installed).Path
$uninstallExe = Join-Path (Split-Path -Parent $resolvedInstalled) 'uninstall.exe'

Assert-MarqdoIcon -Path $Installer -Label 'installer'
Assert-MarqdoIcon -Path $resolvedInstalled -Label 'installed'
Assert-MarqdoIcon -Path $uninstallExe -Label 'uninstaller'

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
} else {
  Write-Output "verify-windows-icons: Desktop shortcut not present on headless runner (Start Menu shortcut verified)"
}

foreach ($entry in $linksToCheck) {
  $lnk = $shell.CreateShortcut($entry.Path)
  $target = $lnk.TargetPath
  $iconLoc = $lnk.IconLocation
  Write-Output ("verify-windows-icons: shortcut {0} -> Target={1} IconLocation={2}" -f $entry.Label, $target, $iconLoc)
  if (-not $target -or ([System.IO.Path]::GetFullPath($target) -ine $resolvedInstalled)) {
    throw "verify-windows-icons: $($entry.Label) target '$target' does not match installed '$resolvedInstalled'"
  }
  if ($iconLoc -and $iconLoc -notmatch '^,\s*0$') {
    $iconFile = ($iconLoc -split ',')[0].Trim()
    if ($iconFile -and ([System.IO.Path]::GetFullPath($iconFile) -ine $resolvedInstalled)) {
      Assert-MarqdoIcon -Path $iconFile -Label ("shortcut-" + ($entry.Label -replace '[^a-zA-Z0-9]+', '-'))
    }
  }
}

Write-Output "verify-windows-icons: OK installer+installed+uninstaller+shortcuts verified"
