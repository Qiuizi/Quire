# V040-B3 草稿 docKey 校验、残留清理与替换字符只读（修复 C/D）

## 变更
- `crates/quire-store/src/edit_text.rs`
  - 新增 `validate_doc_key`：要求 `^[0-9a-f]{32}$`，否则 `INVALID_ARGUMENT`，`details.reason = "invalidDocKey"`。
  - `draft_put / draft_get / draft_delete` 先校验 docKey，再经 `draft_file_in` 断言目标仍在 `drafts/` 目录内（第二道防线）；校验失败不创建目录、不写任何文件。
  - 新增 `draft_residue_cleanup(app_data_dir, library) -> DraftResidueReport { migrated, removed, skipped, items: [{ sourcePath, action }] }`：
    - 只扫描库中 `code/markdown/text/html` 文档的 `canonical_path`；检查源目录 `<文件名>.draft` + `<文件名>.json`。
    - 识别条件：JSON 可解析为旧 `DraftMeta`；`docKey` 或 `canonicalPath` 等于源文件；`.draft` 内容 blake3 等于 `contentBlake3`。
    - 迁移到 `drafts/<docKey>.draft/.json`（docKey 为库中真 docKey）并回读校验内容一致后删除源目录两文件（`migrated`）；草稿区已有更新时间更新的草稿时只删残留（`removed`）；无法识别/哈希不匹配/缺一文件/校验失败一律保留（`skipped`）。
    - 结果并入 `<app_data_dir>/drafts/residue-cleanup.json` 清单，重复执行幂等。
  - `read_text_for_edit`：`had_replacement_chars` 时 `read_only = true`，新增可选字段 `readOnlyReason`（`replacementChars` / `largeFile` / `fileReadOnly`；`commands_m2_edit` 在代码大文件时补 `largeFile`）。
  - `save_text_document`：文件含替换字符时返回 `READ_ONLY`，`details.reason = "replacementChars"`，不备份、不写回（另存为 UTF-8 副本复用 `save_text_document_as`，不新增命令）。
- `crates/quire-core/src/error.rs`：`AppError::ReadOnly` 增加可选 `reason`（`read_only_reason` 构造器，`details.reason` 输出）。
- `src-tauri/src/commands_m2_edit.rs`：大文件只读时补充 `readOnlyReason = "largeFile"`。
- `crates/quire-office-meta/src/docx_edit/session.rs`：`draft_put / draft_get / draft_delete` 同样校验 `^[0-9a-f]{32}$`（`invalidDocKey`）并断言路径位于 `drafts/`。
- `src-tauri/src/commands_v40_drafts.rs`（新增）+ `lib.rs`：新增 `draft_residue_cleanup` 命令；应用启动时若清单不存在则自动执行一次清理（`M2Backend::open_with_ctx` 之后）。
- 既有测试中不合规的假 docKey（`"dk"`、`"kz"`、`"code-key"`、`"doc-ow"`）改为合法 32 位小写十六进制，不改变断言语义。

## 测试
- `edit_text` 单元测试新增：
  - `invalid_doc_key_rejected_without_writing_files`（`../evil`、大写、短、非 hex、带路径、空串 → 均 `invalidDocKey`，`drafts/` 无文件）。
  - `replacement_chars_open_readonly_and_refuse_save`（只读、`replacementChars`、原件字节不变、无备份）。
  - `residue_cleanup_migrates_removes_skips_and_is_idempotent`（迁移 1、仅删 1、保留 2；草稿区读回内容正确且新草稿不被覆盖；生成清单；再次执行不再迁移/删除）。
- `cargo test --workspace` 全绿；`cargo check --all-targets` 无新增警告。

## 未做/说明
- `docx_draft_get/delete` 的命令实现直接透传 `DocxEditStore::draft_get/delete` 的校验结果（命令层不重复校验）。