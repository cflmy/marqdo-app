@echo off
rem Portable launcher for an extracted Marqdo Harness Windows tree.
rem The installed copy uses the version pointer instead; see install.ps1.
setlocal
set "HERE=%~dp0"
if exist "%HERE%runtime\node.exe" (
    "%HERE%runtime\node.exe" "%HERE%scripts\mqdh.mjs" %*
) else (
    node "%HERE%scripts\mqdh.mjs" %*
)
