<#
.SYNOPSIS
  One-command installer & updater for llmhive (Windows PowerShell).

.DESCRIPTION
  Clones or updates Marwan-Ahmed-dev/llmhive, preserves an existing .env / ENCRYPTION_KEY,
  installs dependencies, builds the app (or runs Docker Compose), and optionally starts it.

.EXAMPLE
  irm https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.ps1 | iex

.EXAMPLE
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.ps1))) -Start
#>
param(
  [string]$InstallDir = $(if ($env:LLMHIVE_DIR) { $env:LLMHIVE_DIR } else { Join-Path $HOME "llmhive" }),
  [string]$RepoUrl = $(if ($env:LLMHIVE_REPO_URL) { $env:LLMHIVE_REPO_URL } else { "https://github.com/Marwan-Ahmed-dev/llmhive.git" }),
  [string]$Ref = $(if ($env:LLMHIVE_REF) { $env:LLMHIVE_REF } else { "main" }),
  [ValidateSet("auto", "node", "docker")]
  [string]$Mode = $(if ($env:LLMHIVE_MODE) { $env:LLMHIVE_MODE } else { "auto" }),
  [int]$Port = $(if ($env:PORT) { [int]$env:PORT } else { 3001 }),
  [string]$HostBind = $(if ($env:HOST_BIND) { $env:HOST_BIND } else { "127.0.0.1" }),
  [switch]$Start
)

$ErrorActionPreference = "Stop"

function Write-Info([string]$Message) {
  Write-Host "[llmhive] $Message" -ForegroundColor Cyan
}

function Get-NodeMajor {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return $null }
  try {
    return [int](& node -p "process.versions.node.split('.')[0]")
  } catch {
    return $null
  }
}

function Test-DockerCompose {
  $docker = Get-Command docker -ErrorAction SilentlyContinue
  if (-not $docker) { return $false }
  try {
    & docker compose version | Out-Null
    return $LASTEXITCODE -eq 0
  } catch {
    return $false
  }
}

function New-HexEncryptionKey {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
}

function Ensure-EnvFile {
  $envPath = Join-Path $InstallDir ".env"
  if (Test-Path $envPath) {
    $content = Get-Content -Path $envPath -Raw
    if ($content -match "(?m)^ENCRYPTION_KEY=[0-9a-fA-F]{64}") {
      Write-Info "Preserving existing .env and ENCRYPTION_KEY."
      return
    }
    if ($content -match "(?m)^ENCRYPTION_KEY=") {
      Write-Info "Existing .env has an empty/invalid ENCRYPTION_KEY; leaving it untouched."
      return
    }
    $key = New-HexEncryptionKey
    Add-Content -Path $envPath -Value "`nENCRYPTION_KEY=$key" -Encoding UTF8
    Write-Info "Appended ENCRYPTION_KEY to existing $envPath."
    return
  }

  $key = New-HexEncryptionKey
  $lines = @(
    "ENCRYPTION_KEY=$key",
    "PORT=$Port",
    "HOST_BIND=$HostBind",
    "NODE_ENV=production"
  )
  Set-Content -Path $envPath -Value ($lines -join "`n") -Encoding UTF8
  Write-Info "Created $envPath with a fresh 64-hex AES-256 ENCRYPTION_KEY."
}

function Sync-Repo {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Required command 'git' is not installed."
  }
  if (Test-Path (Join-Path $InstallDir ".git")) {
    Write-Info "Updating existing checkout in $InstallDir ($Ref)..."
    & git -C $InstallDir fetch --tags origin $Ref
    if ($LASTEXITCODE -ne 0) { throw "git fetch failed." }
    & git -C $InstallDir checkout $Ref
    if ($LASTEXITCODE -ne 0) { throw "git checkout failed." }
    & git -C $InstallDir pull --ff-only origin $Ref
    if ($LASTEXITCODE -ne 0) { throw "git pull --ff-only failed." }
  } else {
    if ((Test-Path $InstallDir) -and (Get-ChildItem -Force $InstallDir | Measure-Object).Count -gt 0) {
      throw "Directory $InstallDir exists and is not empty. Set LLMHIVE_DIR or -InstallDir."
    }
    Write-Info "Cloning $RepoUrl ($Ref) into $InstallDir..."
    & git clone --branch $Ref $RepoUrl $InstallDir
    if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
  }
}

function Resolve-Mode {
  if ($Mode -ne "auto") { return $Mode }
  $maj = Get-NodeMajor
  if ($null -ne $maj -and $maj -ge 20) { return "node" }
  if (Test-DockerCompose) { return "docker" }
  throw "Need either Node.js 20+ or Docker Compose installed."
}

$selectedMode = Resolve-Mode
Write-Info "Selected mode: $selectedMode"
Sync-Repo
Ensure-EnvFile

Push-Location $InstallDir
try {
  if ($selectedMode -eq "node") {
    $maj = Get-NodeMajor
    if ($null -eq $maj -or $maj -lt 20) {
      throw "Node.js 20+ is required for node mode."
    }
    Write-Info "Installing dependencies..."
    if (Test-Path "package-lock.json") {
      & npm ci
      if ($LASTEXITCODE -ne 0) {
        & npm install
        if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
      }
    } else {
      & npm install
      if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
    }
    Write-Info "Building llmhive..."
    & npm run build:app
    if ($LASTEXITCODE -ne 0) { throw "npm run build:app failed." }

    if ($Start) {
      Write-Info "Starting llmhive on http://$HostBind`:$Port ..."
      $env:NODE_ENV = "production"
      $env:PORT = "$Port"
      $env:HOST = $HostBind
      & node server/dist/index.js
    } else {
      Write-Info "Done! Start llmhive with:"
      Write-Host "  cd `"$InstallDir`"; `$env:NODE_ENV='production'; `$env:PORT='$Port'; node server/dist/index.js"
      Write-Host "Dashboard: http://localhost:$Port"
    }
  } else {
    if (-not (Test-DockerCompose)) {
      throw "Docker with 'docker compose' is required for docker mode."
    }
    Write-Info "Building and starting Docker Compose service..."
    & docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { throw "docker compose up failed." }
    Write-Info "Done! llmhive is running on http://localhost:$Port"
  }
} finally {
  Pop-Location
}
