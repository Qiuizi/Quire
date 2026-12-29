# Quire 定稿品牌资源 — 04 · 收页浮玻（Gathered Glass Sheets）

> **把散落的纸页，收成一册。**  
> 暖杏纸页 + 半透靛青液态玻璃 + 瓷白首页由散到合，搭配 **Literata**（`opsz=36, wght=560`）全路径化衬线字标。  
> 所有小尺寸图标（16 / 32 / 48 px）均在对应整数像素网格上独立手工重绘，而非等比缩小。

---

## 配色 Token

| 角色 | 浅色模式（冷雾纸白） | 深色模式（深墨专注） |
| --- | --- | --- |
| 底座渐变（Squircle） | `#EDF4FD` → `#D7E5F7` → `#C0D3EE` | `#27354D` → `#1A2436` → `#111724` |
| 底座 1px 内边 | `#FFFFFF` → `#8FAAD2` | `#EEF5FF` (52%) → `#7BA4E0` (9%) |
| 底层暖杏纸页（-14.5°） | `#F8EBD0` → `#EEDAB3` → `#DEC497` | `#F6E5C2` → `#D4B584` |
| 中层靛青玻璃页（-6.5°） | `#5381C8` → `#2F5590` → `#1C3764` | `#6F9CE0` → `#416EB3` → `#294A80` |
| 顶层瓷白首页（0°） | `#FFFFFF` → `#F7FAFE` → `#E7EFFA` | `#FFFFFF` → `#F2F6FC` → `#DFEAFA` |
| 书签角标 & 标题线 | `#2B4C7E` | `#2B4C7E` |
| 正文微线 | `#708CB8` (68% / 46%) | `#6785B3` (72% / 50%) |
| 字标（Literata 路径） | `#141923` | `#E4E9F2` / `#E6ECF5` |

---

## 文件清单（`/workspace/quire-logo/final/`）

### 矢量主文件（SVG）
- `mark-light.svg`：512×512 浅色底旗舰图形标（128 px 及以上使用）
- `mark-dark.svg`：512×512 深色底专属曜石浮玻图形标（深色官网 / GitHub Dark 使用）
- `mark-48.svg`：48×48 独立像素手调版（44–71 px 栅格化源）
- `mark-32.svg`：32×32 独立像素手调版（24–32 px 栅格化源）
- `mark-16.svg`：16×16 整数像素网格独立重绘版（16 px 托盘 / 极小图标源）
- `wordmark-light.svg` / `wordmark-dark.svg`：Literata 衬线体「Quire」全路径化字标（浅/深）
- `lockup-horizontal-light.svg` / `lockup-horizontal-dark.svg`：图形标 + 字标横版组合（浅/深）
- `titlebar-logo.svg` / `titlebar-logo-light.svg` / `titlebar-logo-dark.svg`：20×20 无底板应用标题栏专属标（适合 16–20 px 高度，浅/深双版）
- `readme-header-light.svg` / `readme-header-dark.svg`：640×164 透明底 GitHub README 顶部主题自适应横幅

### Tauri 2 应用图标集（`tauri-icons/`，可直接覆盖 `src-tauri/icons/`）
- `32x32.png`（源：`mark-32.svg`）
- `128x128.png`（源：`mark-light.svg`）
- `128x128@2x.png`（256×256，源：`mark-light.svg`）
- `icon.png`（512×512，源：`mark-light.svg`）
- `icon.ico`（6 层位图：16 用 `mark-16.svg`，24/32 用 `mark-32.svg`，48/64 用 `mark-48.svg`，256 用 `mark-light.svg`）
- `icon.icns`（7 层 PNG 块：16/32/64/128/256/512/1024）
- Windows Store / MSIX 图标：`Square30x30Logo.png`、`Square44x44Logo.png`、`Square71x71Logo.png`、`Square89x89Logo.png`、`Square107x107Logo.png`、`Square142x142Logo.png`、`Square150x150Logo.png`、`Square284x284Logo.png`、`Square310x310Logo.png`、`StoreLogo.png`

### 预览与交接文档
- `final-preview.png`：2× 高清定稿预览图（含 16/32 px 精修前后对比、浅/深大图、7 档实寸阶梯、Win11 深浅任务栏、Quire 浅/深标题栏与 GitHub README 实景）
- `codex-replace-logo-prompt.md`：可直接喂给本地 Codex 的自包含替换提示词

---

*Author: Qiuizi · Quire v0.3.0 Final Brand Identity*
