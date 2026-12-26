<div align="center">

# Quire

**把散落的纸页，收成一册。**

Windows 上的文档查看器：PDF、Word、PPT、Excel、Markdown、纯文本……一个窗口读完。

![Quire 首次启动引导](design/preview-welcome.png)

</div>

> **状态：0.1.0 开发中（M1 骨架已可运行）。** 首次启动四步引导、Windows 文件关联登记、PDF / DOCX / PPTX / XLSX / Markdown / TXT 阅读视图、单实例与双击打开都已跑通，`npm run tauri build` 能打出 NSIS 安装包。

## 现在能做什么

| 格式 | 渲染方式 | 0.1.0 |
| --- | --- | --- |
| PDF | Rust `hayro` 光栅化 → 按页懒加载 PNG，连续滚动 + 缩放 + 页码跳转 | ✅ 只读（文本层 / 搜索在后续里程碑） |
| DOCX / PPTX | `@silurus/ooxml`（Rust→WASM 解析 + Canvas 2D 绘制），连续滚动 | ✅ |
| XLSX | `@silurus/ooxml`，带工作表标签与缩放条 | ✅ |
| Markdown | `comrak`（GFM 表格 / 任务列表 / 删除线 / 脚注）→ 安全 HTML + 大纲侧栏 | ✅ |
| 纯文本 | 等宽直出 | ✅ |
| HTML / EPUB / `.doc` `.ppt` `.xls` | — | 规划中 |

- **首次启动四步引导**：欢迎 → 选文件类型（标出每个类型当前的默认应用）→ 设为默认 → 完成。
- **墨色界面**：无边框自绘标题栏、左侧图标栏、侧栏大纲/页码、悬浮 PDF 工具条；默认深色。
- **内置进 Windows**：安装包按用户（免管理员）注册 6 组文件关联；引导第 3 步只在 `HKCU` 登记 `Quire.Document` 能力清单，然后拉起系统设置的 `ms-settings:defaultapps?registeredAppUser=Quire` 专属页，由用户亲手点「设为默认值」，Quire 轮询 `UserChoice\ProgId` 自动打勾——不碰 `UserChoice` 的哈希。
- **只读查看**：不改动你的任何文件；不登录、不联网、无遥测。
- **单实例**：已开着窗口时双击另一份文件，路径会转给现有窗口打开。
- **浏览器预览模式**：`npm run dev` 不依赖 Rust，引导四步全程可点（第 3 步在模拟的 Windows 设置窗里点蓝色「设为默认值」即可模拟接管），可打开 `.md` / `.txt` / `.docx` / `.xlsx`。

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
| `src/` | React 19 + TypeScript 前端：`components/`（标题栏 / 图标栏 / 图标 / 类型徽标）、`onboarding/` 四步引导、`reader/`（PdfView / OfficeView / 首页 / 阅读器）、`platform.ts` 平台适配 |
| `design/` | 实际界面截图（`preview-welcome.png` 引导、`preview-default.png` 设为默认、`preview-reader.png` 阅读视图） |
| `docs/adr/0001-底座选型.md` | ADR-0001：外壳、内核、各格式引擎与 Windows 集成的选型决策 |

前端颜色与字体变量全部集中在 `src/styles.css` 顶部（炭黑 `#121215` / `#1C1C21`、暖白 `#E8E4DC`、朱砂强调 `#E07856`、成功绿 `#67B98B`）。

## 首次启动引导

1. **欢迎** —— 品牌标语与一张纯 CSS 绘制的应用窗插画
2. **选择文件类型** —— 6 张格式卡片（PDF / DOCX / PPTX / XLSX / MD / TXT），各自标出当前的默认应用，可逐项开关
3. **设为默认** —— 一张 Windows「默认应用 › Quire」设置页示意卡 + 「打开 Windows 设置」按钮；真实客户端拉起 `ms-settings:defaultapps?registeredAppUser=Quire`，后台每 1.5 秒轮询 `HKCU\…\FileExts\<ext>\UserChoice\ProgId`，变成 `Quire.Document` 就自动打勾并变绿
4. **完成** —— 绿色对勾、已接管格式清单与「完成 / 重新看一遍」

![Quire 设为默认](design/preview-default.png)

![Quire 阅读视图](design/preview-reader.png)

## 为什么叫 Quire

Quire 是书籍装订里的词：一叠对折好、等待装订的散页（"一帖"）。把散落的各种纸页收拢成一册，正是这个"大杂烩查看器"要做的事。

它和 choir（唱诗班）同音——许多种声音合成一个和声，对应许多种格式共处一个窗口。

## 设计原则

- **只读**：不改用户文件，不实现保存回写。
- **纯 Rust 内核 + Tauri 2 外壳**：`quire-core`、`quire-md`、`quire-pdf` 不依赖 tauri、不引用窗口类型，可单测、可被 CLI 复用；界面用 React + TypeScript（系统 WebView2）。
- **macOS/Linux 可编译**：关联模块在非 Windows 平台退化为空实现。
- **许可干净**：依赖限定 MIT / Apache-2.0 / BSD-2-Clause / BSD-3-Clause / ISC，无 AGPL。

细节都在 [ADR-0001](docs/adr/0001-底座选型.md)。

## 里程碑

- **M0** ✅ 选型：四项目尽调 → Tauri 2 + React 外壳；纯 Rust 分层内核；Office 走 `@silurus/ooxml`（路线 A）
- **M1** ✅ 骨架：workspace、core、Markdown、PDF、Office、Tauri 壳、四步引导、NSIS 打包
- **M2** 进行中：PDF 文本层与搜索、PDF 大纲/书签、`.doc/.ppt` 兜底、`SHOpenWithDialog` 兜底、Win10 设置页回退

## 参考

- [Readest](https://github.com/readest/readest) —— UI 与壳的设计参考
- [PdfCraft](https://github.com/storytold/pdfcraft) —— 内核分层参考
- [Darkline](https://github.com/anomalyco/darkline) —— 功能清单与 hayro 补丁参考
- [Inlyne](https://github.com/Inlyne-Project/inlyne) —— Markdown 渲染参考
- [hayro](https://github.com/LaurenzV/hayro) · [Tauri](https://v2.tauri.app/) · [@silurus/ooxml](https://github.com/yukiyokotani/office-open-xml-viewer) · [comrak](https://github.com/kivikakk/comrak)

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi