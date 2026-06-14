# InfrenceX CLI installer for Windows PowerShell.
# Usage: iwr -useb https://infrencex.com/install.ps1 | iex
$ErrorActionPreference = "Stop"

$BaseUrl = if ($env:INFRENCEX_GATEWAY) { $env:INFRENCEX_GATEWAY } else { "https://infrencex.com" }
$InstallDir = if ($env:INFRENCEX_INSTALL_DIR) { $env:INFRENCEX_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "InfrenceX" }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js is required. Install from https://nodejs.org then re-run this script."
    exit 1
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

$CliScript = Join-Path $InstallDir "infrencex-cli.mjs"
$Shim      = Join-Path $InstallDir "infrencex.cmd"
$PsShim    = Join-Path $InstallDir "infrencex.ps1"

Write-Host "Downloading InfrenceX CLI from $BaseUrl"
Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/downloads/infrencex-cli.mjs" -OutFile $CliScript

@"
@echo off
node "$CliScript" %*
"@ | Set-Content -Encoding ASCII -Path $Shim

@"
#!/usr/bin/env pwsh
node "$CliScript" @args
"@ | Set-Content -Encoding UTF8 -Path $PsShim

Write-Host "Installed InfrenceX CLI to $InstallDir"

$pathSegments = ($env:Path -split ';') | Where-Object { $_ }
if ($pathSegments -notcontains $InstallDir) {
    Write-Host ""
    Write-Host "Add $InstallDir to PATH so 'infrencex' is available globally:"
    Write-Host "  setx PATH `"$env:Path;$InstallDir`""
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "  infrencex login --with-api-key"
Write-Host "  infrencex models"
Write-Host "  infrencex doctor"
