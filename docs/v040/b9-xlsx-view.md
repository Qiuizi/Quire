# V040-B9 xlsx_get_view

- 新增 `quire_office_meta::xlsx::xlsx_view_info(bytes, sheetIndex, limits) -> XlsxViewInfo{sheetIndex,frozen:{rows,columns},autoFilter,autoFilterRef}`：只读解析Sheet冻结窗格与 <autoFilter ref>。
- 新增命令 `xlsx_get_view({docId,rev,sheetIndex})`（`src-tauri/src/commands_v40_xlsx.rs`，已注册）：非 XLSX 返回 UNSUPPORTED_FORMAT；sheetIndex 越界 INVALID_ARGUMENT。
- 测试 `crates/quire-office-meta/tests/v040_xlsx_view.rs` 覆盖无冻结/无筛选、冻结+筛选注入、越界与非法 zip。
- 附带修复 B8：`zip` 从 dev-dependencies 移至 dependencies（B8 运行时生成最小 XLSX 需要），提交 534e517。

门禁：cargo test --workspace 全通过；cargo check --all-targets 通过（仅基线警告）。
