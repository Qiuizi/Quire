<div align="center">

# Quire

**把散落的纸页，收成一册。**

Windows 上的本地文档阅读与轻量编辑工具：PDF、Word、PPT、Excel、Markdown、纯文本、EPUB、CSV/TSV、代码文件……一个窗口打开。

![Quire 0.3.0 书库（真实 Windows 构建）](design/preview-0.3.0-library.png)

![Quire 0.3.0 PDF 阅读与分屏伴读笔记（真实 Windows 构建）](design/preview-0.3.0-reading.png)

</div>

> **状态：0.3.0。** 这是 Quire 在 GitHub 上的第一个发布版本，包含此前未单独发布的 0.2.0 以及 M1、M2、M3 三个阶段的全部变化：Liquid Glass 界面与日夜主题、PDF 文本层与批注、本地批注/书签/进度库、中文全文搜索、Markdown/TXT/DOCX/XLSX/CSV/代码文件的轻量编辑、PDF 页面管理、分屏与伴读笔记、EPUB 阅读、书库收藏与标签、PPTX 放映和打印。下载见下方「下载与安装」，已知限制见「支持的格式」。

## 下载与安装

- 前往 [Releases](https://github.com/Qiuizi/Quire/releases) 下载最新版本的 `Quire_<版本>_x64-setup.exe`。
- 双击安装。安装包按当前用户安装，不需要管理员权限。
- 安装包没有代码签名。首次运行时 Windows 可能显示「Windows 已保护你的电脑」，点击「更多信息」，再点击「仍要运行」。请先用 Release 页面上的 SHA-256 核对下载的文件：

```powershell
Get-FileHash .\Quire_0.3.0_x64-setup.exe -Algorithm SHA256
```

- 系统要求：Windows 10 / 11 x64，以及 Microsoft Edge WebView2 Runtime（Windows 11 自带；缺少时安装程序会下载安装）。

## 支持的格式

| 格式 | 阅读 | 编辑 | 说明 |
| --- | --- | --- | --- |
| PDF | ✅ 纯 Rust `hayro` 渲染，文本层选择 / 复制 / 查找，导航、缩放、进度恢复 | 页面管理：旋转、删除、合并、拆分导出（写入新文件） | 划词高亮、删除线、批注；可导出带标准批注的新 PDF，不覆盖原件 |
| DOCX | ✅ | ✅ 轻量编辑：段落文字、正文与标题 1–3、加粗 / 斜体 / 下划线 / 删除线、对齐、字体字号颜色、行距与段距、缩进 | 默认另存为。列表、超链接、页边距、插图、页眉页脚、修订所在区域只读，导出时完整保留 |
| PPTX | ✅ 含全屏放映 | ❌ | 只能阅读和放映 |
| XLSX | ✅ 工作表标签与缩放 | ✅ 轻量单元格编辑，`Ctrl+S` 另存为新工作簿 | 含透视表等复杂对象的工作簿，另存后可能丢失部分部件，建议另存副本后自行检查 |
| Markdown | ✅ GFM，大纲侧栏，查找 | ✅ 所见 / 双栏 / 源码，双栏同步滚动，本地草稿，`Ctrl+S` 原子保存 | |
| 纯文本 | ✅ 自动识别 UTF-8 / UTF-16 / GBK | ✅ 与 Markdown 相同的编辑与草稿保护 | |
| EPUB | ✅ 无 DRM 的 EPUB 2 / 3 | ❌ 正文不可编辑，可划词高亮与批注 | 受 DRM 保护的 EPUB 无法打开 |
| CSV / TSV | ✅ | ✅ 轻量编辑，默认另存为新文件 | |
| 代码文件 | ✅ 行号与语法高亮 | ✅ 轻量编辑；编辑状态是纯文本框，没有行号和语法高亮 | 超过 5 MiB 或 10 万行时只读 |
| `.html` | 按代码文件打开 | 同代码文件 | 不作为网页渲染（计划在 v0.3.1 修复） |
| `.doc` / `.ppt` / `.xls` | ❌ | ❌ | 暂不支持，会给出说明与恢复卡 |

## 已知限制

- DOCX 暂不支持编辑列表、超链接、页边距、插图、页眉页脚和修订；这些区域只读，导出时完整保留。
- PPTX 只能阅读和放映，不能编辑。
- 代码文件在编辑状态下是纯文本框，没有行号和语法高亮（阅读状态有）。
- EPUB 只能阅读和批注，不能编辑正文。
- PDF 批注导出和 DOCX 写回有自动化测试，但还没有在 Acrobat、WPS、Word、macOS 预览中人工核对。
- 应用内「设为默认应用」引导只登记原来的 7 个扩展名（`.pdf`、`.docx`、`.pptx`、`.xlsx`、`.md`、`.markdown`、`.txt`）；EPUB、CSV/TSV 和代码文件的关联由安装包登记。计划在 v0.3.1 修复。
- `.html` 文件按代码文件打开，不当网页渲染。计划在 v0.3.1 修复。

## 现在能做什么

- **界面**：Liquid Glass 风格；浅色「冷雾纸白」与深色「深墨专注」两套主题，可跟随系统；4 档阅读纸张底色（纯白、暖米纸、杏仁、豆绿）。
- **批注、书签与进度**：保存在本地 SQLite 中，批注与摘录可导出为 Markdown。
- **搜索与命令**：基于 SQLite FTS5 的中文全文搜索；`Ctrl+K` 命令面板可搜索文档、全文和命令。
- **分屏与伴读**：同一窗口左右双栏分屏对照，可同步滚动；伴读 Markdown 笔记可接收选中文字的引用，引用能跳回原文。
- **书库**：星标收藏、一级标签、拖拽导入，并为新增格式提供封面。
- **防止误关**：关闭窗口时如有未保存的修改，会先询问。
- **打印**：通过系统打印对话框打印（`Ctrl+P`）。
- **Windows 集成**：安装包登记 PDF、DOCX、PPTX、XLSX、Markdown、TXT、EPUB、CSV、TSV 和常见代码文件的关联；双击打开，已有窗口时交给现有窗口（单实例）。应用内的默认应用引导仍只登记 `.pdf/.docx/.pptx/.xlsx/.md/.markdown/.txt`，并且只写当前用户的 `HKCU`，不会覆盖其他程序的默认关联。
- **恢复与安全**：损坏文件、已移动文件、不支持的格式会显示恢复卡；远程图片与外部链接默认拦截，外链经确认后才交给系统浏览器。
- **浏览器预览模式**：`npm run dev` 不依赖 Rust，只用于界面预览，不写注册表。

## 怎么跑起来

需要：Windows 10/11 + WebView2、Rust（edition 2024，1.85+）、Node 20+。

```powershell
npm install
npm run tauri dev      # 桌面端开发：Vite(127.0.0.1:1420) + Tauri 窗口
npm run dev            # 只跑浏览器预览（不需要 Rust）
npm run tauri build    # 产出 NSIS 安装包与 release 可执行文件
npm test               # 前端 Vitest
cargo test --workspace # Rust 测试
```

Rust 侧也可以单独用、单独测：

```powershell
cargo run -p quire-automation --bin quire-cli -- info  报告.pdf      # JSON 元信息
cargo run -p quire-automation --bin quire-cli -- outline 笔记.md     # 大纲
cargo run -p quire-automation --bin quire-cli -- html  笔记.md       # 渲染后的 HTML 片段
cargo run -p quire-automation --bin quire-cli -- pdf   报告.pdf --page 1 --scale 1.5 --out page1.png
```

## 仓库里有什么

| 路径 | 内容 |
| --- | --- |
| `crates/quire-core` | 文档模型：`DocumentKind` / `DocumentInfo` / `OutlineNode` / `ExtensionStatus`，不依赖 UI |
| `crates/quire-md` | Markdown → 安全 HTML + 大纲；纯文本转义（comrak 1.4） |
| `crates/quire-pdf` | PDF 渲染（hayro 0.10）、页面操作与批注导出（lopdf 0.48） |
| `crates/quire-docs` | 文档快照存储 |
| `crates/quire-office-meta` | Office 元数据与大纲；DOCX 局部改写；EPUB 解析；XLSX 读取与写回 |
| `crates/quire-store` | 本地 SQLite 库：批注、书签、进度、文档身份、书库标签，以及 FTS5 索引 |
| `crates/quire-automation` | `quire-cli`：`info` / `outline` / `html` / `pdf` |
| `src-tauri/` | Tauri 2 外壳：IPC 命令、单实例、文件参数、Windows 关联（`winreg`，只写 `HKCU`） |
| `src/` | React 19 + TypeScript 前端：`workbench/` 工作台、`viewers/` 各格式阅读与编辑、`library/` 书库、`stores/` 状态 |
| `docs/adr/0001-底座选型.md` | ADR-0001：外壳、内核、各格式引擎与 Windows 集成的选型决策 |

## 为什么叫 Quire

Quire 是书籍装订里的词：一叠对折好、等待装订的散页（"一帖"）。把散落的各种纸页收拢成一册，正是这个"大杂烩查看器"要做的事。

它和 choir（唱诗班）同音——许多种声音合成一个和声，对应许多种格式共处一个窗口。

## 设计原则

- **本地优先**：文档和批注都留在本机；远程图片与外部链接默认拦截。
- **原件优先**：编辑默认另存为新文件；覆盖原文件需要明确确认，并先做备份。PDF 页面调整和批注导出都写入新文件。
- **纯 Rust 内核 + Tauri 2 外壳**：内核各 crate 不依赖 tauri、不引用窗口类型，可单测、可被 CLI 复用；界面用 React + TypeScript（系统 WebView2）。PDF 不依赖 PDFium，也不需要 LibreOffice。
- **许可干净**：项目自身采用 MIT OR Apache-2.0。第三方依赖许可见下方盘点。

细节都在 [ADR-0001](docs/adr/0001-底座选型.md)。

## 第三方依赖许可

> 以下基于 0.2.0 冻结时的 `cargo metadata` 与 `node_modules` 实测整理，仅作合规盘点，不构成法律意见，也未放宽白名单。0.3.0 新增了 `rusqlite`、`lopdf`、`umya-spreadsheet` 等依赖，本节尚未按 0.3.0 重新盘点。

**Rust 依赖树**（workspace 全部依赖，含构建期 proc-macro）：

- 绝大多数为 `MIT OR Apache-2.0`、`Apache-2.0 OR MIT`、`MIT`、`Apache-2.0`、`BSD-3-Clause`、`ISC`。
- 白名单外的宽松许可：`Unicode-3.0`（ICU / idna 系）、`Zlib`（含 `Zlib OR Apache-2.0 OR MIT`）、`Unlicense OR MIT`（`aho-corasick`、`memchr` 等）、`BSD-2-Clause`、`0BSD`、`CC0-1.0`。
- **需要留意的文件级 copyleft（MPL-2.0）**：`cssparser`、`cssparser-macros`、`dtoa-short`、`selectors`（经由 Tauri 的 `tauri-utils → dom_query`，用于构建期配置/代码生成）以及 `option-ext`（经由 `dirs → tauri`）。MPL-2.0 只约束这几个文件本身，未修改源码、以 crates.io 原样版本使用并在需要时提供来源即可合规；若要严格维持窄白名单，建议推动上游替换 `dom_query` 或评估替换依赖，**不要在未确认前把 MPL-2.0 写进白名单**。
- **LGPL 备选项**：`r-efi` 的 SPDX 为 `MIT OR Apache-2.0 OR LGPL-2.1-or-later`（三选一，可按 MIT/Apache 使用）。
- 未发现 GPL / AGPL / SSPL 许可。

**前端依赖树**（`node_modules` 30 个包）：MIT（19）、`Apache-2.0 OR MIT`（3）、Apache-2.0（3）、MPL-2.0（2：`lightningcss`、`lightningcss-win32-x64-msvc`，经由 Vite 的 CSS 处理链）、`MIT OR Apache-2.0`（1）、ISC（1）、BSD-3-Clause（1）；`@silurus/ooxml` 为 MIT。`lightningcss` 同样是文件级 MPL-2.0、仅用于构建期，不影响打包产物中的自有代码许可，但应与 Rust 侧 MPL 依赖一并记录，若白名单收紧需评估替换。

## 版本沿革

- **0.1.0**：选型与骨架。Tauri 2 + React 外壳，纯 Rust 分层内核，Office 走 `@silurus/ooxml`，首次启动引导与 NSIS 打包。
- **0.2.0**：日夜主题版。首页、阅读页、设置重做，可靠性修复与回归测试。
- **M1**：Tauri 2 + React 19 + Rust workspace 重构；纯 Rust PDF 渲染；Liquid Glass 界面。
- **M2**：本地批注、书签与进度库，中文全文搜索与命令面板，Office 大纲，Markdown/TXT 编辑，PDF 页面管理，XLSX 轻量编辑。
- **M3**：PDF 划词批注与带批注 PDF 导出，分屏与伴读笔记，DOCX 轻量编辑，EPUB、CSV/TSV 与代码文件，书库收藏与标签，PPTX 放映，文件关联与打印。
- **0.3.0**：以上内容的首次 GitHub 发布。

## 参考

- [Readest](https://github.com/readest/readest) —— UI 与壳的设计参考
- [PdfCraft](https://github.com/storytold/pdfcraft) —— 内核分层参考
- [Darkline](https://github.com/anomalyco/darkline) —— 功能清单与 hayro 补丁参考
- [Inlyne](https://github.com/Inlyne-Project/inlyne) —— Markdown 渲染参考
- [hayro](https://github.com/LaurenzV/hayro) · [Tauri](https://v2.tauri.app/) · [@silurus/ooxml](https://github.com/yukiyokotani/office-open-xml-viewer) · [comrak](https://github.com/kivikakk/comrak)

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi
