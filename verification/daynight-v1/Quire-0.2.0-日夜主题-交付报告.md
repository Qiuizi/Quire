# Quire 0.2.0 日夜主题版 · 本地交付报告

- 日期：2026-12-27（本地）
- 版本：保持 **0.2.0**（未升版）
- 基线：`main` 分支 `4b58c18`（0.2.0），工作区改动本轮本地提交；**未推送、未打 tag、未发布 Release**
- 新构建：`builds/0.2.0-daynight-local1/`（未覆盖 `builds/0.2.0-4b58c18/`、`builds/0.1.0-96231a9/`、`verification/next-stage/`）

## 1. 交付物与校验

| 文件 | 大小 | SHA-256 |
| --- | --- | --- |
| `builds/0.2.0-daynight-local1/quire.exe` | 23,183,872 B（构建时间 2026-12-27 01:04:53） | `6646cabb8c1a787b3ebd122297d917b77813611b8577b03e3b21a945f0eb864d` |
| `builds/0.2.0-daynight-local1/quire-cli.exe` | 9,363,456 B | `e997df3a8c724a96d7f05403078d2b23d021faeb19f98266282de26623d02a38` |
| `builds/0.2.0-daynight-local1/SHA256SUMS.txt` | 158 B | 已用 `Get-FileHash` 回读，两行均一致 |

说明：
- `quire.exe` 由 `npm run tauri build -- --no-bundle` 产出（`target/release/quire.exe` 原样复制），前端先通过 `tsc --noEmit` 与 Vite 构建。
- `quire-cli.exe` 为 **原字节复制**自 `builds/0.2.0-4b58c18/`：本轮 `crates/` 与 `src-tauri/src/` 零改动（`git status -- crates src-tauri/src` 为空），CLI 行为与 0.2.0 一致。
- 本轮**未打 NSIS 安装器**（`--no-bundle`），因此没有新的 setup exe；`src-tauri/tauri.conf.json` 只删除了固定的 `theme`/`backgroundColor`，NSIS/关联配置未改。
- 证据目录：`verification/daynight-v1/`（脚本、日志、截图、基准原始数据）。

## 2. 本轮改动概要

- **主题**：`ThemePref = system | light | dark`，默认跟随系统；`index.html` 首帧前按偏好/系统设置 `data-theme`；显式偏好重启后沿用，设置里可恢复 system。曾通过 `winCtl.setTheme` 同步原生窗口主题，验收发现 WebView2 的 `prefers-color-scheme` 会反向被它改写导致「跟随系统」读到上次显式选择，已移除该调用，全部颜色由页面 CSS 变量自绘。`src-tauri/capabilities/default.json` 中已加入的 `core:window:allow-set-theme` 能力与 `platform.ts` 的 `setTheme` 封装仍保留（当前无调用方），未再重新构建去移除。
- **三段样式**：`src/styles/base.css`（日/夜 token 与骨架）、`home.css`、`reader.css`、`overlays.css`；湖景为自绘 SVG（`src/assets/lake-day.svg` / `lake-night.svg`），Logo/FileIcon 为自绘组件。
- **首页**：空启动直接进首页（引导内嵌进设置）；3 张续读卡 + 5 条最近列表（最近上限 8，旧 6 条读取后保留 6，新增才到 8）；常用位置 ≤3；搜索/位置/收藏单一结果列表；列表/网格切换持久化；每行 ⋯ 菜单（打开/收藏/移除记录）；两步清空（可取消）；收藏独立；空态提示；拖放落点提示。
- **阅读页**：52px 标题栏 + 50px 工具条（侧栏开关/后退前进/面包屑/查找·书签·Aa·⋯）+ PDF 工具行；侧栏 292px（目录/书签页签、湖景、窄窗覆盖层 + 遮罩）；Aa 浮层（字号 15–22、行距 1.5/1.8/2.1、主题三段、编码、收藏开关）；⋯ 菜单（返回首页、快捷切主题、打开文件、书签栏、目录、设置）；位置书签（同位置再点取消、失效标注 + 重新定位）；Office 书签禁用并说明仅支持收藏整份文件；会话内缩略图（不落盘）。
- **存储键**：`quire.recent.v1`、`quire.favorites.v1`、`quire.bookmarks.v1`、`quire.preferences.v1`、`quire.homeui.v1`（不落盘）；首页筛选状态仅内存。
- **导航/标签**：历史栈支持后退/前进（阅读页工具行与首页标题栏均有）；标签上限 12；打开队列串行、批量失败合并恢复卡；`Ctrl+O / Ctrl+W / Ctrl+Tab / Ctrl+B / Ctrl+F` 全局或阅读页快捷键。
- **验收期间修复的真实问题**：目录二级编号重复（`01 01`）；侧栏湖景被不透明背景遮盖；Office 书签按钮缺 `data-testid`；PDF 页码输入回车依赖隐式表单提交（改为显式处理）；主题「跟随系统」被原生 setTheme 污染；清空最近但保留收藏时首页空白（改为「最近记录已清空」空态）；阅读页无侧栏路径（TXT/Office）无返回首页入口（⋯ 菜单新增「返回首页」）；Markdown 首次呈现时目录无高亮（默认高亮首项）。

## 3. 自动化验收结果

| 套件 | 结果 | 证据 |
| --- | --- | --- |
| 纯逻辑单元测试（recent/favorites/bookmarks/prefs/store/homeModel/thumbnails） | **15 / 15 通过** | `logs/unit-libs.txt` |
| 真实 exe 综合验收 `verify-daynight.mjs`（Phase A 主题与首屏 18 项、B 首页数据 17 项、C 阅读页与书签 12 项、D PDF/Office/标签/窄窗/快捷键 23 项） | **70 / 70 通过** | `logs/verify-daynight.txt`、`logs/verify-daynight.json`、`screens/verify-*.png` |
| U01 四图与前后对照 | 已采集 | 见 §4 |
| 性能基准（旧 5 轮 + 新 5 轮） | 已采集 | `data/bench-old.json`、`data/bench-new.json`、`logs/bench-summary.json`、`logs/bench-*-r*.json` |

单元测试用项目内 Vite SSR 把 `src/lib/*` 打包后 `node --test`（本机无 esbuild 二进制；Node 原生不解析无扩展名相对导入）；打包产物 `data/unit-libs.bundle.mjs` 属可再生临时物，已删除，重跑 `node verification/daynight-v1/scripts/run-unit.mjs` 即可再生。

## 4. U01 同尺寸四图对照与前后对照

四张实测图由新 exe 真实界面采集（`capture-u01.mjs`，CDP 设备指标覆盖为逻辑 1320×860、DPR=1554/1320，物理像素 **1554×1012**，与交付包 `references/01–04` 完全同尺寸）；视觉夹具为 `samples/` 下真实合成样本：打开 8 份后回首页得到 3 张续读卡（图的遍历.md / walk.md / appendix.pdf）+ 5 条最近列表；阅读页固定为 `图的遍历.md`。

| 对照图（参考 | 本次，1554×1012） | 文件 |
| --- | --- |
| 01 浅色首页 | `screens/u01-pair-01-home-light.png`（3181×1120） |
| 02 深色首页 | `screens/u01-pair-02-home-dark.png`（3180×1120） |
| 03 浅色阅读页 | `screens/u01-pair-03-reader-light.png`（3180×1120） |
| 04 深色阅读页 | `screens/u01-pair-04-reader-dark.png`（3181×1120） |

单张实测：`screens/u01-home-light.png`、`u01-home-dark.png`、`u01-reader-light.png`、`u01-reader-dark.png`；元数据 `logs/u01-info.json`。

前后对照（旧版 0.2.0 静态深色 vs 本次，均 2640×1720，DPR2，同逻辑 1320×860）：
- `screens/before-after-home.png`（`baseline-home.png` | `ba2-home-dark.png`）
- `screens/before-after-reader.png`（`baseline-reader.png` | `ba2-reader-dark.png`）
- 旧版基线元数据 `logs/baseline-info.json`；`ba2-*.png` 元数据 `logs/ba2-info.json`。

### U01 差异记录（肉眼对照，不对参考图做仿冒或整页贴图）

| 画面 | 分栏/主起点 | 字体/留白 | 素材与内容差异 | 键盘/状态 |
| --- | --- | --- | --- | --- |
| 01 浅色首页 | 侧栏 256、主区起点、3+5 分段、卡片/表头位置与参考一致 | 标题字重/字号接近；卡片说明文字比参考略小 | 湖景为自绘矢量插画，比参考写实插画更扁平、占比更小；3 张封面中 MD 为真实正文摘录缩略、PDF 为首屏位图、无 PDF 的 Office 为格式封面（参考为插画封面）；列表行目录全为同一真实目录 `daynight-v1 / samples`，时间为「刚刚」 | 搜索框右上有「+」新标签按钮（参考无）；行 ⋯ 菜单与视图切换位置一致 |
| 02 深色首页 | 同上；侧栏紫调、卡片描边、表头底色与参考同层 | 同上 | 同 01；夜间后排松树偏暗，湖面比参考小 | 主题切换图标由月亮变太阳，其余同 01 |
| 03 浅色阅读页 | 侧栏 292、目录层级、正文起点（约 387px）、工具条高度一致 | H1 约 40px（参考略大）；面包屑为「Markdown / 图的遍历」，参考为「数据结构 / 课堂笔记」 | 「数据结构 / 第六章 / 课堂笔记」以正文元信息行呈现（参考为标题上方 eyebrow）；「01」编号未单独强调色；ASCII 图/代码块为样本原文（参考为插画式图示与表格） | 侧栏高亮首项「图的遍历」；Aa/查找/书签/⋯ 与参考同位置，无侧栏收起箭头位置一致 |
| 04 深色阅读页 | 同上 | 同上 | 同 03；夜间正文 `#F1EFF8`、强调 `#C3A3FF`，与参考层次一致 | 同 03 |

## 5. U01–U12 回归表（覆盖本轮真实 exe 实测、单测与明确未覆盖）

| 项 | 状态 | 实际结果 / 证据 / 未覆盖 |
| --- | --- | --- |
| U01 四图对照 | **通过（有视觉偏差）** | 四张 1554×1012 实测与 4 组对照、2 组前后对照齐全；偏差见 §4。 |
| U02 切换主题 | **部分通过** | 首页设置三选项、Aa 浮层与 ⋯ 菜单切换、可见即生效、正文 DOM 不重建（`sameNode:true`）、`scrollDelta=0`、重启沿用显式偏好、恢复跟随系统（A03/A08/A09/A11、C01/C02/C05/C06、D21/D22）；基准中 PDF 视图切主题 5 轮中位 293ms。未逐项做「首页搜索/MD 查找/PDF 末页/表格第二张工作表/错误卡各连切 10 次」与「控件位移 ≤1px」精确量测。 |
| U03 首页条目 | **部分通过** | 0 条空态（A02）、1 条续读卡（A15）、8 条 3+5（B06/B08）、第 9 份只保留 8 条（B08）、损坏/不支持文件不记入（A13–A15）、收藏独立不改变最近（B14）；同名不同目录文件的显示加长只在单测 `homeModel` 覆盖，未在新 exe 用 `dirA/dirB` 样本走查。 |
| U04 搜索与导航 | **部分通过** | 搜索 `pdf` 得 2 份 PDF 单一结果列表（B10）、无结果空态（B11）、常用位置筛选/清除筛选（B12/B13）、列表/网格切换持久化（B09）、清空两步确认（B17）、后退/前进（D12/D12b）；中文/大小写/扩展名/目录搜索规则在单测 `homeModel` 覆盖，真实输入框只测了 `pdf`；键盘到达「打开/移除/更多菜单」未逐项走查。 |
| U05 升级与清理 | **部分通过** | 单测覆盖：旧 6 条保持 6 条、上限 8、去重、损坏 JSON 回退、收藏/书签坏数据不覆盖原键、移除/清空；真实 exe 仅使用全新隔离 profile，未用真实旧版 profile 做升级，也未在清理后打开旧版隔离副本验证回退展示。 |
| U06 快照与缩略图 | **部分通过** | 同路径 MD 被替换后重开复用同标签显示第二版（D06）；PDF 会话缩略图复用真实首屏位图（D05）；缩略图 docId 守卫/8MB 预算淘汰/移除清空在单测覆盖。未实测 PDF 1 页→3 页、同大小变文、快速 A→B→A、删除记录时预览仍在运行。 |
| U07 标签与标题栏 | **部分通过** | 批量冷启动恢复卡（A13）、第二实例转发打开与切标签（bench 5–142ms）、12 标签上限（D17）、Ctrl+Tab/Ctrl+W（D13/D16）、回首页与后退/前进（D12/D12b）、960×640 首页窄轨（D18）。未做系统级拖放 3 份文件、窗口拖动/双击/最小化/关闭、隐藏视图焦点隔离实测。 |
| U08 中文与定位 | **部分通过（有偏差）** | GBK 中文正确（B05）；目录点击「小结」跳转且面包屑/高亮一致（A18 实测为第 1 个「小结」）；字号 18→19、行距 1.8→1.5 即时生效并持久化（C03/A10）；查找「湖边」8 处高亮与计数（C07）；位置书签添加/移除/失效标注/重新定位（C08–C12）；TXT 书签栏（D07/D08）。**偏差**：点击第 2 个「小结」后滚动到位，但因靠近文末滚动夹紧，侧栏高亮与所建书签落在所属二级标题「02 沿着一条路走到底」上（C08 记录 heading=02），未作为完全通过项；UTF-16 显示、远程图片离线占位、外链确认本轮未复测。 |
| U09 PDF 与 Office | **部分通过** | PDF 5 页位图渲染、工具行、页码跳 2 并同步高亮/输入框、加/点书签、缩略图（B02、D01–D05）；DOCX/PPTX/XLSX 真实打开与 Canvas 绘制，Office 无侧栏、书签禁用说明、Aa 收藏整份文件（B03/B04、D09–D11）；bench 放大 127%→140% / 121%→133%。未测：横版两份 PDF 直达末页与 4/4、5/5 一致、适宽/整页/100% 逐项、Office 切工作表、深色下 PDF/Office 原页面颜色不反转逐图核对。 |
| U10 异常与隐私 | **部分通过** | 坏 PDF + 旧 `.doc` 合并一张恢复卡并列出其余失败项（A13），失败不污染历史（A14），返回上一个文档后才写入最近（A15），两步清空（B17），书签失效可识别（C11/C12）；设置内嵌引导可见且未触发任何登记（A07/A12）。未测：无权限文件、移动文件后重开、加载含回环图片的 MD、外链确认取消、预览失败不掩盖正文。 |
| U11 缩放与键盘 | **部分通过** | 960×640 首页/阅读页（D18/D19）、Esc 关 Aa 浮层与覆盖侧栏（C04/D20）、Ctrl+F/Ctrl+Tab/Ctrl+B/Ctrl+W（A06/D13/D14/D16）；125%/150% 设备指标、Tab/Shift+Tab/Enter/方向键全路径、焦点可见与返回触发落点、对比度数值测量未做。 |
| U12 性能与交付 | **部分通过** | 新构建目录 + SHA256SUMS + 回读、旧/新各 5 轮基准原始数据与汇总齐全（§1、§6）。基准为「冷启直接打开 200 页 PDF（新 exe 另开 utf-8.txt 做标签切换）」场景，**未**按 U12 描述同时带入 8 条最近记录；未输出过程曲线与第 8 节预算逐项对照。 |

## 6. 性能原始数据（旧 0.2.0 vs 新 0.2.0 日夜主题版）

- 样本：`verification/daynight-v1/data/bench-200.pdf`（`make-pdf-200.mjs` 生成的 200 页确定性 PDF）。
- 方法：每版 5 轮，每轮全新隔离 profile，冷启动直接打开 PDF；冷启动指标以进程启动为 t0（`connectMs` = 启动→调试端口可连，`domReadyMs` = 200 页容器出现，`firstBitmapMs` = 首张页位图解码完成）；连续翻页 10 次/轮（两版各 50 次）；跳第 100 页（侧栏点击）；缩放一次（点「放大」到 `.zoom-pct` 读数变化）；空闲 30s 后再次采样内存。内存按本实例 quire PID 的进程树统计（1 个 quire + 6 个 WebView2 进程，两版均如此），WS=WorkingSet、Private=`PrivatePageCount`。
- **环境说明**：测量期间本机同时有其他进程在做 Rust 编译（非本次项目）与日常桌面程序运行，绝对值受背景负载影响；新版第 2 轮冷启动出现明显离群值（5.6s，另第 5 轮 3.3s），表格同时给中位数与原始值，不据此宣称性能提升。

| 指标（5 轮中位数，括号为原始值范围） | 旧 0.2.0 | 新 日夜主题版 | 备注 |
| --- | --- | --- | --- |
| 冷启动→可连接 ms | 1354（1078–1408） | 1398（1125–5568） | 新第 2/5 轮离群；其余 1125/1398/1361 |
| 200 页 DOM 就绪 ms | 1407（1356–1437） | 1457（1365–6030） | 同上离群 |
| 首张位图 ms | 1496（1415–1549） | 1503（1391–6194） | 同量级 |
| 连续翻页单次 ms（50 次中位） | 3（1–9） | 5（1–506） | 新版有若干 100–500ms 批量渲染毛刺 |
| 跳第 100 页 ms | 65（62–65） | 66（9–320） | 中位同量级 |
| 放大到读数更新 ms | 26（21–28） | 28（26–43） | 旧 127→140%；新 121→133%（第 1 轮 133→146%） |
| 主题切换 ms | 无此功能 | 293（278–344） | 仅新版 |
| 标签切换→bench PDF ms（10 次） | 无此功能 | 中位 65.5（5–123） | 新版，含 2 次/轮 |
| 标签切换→utf-8.txt ms（10 次） | 无此功能 | 中位 62（7–142） | 新版，含 2 次/轮 |
| 启动后 WS MiB | 665.4（646.5–680.4） | 730.3（702.5–761.6） | 新 +65 MiB |
| 启动后 Private MiB | 358.2（347.4–373.7） | 437.8（420.5–447.4） | 新 +80 MiB |
| 峰值 WS MiB | 1045.4（1021.1–1094.1） | 1235.6（1205.5–1289.2） | 新 +190 MiB（翻页/缩放/主题/标签后） |
| 峰值 Private MiB | 770.3（730.8–788.6） | 855.2（836.1–874.7） | 新 +85 MiB |
| 空闲 30s WS MiB | 874.2（654.7–911.2） | 811.9（761.4–1013.5） | 波动大，不能宣称改善 |
| 空闲 30s Private MiB | 582.6（344.2–608.2） | 488（424–718.4） | 波动大，不能宣称改善 |

结论（不夸大）：日夜主题版在 200 页 PDF 的冷启动、DOM 就绪、首图、跳页、缩放响应上与旧版同量级；页面翻页新版中位略慢且毛刺更多。新版引入双主题 token、首页缩略图/搜索索引、阅读页更多浮层与侧栏结构后，进程树工作集与私有内存峰值比旧版高约 65–190 MiB；空闲 30s 数据两版均有较大波动，无可靠改善结论。若后续需要收紧内存，优先排查阅读页 PDF 位图缓存与首页会话缩略图预算。

原始值：`logs/bench-old-r1..5.json`、`logs/bench-new-r1..5.json`、`data/bench-old.json`、`data/bench-new.json`、`logs/bench-summary.json`。

## 7. Q01–Q10 适用项

| 项 | 适用性 / 状态 | 说明与证据 |
| --- | --- | --- |
| Q01 CLI 原件保护 | 未重跑（静态核对） | `crates/` 零改动，`quire-cli.exe` 原字节沿用 `0.2.0-4b58c18`；上一轮 `verify-cli` 8/8 PASS 证据仍在 `verification/next-stage/`。 |
| Q02 格式识别 | 部分实测 | 新 exe 成功打开 `.md`（图的遍历/walk/network）、`.txt`（utf-8/utf-16/gbk）、`.pdf`、`.docx/.pptx/.xlsx`（A13–A18、B01–B05、C/D）；未复测 `.markdown` 别名与原生文件对话框（本机后端/CLI 未改，风险面在 UI 重写后的调用参数，已由 CLI 参数打开路径覆盖）。 |
| Q03 同路径重开 | 部分实测 | D06：同路径 `tmp-mutate.md` 重写后重开，复用同一标签并显示第二版内容。PDF 1 页→3 页、同大小变文未在新 UI 复测（旧 `real-q03.mjs` 依赖旧 DOM）。 |
| Q04 PDF 判页与缩放 | 部分实测 | B02 5 页渲染与页码 1/5；D01 工具行（适宽/整页/100%/缩放/页码）；D02 输入 2 回车跳第 2 页且页码/高亮/输入框同步；D03/D04 书签添加与跳页；bench 放大读数变化。未复测：适宽/整页/100% 每个按钮的版面结果、进度恢复、末页 4/4 与 5/5 一致。 |
| Q05 单实例、多文件与切换 | 通过（新界面实测） | A13 三文件冷启动；bench 第二实例转发打开 utf-8.txt 并双向切标签（10 次 5–142ms）；D13 Ctrl+Tab、D16 Ctrl+W、D17 12 标签上限。相对路径按调用方 cwd 解析（Rust 未改）未复测。 |
| Q06 失败恢复与历史迁移 | 部分通过 | A13 坏 PDF+旧 .doc 合并一张恢复卡且 `others` 列出其余失败项；A14 失败不入最近；A15 返回文档并呈现后才写入最近；B08 最近上限 8；B17 两步清空（可取消、收藏保留）。单测覆盖旧 6 条迁移、损坏 JSON 回退、坏收藏/书签数据不覆盖原键。真实旧 profile 升级未做。 |
| Q07 默认应用与键盘 | 部分核对 | A07 设置内嵌四步引导；未点击「登记到 Windows」「打开 Windows 设置」，未写注册表/未改系统默认；Esc 关浮层/设置、Ctrl+F/Ctrl+Tab/Ctrl+B/Ctrl+W 已测；原生文件对话框与完整 Tab 顺序未走查。 |
| Q08 文本编码、大纲和离线 | 部分实测 | B05 GBK 中文正确；A16 目录编号去重；A18/C07/C08–C12 MD 目录/查找/书签；D07/D08 TXT 侧栏与书签栏；D02/D07 面包屑。UTF-16 实际显示、远程图片离线占位、外链二次确认、第 2 个「小结」高亮（见 U08 偏差）本轮未完全覆盖。 |
| Q09 性能复测 | 已复测（见 §6） | 旧/新各 5 轮 200 页 PDF：冷启/首图/跳页/缩放同量级；新版内存峰值更高；未宣称任何提升。 |
| Q10 安装脚本及许可静态核对 | 未重跑（静态沿用） | `src-tauri/nsis`、`associations.rs`、依赖清单未改；本轮未构建安装器、未执行安装/卸载；上一轮静态结论与证据保留在 `verification/next-stage/`。 |

## 8. 未覆盖项与已知偏差（如实汇总）

**未覆盖 / 未实测**
1. NSIS 安装包未构建（无新 setup exe）；未执行安装/卸载/默认应用登记；Q10 仅静态沿用。
2. 真实旧 profile（6 条旧记录/旧类型别名/损坏 JSON）迁移到新 exe、清理后回退打开旧版隔离副本——仅纯逻辑单测，无真实 profile 走查。
3. 原生文件对话框打开、`.markdown` 别名选择、系统级拖放 3 个文件入窗、窗口拖动/双击/最小化/关闭。
4. PDF：横版两份直达末页、适宽/整页/100% 逐一核对、进度恢复、同页数同大小替换、PDF 文本查找（旧版本就不支持）。
5. Office：切换工作表、深色下 Office 颜色不被反相、各格式渲染细节逐页人工比对。
6. 主题：搜索中/MD 查找中/PDF 末页/表格第二张工作表/错误卡上各连切 10 次的控件位移 ≤1px 量测。
7. 125%/150% 设备缩放、完整键盘 Tab 顺序与焦点落点、对比度数值测量。
8. 无权限文件、移动文件、回环图片 MD、外链确认取消、预览失败不遮挡正文。
9. 性能基准未带入 8 条最近记录；机器有其他进程编译负载，新 exe 第 2 轮冷启动离群；未做过程曲线/第 8 节预算逐项对照。
10. 单元测试不覆盖 DOM/真实文件对话框/PDF 渲染器（后者依赖 Rust 侧未改代码）。

**已知视觉/交互偏差**
- 湖景为自绘矢量插画，比参考写实插画扁平，浅色/深色下占比都偏小，夜色后排松树偏暗。
- 16px 文件类型小字接近可辨识下限；首页 PDF/Office/其他格式续读卡的封面是正文摘录缩略/首屏位图/格式封面，不是参考图的插画封面。
- 首页搜索框略窄、右上多一个「+」新标签按钮；真实样本同目录导致列表「所在位置」列内容相同。
- 阅读页 H1 约 40px（参考略大）、「01」编号未用强调色、正文元信息行为段落形式；MARKDOWN 大纲高亮默认首项。
- 第 2 个「小结」（靠文末）点击后侧栏高亮与书签落在所属二级标题上（见 U08）。
- 隐藏标签页的标题栏在 DOM 中每个 Reader 各渲染一份（视觉仅当前显示，隐藏视图 inert；验收统计需限定 `.reader.is-active`），未重构为单一共享标题栏。
- `capture-four.mjs`（早期预留）选择器已过时，未用于验收。

## 9. 清理与释放空间

已清理（均为可再生临时物；证据、样本、脚本、旧构建均保留）：

| 路径 | 释放 |
| --- | --- |
| `target/`（Rust 构建缓存，含最终 exe 的中间产物） | 2,828.5 MB |
| `verification/daynight-v1/profiles/`（隔离 WebView2 数据目录） | 203.1 MB |
| `dist/`（Vite 构建产物） | 16.9 MB |
| `data/unit-libs.bundle.mjs`、临时测试结果/多轮失败日志/`verify-daynight.txt.partial` 等 | < 0.1 MB |

合计释放 **3,196,866,419 字节 ≈ 3,048.8 MB ≈ 2.98 GB**。清理后已核验：`target/`、`dist/`、`profiles/` 不存在；无遗留 `quire.exe` 进程；`builds/0.2.0-4b58c18/`、`builds/0.1.0-96231a9/`、`verification/next-stage/`、`verification/daynight-v1/{samples,screens,logs,data,scripts}`、`design/rework-v2/`、`design/rework-v3/` 原样保留。

## 10. 本地提交与复现

- 本轮改动已在本机 `main` 上做本地提交（提交信息见 `git log -1`）；**未推送、未打 tag、未发布**；未跟踪的 `design/rework-v2/`、`design/rework-v3/` 未纳入提交。`builds/`、`target/`、`dist/`、`profiles/` 在 `.gitignore` 中，不入库。
- 复现（需先安装依赖并重新 `npm run tauri build -- --no-bundle` 生成 `target/release/quire.exe`；`target/` 已清理）：

```powershell
cd D:\Qiuizi\project\Quire
node verification\daynight-v1\scripts\run-unit.mjs
node verification\daynight-v1\scripts\verify-daynight.mjs
node verification\daynight-v1\scripts\capture-u01.mjs                    # 1554×1012 四图
node verification\daynight-v1\scripts\capture-u01.mjs --dsf 2 --prefix ba2-   # 2640×1720 前后对照
pwsh -NoProfile -File verification\daynight-v1\scripts\make-u01-pairs.ps1
node verification\daynight-v1\scripts\bench.mjs --exe builds\0.2.0-4b58c18\quire.exe --label old --port 9360 --rounds 5 --out verification\daynight-v1\data\bench-old.json
node verification\daynight-v1\scripts\bench.mjs --exe builds\0.2.0-daynight-local1\quire.exe --label new --port 9370 --rounds 5 --out verification\daynight-v1\data\bench-new.json
node verification\daynight-v1\scripts\summarize-bench.mjs
```