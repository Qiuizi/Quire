# 生成 U01 同尺寸四图对照（参考图 | 本次实测）与前后对照（旧版基线 | 本次）
# 用法：pwsh -NoProfile -File verification/daynight-v1/scripts/make-u01-pairs.ps1
Add-Type -AssemblyName System.Drawing

$root = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$screens = Join-Path $root "verification\daynight-v1\screens"
$refs = "C:\Users\123\.codex\visualizations\2026\12\26\01a2b1a6-1d4a-7981-b1fa-43b60407188e\Quire-日夜主题执行方案\references"

function Compose-Pair {
  param([string]$Left, [string]$Right, [string]$LeftLabel, [string]$RightLabel, [string]$Out)
  $gap = 24
  $labH = 60
  $pad = 24
  $imgL = [System.Drawing.Image]::FromFile($Left)
  $imgR = [System.Drawing.Image]::FromFile($Right)
  $w = $pad + $imgL.Width + $gap + $imgR.Width + $pad
  $h = $pad + $labH + [Math]::Max($imgL.Height, $imgR.Height) + $pad
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::FromArgb(17, 19, 26))
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $font = New-Object System.Drawing.Font("Microsoft YaHei UI", 24, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $brush = [System.Drawing.Brushes]::White
  $g.DrawString($LeftLabel, $font, $brush, [single]$pad, [single]($pad + 8))
  $xR = $pad + $imgL.Width + $gap
  $g.DrawString($RightLabel, $font, $brush, [single]$xR, [single]($pad + 8))
  $y = $pad + $labH
  $g.DrawImage($imgL, $pad, $y, $imgL.Width, $imgL.Height)
  $g.DrawImage($imgR, $xR, $y, $imgR.Width, $imgR.Height)
  $g.Dispose()
  $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $imgL.Dispose()
  $imgR.Dispose()
  Write-Output ("{0}  {1}x{2}" -f (Split-Path $Out -Leaf), $w, $h)
}

Compose-Pair (Join-Path $refs "01-浅色首页.png") (Join-Path $screens "u01-home-light.png") "参考 01 · 浅色首页（1554×1012）" "本次实测 · 浅色首页（1554×1012）" (Join-Path $screens "u01-pair-01-home-light.png")
Compose-Pair (Join-Path $refs "02-深色首页.png") (Join-Path $screens "u01-home-dark.png") "参考 02 · 深色首页（1554×1012）" "本次实测 · 深色首页（1554×1012）" (Join-Path $screens "u01-pair-02-home-dark.png")
Compose-Pair (Join-Path $refs "03-浅色阅读页.png") (Join-Path $screens "u01-reader-light.png") "参考 03 · 浅色阅读页（1554×1012）" "本次实测 · 浅色阅读页（1554×1012）" (Join-Path $screens "u01-pair-03-reader-light.png")
Compose-Pair (Join-Path $refs "04-深色阅读页.png") (Join-Path $screens "u01-reader-dark.png") "参考 04 · 深色阅读页（1554×1012）" "本次实测 · 深色阅读页（1554×1012）" (Join-Path $screens "u01-pair-04-reader-dark.png")
Compose-Pair (Join-Path $screens "baseline-home.png") (Join-Path $screens "ba2-home-dark.png") "旧版 0.2.0 · 深色首页基线（2640×1720，DPR2，无浅色）" "本次实测 · 深色首页（2640×1720，DPR2）" (Join-Path $screens "before-after-home.png")
Compose-Pair (Join-Path $screens "baseline-reader.png") (Join-Path $screens "ba2-reader-dark.png") "旧版 0.2.0 · 深色阅读页基线（2640×1720，DPR2，无浅色）" "本次实测 · 深色阅读页（2640×1720，DPR2）" (Join-Path $screens "before-after-reader.png")