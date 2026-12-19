param(
  [int]$Port = 5180,
  [string]$HostName = $env:SERVE_HOST,
  [switch]$NoOpen
)
# One double-click launcher for the shared live board.
# 1. Starts the local live board page if it is not running.
# 2. Reuses or starts a Serveo tunnel with a fixed name.
# 3. Opens the public link in the browser.
# Keep this window open while friends watch; close it to stop the tunnel.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$defaultCandidates = @('tycoon3d-live-2026', 'tycoon-live-board', 'tycoon3d-boardz')

function Test-BoardUrl([string]$url, [int]$seconds) {
  try {
    $res = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec $seconds -ErrorAction Stop
    if ($res.StatusCode -eq 200 -and $res.Content -match '"cards"') { return $true }
  } catch { }
  return $false
}

function Open-Page([string]$url) {
  if ($NoOpen) { return }
  try { Start-Process $url | Out-Null } catch { }
}

function Find-Bun {
  $cmd = Get-Command bun -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $paths = @(
    (Join-Path $env:USERPROFILE '.bun\bin\bun.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\@codebufffreebuff-desktop\resources\bun\bun.exe')
  )
  foreach ($p in $paths) { if (Test-Path $p) { return $p } }
  return $null
}

# Step 1: local live board page.
$localApi = "http://127.0.0.1:$Port/api/board"
if (-not (Test-BoardUrl $localApi 2)) {
  $bun = Find-Bun
  if (-not $bun) {
    Write-Host 'Bun was not found in PATH. Install Bun or add it to PATH, then try again.'
    if (-not $NoOpen) { Read-Host 'Press Enter to close' }
    exit 1
  }
  Write-Host 'Starting the board server and live page...'
  Start-Process -FilePath $bun -ArgumentList @('packages\board\board-server.ts', '--page-port', "$Port", '--no-open') -WorkingDirectory $root -WindowStyle Minimized | Out-Null
  $started = $false
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 1000
    if (Test-BoardUrl $localApi 2) { $started = $true; break }
  }
  if (-not $started) {
    Write-Host 'The live board page did not start. Run live-board.cmd first and try again.'
    if (-not $NoOpen) { Read-Host 'Press Enter to close' }
    exit 1
  }
}

# Step 2: SSH and Serveo key.
$sshCmd = Get-Command ssh -ErrorAction SilentlyContinue
if (-not $sshCmd) {
  Write-Host 'OpenSSH was not found. Turn on the Windows OpenSSH Client feature, then try again.'
  if (-not $NoOpen) { Read-Host 'Press Enter to close' }
  exit 1
}
$sshExe = if ($sshCmd.Path) { $sshCmd.Path } else { $sshCmd.Source }
$sshKey = Join-Path $env:USERPROFILE '.ssh\id_ed25519'
if (-not (Test-Path $sshKey)) {
  Write-Host "The Serveo SSH key was not found: $sshKey"
  Write-Host 'Make a key with ssh-keygen and add the public key at https://console.serveo.net/ssh/keys'
  if (-not $NoOpen) { Read-Host 'Press Enter to close' }
  exit 1
}

$candidates = if ($HostName) { @($HostName) } else { $defaultCandidates }

# Step 3: a fixed link may already be live from an earlier window.
foreach ($name in $candidates) {
  $publicUrl = "https://$name.serveousercontent.com/"
  if (Test-BoardUrl ($publicUrl + 'api/board') 6) {
    Write-Host "The live board link is already running: $publicUrl"
    Write-Host 'Opening the page in your browser...'
    Open-Page $publicUrl
    exit 0
  }
}

# Step 4: start a tunnel with the first name that works, then open the page.
foreach ($name in $candidates) {
  $publicUrl = "https://$name.serveousercontent.com/"
  Write-Host "Trying link name: $name ..."
  $sshArgs = @(
    '-i', $sshKey,
    '-o', 'IdentitiesOnly=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-R', ("{0}:80:127.0.0.1:{1}" -f $name, $Port),
    'serveo.net'
  )
  $sshProc = Start-Process -FilePath $sshExe -ArgumentList $sshArgs -NoNewWindow -PassThru
  $live = $false
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 1000
    if ($sshProc.HasExited) { break }
    if (Test-BoardUrl ($publicUrl + 'api/board') 2) { $live = $true; break }
  }
  if ($live) {
    Write-Host ''
    Write-Host "Live board link is ready: $publicUrl"
    Write-Host "Local page: http://127.0.0.1:$Port/"
    Write-Host 'Opening the page in your browser...'
    Write-Host 'Keep this window open while friends watch. Close it to stop the link.'
    Open-Page $publicUrl
    Wait-Process -Id $sshProc.Id
    Write-Host 'The tunnel closed.'
    if (-not $NoOpen) { Read-Host 'Press Enter to close' }
    exit 0
  }
  if (-not $sshProc.HasExited) {
    try { Stop-Process -Id $sshProc.Id -Force -ErrorAction SilentlyContinue } catch { }
  }
  Write-Host "The name $name did not work. Trying the next one..."
}

Write-Host 'No free Serveo name worked. Pick your own with: set SERVE_HOST=my-other-name'
if (-not $NoOpen) { Read-Host 'Press Enter to close' }
exit 1
