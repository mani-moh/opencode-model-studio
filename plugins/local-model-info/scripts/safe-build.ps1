# Safe build: compile in a staging dir outside the watched plugin folder, smoke-test,
# back up live files, swap in one quick step, then auto-rollback if OpenCode logs a load failure.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\safe-build.ps1 [-NoSwap] [-WatchSeconds 20]
param([switch]$NoSwap, [int]$WatchSeconds = 20)
$ErrorActionPreference = 'Stop'
$plugin  = Split-Path $PSScriptRoot -Parent
$root    = Split-Path (Split-Path $plugin -Parent) -Parent
$stage   = Join-Path $env:TEMP 'opencode-build-staging\local-model-info'
$backups = Join-Path $root '.plugin-backups'
$log     = "$env:USERPROFILE\.local\share\opencode\log\opencode.log"
$live    = @('dist', 'gui-experimental.cjs', 'index.js')

function Step($m) { Write-Host "==> $m" -ForegroundColor Cyan }

# 1. Stage sources (node_modules via junction so nothing is reinstalled)
Step "Staging into $stage"
if (Test-Path $stage) { cmd /c rmdir /s /q "$stage" | Out-Null }
New-Item -ItemType Directory -Force $stage | Out-Null
robocopy $plugin $stage /E /XD node_modules dist scripts .git /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }
cmd /c mklink /J "$stage\node_modules" "$plugin\node_modules" | Out-Null

# 2. Build in staging
Step 'Building (staging)'
Push-Location $stage
try { npm run build; if ($LASTEXITCODE) { throw "npm run build failed ($LASTEXITCODE)" } } finally { Pop-Location }

# 3. Smoke test: the entrypoint must import and expose the plugin + rpc
Step 'Smoke-testing staged entrypoint'
$url = ([Uri](Join-Path $stage 'index.js')).AbsoluteUri
node -e "import('$url').then(m=>{if(!m.default||!m.rpc)throw new Error('missing default/rpc export');console.log('smoke ok')}).catch(e=>{console.error(e);process.exit(1)})"
if ($LASTEXITCODE) { throw 'Smoke test failed; live plugin untouched.' }
if (-not (Test-Path "$stage\gui-experimental.cjs")) { throw 'GUI bundle missing; live plugin untouched.' }
if ($NoSwap) { Step 'NoSwap set: staged build OK, live plugin untouched.'; exit 0 }

# 4. Back up live files
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$bk = Join-Path $backups $stamp
Step "Backing up live files to $bk"
New-Item -ItemType Directory -Force $bk | Out-Null
foreach ($f in $live) { if (Test-Path "$plugin\$f") { Copy-Item "$plugin\$f" $bk -Recurse -Force } }
Get-ChildItem $backups -Directory | Sort-Object Name -Descending | Select-Object -Skip 5 | Remove-Item -Recurse -Force

# 5. Swap
Step 'Swapping in new build'
$swapStart = (Get-Date).ToUniversalTime()
if (Test-Path "$plugin\dist.new") { Remove-Item "$plugin\dist.new" -Recurse -Force -ErrorAction SilentlyContinue }
& (Join-Path $PSScriptRoot 'install-build.ps1') -From $stage -To $plugin

# Keep the browser test artifact in sync (as before)
$artifact = Join-Path $root 'tests\artifacts\model-info-browser\picker.js'
if (Test-Path (Split-Path $artifact)) { Copy-Item "$plugin\gui-experimental.cjs" $artifact -Force }

# 6. Watch OpenCode log for a load failure of this plugin; roll back if seen
if (-not (Test-Path $log) -or $WatchSeconds -le 0) { Step 'Done (no log watch).'; exit 0 }
Step "Watching OpenCode log for $WatchSeconds s"
Start-Sleep -Seconds $WatchSeconds
$bad = Get-Content $log -Tail 3000 | Where-Object {
  $_ -match 'failed to load plugin' -and $_ -match 'local-model-info' -and
  $_ -match 'timestamp=(\S+)' -and ([datetime]$Matches[1]).ToUniversalTime() -ge $swapStart
}
if ($bad) {
  Write-Warning "Load failure detected:`n$($bad | Select-Object -Last 1)"
  & (Join-Path $PSScriptRoot 'rollback.ps1') -Backup $bk
  exit 2
}
Step 'Done: new build live, no load errors.'
