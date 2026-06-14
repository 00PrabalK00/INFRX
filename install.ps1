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

# Auto-bind PATH: read USER-scope PATH only (never touch system PATH), append, write back.
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $userPath) { $userPath = "" }
$userSegments = ($userPath -split ';') | Where-Object { $_ -and $_.Trim() -ne "" }

if ($userSegments -notcontains $InstallDir) {
    $newUserPath = if ($userSegments.Count -gt 0) {
        ($userSegments + $InstallDir) -join ';'
    } else {
        $InstallDir
    }
    try {
        [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
        Write-Host "Added $InstallDir to user PATH (persistent)."
    } catch {
        Write-Warning "Could not write user PATH automatically: $_"
        Write-Host "Add manually with:"
        Write-Host "  [Environment]::SetEnvironmentVariable('Path', `"`$([Environment]::GetEnvironmentVariable('Path','User'));$InstallDir`", 'User')"
    }
} else {
    Write-Host "User PATH already contains $InstallDir"
}

# Make it usable immediately in the current session too.
if (($env:Path -split ';') -notcontains $InstallDir) {
    $env:Path = "$env:Path;$InstallDir"
    Write-Host "Updated current session PATH. New shells inherit automatically."
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "  infrencex login --with-api-key"
Write-Host "  infrencex             # start interactive session, then type /help"
