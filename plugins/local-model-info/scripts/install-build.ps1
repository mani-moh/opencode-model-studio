# Copy a build (dist/, gui-experimental.cjs, index.js) from -From into the live plugin dir -To.
# Windows blocks renaming dist/ while OpenCode watches it, so files are overwritten in place instead.
# dist/server/plugin.mjs (the self-contained bundle OpenCode loads) goes last via an atomic single-file
# replace, so any reload that fires mid-copy still loads a complete build (old or new).
param([Parameter(Mandatory)][string]$From, [Parameter(Mandatory)][string]$To)
$ErrorActionPreference = 'Stop'
$entry = 'server\plugin.mjs'
function Replace-File($src, $dst) {
  New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null
  $tmp = "$dst.tmp"
  Copy-Item $src $tmp -Force
  Move-Item $tmp $dst -Force
}
Get-ChildItem "$From\dist" -Recurse -File | Where-Object { $_.FullName.Substring("$From\dist\".Length) -ne $entry } |
  ForEach-Object { Replace-File $_.FullName (Join-Path "$To\dist" $_.FullName.Substring("$From\dist\".Length)) }
if (Test-Path "$From\gui-experimental.cjs") { Replace-File "$From\gui-experimental.cjs" "$To\gui-experimental.cjs" }
if (Test-Path "$From\index.js") { Replace-File "$From\index.js" "$To\index.js" }
Replace-File "$From\dist\$entry" "$To\dist\$entry"
