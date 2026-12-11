# Restore the plugin's live build files from a backup made by safe-build.ps1 (latest by default).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\rollback.ps1 [-Backup <dir>]
param([string]$Backup)
$ErrorActionPreference = 'Stop'
$plugin  = Split-Path $PSScriptRoot -Parent
$backups = Join-Path (Split-Path (Split-Path $plugin -Parent) -Parent) '.plugin-backups'
if (-not $Backup) { $Backup = (Get-ChildItem $backups -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName }
if (-not $Backup -or -not (Test-Path "$Backup\dist\server\plugin.mjs")) { throw "No usable backup found in $backups" }
Write-Host "==> Rolling back from $Backup" -ForegroundColor Yellow
& (Join-Path $PSScriptRoot 'install-build.ps1') -From $Backup -To $plugin
Write-Host '==> Rollback complete.' -ForegroundColor Yellow
