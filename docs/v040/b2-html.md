# V040-B2 HTML 类型贯通与安全预览（修复 B）

## 变更
- `crates/quire-store/src/identity.rs`：schema kind 映射保持 `html`（未改库版本）。
- `src-tauri/src/commands_v2.rs`：`kind_v2(DocumentKind::Html) = "html"`。
- `src-tauri/src/commands_m2_store.rs`：`schema_kind_of` 改为直接按 `DocumentKind` 映射（`Html → "html"`，`Unknown → "unknown"`），不再经过 `kind_v2`。
- `src-tauri/src/commands_m2_edit.rs`：`read_text_for_edit` 对 HTML 返回 `language = "html"`。
- `crates/quire-office-meta/src/html_preview.rs`（新增）+ `epub.rs` 辅助函数改为 `pub(crate)`：
  - 复用 EPUB 净化规则：移除 `script`/`iframe`/`object`/`embed`/`form`/`base`/`frame`/`applet`、`meta refresh`、`on*` 事件属性、`javascript:` 链接；统计 `strippedScripts`。
  - 相对资源（src/href/srcset/style/`<style>` CSS url()）改写为 `quire-asset` 的 `/html/{docId}/{rev}/res/{rel}`；外链（http/https/协议相对等）移除并去重计入 `blockedExternal`；`data:` 位图保留。
  - 注入 EPUB 同款 CSP meta（`script-src 'none'`）。
- `src-tauri/src/commands_v40_html.rs`（新增）：`html_preview_prepare({ docId, rev }) -> HtmlPreview { url, blockedExternal, strippedScripts, encoding, title }`。解码复用 `quire_core::decode_text`（BOM → 严格 UTF-8 → GB18030）；解析结果缓存到 `<app_data_dir>/cache/html-preview/{docId}-{rev}.html`；非 HTML 返回 `UNSUPPORTED_FORMAT`，>64 MB 返回 `FILE_TOO_LARGE`。
- `src-tauri/src/protocol.rs`：新增 `/html/{docId}/{rev}/preview` 与 `/html/{docId}/{rev}/res/{rel}` 路由；资源限定在 HTML 所在目录及子目录（百分号严格解码、拒绝 `..`/绝对路径/盘符/UNC/反斜杠/控制字符，canonicalize 校验符号链接越界），仅放行图片/CSS/字体/音视频静态类型（`.html/.htm/.js` 拒绝），越界返回 403（`EPUB_RESOURCE_DENIED` 协议处理），响应带 `Content-Security-Policy`（`script-src 'none'`）与 `X-Content-Type-Options: nosniff`。
- 命令注册：`html_preview_prepare`。库版本保持 2（HTML kind 数据修复归 B12 的 v3 迁移）。未修改 `src/`。

## 测试
- `quire-office-meta` 单元测试：净化去除 script/事件属性/外链、相对路径改写、CSP 注入、`normalize_relative_url` 越界拒绝。
- `tests_v040_html`：
  - `.html/.htm` `open_document` 返回 `html`；`document_resolve` 后库中 `kind = "html"`；`read_text_for_edit.language = "html"`。
  - `html_preview_prepare` 返回 URL/编码/标题/`blockedExternal`/`strippedScripts` 并写缓存；协议预览 200、含 `script-src 'none'`、无 script/事件属性/外链；目录内资源 200 且字节一致。
  - `../`、`%2e%2e`、编码反斜杠、盘符、绝对路径、UNC、`.html` 资源、NUL 均 403 且带 `X-Quire-Error: EPUB_RESOURCE_DENIED`；符号链接越界（若可创建）403。
  - GBK 编码 HTML 解码为 GB18030，标题与正文中文正确。

## 门禁
- `cargo test --workspace`：全部通过。
- `cargo check --all-targets`：通过，无新增警告。
- 许可证：无新增依赖。