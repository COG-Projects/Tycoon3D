@echo off
setlocal
cd /d "%~dp0"
if not defined BOARD_PORT set "BOARD_PORT=5180"

rem Start the live board page if it is not running yet.
curl.exe -sf -m 2 -o nul "http://127.0.0.1:%BOARD_PORT%/api/board" >nul 2>nul
if not errorlevel 1 goto tunnels

set "BUN_EXE="
where bun >nul 2>nul
if not errorlevel 1 set "BUN_EXE=bun"
if not defined BUN_EXE if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN_EXE=%USERPROFILE%\.bun\bin\bun.exe"
if not defined BUN_EXE if exist "%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop\resources\bun\bun.exe" set "BUN_EXE=%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop\resources\bun\bun.exe"
if not defined BUN_EXE (
  echo Bun was not found in PATH. Install Bun or add it to PATH, then try again.
  pause
  exit /b 1
)
echo Starting the live board page...
start "Tycoon 3D live board" /min cmd /c ""%BUN_EXE%" "%~dp0scripts\board-page.ts" --port %BOARD_PORT% --no-open"
for /l %%i in (1,1,20) do (
  ping -n 2 127.0.0.1 >nul
  curl.exe -sf -m 2 -o nul "http://127.0.0.1:%BOARD_PORT%/api/board" >nul 2>nul
  if not errorlevel 1 goto tunnels
)
echo The live board page did not start. Run live-board.cmd first and try again.
pause
exit /b 1

:tunnels
where ssh >nul 2>nul
if errorlevel 1 (
  echo OpenSSH was not found. Turn on the Windows OpenSSH Client feature, then try again.
  pause
  exit /b 1
)
set "SSH_KEY=%USERPROFILE%\.ssh\id_ed25519"
if not exist "%SSH_KEY%" (
  echo The Serveo SSH key was not found: %SSH_KEY%
  echo Make a key with ssh-keygen and add the public key at https://console.serveo.net/ssh/keys
  pause
  exit /b 1
)

rem Fixed name for the link. Pin it with: set SERVE_HOST=my-name
if not defined SERVE_HOST goto pick
curl.exe -sf -m 6 -o nul "https://%SERVE_HOST%.serveousercontent.com/api/board" >nul 2>nul
if errorlevel 1 goto connect
echo The link is already live from another window: https://%SERVE_HOST%.serveousercontent.com
echo Keep that other window open. Close it first if you want to restart the link.
pause
exit /b 0

:pick
rem Use the first name in the list that is free and accepted by Serveo.
set "CANDIDATES=tycoon3d-live-2026 tycoon-live-board tycoon3d-boardz"
for %%H in (%CANDIDATES%) do if not defined SERVE_HOST call :try %%H
if defined SERVE_HOST goto connect
echo No free Serveo name worked. Pick your own with: set SERVE_HOST=my-other-name
pause
exit /b 1

:try
curl.exe -sf -m 6 -o nul "https://%1.serveousercontent.com/api/board" >nul 2>nul
if not errorlevel 1 exit /b 0
ssh -i "%SSH_KEY%" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes -o ConnectTimeout=10 -o ServerAliveInterval=2 -o ServerAliveCountMax=1 -R %1:80:127.0.0.1:%BOARD_PORT% serveo.net >nul 2>nul
if errorlevel 1 exit /b 0
set "SERVE_HOST=%1"
exit /b 0

:connect
echo.
echo Starting the public live board link. It prints the link when it is ready.
echo.
ssh -i "%SSH_KEY%" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -R %SERVE_HOST%:80:127.0.0.1:%BOARD_PORT% serveo.net
if errorlevel 1 (
  echo The share link could not start with the name %SERVE_HOST%.
  echo If another window is using it, keep or close that window. If another Serveo user has the name, pick another one with: set SERVE_HOST=my-other-name
  pause
)
