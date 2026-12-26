param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Profile,
  [int]$Port = 9333,
  [string[]]$Files = @()
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$exePath = if ([System.IO.Path]::IsPathRooted($Exe)) { $Exe } else { Join-Path $root $Exe }
$profileDir = if ([System.IO.Path]::IsPathRooted($Profile)) { $Profile } else { Join-Path $root "verification\next-stage\$Profile" }
if (-not (Test-Path $profileDir)) { New-Item -ItemType Directory -Path $profileDir | Out-Null }
Get-Process quire -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 900
$env:WEBVIEW2_USER_DATA_FOLDER = $profileDir
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --disable-features=msWebOOUI,msPdfOOUI"
$argList = @()
foreach ($f in $Files) { $argList += ('"' + $f + '"') }
$p = Start-Process -FilePath $exePath -ArgumentList $argList -PassThru
Write-Output "started pid=$($p.Id) exe=$exePath profile=$profileDir port=$Port files=$($Files -join '; ')"