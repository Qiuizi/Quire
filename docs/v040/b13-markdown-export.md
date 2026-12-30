# V040-B13：正文导出 Markdown

日期：2026-12-30
分支：`feat/v040`（仅本地提交，未 push）

## 1. 交付内容

- 命令：`document_export_markdown`、`document_export_markdown_cancel`（复用 `M2Backend.cancels`，取消返回 `RENDER_CANCELLED` 并清理已创建资源）。
- 转换实现：新增 `crates/quire-office-meta/src/markdown_export.rs`（不引入 html2md 或新依赖）：
  - DOCX：自研 OOXML 解析（标题样式/outlineLvl、粗体/斜体/删除线、超链接、编号列表、脚注、表格、内嵌图片；EMF/WMF 跳过并 warning `unsupportedImageFormat`；合并单元格展平并 warning `mergedCellsFlattened`）。
  - HTML：先 `sanitize_html_document` 净化，再自研树解析与 Markdown 渲染（标题、段落、强调/删除线/行内代码、围栏代码块、引用、嵌套列表、GFM 表格、链接、图片；脚本/样式剥离）。
  - EPUB：按 spine 逐章读取、`sanitize_epub_xhtml` 净化后复用 HTML 渲染，章节间 `---` 分隔，图片从资源包读取。
  - XLSX：calamine 读取各工作表（公式格取缓存值），每表 `## 表名` + GFM 表格，空表标注（空表）。
  - CSV/TSV：自研 RFC4180 风格解析（引号、转义引号、跨行字段），输出 GFM 表格。
  - PPTX：每张幻灯片一个二级标题 `## 幻灯片 N`，只导出文字段落。
  - Markdown/TXT/代码：原文保留（Markdown 本地相对图片按图片模式处理）；代码放入带语言标注的围栏代码块（`rs→rust` 等映射）。
  - PDF：按页提取文本（`## 第 N 页`），尽力而为，始终附 warning `pdfBestEffort`；无文本层时附 `noTextLayer`；加密 PDF 返回 `UNSUPPORTED_FORMAT` + `reason=encrypted`。
- 图片模式（`imageMode`，默认 `assets`）：
  - `assets`：写入 `{目标文件名}_assets/imageN.ext`，Markdown 使用相对路径，返回 `assetsDir`；
  - `embedded`：以 `data:{mime};base64,...` 内嵌；
  - `none`：移除图片语法仅保留 alt 文本，`imageCount=0`；
  - 图片总量 > 500 MB 或源文件 > 200 MB → `BUDGET_EXCEEDED`（阈值 500MB / 200MB）。
- 批注（`includeAnnotations`，默认 false）：按文档书库 `doc_key` 读取批注，以引用块 `> **批注**：...` / `> 摘录：...` 附在包含引文的块之后；引文找不到时追加到文末并 warning `annotationUnanchored`；返回 `annotationCount`。
- 覆盖与错误：目标已存在且 `overwriteExisting=false` → `TARGET_EXISTS`；`assets` 模式目标资源目录非空且未覆盖 → `TARGET_EXISTS`；覆盖使用原子写 `atomic_write_checked`；成功后 `register_written_path` 登记目标文件、图片与新建资源目录。
- 进度：通过 `quire://task-progress` 发送 `{requestId, phase, done, total}`，phase 依次为 `parse`、`convert`、`images`、`write`。`Cancel` 在解析、转换、逐图写出与最终写入前检查。

## 2. 测试（本机实跑）

- `cargo test -p quire-office-meta --test v040_b13_markdown_export`：`4 passed; 0 failed`
  - golden DOCX（标题/粗斜体/删除线/链接/编号/图片/表格/脚注）
  - golden HTML（标题/强调/列表嵌套/代码块/表格/脚本剥离/本地图片）
  - golden EPUB（spine 章节 + 资源包图片）
  - golden XLSX / CSV / TSV / PPTX
- `cargo test -p quire --lib tests_v040_md`：`2 passed; 0 failed`
  - HTML 命令端到端：assets/embedded/none、覆盖冲突、非法 imageMode、批注引用块定位、进度 phase、取消 `RENDER_CANCELLED` 且不落盘
  - Markdown/TXT/代码/CSV/DOCX/XLSX/PDF 命令端到端（PDF 含 `pdfBestEffort`）
- `cargo check --workspace --all-targets`：0 error（仅既有 warning）。

## 3. 已知取舍

- 公式单元格使用 calamine 的缓存/显示值，不触发 IronCalc 重算（未打开会话时无会话重算值）。
- PDF 文本布局为启发式拼接，复杂多栏/旋转文本可能顺序不完美，符合“尽力而为 + warning”约定。
- DOCX 文本框内容按约定跳过；合并单元格展平为重复文本并给出 warning。
- HTML/EPUB 仅导出本地或内嵌图片；外链图片跳过并给 `unsupportedImageFormat` warning。