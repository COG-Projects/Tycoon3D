@echo off
setlocal
cd /d "%~dp0"
if defined BOARD_PORT (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\share-board.ps1" -Port %BOARD_PORT%
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\share-board.ps1"
)
if errorlevel 1 pause
