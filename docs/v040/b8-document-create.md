# V040-B8 新建文档 document_create

## 改动
- 新增 `src-tauri/src/commands_v40_create.rs`：
  - `document_create({ kind, templateId?, targetPath }) -> { path, kind, fingerprint }`（async + spawn_blocking，已在 `lib.rs` 注册）。
  - 内置模板编译进二进制：markdown `blank`（空）/`readingNotes`/`meetingNotes`；text `blank`；docx `blank`（最小合法 DOCX：Content_Types、_rels/.rels、document.xml 空段落+A4 sectPr、document.xml.rels、styles.xml Normal+Heading1–3）/`readingNotes`/`meetingNotes`；xlsx `blank`（最小合法 XLSX，工作表 `Sheet1`）；csv `blank`。
  - 错误：`templateId` 不匹配 → `INVALID_ARGUMENT reason=unknownTemplate`；扩展名与 kind 不符 → `reason=extensionMismatch`；目标已存在 → `TARGET_EXISTS`；目标目录不存在 → `NOT_FOUND`。
  - 同目录临时文件（create_new）+ 写入 + fsync + rename 原子落盘，绝不覆盖；DOCX/XLSX 写前做解析回读校验（extract_docx / extract_xlsx）。
  - 全局 `written_paths` 登记集合（`register_written_path` / `is_written_path`，含 canonical 路径），供 B14 `reveal_in_folder` 使用。
  - 单元测试覆盖 9 种 kind/template 组合、写后回读、TARGET_EXISTS 不覆盖、默认 blank 与两个错误 reason。

## 门禁
- `cargo test --workspace`：通过，0 失败。
- `cargo check --all-targets`：通过，无新增警告。