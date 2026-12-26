<div align="center">

# Quire

**把散落的纸页，收成一册。**

Windows 上的文档查看器：PDF、Word、PPT、Excel、Markdown、纯文本……一个窗口读完。

![Quire 首次启动引导](design/preview-welcome.png)

</div>

> **状态：设计阶段。** 仓库里目前是底座选型 ADR 和首次启动引导的高保真交互稿，应用代码还没开始写。

## 为什么叫 Quire

Quire 是书籍装订里的词：一叠对折好、等待装订的散页（"一帖"）。把散落的各种纸页收拢成一册，正是这个"大杂烩查看器"要做的事。

它和 choir（唱诗班）同音——许多种声音合成一个和声，对应许多种格式共处一个窗口。

## 仓库里有什么

| 路径 | 内容 |
| --- | --- |
| [`docs/adr/0001-底座选型.md`](docs/adr/0001-底座选型.md) | ADR-0001：外壳、内核、各格式引擎与 Windows 集成的选型决策 |
| [`design/onboarding.html`](design/onboarding.html) | 首次启动引导高保真稿：单文件、无依赖，浏览器直接打开即可交互 |

引导稿一共四步，全部可点：

1. **欢迎** —— 品牌页与纸页堆叠视觉
2. **选择文件类型** —— 8 种格式卡片，标出各自当前的默认应用，可逐项开关
3. **设为默认** —— 模拟 Windows 11「默认应用 › Quire」页面，点「设为默认值」后自动打勾；真实客户端走 `ms-settings:defaultapps?registeredAppUser=Quire` 深链并轮询 `UserChoice`
4. **完成** —— 已接管清单，可模拟拖入一份文件并用 Quire 打开

![Quire 设为默认](design/preview-default.png)

## 打算做成什么样

- **只读查看**：不改动你的任何文件；不登录、不联网、无遥测。
- **一个窗口**：PDF、DOCX、PPTX、XLSX、Markdown、纯文本；`.doc` / `.ppt` 等旧格式以后可选外挂兜底。
- **内置进 Windows**：安装时按用户注册文件关联（免管理员），首次启动四步引导，之后双击文件默认用 Quire 打开。
- **纯 Rust 内核 + Tauri 2 外壳**：内核不依赖 UI，可单测、可被 CLI 复用；界面用 React + TypeScript（WebView2）。

计划中的 Cargo workspace：

| Crate | 职责 |
| --- | --- |
| `quire-core` | 文档模型：`Document / Page / Outline / TextLayer / Search`，不依赖 UI |
| `quire-pdf` | PDF 渲染与文本层（hayro） |
| `quire-office` | DOCX / PPTX / XLSX（M0 在 `@silurus/ooxml` 与 `office2pdf + hayro` 之间二选一） |
| `quire-md` | Markdown / HTML / TXT → 安全 HTML（comrak） |
| `quire-automation` | CLI，以及将来的 MCP |
| `quire-shell` | Tauri 命令、窗口、文件关联、单实例、引导状态 |
| `quire-app` | React + TypeScript 前端 |

### 里程碑

- **M0** 选型验证：用真实 docx / pptx / xlsx / pdf 对比保真度、耗时与体积
- **M1** workspace 骨架 + core + Markdown + PDF + 打开文件
- **M2** DOCX → PPTX → XLSX
- **M3** 全文搜索、大纲、缩放旋转、深色主题、拖放

细节都在 [ADR-0001](docs/adr/0001-底座选型.md)。

## 参考

- [Readest](https://github.com/readest/readest) —— UI 与壳的设计参考
- [PdfCraft](https://github.com/storytold/pdfcraft) —— 内核分层参考
- [Darkline](https://github.com/anomalyco/darkline) —— 功能清单与 hayro 补丁参考
- [Inlyne](https://github.com/Inlyne-Project/inlyne) —— Markdown 渲染参考
- [hayro](https://github.com/LaurenzV/hayro) · [Tauri](https://v2.tauri.app/)

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi