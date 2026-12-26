<div align="center">

# Quire

**把散落的纸页，收成一册。**

Windows 上的文档查看器：PDF、Word、PPT、Excel、Markdown、纯文本……一个窗口读完。

![Quire 0.2.0 首页（真实 Windows 构建）](design/preview-0.2.0-home.png)

</div>

> **状态：0.2.0。** 在 0.1.0 基础上完成前端重写与核心可靠性修复：无边框标题栏 + 文档标签页、首页打开条与最近记录、阅读区工具栏与可收起侧栏、PDF 导航/缩放/进度恢复、同路径重开新快照、单实例多文件队列、错误恢复卡、编码识别与离线资源拦截。PDF 文本层选择/复制/搜索尚未实现（见「里程碑」）。

## 现在能做什么

| 格式 | 渲染方式 | 0.2.0 |
| --- | --- | --- |
| PDF | Rust `hayro` 0.10 光栅化 → 按页懒加载位图，连续滚动 + 适宽 / 整页 / 100% / 缩放锚点 / 页码跳转与 Ctrl+G | ✅ 只读（文本层 / 搜索尚未实现） |
| DOCX / PPTX | `@silurus/ooxml`（Rust→WASM 解析 + Canvas 2D 绘制），连续滚动 | ✅ |
| XLSX | `@silurus/ooxml`，带工作表标签与缩放条 | ✅ |
| Markdown | `comrak`（GFM 表格 / 任务列表 / 删除线 / 脚注）→ 安全 HTML + 大纲侧栏 + 查找 + 稳定锚点 | ✅ |
| 纯文本 | 等宽直出，自动识别 UTF-8 / UTF-16 / GBK，可手动切换编码 | ✅ |
| HTML / EPUB / `.doc` `.ppt` `.xls` | — | 暂不支持（给出明确说明与恢复卡） |

- **首次启动四步引导**：欢迎 → 选文件类型（标出每个类型当前的默认应用）→ 设为默认 → 完成；隐藏步骤只挂载当前一步，Tab 顺序从正文标题开始。
- **墨线界面**：无边框自绘标题栏 + 多文档标签页；首页突出打开文件与最近记录（显示父目录、上次位置、可移除单条 / 两步清空）；阅读区一条稳定工具栏 + 可收起侧栏；默认深色。
- **恢复与安全**：损坏文件、无效 PDF、已移动文件、不支持格式显示恢复卡（重试 / 另选 / 返回 / 可展开诊断）；最近记录只在文档真正呈现后写入；远程图片与外部链接默认拦截，外链经确认后才交给系统浏览器。
- **内置进 Windows**：安装包按用户（免管理员）注册 7 个扩展名（`.pdf/.docx/.pptx/.xlsx/.md/.markdown/.txt`）；引导第 3 步只在 `HKCU` 登记 `Quire.Document` 能力清单与 `OpenWithProgids`（不覆盖其他程序的默认关联），再拉起系统设置的 `ms-settings:defaultapps?registeredAppUser=Quire` 专属页，由用户亲手点「设为默认值」，Quire 轮询 `UserChoice\ProgId` 并核对打开命令是否指向 `quire.exe` 来判断归属。
- **只读查看**：不改动你的任何文件；不登录、不联网、无遥测。
- **单实例**：已开着窗口时双击另一份文件（含相对路径），路径按调用方当前目录解析后转给现有窗口打开。
- **浏览器预览模式**：`npm run dev` 不依赖 Rust，可打开 `.md` / `.txt` / `.docx` / `.xlsx`；PDF 明确提示需桌面版；引导里的默认应用状态全程标为「模拟」（其他应用 / 未设置 / 已登记待设为默认 / 已设为默认），不会写注册表。

## 怎么跑起来

需要：Windows 10/11 + WebView2、Rust（edition 2024，1.85+）、Node 20+。

```powershell
npm install
npm run tauri dev      # 桌面端开发：Vite(127.0.0.1:1420) + Tauri 窗口
npm run dev            # 只跑浏览器预览（不需要 Rust）
npm run tauri build    # 产出 NSIS 安装包与 release 可执行文件
```

Rust 侧也可以单独用、单独测：

```powershell
cargo test -p quire-core -p quire-md -p quire-pdf -p quire-automation

# quire-cli：同一套内核的自动化入口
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
| `crates/quire-pdf` | PDF 页数 / 页面尺寸 / 第 N 页渲染为 PNG（hayro 0.10） |
| `crates/quire-automation` | `quire-cli`：`info` / `outline` / `html` / `pdf` |
| `src-tauri/` | Tauri 2 外壳：IPC 命令、单实例、文件参数、Windows 关联（`winreg`，只写 `HKCU`） |
| `src/` | React 19 + TypeScript 前端：`components/`（标题栏 / 图标 / 类型徽标）、`onboarding/` 四步引导、`reader/`（PdfView / OfficeView / Home / Reader / RecoveryCard）、`pdf/` 渲染队列与缓存、`lib/` 最近记录 / 进度 / PDF 数学、`platform.ts` 平台适配 |
| `design/proposals/` | 下一阶段三套视觉方向样稿（A 紧凑阅读器 / B 纸张中心 / C 多文档工作区，各含首页与阅读页，`index.html` 为对比页） |
| `docs/adr/0001-底座选型.md` | ADR-0001：外壳、内核、各格式引擎与 Windows 集成的选型决策 |
| `verification/next-stage/` | Q01–Q10 修前/修后测试记录、真实 exe 回归脚本与截图、交付报告 |

前端颜色与字体变量集中在 `src/styles.css` 顶部（深色底 `#14151a` / `#191b21`、正文 `#eceef2`、强调蓝 `#6aa5ff`、成功绿 `#5cc98f`）。

## 首次启动引导

1. **欢迎** —— 品牌标语与「开始设置 / 先逛逛」；只有点「开始设置」才进入下一步
2. **选择文件类型** —— 6 张格式卡片（PDF / DOCX / PPTX / XLSX / MD / TXT），各自标出当前的默认应用与未设置状态，可逐项开关
3. **设为默认** —— 先显式点「登记到 Windows」（只写当前用户的 `HKCU`），再「打开 Windows 设置」；真实客户端拉起 `ms-settings:defaultapps?registeredAppUser=Quire`，后台每 1.5 秒只读轮询 `HKCU\…\FileExts\<ext>\UserChoice\ProgId`，并核对打开命令是否指向 `quire.exe`，确认后自动标记为 Quire；进度区分未设置 / 部分成功 / 已完成 / 查询失败
4. **完成** —— 对勾、已接管格式清单与「完成，开始使用 / 返回上一步」

隐藏步骤不挂载到 DOM，切步后焦点落到当前步骤可见标题；Tab、Shift+Tab、Enter、Esc 可完成或退出。

![Quire 设为默认](design/preview-default.png)

![Quire 阅读视图](design/preview-reader.png)

## 为什么叫 Quire

Quire 是书籍装订里的词：一叠对折好、等待装订的散页（"一帖"）。把散落的各种纸页收拢成一册，正是这个"大杂烩查看器"要做的事。

它和 choir（唱诗班）同音——许多种声音合成一个和声，对应许多种格式共处一个窗口。

## 设计原则

- **只读**：不改用户文件，不实现保存回写。
- **纯 Rust 内核 + Tauri 2 外壳**：`quire-core`、`quire-md`、`quire-pdf` 不依赖 tauri、不引用窗口类型，可单测、可被 CLI 复用；界面用 React + TypeScript（系统 WebView2）。
- **macOS/Linux 可编译**：关联模块在非 Windows 平台退化为空实现。
- **许可干净**：项目自身采用 MIT OR Apache-2.0；直接依赖均为宽松许可（Tauri 2 / `@silurus/ooxml` / React / TypeScript / Vite：MIT 或 Apache-2.0，`comrak`：BSD-2-Clause，`hayro`：Apache-2.0 OR MIT，`winreg`：MIT）。**注意**：当前完整依赖树并非只含最窄白名单，详见下方「第三方依赖许可」——没有 GPL / AGPL 强制传染项。

细节都在 [ADR-0001](docs/adr/0001-底座选型.md)。

## 第三方依赖许可

> 以下基于 0.2.0 冻结时的 `cargo metadata` 与 `node_modules` 实测整理，仅作合规盘点，不构成法律意见，也未放宽白名单。

**Rust 依赖树**（workspace 全部依赖，含构建期 proc-macro）：

- 绝大多数为 `MIT OR Apache-2.0`、`Apache-2.0 OR MIT`、`MIT`、`Apache-2.0`、`BSD-3-Clause`、`ISC`。
- 白名单外的宽松许可：`Unicode-3.0`（ICU / idna 系）、`Zlib`（含 `Zlib OR Apache-2.0 OR MIT`）、`Unlicense OR MIT`（`aho-corasick`、`memchr` 等）、`BSD-2-Clause`、`0BSD`、`CC0-1.0`。
- **需要留意的文件级 copyleft（MPL-2.0）**：`cssparser`、`cssparser-macros`、`dtoa-short`、`selectors`（经由 Tauri 的 `tauri-utils → dom_query`，用于构建期配置/代码生成）以及 `option-ext`（经由 `dirs → tauri`）。MPL-2.0 只约束这几个文件本身，未修改源码、以 crates.io 原样版本使用并在需要时提供来源即可合规；若要严格维持窄白名单，建议推动上游替换 `dom_query` 或评估替换依赖，**不要在未确认前把 MPL-2.0 写进白名单**。
- **LGPL 备选项**：`r-efi` 的 SPDX 为 `MIT OR Apache-2.0 OR LGPL-2.1-or-later`（三选一，可按 MIT/Apache 使用）。
- 未发现 GPL / AGPL / SSPL 许可。

**前端依赖树**（`node_modules` 30 个包）：MIT（19）、`Apache-2.0 OR MIT`（3）、Apache-2.0（3）、MPL-2.0（2：`lightningcss`、`lightningcss-win32-x64-msvc`，经由 Vite 的 CSS 处理链）、`MIT OR Apache-2.0`（1）、ISC（1）、BSD-3-Clause（1）；`@silurus/ooxml` 为 MIT。`lightningcss` 同样是文件级 MPL-2.0、仅用于构建期，不影响打包产物中的自有代码许可，但应与 Rust 侧 MPL 依赖一并记录，若白名单收紧需评估替换。

## 里程碑

- **M0** ✅ 选型：四项目尽调 → Tauri 2 + React 外壳；纯 Rust 分层内核；Office 走 `@silurus/ooxml`（路线 A）
- **M1** ✅ 骨架：workspace、core、Markdown、PDF、Office、Tauri 壳、四步引导、NSIS 打包
- **M2** ✅ 0.2.0：前端重写、Q01–Q10 可靠性修复（CLI 导出保护、`md/txt` 类型统一、同路径新快照、PDF 导航/缩放/进度恢复、单实例多文件队列、错误恢复卡、引导键盘与关联归属、编码/离线资源/锚点、关联脚本与许可盘点）
- **M3** 后续：PDF 文本层选择 / 复制 / Ctrl+F 搜索（需先验证离线文本提取引擎与包体）、PDF 实际大纲/书签、`.doc/.ppt` 兜底、`SHOpenWithDialog` 兜底、按选定视觉方向落地正式界面

## 参考

- [Readest](https://github.com/readest/readest) —— UI 与壳的设计参考
- [PdfCraft](https://github.com/storytold/pdfcraft) —— 内核分层参考
- [Darkline](https://github.com/anomalyco/darkline) —— 功能清单与 hayro 补丁参考
- [Inlyne](https://github.com/Inlyne-Project/inlyne) —— Markdown 渲染参考
- [hayro](https://github.com/LaurenzV/hayro) · [Tauri](https://v2.tauri.app/) · [@silurus/ooxml](https://github.com/yukiyokotani/office-open-xml-viewer) · [comrak](https://github.com/kivikakk/comrak)

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi