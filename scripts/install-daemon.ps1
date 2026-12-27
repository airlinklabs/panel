# One-command Airlinkd (daemon-v2) installer for Windows PowerShell.
#
# The panel serves this script and the daemon binary, so the node only needs to
# reach the panel. Get a ready-to-run command from Admin -> Nodes in the panel
# (Create node or the Edit page of a node) and run it as Administrator.
#
# Environment values, used when the matching parameter is not given:
#   AIRLINK_PANEL       Panel URL the node can reach, e.g. http://192.168.1.10:3000
#   AIRLINK_KEY         Node daemon key from the node setup command
#   AIRLINK_REMOTE      Host name or IP the daemon reports to. Default 127.0.0.1
#   AIRLINK_PORT        Daemon listen port. Default 3002
#   AIRLINK_BINARY_URL  Direct download URL for the daemon binary (optional)
param(
  [string]$PanelUrl = $env:AIRLINK_PANEL,
  [string]$Key = $env:AIRLINK_KEY,
  [string]$Remote = $(if ($env:AIRLINK_REMOTE) { $env:AIRLINK_REMOTE } else { '127.0.0.1' }),
  [int]$Port = $(if ($env:AIRLINK_PORT) { [int]$env:AIRLINK_PORT } else { 3002 }),
  [string]$InstallDir = (Join-Path $env:ProgramData 'Airlinkd'),
  [string]$BinaryUrl = $env:AIRLINK_BINARY_URL,
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
function Say($message) { Write-Host "==> $message" -ForegroundColor Green }

if (-not $Key) {
  Write-Host 'AIRLINK_KEY is missing. Copy the full setup command from Admin -> Nodes in the panel.' -ForegroundColor Red
  exit 1
}
if ($PanelUrl) { $PanelUrl = $PanelUrl.TrimEnd('/') }
if (-not $BinaryUrl) {
  if (-not $PanelUrl) {
    Write-Host 'AIRLINK_PANEL is missing. Copy the full setup command from Admin -> Nodes in the panel.' -ForegroundColor Red
    exit 1
  }
  $BinaryUrl = "$PanelUrl/install/daemon/windows-x86_64"
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Say 'Warning: Docker was not found. Install Docker Desktop before you start game servers.'
}

Say "Downloading the Airlink daemon from $BinaryUrl ..."
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$exe = Join-Path $InstallDir 'airlinkd.exe'
try {
  Invoke-WebRequest -UseBasicParsing -Uri $BinaryUrl -OutFile $exe
} catch {
  Write-Host "Could not download the daemon from $BinaryUrl." -ForegroundColor Red
  Write-Host 'Check that this machine can reach the panel and that Admin -> Nodes shows a binary for Windows.' -ForegroundColor Red
  exit 1
}
if (-not (Test-Path $exe) -or (Get-Item $exe).Length -lt 1024) {
  Write-Host 'The downloaded daemon file is empty or too small.' -ForegroundColor Red
  exit 1
}

Say "Writing $(Join-Path $InstallDir '.env')"
@(
  "remote=`"$Remote`"",
  "key=$Key",
  "port=$Port"
) | Set-Content (Join-Path $InstallDir '.env') -Encoding ASCII

# The daemon reads .env from the folder it runs in, so switch to it first.
Set-Location $InstallDir

& $exe doctor
if ($NoStart) {
  Say 'Install ready. Run airlinkd.exe serve from this folder to start it.'
  exit 0
}
Say "Starting Airlinkd in the foreground on port $Port. Press Ctrl+C to stop."
& $exe serve --data-dir (Join-Path $InstallDir 'data')
