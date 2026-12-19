@echo off
setlocal
cd /d "%~dp0"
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
"%BUN_EXE%" "%~dp0packages\board\board-server.ts" %*
if errorlevel 1 pause
