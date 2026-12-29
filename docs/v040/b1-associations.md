# V040-B1 文件关联白名单扩展（修复 A）

## 变更
- `src-tauri/src/associations.rs`
  - `KNOWN_EXTS` 由 7 项扩展到 31 项：安装包 `bundle.fileAssociations` 声明的全部扩展名（pdf、docx、pptx、xlsx、md、markdown、txt、epub、csv、tsv、html 及代码组 19 个）+ `htm`。
  - 新增 `CODE_EXTS`（19 个代码扩展名，不含 html/htm）与 `GROUP_ALIASES`。
  - `expand_ext`：`md/markdown → md, markdown`；`html → html, htm`；`csv → csv, tsv`；`code → CODE_EXTS`；其余仅当在 `KNOWN_EXTS` 中才展开，白名单外返回空（忽略）。
  - `register()` 拆出 `register_in(root_key, exts, exe)` 便于在 HKCU 临时子键中隔离测试；展开结果再按 `KNOWN_EXTS` 过滤；清理步骤遍历全部 31 个 `KNOWN_EXTS`，只删除 `Quire.Document` 值。
- 命令签名与返回结构未变（`defaults_status` / `register_associations`），未改 `src/`。

## 测试
- `known_exts_match_installer_declarations_plus_htm`：解析 `tauri.conf.json`，断言 `KNOWN_EXTS` 与安装包声明一致（+ htm），代码组与 `CODE_EXTS + html` 一致。
- `expands_group_aliases_and_ignores_unknown`：各别名展开、白名单外返回空。
- `register_writes_whitelist_and_cleans_all_known_exts_in_isolated_key`（Windows，HKCU `Software\QuireTest\assoc-<pid>` 临时键，结束后删除）：登记 epub/csv/code/exe → 只写白名单；第二次只选 pdf → 之前写入的 `Quire.Document` 被清除，其他程序的 `Other.Reader` / `Notepad` 保留。

## 门禁
- `cargo test --workspace`：全部通过（无失败）。
- `cargo check --all-targets`：通过，无新增警告（既有警告与基线一致）。
- 许可证：无新增依赖。