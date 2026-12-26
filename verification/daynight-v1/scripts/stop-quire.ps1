<#
.SYNOPSIS
    Stop only the Quire instance recorded for the given profile.

.DESCRIPTION
    Reads <ProfileDir>\quire.pid, verifies the live process still matches the
    recorded PID name and executable path, then stops that exact PID. It never
    matches processes by name and never touches other Quire instances or other
    profiles.

    After the main process exits, leftover WebView2 helper processes whose
    command line references THIS profile directory are stopped as well (scoped
    to the profile, not a global name match). The pid file is removed.

.PARAMETER ProfileDir
    The isolated profile directory used when starting the instance.

.PARAMETER WaitSeconds
    Seconds to wait for the process tree to exit. Default 10.
#>
param(
    [Parameter(Mandatory = $true)][string]$ProfileDir,
    [int]$WaitSeconds = 10
)
$ErrorActionPreference = "Continue"

$profileFull = [System.IO.Path]::GetFullPath($ProfileDir)
$pidFile = Join-Path $profileFull "quire.pid"

if (-not (Test-Path -LiteralPath $pidFile)) {
    [pscustomobject]@{ stopped = $false; note = "pid file not found, nothing to stop"; profile = $profileFull } | ConvertTo-Json -Compress
    return
}

$record = $null
try { $record = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json } catch { $record = $null }
if (-not $record -or -not $record.pid) {
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    [pscustomobject]@{ stopped = $false; note = "pid file unreadable or missing pid"; profile = $profileFull } | ConvertTo-Json -Compress
    return
}

$targetPid = [int]$record.pid
$expectedExe = $record.exe

$proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if ($proc) {
    # Safety: confirm the live process is actually the recorded exe. Never
    # stop a PID that has been reused by an unrelated process.
    $livePath = $proc.Path
    if ($expectedExe -and $livePath -and
        -not ([string]::Equals($livePath, $expectedExe, [System.StringComparison]::OrdinalIgnoreCase))) {
        throw ("PID {0} exe mismatch: live={1} recorded={2}. Refusing to stop; pid file left in place." -f $targetPid, $livePath, $expectedExe)
    }

    try {
        Stop-Process -Id $targetPid -Force -ErrorAction Stop
    } catch {
        [pscustomobject]@{ stopped = $false; pid = $targetPid; exe = $expectedExe; error = $_.Exception.Message; profile = $profileFull } | ConvertTo-Json -Compress
        return
    }
}

# Wait for the main process to exit.
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 150
}

# Stop leftover WebView2 helpers scoped to this profile directory only.
# Matching is done on the command line containing the profile path, NOT by name.
$helpers = @()
try {
    $helpers = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and ($_.CommandLine -like "*$profileFull*") -and ($_.ProcessId -ne $targetPid)
    })
    foreach ($h in $helpers) {
        try { Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue } catch { }
    }
} catch { }

Start-Sleep -Milliseconds 300
$stillAlive = Get-Process -Id $targetPid -ErrorAction SilentlyContinue

Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue

[pscustomobject]@{
    stopped       = [bool](-not $stillAlive)
    pid           = $targetPid
    exe           = $expectedExe
    helpersScoped = @($helpers | ForEach-Object { $_.ProcessId })
    profile       = $profileFull
} | ConvertTo-Json -Compress
