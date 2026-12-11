param(
    [switch]$Apply,
    [switch]$HandoffConfirmed,
    [string]$ExpectedTask,
    [string]$Config,
    [string]$Storage,
    [string]$SshHost,
    [string]$RemotePython = "python3",
    [string]$RemoteScript,
    [string]$PluginDir,
    [string]$HermesProfile
)

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $here "sync-opencode-providers-to-hermes.py"
$python = Get-Command python -ErrorAction SilentlyContinue
$prefix = @("-B")
if (-not $python) {
    $python = Get-Command py -ErrorAction SilentlyContinue
    $prefix = @("-3", "-B")
}
if (-not $python) {
    Write-Error "Python was not found."
    exit 1
}
$arguments = @($script, "--quiet")
if ($Apply) {
    if (-not $HandoffConfirmed -or -not $ExpectedTask -or -not $SshHost -or -not $RemoteScript -or -not $PluginDir -or -not $HermesProfile) {
        Write-Error "Apply needs the reviewed task identity, handoff confirmation and explicit native import target."
        exit 1
    }
    $arguments += @("--apply", "--handoff-confirmed", "--expected-task", $ExpectedTask,
        "--ssh-host", $SshHost, "--remote-python", $RemotePython, "--remote-script", $RemoteScript,
        "--plugin-dir", $PluginDir, "--profile", $HermesProfile)
} else {
    $arguments += "--dry-run"
}
if ($Config) { $arguments += @("--config", $Config) }
if ($Storage) { $arguments += @("--storage", $Storage) }

# This wrapper never registers, enables, or repoints a task; stdout contains only the client's safe report/receipt.
& $python.Source @prefix @arguments
exit $LASTEXITCODE
