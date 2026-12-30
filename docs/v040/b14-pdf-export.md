# V040-B14：内置导出 PDF 与在文件夹中显示

日期：2026-12-30
分支：`feat/v040`（仅本地提交，未 push）

## 1. 交付内容

- 命令（`src-tauri/src/lib.rs` 注册，实现在 `src-tauri/src/commands_v40_pdf.rs`）：
  - `print_export_prepare({ docId, rev, html?, sheetIndexes?, requestId? }) -> { exportId, pageCount, sourcePageSize, warnings }`
  - `print_export_pdf({ docId, rev, targetPath, overwriteExisting?, exportId?, requestId?, options? }) -> { targetPath, bytes, pageCount, warnings }`
  - `print_export_preview({ exportId, options?, requestId? }) -> { previewPath, pageCount, bytes }`
  - `print_export_cancel({ requestId }) -> { cancelled }`
  - `reveal_in_folder({ path }) -> { revealed: true }`
- 依赖：仅把工作区已有锁定版本的 `lopdf 0.48.0`、`webview2-com 0.39.1`、`windows-core 0.62.2` 提为 `src-tauri` 直接依赖（`Cargo.lock` 只给 `quire` 包增加 3 条依赖引用，未新增 crate/版本，无新增许可证）。未引入 `tauri-plugin-opener`。
- 导出准备：
  - Markdown / TXT / 代码 / HTML / EPUB / 图片由后端生成打印 HTML；DOCX / XLSX / CSV 使用前端提交的 `html`，缺失时返回 `INVALID_ARGUMENT`（details.reason=`missingHtml`）。提交 HTML 经 `sanitize_html_for_print` 净化，只允许 `quire-asset` 与 `data:` 资源，相对路径与外链被移除。
  - 生成的 HTML 存入 `<app_data_dir>/cache/pdf-export/<exportId>.html`，元数据同目录 `<exportId>.json`。
  - PPTX 返回 `UNSUPPORTED_FORMAT`（reason=`platformUnsupported`）；非 Windows 同类返回。
- 选项（`PdfExportOptions`）：`range`（all / current+currentPage / pages 字符串）、`paperSize`（a3/a4/a5/b5/letter/legal 或 customPaper）、`orientation`、`margins`（mm 对象或 `"source"`）、`includeAnnotations`、`fitPdfToPaper`、`scale`、`printBackground`、`headerFooter`。默认：A4 纵向、20mm 边距、scale=1.0、printBackground=true、headerFooter 关闭；PDF 源默认 includeAnnotations=true、其他格式默认 false；fitPdfToPaper 默认 false。非法选页统一 `INVALID_ARGUMENT` + details.reason=`invalidPageRange`。
- HTML 类导出：创建隐藏 WebView2 窗口（`visible(false)` + `with_webview`），用 `ICoreWebView2Environment6::CreatePrintSettings` 设置纸张/方向/边距/缩放/背景/页眉页脚，调用 `ICoreWebView2_7::PrintToPdf`；范围非 all 时用 `lopdf`/`extract_pages`（0 基页号）选页；校验页数后同目录临时文件原子替换到目标。进度事件 `quire://task-progress` 的 phase 为 `prepare | render | pdf | slice | verify`。
- PDF 源导出：`lopdf` 读页数/首 MediaBox；选页 `extract_pages`；fitPdfToPaper 用 `lopdf` 按目标纸张重写页面内容与 MediaBox/CropBox；批注复用 `commands_m3_pdf_annot` 的读取与 `apply_annotations` 并按选页重映射；加密 PDF 返回 `UNSUPPORTED_FORMAT` + details.reason=`encrypted`；签名给出 `signed` warning。
- 写盘与取消：目标存在且未覆盖返回 `TARGET_EXISTS`；写盘前校验页数，失败/取消不残留目标或临时文件；临时文件写盘失败映射磁盘满 `DISK_FULL`/其他 `SAVE_FAILED`；取消返回 `RENDER_CANCELLED`；整体超时 `RENDER_TIMEOUT`（120s 上限）。旧四参数调用（docId, rev, targetPath, overwriteExisting）兼容。成功导出登记 `written_paths`；预览写入缓存目录且**不**登记 `written_paths`。
- `print_capabilities`：Windows 上 `nativePdfExport = true`（`desktop.rs` 与既有测试同步）。
- `reveal_in_folder`：绝对路径、无控制字符、拒绝 `\\?\`/`\\.\`/组件冒号/Windows 保留设备名；不存在或非文件返回 `NOT_FOUND`；仅允许 `written_paths` 或书库索引中已有文档，否则 `INVALID_ARGUMENT` + details.reason=`pathNotAllowed`；Windows 用 `shell32` 的 `ILCreateFromPathW` + `SHOpenFolderAndSelectItems`，不调用 shell / explorer.exe 命令行；非 Windows `platformUnsupported`。
- 净化扩展：`crates/quire-office-meta/src/html_preview.rs` 新增 `normalize_quire_asset_url`（`http(s)://quire-asset.localhost/...`、`quire-asset://localhost/...`、`quire-asset:/...` 归一）与 `sanitize_html_for_print`。

## 2. 测试（本机实跑）

- `cargo test -p quire --lib commands_v40_pdf`：`5 passed; 0 failed`
  - 选项默认值与校验、JSON 契约形状、页范围解析（合法/非法）、本地图片 data URL 嵌入、reveal 路径校验规则。
- `cargo test -p quire --lib tests_v040_pdf`：`7 passed; 0 failed`
  - PDF 源旧四参数风格默认值与选页、目标存在 `TARGET_EXISTS`、预览写缓存、取消清理无半成品、PPTX/未知格式 unsupported、加密/范围错误 details 形状、PDF fit/加密/签名 warning、DOCX 需 exportId 与缺失 html 报错。
- `cargo test --workspace`：全部套件通过（exit 0，0 failed）。
- `cargo check --workspace --all-targets`：通过（exit 0），B14 新增/修改文件 0 警告（仅有仓库既有 warning）。
- **Windows 本机 WebView2 PrintToPdf 实测**（临时探针 example 在真实 Tauri AppHandle 上调用完整 `print_export_prepare_impl → print_export_pdf_impl → print_export_preview_impl` 链路，测完已删除探针，不提交）：
  - 环境：Windows 本机，真实 WebView2 + 隐藏 Tauri 窗口，Markdown 文档（中文标题/正文）。
  - 实测输出：`EXPORT_OK pages=1 bytes=37854 warnings=[] exists=true`；`PREVIEW_OK pages=1 bytes=37854`；`LEGACY_OK pages=1 bytes=37854`；`OUT_WRITTEN=true`；预览缓存路径 `registered=false`。
  - 结论：隐藏窗口方案可行，WebView2 `PrintToPdf` 生成有效 PDF（`%PDF` 头、`lopdf` 校验页数通过），旧四参数调用、预览与 written_paths 行为均符合契约。

## 3. 已知取舍与未覆盖项

- `margins: "source"`：PDF 源按 0 边距（配合 fit），HTML 类按默认 20mm；未解析 DOCX 节页边距以真实还原“源边距”。
- EPUB 打印 HTML 按 spine 抽取章节纯文本（不保留书内 CSS/图片）；PPTX 暂不支持导出 PDF。
- 预览路径 `previewPath` 仅返回缓存文件绝对路径；前端如何安全读取未在 B14 契约定义，前端 N 票若无法读取将显示“预览暂不可用”。
- 真机实测覆盖单页 A4 纵向默认参数；横向/自定义纸张/页眉页脚/背景色/大文档多页与取消竞态未逐一在真机比对渲染像素，仅由参数设置路径与单测覆盖。
- 前端提交 HTML 的净化策略对相对资源一律移除（只保留 quire-asset 与 data:），若 DOCX/XLSX/CSV 前端生成的 img 未走 quire-asset 协议会被移除，需前端 K 票按约定生成资源 URL。