param(
  [Parameter(Mandatory = $true)][string]$Profile,
  [string[]]$Files = @(),
  [int]$Port = 9333
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$exe = Join-Path $root "target\release\quire.exe"
$profileDir = Join-Path $root "verification\next-stage\$Profile"
if (-not (Test-Path $profileDir)) { New-Item -ItemType Directory -Path $profileDir | Out-Null }
Get-Process quire -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 700
$env:WEBVIEW2_USER_DATA_FOLDER = $profileDir
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port"
$argList = @()
foreach ($f in $Files) {
  if ($f -match '^[A-Za-z0-9-]+=') { $argList += $f }
  else { $argList += ('"' + $f + '"') }
}
$p = Start-Process -FilePath $exe -ArgumentList $argList -PassThru
Write-Output "started pid=$($p.Id) profile=$profileDir files=$($Files -join '; ')"