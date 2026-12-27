# One-command Airlink panel installer (Windows PowerShell).
#
# In a checkout:   powershell -ExecutionPolicy Bypass -File scripts\install-panel.ps1
# From the web:    iwr -useb https://raw.githubusercontent.com/airlinklabs/panel/main/scripts/install-panel.ps1 | iex
#
# What it does:
#   1. Installs Bun if it is missing.
#   2. Uses the current checkout, or clones the panel repo into the target folder.
#   3. Installs API + frontend dependencies, creates .env files with a random
#      session secret, generates Prisma and prepares the SQLite database.
#   4. Starts the API and the frontend in the background and prints the URL.
param(
  [string]$InstallDir = (Join-Path $HOME 'airlink-panel'),
  [string]$Repo = $(if ($env:AIRLINK_PANEL_REPO) { $env:AIRLINK_PANEL_REPO } else { 'https://github.com/airlinklabs/panel.git' }),
  [string]$Branch = $(if ($env:AIRLINK_PANEL_BRANCH) { $env:AIRLINK_PANEL_BRANCH } else { 'main' }),
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
function Say($message) { Write-Host "==> $message" -ForegroundColor Green }
function Fail($message) { Write-Host "Error: $message" -ForegroundColor Red; exit 1 }

# ── 1. Bun ───────────────────────────────────────────────────────────────────
$bunBin = Join-Path $HOME '.bun\bin'
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  if (Test-Path (Join-Path $bunBin 'bun.exe')) {
    $env:Path = "$bunBin;$env:Path"
  } else {
    Say 'Installing Bun...'
    irm bun.sh/install.ps1 | iex
    $env:Path = "$bunBin;$env:Path"
  }
}
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Fail 'Bun is still not on PATH. Open a new terminal and run this script again.'
}
Say "Using Bun $(& bun --version)"

# ── 2. Source ────────────────────────────────────────────────────────────────
$checkout = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { '' }
if ($checkout -and (Test-Path (Join-Path $checkout 'api\package.json')) -and (Test-Path (Join-Path $checkout 'frontend\package.json'))) {
  $root = $checkout
  Say "Installing from this checkout: $root"
} else {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Fail 'git is required to download the panel. Install git, or run the script inside a checkout.'
  }
  if (Test-Path (Join-Path $InstallDir '.git')) {
    Say "Updating existing install in $InstallDir"
    git -C $InstallDir pull --ff-only
  } else {
    Say "Downloading the panel into $InstallDir"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
    git clone --depth 1 --branch $Branch $Repo $InstallDir
  }
  $root = $InstallDir
}

function Invoke-Step([string]$dir, [string]$step) {
  Push-Location $dir
  try {
    & bun @step.Split(' ')
    if ($LASTEXITCODE -ne 0) { Fail "bun $step failed in $dir" }
  } finally { Pop-Location }
}

# ── 3. Configure + install ───────────────────────────────────────────────────
$apiDir = Join-Path $root 'api'
$frontDir = Join-Path $root 'frontend'
$apiEnv = Join-Path $apiDir '.env'
if (-not (Test-Path $apiEnv)) {
  Copy-Item (Join-Path $apiDir '.env.example') $apiEnv
  $secret = (& bun -e 'console.log(crypto.randomUUID().replace(/-/g,"")+crypto.randomUUID().replace(/-/g,""))').Trim()
  (Get-Content $apiEnv) -replace '^SESSION_SECRET=.*', "SESSION_SECRET=`"$secret`"" | Set-Content $apiEnv
  Say 'Created api\.env with a random session secret (dev mode: SQLite).'
}

Say 'Installing API dependencies...'
Invoke-Step $apiDir 'install --frozen-lockfile'
Say 'Preparing the database...'
Invoke-Step $apiDir 'run db:generate'
Invoke-Step $apiDir 'run db:push'

$frontEnv = Join-Path $frontDir '.env'
if (-not (Test-Path $frontEnv)) {
  Copy-Item (Join-Path $frontDir '.env.example') $frontEnv
}
Say 'Installing frontend dependencies...'
Invoke-Step $frontDir 'install --frozen-lockfile'

# ── 4. Start ─────────────────────────────────────────────────────────────────
if ($NoStart) {
  Say "Setup complete. Start the panel with: cd $apiDir; bun run start  (and the same in $frontDir)"
  exit 0
}

$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null

function Read-Port([string]$envFile, [int]$default) {
  $line = Select-String -Path $envFile -Pattern '^PORT=(\d+)' | Select-Object -Last 1
  if ($line) { return [int]$line.Matches[0].Groups[1].Value }
  return $default
}
$apiPort = Read-Port $apiEnv 3001
$frontPort = Read-Port $frontEnv 3000

Say "Starting the API on port $apiPort..."
$apiProcess = Start-Process -FilePath 'bun' -ArgumentList 'run', 'src/index.ts' -WorkingDirectory $apiDir `
  -RedirectStandardOutput (Join-Path $logs 'api.log') -RedirectStandardError (Join-Path $logs 'api.err.log') `
  -WindowStyle Hidden -PassThru
Say "Starting the frontend on port $frontPort..."
$frontProcess = Start-Process -FilePath 'bun' -ArgumentList 'run', 'src/index.ts' -WorkingDirectory $frontDir `
  -RedirectStandardOutput (Join-Path $logs 'frontend.log') -RedirectStandardError (Join-Path $logs 'frontend.err.log') `
  -WindowStyle Hidden -PassThru
@($apiProcess.Id, $frontProcess.Id) | Set-Content (Join-Path $logs 'panel.pids')

$healthy = $false
for ($i = 0; $i -lt 20; $i++) {
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:$apiPort/api/health" -TimeoutSec 2 | Out-Null
    $healthy = $true
    break
  } catch { Start-Sleep -Seconds 1 }
}
if ($healthy) { Say 'Airlink is running.' }
else { Say "The API did not answer yet. Check $logs\api.log and $logs\api.err.log." }

Write-Host ''
Write-Host "  Open:   http://localhost:$frontPort" -ForegroundColor Cyan
Write-Host '  First run: create the admin account on the setup page.'
Write-Host "  Logs:   $logs\api.log and $logs\frontend.log"
Write-Host "  Stop:   Get-Content $logs\panel.pids | ForEach-Object { Stop-Process -Id `$_ -Force }"
Write-Host ''
