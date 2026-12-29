# V040-B10 XLSX 公式重算（IronCalc）

## Spike（先于实现）
- 依赖 `ironcalc = "=0.9.1"`（MIT OR Apache-2.0，未引入 formualizer）。
- 语料：18 个常用函数用例（SUM/AVERAGE/COUNT/IF/SUMIF(S)/COUNTIF(S)/VLOOKUP/INDEX/MATCH/XLOOKUP/TEXT/DATE/YEAR/MONTH/DAY + 跨表引用），通过 ironcalc 导出 xlsx 再 `load_from_xlsx_bytes` 重载 evaluate 对比基准缓存值：**18/18 = 100.00%（≥99%）**，测试见 `crates/quire-office-meta/tests/v040_b10_spike.rs`。

## 实现
- 新增 `crates/quire-office-meta/src/xlsx_edit/recalc.rs`：
  - 会话缓存：`recalc_cells`（每公式格结果/状态）、`recalc_issues`、`session_revision`、`recalc_status`、`formula_count`、`full_calc_on_load`。
  - `xlsx_edit_open` 返回新增 `formulaCount`、`recalcStatus`（notNeeded/idle）、`fullCalcOnLoad`。
  - `xlsx_apply_patches`：有公式时自动重算（公式格≤50,000 且文件≤50MB，否则 `skippedLimit`）；`sessionRevision` 加一；返回 `recalc: XlsxRecalcResult | null`。
  - `xlsx_recalculate({sessionId,sheetIndexes?,requestId?})`：整簿计算，`sheetIndexes` 只过滤 changedCells；>500,000 公式格 BUDGET_EXCEEDED；60s 超时 status=timeout；取消 status=cancelled 保留上一次结果；changedCells 上限 5000 + truncated；错误值原样返回，循环引用 `#CIRC!` circular=true；`#N/IMPL` 保留原缓存值 unsupported=true 并计入 unsupportedFunctions。
  - `xlsx_recalculate_cancel` 复用 `m2.cancels`；`xlsx_recalc_errors` 分页；`xlsx_function_catalog` 从 ironcalc_base 函数表提取 497 个支持函数（`function_names.rs`）。
  - `xlsx_read_window` / `xlsx_cell_get` 覆盖返回重算后的值并附 `recalcState`、`unsupported`。
  - 进度事件 `quire://task-progress`（load/evaluate/collect）。
  - IronCalc 对极简 umya 生成样式可能 panic，装载/计算已加 `catch_unwind` 安全中止。
- 测试：`tests/v040_b10_recalc.rs` 覆盖重算、#DIV/0!、#CIRC!、取消保留旧值、编辑后自动重算、错误列表、函数目录；`v040_b10_spike.rs` 覆盖常用函数一致率。

## 门禁
- `cargo test --workspace` 全通过（含既有 all-green）。
- `cargo check --all-targets` 通过，无新增警告。
- 许可证：ironcalc/ironcalc_base 0.9.1 为 MIT OR Apache-2.0，依赖树新增 approx(MIT/Apache-2.0)、bitcode(MIT/Apache-2.0)、chrono-tz(MIT/Apache-2.0)、glam(MIT/Apache-2.0)、itertools(MIT/Apache-2.0)、libm(MIT)、phf(MIT)、regex-lite(MIT/Apache-2.0)、statrs(MIT)，均属允许列表。
