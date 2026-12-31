<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/readme-header-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/readme-header-light.svg" />
    <img src="assets/brand/readme-header-light.svg" alt="Quire — 把散落的纸页，收成一册。" width="480" />
  </picture>
</p>

<div align="center">

Windows 上的本地文档阅读与轻量编辑工具：PDF、Word、PPT、Excel、Markdown、纯文本、EPUB、CSV/TSV、HTML、图片、代码文件，一个窗口打开。

[![Release](https://img.shields.io/github/v/release/Qiuizi/Quire)](https://github.com/Qiuizi/Quire/releases)
[![Downloads](https://img.shields.io/github/downloads/Qiuizi/Quire/total)](https://github.com/Qiuizi/Quire/releases)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#许可证)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](#下载安装)

**简体中文** · [English](README.en.md)

</div>

## 功能特性

- **多格式阅读**：PDF 支持文本选择、复制和查找；Office 文档提供大纲、幻灯片和工作表列表；Markdown 支持 GFM、大纲和查找；纯文本自动识别 UTF-8 / UTF-16 / GBK；HTML 以安全方式渲染为网页；PNG、JPEG、WebP、GIF、BMP、SVG 图片可直接查看。
- **批注、书签与进度**：保存在本地，批注与摘录可导出为 Markdown；PDF 划词可添加 4 色高亮、删除线和批注，并可导出带标准批注的新 PDF，不覆盖原件。
- **搜索与命令**：中文全文搜索；`Ctrl+K` 命令面板可搜索文档、全文和命令。
- **新建文档**：从书库的「新建」创建 Markdown、纯文本、DOCX、XLSX 和 CSV 文件；Markdown 和 DOCX 可选空白、读书笔记、会议纪要模板。
- **轻量编辑**：Markdown、纯文本、DOCX、XLSX、CSV/TSV、HTML 源码和代码文件可编辑，默认另存为新文件；覆盖原文件需要确认，并先做备份。代码编辑使用 CodeMirror 6，带行号和语法高亮。编辑草稿保存在应用数据目录，不写到源文件旁边。
- **表格公式与视图**：XLSX 基于 IronCalc 重算公式，提供公式栏；支持冻结窗格、按列筛选，状态栏显示选区的计数、数值计数、求和和平均值。
- **打印预览与导出**：内置打印预览，可导出 PDF（PPTX 除外）；文档正文可导出为 Markdown，图片默认保存到同名的 `_assets` 文件夹。
- **PDF 页面管理**：旋转、删除、合并和拆分导出，结果写入新文件。
- **分屏与伴读笔记**：同一窗口内左右分屏对照阅读，可同步滚动；选中文字可引用到伴读 Markdown 笔记，引用可跳回原文。
- **书库**：星标收藏、标签、拖拽导入。
- **外观**：浅色 / 深色主题，可跟随系统或手动切换；4 档阅读纸张底色（纯白、暖米纸、杏仁、豆绿）。
- **Windows 集成**：安装包登记常见文档格式的文件关联，应用内「设为默认应用」引导覆盖这些格式；双击打开，已有窗口时交给现有窗口；关闭窗口时如有未保存的修改会先询问；支持系统打印（`Ctrl+P`）。
- **本地优先**：文档和批注留在本机；远程图片与外部链接默认拦截。

## 截图

<img src="design/preview-0.4.0-library.png" width="880" alt="Quire 0.4.0 书库">

![Quire 0.4.0 DOCX 阅读](design/preview-0.4.0-reading.png)

![Quire 0.4.0 XLSX 编辑与公式栏](design/preview-0.4.0-xlsx.png)

## 下载安装

1. 前往 [Releases](https://github.com/Qiuizi/Quire/releases) 下载最新版本的 `Quire_<版本>_x64-setup.exe`。
2. 双击安装。安装包按当前用户安装，不需要管理员权限。
3. 安装包没有代码签名。首次运行时 Windows 可能显示「Windows 已保护你的电脑」，点击「更多信息」，再点击「仍要运行」。

Release 同时提供 `quire.exe`，它是主程序单文件，不是便携版，普通用户请下载安装包。可用 Release 附带的 `SHA256SUMS.txt` 核对下载文件：

```powershell
Get-FileHash .\Quire_0.4.0_x64-setup.exe -Algorithm SHA256
```

系统要求：Windows 10 / 11 x64，以及 Microsoft Edge WebView2 Runtime（Windows 11 自带；缺少时安装程序会下载安装）。

更新记录见 [CHANGELOG](https://github.com/Qiuizi/Quire/blob/main/CHANGELOG.md)。

## 支持的格式

| 格式 | 阅读 | 编辑 |
| --- | --- | --- |
| PDF | ✅ | 页面管理（旋转、删除、合并、拆分导出） |
| DOCX | ✅ | ✅ 轻量编辑，含列表、超链接和页边距 |
| PPTX | ✅ 含全屏放映 | ❌ |
| XLSX | ✅ 含公式重算、冻结窗格、筛选 | ✅ 轻量单元格编辑，含公式 |
| Markdown | ✅ | ✅ |
| 纯文本 | ✅ | ✅ |
| EPUB | ✅ | ❌ |
| CSV / TSV | ✅ | ✅ 轻量编辑 |
| 代码文件 | ✅ | ✅ 轻量编辑（CodeMirror 6） |
| HTML | ✅ 安全预览 | ✅ 源码编辑 |
| 图片（PNG / JPEG / WebP / GIF / BMP / SVG） | ✅ | ❌ |
| `.doc` / `.ppt` / `.xls` | ❌ | ❌ |

## 已知限制

- DOCX 暂不支持编辑插图、页眉页脚、修订、公式和域；这些内容只读，导出时完整保留。
- PPTX 只能阅读和放映，不能编辑，也不能导出 PDF。
- EPUB 只能阅读和批注，不能编辑正文；受 DRM 保护的 EPUB 无法打开。导出 PDF 时只保留章节文字，不保留书内样式和图片。
- 超过 5 MiB 或 10 万行的代码文件只能只读浏览；含无法识别字符的文本文件以只读方式打开，可另存为 UTF-8 副本。
- 从 PDF 导出 Markdown 只提取文字层，属于尽力而为；没有文字层的 PDF 无法导出正文。加密的 PDF 不能导出。
- Word、Excel、CSV 导出 PDF 的分页由 Quire 的排版生成，与 Office 不完全一致。
- XLSX 中 IronCalc 不支持的函数和循环引用保留文件中原有的缓存值。XLSX 另存只做了程序化校验；含透视表的测试样本在另存后丢失了图表和透视表相关部件，含复杂对象的工作簿建议另存副本后自行检查。
- 图片文件超过 200 MB，或超过 2.5 亿像素时无法打开。
- PDF 批注导出和 DOCX 写回有自动化测试，但还没有在 Acrobat、WPS、Word、macOS 预览中人工核对。
- 安装包和 `quire.exe` 没有代码签名。
- 书库数据会升级到新的存储版本；升级后旧版本仍可打开书库。
- `.doc`、`.ppt`、`.xls` 暂不支持。

## 从源码构建

需要 Windows 10/11、WebView2、Rust（edition 2024，1.85+）和 Node 20+。

```powershell
git clone https://github.com/Qiuizi/Quire.git
cd Quire
npm install
npm run tauri dev      # 桌面端开发
npm run tauri build    # 生成 NSIS 安装包
npm run dev            # 浏览器预览，不需要 Rust，不写注册表
npm test               # 前端测试
cargo test --workspace # Rust 测试
```

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `crates/quire-core` | 文档模型，与界面无关 |
| `crates/quire-md` | Markdown 渲染与大纲 |
| `crates/quire-pdf` | PDF 渲染、页面操作与批注导出 |
| `crates/quire-docs` | 文档快照 |
| `crates/quire-office-meta` | Office 元数据与大纲、DOCX 改写、EPUB 解析、XLSX 读写 |
| `crates/quire-image` | 图片查看：格式识别、方向摆正、GIF 逐帧、SVG 净化与缩略图 |
| `third_party/ironcalc` | 随仓库附带的 IronCalc 0.9.1，用于 XLSX 公式重算 |
| `crates/quire-store` | 本地数据库：批注、书签、进度、书库标签与全文索引 |
| `crates/quire-automation` | `quire-cli` 命令行入口 |
| `src-tauri/` | Tauri 2 桌面外壳与 Windows 集成 |
| `src/` | React 前端 |

## 路线图

- [x] 让应用内「设为默认应用」支持安装包登记的全部扩展名。（v0.4.0）
- [x] 让 `.html` 文件按网页渲染，而不是按代码文件打开。（v0.4.0）
- [x] DOCX 支持编辑列表、超链接和页边距。（v0.4.0）

## 参与贡献

欢迎提交 Issue 和 Pull Request。提交前请运行 `npm test` 和 `cargo test --workspace`。

## 许可证

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi

### 第三方组件

- **IronCalc 0.9.1**（`ironcalc` 与 `ironcalc_base`）：以源码形式放在 [`third_party/ironcalc`](third_party/ironcalc)，采用 MIT OR Apache-2.0 许可。其中 `ironcalc_base` 为兼容 Excel 修改了 3 处：`TEXT` 把数字文本按数字处理、`TEXTJOIN` 在忽略空值时也跳过空字符串参数、日期序列改用 Excel 的 1900 日期系统。修改说明见 [`third_party/ironcalc/README.md`](third_party/ironcalc/README.md)，原始许可证文件保留在各 crate 目录中。
