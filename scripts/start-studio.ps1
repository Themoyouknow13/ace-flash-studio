<#
.SYNOPSIS
  Starts the ACE Flash Studio bridge + acemusic daemon and opens a frameless desktop app window.
#>
[CmdletBinding()]
param(
    [int]$StudioPort = 4180,
    [switch]$Dev,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
    Write-Host "Installing npm dependencies..." -ForegroundColor Cyan
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
}

if (-not $Dev -and -not (Test-Path (Join-Path $RepoRoot "dist\client\index.html"))) {
    Write-Host "Building ACE Flash Studio production bundle..." -ForegroundColor Cyan
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
}

$Candidates = @(
    (Join-Path $RepoRoot "engine\.venv-cuda\Scripts\python.exe"),
    (Join-Path $RepoRoot "engine\.venv-rocm\Scripts\python.exe"),
    (Join-Path $RepoRoot "engine\.venv\Scripts\python.exe")
)
$SelectedPy = $Candidates | Where-Object { Test-Path $_ } | Select-Object -First 1

$env:STUDIO_PORT = "$StudioPort"
if ($SelectedPy) {
    $env:ACEMUSIC_PYTHON = $SelectedPy
    if ($SelectedPy -match "rocm") {
        $env:TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL = "1"
        $env:MIOPEN_FIND_MODE = "FAST"
    }
}

$TargetUrl = if ($Dev) { "http://127.0.0.1:5173" } else { "http://127.0.0.1:$StudioPort" }

Write-Host "Starting ACE Flash Studio Bridge on http://127.0.0.1:$StudioPort..." -ForegroundColor Cyan
$ScriptCmd = if ($Dev) { "npm run dev" } else { "npm start" }
$BridgeProc = Start-Process -FilePath "powershell" -ArgumentList "-NoProfile", "-Command", $ScriptCmd -WorkingDirectory $RepoRoot -PassThru -WindowStyle Hidden

try {
    # Wait for bridge health
    $ready = $false
    for ($i = 0; $i -lt 40; $i++) {
        try {
            $h = Invoke-RestMethod -Uri "http://127.0.0.1:$StudioPort/studio-api/health" -TimeoutSec 2
            if ($h.bridge -eq "ok") { $ready = $true; break }
        } catch {
            Start-Sleep -Milliseconds 350
        }
    }
    if (-not $ready) { throw "Studio bridge did not come online in time." }

    # Auto-start acemusic daemon if offline
    try {
        $st = Invoke-RestMethod -Uri "http://127.0.0.1:$StudioPort/studio-api/daemon/status" -TimeoutSec 2
        if (-not $st.reachable) {
            Write-Host "Starting acemusic.exe GPU engine..." -ForegroundColor Cyan
            Invoke-RestMethod -Uri "http://127.0.0.1:$StudioPort/studio-api/daemon/start" -Method Post -ContentType "application/json" -Body "{}" -TimeoutSec 10 | Out-Null
        }
    } catch {
        Write-Host "Warning: could not auto-start daemon: $_" -ForegroundColor Yellow
    }

    if (-not $NoBrowser) {
        $Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
        $Chrome = "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe"
        $BrowserExe = if (Test-Path $Edge) { $Edge } elseif (Test-Path $Chrome) { $Chrome } else { $null }
        if ($BrowserExe) {
            Write-Host "Opening ACE Flash Studio window..." -ForegroundColor Green
            Start-Process -FilePath $BrowserExe -ArgumentList "--app=$TargetUrl", "--window-size=1920,1140"
        } else {
            Start-Process $TargetUrl
        }
    }

    Write-Host "ACE Flash Studio running at $TargetUrl (Press Ctrl+C to stop bridge)" -ForegroundColor Green
    Wait-Process -Id $BridgeProc.Id
} finally {
    if ($BridgeProc -and -not $BridgeProc.HasExited) {
        Stop-Process -Id $BridgeProc.Id -Force -ErrorAction SilentlyContinue
    }
}
