@echo off
setlocal
rem PC 1 launcher: start the board broker in LAN mode, or reuse a broker that is already running.
rem Keep the broker window open. The join code is printed below and saved in .agents\board\join.json.
cd /d "%~dp0"
set "BUN_EXE="
where bun >nul 2>nul
if not errorlevel 1 set "BUN_EXE=bun"
if not defined BUN_EXE if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN_EXE=%USERPROFILE%\.bun\bin\bun.exe"
if not defined BUN_EXE if exist "%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop\resources\bun\bun.exe" set "BUN_EXE=%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop\resources\bun\bun.exe"
curl -s -o NUL --max-time 2 http://127.0.0.1:5181/health
if not errorlevel 1 (
  echo The board broker is already running on this PC.
  if defined BUN_EXE "%BUN_EXE%" "%~dp0scripts\workspace.ts" code
  start "" http://127.0.0.1:5180/
  pause
  exit /b 0
)
call "%~dp0live-board.cmd" --lan %*
