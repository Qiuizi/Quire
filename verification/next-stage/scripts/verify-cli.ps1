# Verify quire-cli 0.2.0: info/outline/html/pdf + Q01 exclusive-create protection.
param(
  [Parameter(Mandatory = $true)][string]$Cli,
  [string]$Samples = 'C:\Users\123\.codex\visualizations\2026\12\26\01a2b1a6-1d4a-7981-b1fa-43b60407188e\samples'
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$tmp = Join-Path $root 'verification\next-stage\tmp'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$fail = 0
function Check([string]$name, [bool]$ok, [string]$detail = '') {
  if ($ok) { Write-Output "PASS $name $detail" } else { Write-Output "FAIL $name $detail"; $script:fail++ }
}
$cliPath = (Resolve-Path $Cli).Path
$info = & $cliPath info (Join-Path $Samples 'walk.md') | ConvertFrom-Json
Check 'info walk.md kind=md' ($info.kind -eq 'md' -and $info.size -eq 4240) "kind=$($info.kind) size=$($info.size)"
$pdfInfo = & $cliPath info (Join-Path $Samples 'appendix.pdf') | ConvertFrom-Json
Check 'info appendix.pdf kind=pdf pages=5' ($pdfInfo.kind -eq 'pdf' -and $pdfInfo.pages -eq 5) "kind=$($pdfInfo.kind) pages=$($pdfInfo.pages)"
$outline = & $cliPath outline (Join-Path $Samples 'walk.md') | ConvertFrom-Json
$xiaojie = @($outline | Where-Object { $_.title -eq '小结' }).Count
Check 'outline walk.md 7 nodes, 2 duplicate 小结' ($outline.Count -eq 7 -and $outline[0].title -eq '城市漫步笔记' -and $xiaojie -eq 2) "count=$($outline.Count) xiaojie=$xiaojie"
$html = (& $cliPath html (Join-Path $Samples 'walk.md')) -join "`n"
Check 'html walk.md heading id + anchor + no script' ($html -match '<h1 id="h-城市漫步笔记">' -and $html -match 'class="anchor"' -and $html -notmatch '<script') "chars=$($html.Length)"
$fresh = Join-Path $tmp 'cli-check-p5.png'
Remove-Item -LiteralPath $fresh -Force -ErrorAction SilentlyContinue
& $cliPath pdf (Join-Path $Samples 'appendix.pdf') --page 5 --scale 1.0 --out $fresh | Out-Null
$freshOk = (Test-Path -LiteralPath $fresh) -and ((Get-Item -LiteralPath $fresh).Length -gt 5000)
$bytes = if ($freshOk) { [IO.File]::ReadAllBytes($fresh) } else { @() }
$magicOk = $freshOk -and $bytes.Length -ge 8 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47 -and $bytes[4] -eq 0x0D -and $bytes[5] -eq 0x0A -and $bytes[6] -eq 0x1A -and $bytes[7] -eq 0x0A
Check 'pdf page 5 render PNG' $magicOk "bytes=$(if($freshOk){(Get-Item -LiteralPath $fresh).Length}else{0})"
$h1 = (Get-FileHash -LiteralPath $fresh).Hash
$existing = Join-Path $tmp 'cli-existing.png'
Set-Content -LiteralPath $existing -Value 'sentinel' -NoNewline
$before = (Get-FileHash -LiteralPath $existing).Hash
$msg = (& $cliPath pdf (Join-Path $Samples 'appendix.pdf') --page 1 --out $existing 2>&1 | Out-String).Trim()
$after = (Get-FileHash -LiteralPath $existing).Hash
Check 'Q01 refuses overwrite, existing file unchanged' ($LASTEXITCODE -ne 0 -and $before -eq $after -and $msg -match '拒绝覆盖') "exit=$LASTEXITCODE msg=$msg"
$oob = Join-Path $tmp 'cli-oob.png'
Remove-Item -LiteralPath $oob -Force -ErrorAction SilentlyContinue
$oobMsg = (& $cliPath pdf (Join-Path $Samples 'appendix.pdf') --page 9 --out $oob 2>&1 | Out-String).Trim()
Check 'pdf out-of-range fails without creating file' ($LASTEXITCODE -ne 0 -and -not (Test-Path -LiteralPath $oob) -and $oobMsg -match '页码超出范围') "exit=$LASTEXITCODE msg=$oobMsg"
Remove-Item -LiteralPath $existing,$fresh -Force -ErrorAction SilentlyContinue
Write-Output "SUMMARY total=8 failed=$fail"
exit $fail