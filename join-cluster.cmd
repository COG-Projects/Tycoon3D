@echo off
setlocal
rem Second PC setup: join the PC 1 board broker and create the Account B worktrees.
rem Optional args: join-cluster.cmd "<join code>" [account]
cd /d "%~dp0"
set "BUN_EXE="
where bun >nul 2>nul
if not errorlevel 1 set "BUN_EXE=bun"
if not defined BUN_EXE if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN_EXE=%USERPROFILE%\.bun\bin\bun.exe"
if not defined BUN_EXE if exist "%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop\resources\bun\bun.exe" set "BUN_EXE=%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop\resources\bun\bun.exe"
if not defined BUN_EXE (
  echo Bun was not found in PATH. Install Bun from https://bun.sh and try again.
  pause
  exit /b 1
)
set "CODE=%~1"
if "%CODE%"=="" set /p "CODE=Paste the join code from PC 1 (http://...:5181#token): "
if "%CODE%"=="" (
  echo No join code given. Copy it from the PC 1 broker window or PC 1 .agents\board\join.json.
  pause
  exit /b 1
)
set "ACCOUNT=%~2"
if "%ACCOUNT%"=="" set "ACCOUNT=b"
if not exist "node_modules" (
  echo Installing dependencies...
  "%BUN_EXE%" install
  if errorlevel 1 (
    echo bun install failed.
    pause
    exit /b 1
  )
)
where gh >nul 2>nul
if errorlevel 1 (
  echo WARNING: GitHub CLI was not found. Install it, then run: gh auth login
) else (
  gh auth status >nul 2>nul
  if errorlevel 1 echo WARNING: GitHub CLI is not logged in. Run: gh auth login and gh auth setup-git
)
"%BUN_EXE%" "%~dp0scripts\workspace.ts" join "%CODE%" --account %ACCOUNT%
if errorlevel 1 (
  echo Join failed. Check the join code and that both PCs are on the same network.
  pause
  exit /b 1
)
echo.
echo Account %ACCOUNT% is ready. Worktrees are under %~dp0.worktrees
echo Open chats in those folders. Paste the slot first message from docs\agents\prompts\first-message.md
pause
