# Quire 0.2.0 交付报告

> 日期：2026-12-26　项目：`D:\Qiuizi\project\Quire`　状态：0.2.0 候选构建完成；三套视觉方向仍待用户选择，选定后再落地正式 UI。
>
> 本阶段所有验证均在真实 Windows 桌面程序（Tauri 2 + WebView2，Windows 11 Pro 10.0.26100 x64，Node v22.23.2 / npm 10.9.8 / rustc 1.99.1）上完成；未推送、未发布、未打 tag、未安装/卸载、未修改本机注册表或默认应用。

## 1. 可运行构建与校验

归档目录：`builds\0.2.0-<本次本地提交短 SHA>\`（目录名与 `git log -1 --format=%h` 一致，同目录附 `SHA256SUMS.txt`）；旧版保留在 `builds\0.1.0-96231a9\`，未覆盖。

| 文件 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `quire.exe` | 23,162,880 | `268F1BC3E6599AB7A00EDC17D948443817E388B39CAEA994205EF857BD364207` |
| `Quire_0.2.0_x64-setup.exe`（NSIS） | 9,831,959 | `0F62352B332532298496CC7CBDDF7BF897200DDEEAFD151A258F73A1E3171D34` |
| `quire-cli.exe` | 9,363,456 | `E997DF3A8C724A96D7F05403078D2B23D021FAEB19F98266282DE26623D02A38` |

启动：双击 `quire.exe` 即可免安装运行；`Quire_0.2.0_x64-setup.exe` 为按用户安装包（本阶段未执行安装）。

## 2. 核心缺陷 Q01–Q10 修复记录

| 编号 | 修改位置 | 操作 | 预期 | 实际 / 证据 |
| --- | --- | --- | --- | --- |
| Q01 | `crates/quire-automation/src/main.rs` | `pdf` 子命令输出改为 `create_new(true)` 排他创建，捕获 `AlreadyExists` 并返回「输出文件已存在，拒绝覆盖」；页码越界在写文件前校验 | 已有输出文件绝不被截断或覆盖，越界不落盘 | `verify-cli.ps1` 8/8 PASS：已有文件哈希不变、越界退出码 1 且不产生文件、有效第 5 页输出 20,070 B PNG（`logs/verify-cli-0.2.0.txt`） |
| Q02 | `crates/quire-core/src/lib.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/commands.rs`、`src/platform.ts` | `DocumentKind` 统一序列化为小写稳定 id `md` / `txt`，反序列化兼容 0.1.0 旧值 `markdown` / `text` 与 `mdown`/`mkd` 等别名；文件类型识别与原生选择器过滤对齐 | `.md` / `.markdown` 均作为 Markdown 打开；最近记录与标签类型一致；中文正文无乱码 | 真实 exe 原生选择器打开项目 `README.md` 与 `tmp\q02-alias.markdown`，`real-q02.mjs` 8/8 PASS（`logs/real-q02.txt`、`compare/after-*.png`、`logs/real-20..22*.png`） |
| Q03 | `src/App.tsx`、`src/reader/PdfView.tsx`、`src/pdf/*` | 每次打开路径都请求后端重新读取并生成新文档快照，不复用同路径旧缓存；PDF 页位图缓存按文档快照隔离 | 同路径文件被替换后重开显示新页数/新内容；同页数同大小但内容变化也能刷新 | 真实 exe：`before.pdf`（1 页）→同路径重开 `after.pdf`（3 页）→同页数同大小 `after-changed.pdf` 位图哈希变化，`real-q03.mjs` 8/8 PASS（`logs/real-q03.txt`、`compare/before-4-pdf-last.png` 对比修复后初始页/末页） |
| Q04 | `src/reader/PdfView.tsx`、`src/lib/*`、`src/styles.css` | 连续滚动 PDF：初始 `scrollTop=0` 修复、当前页高亮与工具条页码统一（末页显示 5/5）、适宽/整页/100%/加减缩放、页码跳转、进度恢复 | 启动打开 `appendix.pdf` 停在第 1 页；点击侧栏第 5 页真正到末页；重启恢复第 5 页与缩放比例 | 最终 exe `real-q04.mjs` 18/18 PASS（`logs/real-q04.txt`、`logs/real-03..06*.png`）；旧版同操作错显 4/5 且高亮错位（`compare/before-4-pdf-last.png`） |
| Q05 | `src-tauri/src/lib.rs`（`files_from_args`、单实例 `PendingFiles` 队列）、`src/App.tsx`、`src/components/Titlebar.tsx` | 二启参数按调用方 `cwd` 解析为绝对路径并排队转交主实例；多文件逐批打开为标签；标签切换保留状态 | 4 个文件全部打开为标签，相对路径可用；切标签内容/大纲/页码各自保留 | 最终 exe `real-q05.mjs` 21/21 PASS（`logs/real-q05.txt`）；Q02 二启复用同一标签不重复、Q09 二启 bench↔utf-8 切换中位 26.5/17 ms |
| Q06 | `src/reader/RecoveryCard.tsx`、`src/App.tsx`、`src/styles.css` | 统一恢复卡：重试/另选文件/返回上一个文档 + 可折叠诊断；最近记录只在文档真正呈现后写入；批量打开失败合并到一张卡（`others` 列表），二次异步失败 15 秒内并入现有卡；最近列表单条移除、两步清空（4 秒自动取消）、6 条上限 | 损坏/无效/移动/不支持文件不建标签不污染最近；批量失败不丢失其他失败项；移除只清记录不动原文件 | 最终 exe `real-q06.mjs` 27/27 PASS（`logs/real-q06.txt`、`compare/after-6-recovery.png`）；首轮真实回归发现并修复了 `markFailed` 覆盖 `failureRef` 丢同批失败项的缺陷 |
| Q07 | `src/onboarding/Onboarding.tsx`、`src-tauri/src/associations.rs`、`src/platform.ts` | 四步引导重做：步骤 3 先只读展示当前默认应用与归属状态，再显式「登记到 Windows」→「打开 Windows 设置」；后台只读轮询 `UserChoice\ProgId` 并核对打开命令指向 `quire.exe`；隐藏步骤不挂载，焦点落到当前标题，支持 Tab/Shift+Tab/Enter/Esc；浏览器预览全程标「模拟」 | 未登记时「打开 Windows 设置」「继续」禁用；不自动改默认应用；键盘可完成/退出；预览不会误以为真实登记 | 最终 exe `real-q07.mjs` 17/17 PASS（`logs/real-q07.txt`）；`preview-check.mjs` 7/7 PASS（`logs/preview-check.txt`）；跑后核对 `HKCU:\Software\Quire`、`RegisteredApplications\Quire` 及 7 扩展名默认值/OpenWithProgids 均与测试前一致 |
| Q08 | `crates/quire-md/src/lib.rs`、`src/reader/Reader.tsx`、`src/App.tsx` | Markdown 大纲与稳定锚点（同名「小结」可区分）、查找高亮与 1/21 计数；文本编码自动识别 UTF-8/UTF-16/GBK 并支持手动切换；远程图片替换为离线占位；外部链接先确认再到系统浏览器 | 中文/多编码正确显示；大纲点击定位正确；不自动加载远程资源；外链未经确认不打开 | 最终 exe `real-q08.mjs` 10/10 PASS（`logs/real-q08.txt`、`logs/real-10/12/13*.png`、`compare/after-3b-md-find.png`）；裁剪后的只读预览中 PDF 明确提示需桌面版（`logs/preview-q08-pdf-notice.png`） |
| Q09 | `src/pdf/*`、`crates/quire-pdf/src/lib.rs` | PDF 位图 LRU 缓存上限 8 条；页渲染并发/队列整理与可观测统计 `window.__quirePdfStats()`；200 页横版 PDF 基准 | 明确测量启动、翻页、跳页、缩放、切换与内存；不夸大改进 | 3 轮中位数：定位第 100 页 98→63 ms、放大 215→114 ms（约减半）；首屏 907→980 ms（无提升，同量级）；单次翻页 4→3 ms；放大后总 WorkingSet 1112.9→1179.0 MB（约高 6%）、Private 782.9→805.5 MB；新实现缓存上限 8 条约 100 MB 且可观测。详见 `logs/q09-summary.txt` 与 §3.3；不能宣称内存或首屏提升 |
| Q10 | `src-tauri/tauri.conf.json`、`src-tauri/nsis` 配置（构建生成 `installer.nsi`/`FileAssociation.nsh`）、`src-tauri/src/associations.rs`、`README.md` | NSIS 对 7 个扩展名（pdf/docx/pptx/xlsx/md/markdown/txt）注册 `APP_ASSOCIATE` 并卸载 `APP_UNASSOCIATE`；运行时只写 `HKCU` 的 `Quire.Document`/`Capabilities`/`OpenWithProgids`，不碰 `UserChoice`；归属判断使用打开命令是否指向 `quire.exe`；README 更新 0.2.0 状态、首页真实截图、第三方许可盘点 | 安装器与运行时都不抢默认应用；许可清单如实披露 MPL-2.0 文件级依赖 | 静态核对摘录 `q10-evidence/installer-associations-excerpt.txt`、`q10-evidence/FileAssociation.nsh`；许可结论见 §3.4；**未执行安装/卸载** |

### 2.1 构建期补充修复

- 最终真实 exe 回归（Q06，`wv2-final-err2`）发现冷启动批量失败时，Office 异步失败会覆盖同批其它失败项；已修复为 `FailureInfo.others` 列表并合并渲染，重建后 Q06 27/27 通过。
- 真实 exe 回归中修正了测试脚本自身问题（如 Q07 的 CDP Enter 需 `rawKeyDown`+`char("\r")`+`keyUp`；Q08 启动参数顺序保证 `gbk.txt` 为活动标签；Q03 需非空启动参数；Q02 原生文件对话框因自启进程不在 gcu 可见列表，改用 Win32 窗口消息脚本 `uia-open-dialog.ps1`）。

## 3. 回归与专项验证汇总

### 3.1 最终构建测试结果

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 真实 exe Q02 | 8/8 PASS | `logs/real-q02.txt` |
| 真实 exe Q03 | 8/8 PASS | `logs/real-q03.txt` |
| 真实 exe Q04 | 18/18 PASS | `logs/real-q04.txt` |
| 真实 exe Q05 | 21/21 PASS | `logs/real-q05.txt` |
| 真实 exe Q06 | 27/27 PASS | `logs/real-q06.txt` |
| 真实 exe Q07 | 17/17 PASS | `logs/real-q07.txt` |
| 真实 exe Q08 | 10/10 PASS | `logs/real-q08.txt` |
| 浏览器预览 Q07 四态 + Q08 PDF 提示 | 7/7 PASS | `logs/preview-check.txt` |
| CLI 验证（info/outline/html/pdf + Q01） | 8/8 PASS | `logs/verify-cli-0.2.0.txt` |
| `npx tsc --noEmit` | exit 0 | `logs/typecheck-final.txt` |
| Rust 测试（`quire-core` / `quire-md` / `quire-pdf` / `quire-automation` / `quire`） | 8 + 12 + 7 + 4 + 9 passed，0 failed | `logs/cargo-test-final.txt` |

### 3.2 改版前后对照（同一样本、真实 exe、1320×860）

对照图片在 `verification/next-stage/compare/`。旧版为 `builds\0.1.0-96231a9\quire.exe`，新版为最终 `target\release\quire.exe`（已归档至 `builds\0.2.0-<sha>`），样本均来自审计用同一批 `samples\`。

| 场景 | 旧版 0.1.0（前） | 新版 0.2.0（后） | 观察 |
| --- | --- | --- | --- |
| 空首页 | `before-2-home-empty.png` | `after-1-home-empty.png` | 旧版橙色竖栏/大标语；新版无边框标签栏 + 打开文件条 + 最近空态 + 快捷键提示 |
| 最近记录 | `before-2-home-empty.png`（旧版同 profile 首次启动无最近；失败记录污染见审计截图） | `after-2-home-recent.png`、`logs/real-19-home-long-chinese.png`（长中文同名异目录两行） | 新版显示父目录、上次位置、单条移除/两步清空，失败不写入 |
| 中文 Markdown | `before-3-md.png` | `after-3-md.png`、`after-3b-md-find.png` | 新版可收起大纲 + 稳定锚点 + 查找 1/21 高亮；旧版空目录栏/无查找 |
| 横版 PDF 末页 | `before-4-pdf-last.png` | `after-4-pdf-last.png` | 旧版点第 5 页却高亮第 4 页、工具条 4/5；新版高亮第 5 页、5/5、缩放 162% |
| Office（DOCX） | `before-5-office.png` | `after-5-office.png` | 旧版保留空 248px 侧栏与底部低对比信息；新版全宽纸面 + 紧凑文档条 |
| 错误恢复 | `before-6-recovery.png` | `after-6-recovery.png`、`logs/real-18-recovery-broken-pdf.png` | 旧版失败直接进最近列表；新版恢复卡 + 诊断折叠 + 同批失败列表 |
| 引导/设置 | `before-7-welcome.jpg`（审计时旧版欢迎页） | `after-7-settings.png`（新版步骤 3 只读状态）；`logs/real-14-onboarding-step1.png` | 新版步骤 3 展示真实默认应用状态并区分登记/设默认；未自动修改系统设置 |

> 说明：`before-7-welcome.jpg` 取自审计报告既有旧版截图，与新版步骤 3 不是同一步骤，仅用于展示引导视觉差异；其余 6 组均为本次同一环境、同样本实测。

### 3.3 Q09 长文档基准（200 页横版 PDF，`tmp\bench-200.pdf`）

3 轮独立新 profile 中位数（旧版 `builds\0.1.0-96231a9\quire.exe` → 新版最终构建）：

| 指标 | 旧版 0.1.0 | 新版 0.2.0 | 结论 |
| --- | ---: | ---: | --- |
| 启动→首屏位图 | 907 ms（898–934） | 980 ms（932–1060） | 无提升（同量级略慢），如实记录 |
| 单次连续翻页 | 4 ms（1–10） | 3 ms（2–6） | 两者均极快 |
| 定位第 100 页 | 98 ms（92–101） | 63 ms（58–67） | 约减 36% |
| 放大响应 | 215 ms（215–249） | 114 ms（105–117） | 约减 47%；新版显示 127%→140% |
| bench↔utf-8 标签切换 | 不支持（N/A） | 26.5 ms / 17 ms | 新版新增多标签切换 |
| 初始总 WorkingSet | 683.2 MB | 689.4 MB | 同量级 |
| 翻页/定位/放大后总 WorkingSet | 1112.9 MB（放大后） | 1179.0 MB（放大后） | 新版约高 6%，**无内存优势** |
| 放大后 Private | 782.9 MB | 805.5 MB | 新版略高 |
| 位图缓存 | 无上限统计 | ≤8 条、约 95.6–100 MB，`__quirePdfStats()` 可观测 | 新增缓存上限与统计能力 |

结论：新版在**定位与缩放响应**上约快一倍，并新增多标签切换和可观测有界缓存；**首屏启动与重负载内存没有优于旧版**，不应对外宣称性能全面提升。原始 6 轮 JSON 与汇总见 `logs/q09-bench-*.json`、`logs/q09-summary.json`、`logs/q09-summary.txt`。

### 3.4 Q10 核对：安装器、注册表边界与许可

- **NSIS 安装脚本**：7 个扩展名逐一 `APP_ASSOCIATE`，卸载逐一 `APP_UNASSOCIATE`；`FileAssociation.nsh` 对已有文件关联做 `${FILECLASS}_backup` 备份。摘录与脚本见 `q10-evidence/`。
- **运行时**（`src-tauri/src/associations.rs`）：只在 `HKCU` 写 `Quire.Document` 能力清单和 `OpenWithProgids`，不写 `UserChoice`、不调用系统默认切换；通过 `command_runs_quire` / `is_quire_owned` / `prog_open_command` 判断当前默认归属；本轮实测未点击「登记到 Windows」和「打开 Windows 设置」，Q07 结束核对 HKCU 与 7 个扩展名关联保持审计前状态。
- **依赖许可**：Rust 多数为 MIT/Apache-2.0/BSD/ISC 等宽松许可；需披露的文件级 MPL-2.0 依赖为 `cssparser`、`cssparser-macros`、`dtoa-short`、`selectors`、`option-ext`，前端构建期 `lightningcss`、`lightningcss-win32-x64-msvc` 同为 MPL-2.0；`r-efi` 为 `MIT OR Apache-2.0 OR LGPL-2.1-or-later` 三选一（可按 MIT/Apache 使用）；未发现 GPL/AGPL/SSPL。完整盘点已写入 README「第三方依赖许可」。
- **未执行**：为遵守约束，未运行安装包与卸载程序、未改注册表、未改默认应用、未推送、未发布、未打 tag。

## 4. 尺寸、缩放与可读性检查

在真实新版 exe（`walk.md` 阅读页与首页）上通过 WebView2 CDP `Emulation.setDeviceMetricsOverride` 模拟窗口尺寸和显示缩放比例（不是修改系统显示设置），结果见 `logs/layout-check.txt` 与 `logs/layout-*.png`：

| 状态 | 视口 / DPR | 根文档横向溢出 | 内容区横向溢出 | 视口外按钮 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 阅读页 960×640 | 960×640 / 1.0 | 否 | 否 | 0 | ≤1079px 时目录侧栏变为带遮罩浮层抽屉，不撑破布局 |
| 阅读页 1320×860 | 1320×860 / 1.0 | 否 | 否 | 0 | 标准验收尺寸 |
| 阅读页大窗口 | 1920×1080 / 1.0 | 否 | 否 | 0 | 正文列自适应加宽 |
| 阅读页 125% | 1320×860 / 1.25 | 否 | 否 | 0 | 截图 1650×1075 物理像素 |
| 阅读页 150% | 1320×860 / 1.5 | 否 | 否 | 0 | 截图 1980×1290 物理像素 |
| 首页 960×640 | 960×640 / 1.0 | 否 | — | 0 | 打开条与最近区不溢出 |
| 首页 1320×860 / 150% | 1320×860 / 1.0、1.5 | 否 | — | 0 | 同上 |

文字对比度按 `src/styles.css` 基线深色变量计算（WCAG 2.x 相对亮度公式）：`--text #eceef2` 15.69:1（bg）～11.69:1（bg-4），`--text-2 #c3c8d2` 10.86:1～8.09:1，`--muted #959ba8` 6.54:1～4.87:1，`--accent #6aa5ff` 7.33:1～5.46:1，`--danger/--warn/--ok` 最低 5.38:1（bg-4 上 danger），所有深色界面文字变量在 `--bg` 到 `--bg-4` 背景上均 ≥4.5:1。文档纸面内文字由各自文档渲染引擎绘制，不在此变量体系内。

## 5. 未覆盖项与剩余风险（如实说明）

1. **PDF 文本层选择/复制/搜索尚未实现**：0.2.0 的查找仅支持 Markdown/TXT；PDF 仍为只读位图渲染（Q04 的页码跳转/缩放/进度恢复已实现）。
2. **Q07 的「部分成功」「查询失败→重试查询」状态**：代码路径与浏览器预览四态（other/unset/registered/quire）已验证，但未在真实 Windows 注册表构造部分成功/查询失败；真实点击「登记到 Windows」「打开 Windows 设置」受约束禁止测试，因此仅验证到禁用状态与真实只读默认值展示。
3. **Q10 未执行真实安装/卸载**：仅做 NSIS 脚本/运行时源码静态核对与许可清单盘点，不能替代安装/卸载实机测试。
4. **125% / 150% 缩放**：通过真实 exe 的 WebView2 设备指标模拟 DPR 1.25/1.5 完成布局检查，未修改系统显示缩放做物理屏验证。
5. **Q09 性能结论的边界**：定位、缩放响应明显改善；首屏启动没有提升，重负载后总 WorkingSet 与 Private 略高于旧版，不能宣称内存优化；旧版 0.1.0 不支持多标签切换，对应项为 N/A。
6. **视觉方向待定**：当前正式界面为中性深色可用基线；三套视觉方案（A 紧凑阅读器 / B 以纸张为中心 / C 多文档工作区，各含首页+阅读页 1320×860）在 `design\proposals\`，等待用户选择后才替换正式 UI。
7. **测试清理**：`target\` 构建缓存、隔离 WebView2 profile（`wv2-*`、`bench-*`、`cap-*`、`layout-audit`、`edge-preview-profile`）已清理；`verification\next-stage\` 保留脚本、日志、对照图与 Q10 静态证据，未入库大数据仍在工作区。

## 6. 复验步骤

```powershell
cd D:\Qiuizi\project\Quire

# 类型检查、Rust 测试、CLI 验证
npx tsc --noEmit
cargo test -p quire-md -p quire-core -p quire-pdf -p quire-automation -p quire
.\verification\next-stage\scripts\verify-cli.ps1 -Cli .\builds\0.2.0-<sha>\quire-cli.exe

# 真实 exe 单例回归示例（先停掉已有 quire 进程；用全新 profile 名）
.\verification\next-stage\scripts\start-real.ps1 -Profile wv2-recheck-q04 -Files "<samples>\appendix.pdf"
node .\verification\next-stage\scripts\real-q04.mjs
# 其余 Q02/Q03/Q05–Q08 同理，启动参数顺序见各脚本顶部与 §2 表

# 浏览器预览检查（Q07 模拟四态 + Q08 PDF 提示）
node .\verification\next-stage\scripts\preview-check.mjs

# 最新日志与对照图
Get-ChildItem .\verification\next-stage\logs
Get-ChildItem .\verification\next-stage\compare
```