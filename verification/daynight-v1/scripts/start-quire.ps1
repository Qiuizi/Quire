<#
.SYNOPSIS
    Start ONE isolated Quire instance for day-night theme verification.

.DESCRIPTION
    Launches the given exe with a dedicated WebView2 user-data folder and a
    remote-debugging port, records the PID (plus exe path and start time) in
    <ProfileDir>\quire.pid. Refuses to start when a PID recorded for this
    profile is still alive.

    Isolation rules:
      * Never kills Quire by process name.
      * Does not touch any other profile, port, or running instance.
      * Only sets WEBVIEW2_* environment variables for this child process.

.PARAMETER Exe
    Mandatory. Absolute path to the quire.exe under test.

.PARAMETER ProfileDir
    Mandatory. Isolated WebView2 data directory (created if missing).

.PARAMETER Port
    Remote-debugging port. Default 9341.

.PARAMETER Files
    Optional file paths passed as CLI arguments to the exe (cold-open).

.EXAMPLE
    pwsh start-quire.ps1 -Exe D:\...\quire.exe -ProfileDir D:\...\profiles\baseline -Port 9341 -Files "D:\...\图的遍历.md"
#>
param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [Parameter(Mandatory = $true)][string]$ProfileDir,
    [int]$Port = 9341,
    [string[]]$Files = @()
)
$ErrorActionPreference = "Stop"

# Resolve exe to an absolute path and verify it exists.
$exePath = if ([System.IO.Path]::IsPathRooted($Exe)) { $Exe } else { Join-Path $PSScriptRoot $Exe }
$exePath = [System.IO.Path]::GetFullPath($exePath)
if (-not (Test-Path -LiteralPath $exePath)) {
    throw "Exe not found: $exePath"
}

if (-not (Test-Path -LiteralPath $ProfileDir)) {
    New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
}
$profileFull = [System.IO.Path]::GetFullPath($ProfileDir)
$pidFile = Join-Path $profileFull "quire.pid"

# Refuse to start if a previously recorded PID for this profile is still alive.
if (Test-Path -LiteralPath $pidFile) {
    try {
        $record = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
    } catch {
        $record = $null
    }
    if ($record -and $record.pid) {
        $existing = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
        if ($existing) {
            throw ("A Quire instance recorded for this profile is still alive: PID={0} exe={1}. Stop it with stop-quire.ps1 before reusing the profile." -f $record.pid, $record.exe)
        }
    }
    # Stale pid file (process gone): remove it.
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

# Isolated WebView2 environment for this child process only.
$env:WEBVIEW2_USER_DATA_FOLDER = $profileFull
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port"

# Build CLI argument list. Each file argument is quoted to survive spaces.
$argList = @()
foreach ($f in $Files) {
    if ([string]::IsNullOrWhiteSpace($f)) { continue }
    $argList += ('"' + $f + '"')
}

# The app's stdout/stderr are redirected to profile-local logs so the long-lived
# GUI process does NOT hold the orchestrator's stdout pipe open (which would
# deadlock a synchronous runner waiting for EOF).
$outLog = Join-Path $profileFull "quire.out.log"
$errLog = Join-Path $profileFull "quire.err.log"
$proc = Start-Process -FilePath $exePath -ArgumentList $argList -PassThru `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog
if (-not $proc) { throw "Failed to start $exePath" }

$record = [pscustomobject]@{
    pid       = $proc.Id
    exe       = $exePath
    profile   = $profileFull
    port      = $Port
    startedAt = (Get-Date).ToString("o")
    files     = @($Files)
}
$record | ConvertTo-Json -Compress | Set-Content -LiteralPath $pidFile -Encoding UTF8

# Single machine-readable output line consumed by the orchestrator.
[pscustomobject]@{
    pid     = $proc.Id
    exe     = $exePath
    profile = $profileFull
    port    = $Port
} | ConvertTo-Json -Compress
