# Build the MQDH Windows launcher (WinExe, no console window).
#
# The launcher only starts the bundled runtime and opens the inherited DSH Web
# UI. Its icon is derived from the shared MQDH artwork.

[CmdletBinding()]
param(
    [string]$OutDir = (Join-Path $PSScriptRoot '..\.ci')
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$csc = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $csc) { throw 'C# compiler (csc.exe) not found; install .NET Framework 4.x' }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$target = Join-Path $OutDir 'MQDH.exe'
$icon = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\packages\marqdo\harness\assets\marqdo.ico')).Path
& $csc /nologo /codepage:65001 /target:winexe /out:$target /win32icon:$icon `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll `
    (Join-Path $PSScriptRoot 'MqdhLauncher.cs')
if ($LASTEXITCODE -ne 0) { throw "launcher compilation failed: $LASTEXITCODE" }
Get-Item -LiteralPath $target | Select-Object FullName, Length
