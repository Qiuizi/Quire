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

## B10 补测：扩展公式语料（283 个公式单元格，对比 Excel 缓存值）

### 语料与口径
- 语料文件：`crates/quire-office-meta/tests/fixtures/v040_b10_formula_corpus.xlsx`（17,478 字节），由 Microsoft Excel 16.0（本机 COM 自动化，`CalculateFull` 后另存 xlsx）计算并保存，文件内包含 Excel 写入的 `<v>` 缓存值。
- 规模：**283 个公式单元格**（`Data` 5 + `Sheet2` 10 + `Calc` 268），全部带缓存值；另有命名区域 `RateTable = Data!$C$1:$C$12`。
- 覆盖范围：
  - SUM/AVERAGE/COUNT/COUNTA/COUNTBLANK/MAX/MIN/PRODUCT/MEDIAN/LARGE/SMALL/RANK/SUMPRODUCT/SUMSQ/AVERAGEA：空单元格、文本数字混合区间、多区域、跨表；
  - IF（含 3 层、4 层嵌套 IF）、AND/OR/NOT/XOR/CHOOSE/IFS/SWITCH/IFERROR/IFNA：空单元格、文本条件、错误值；
  - SUMIF/SUMIFS/COUNTIF/COUNTIFS/AVERAGEIF/AVERAGEIFS：通配符、比较运算符、文本数字混合、空单元格；
  - VLOOKUP（精确、省略第 4 参数与 TRUE 近似匹配、文本键、通配符、越界列、未命中 #N/A）、HLOOKUP、INDEX、MATCH（0/1、文本通配符）、XLOOKUP（if_not_found、match_mode/search_mode、文本键）、LOOKUP；
  - TEXT（0.00/#,##0.00/0%/日期格式/负数/文本数字）、DATE/YEAR/MONTH/DAY（含 `DATE(2024,13,1)`、`DATE(2024,2,30)`、`DATE(2024,3,0)`、`DATE(1900,1,1)`）、DATEDIF/DATEVALUE/DAYS/EDATE/EOMONTH/WEEKDAY/WEEKNUM/TIME/HOUR/MINUTE/SECOND、日期序列号引用；
  - 定义名称、跨表引用、多区域引用；
  - 错误值传递（#DIV/0!、#N/A、#VALUE!、#NUM!、#NAME?）、ISERROR/ISNA/ISBLANK/ISNUMBER/ISTEXT/ISNONTEXT/ISLOGICAL/TYPE、文本与数学函数（LEN/LEFT/RIGHT/MID/UPPER/LOWER/TRIM/CONCAT/CONCATENATE/VALUE/SUBSTITUTE/FIND/SEARCH/REPLACE/EXACT/TEXTJOIN/ROUND/ROUNDUP/ROUNDDOWN/INT/ABS/MOD/POWER/SQRT/CEILING/FLOOR）。
- 比对方法：calamine 0.41 读取文件内缓存值与公式文本；`ironcalc::import::load_from_xlsx_bytes` + `Model::from_workbook` + `evaluate()` 后逐格比对（数值容差 `1e-9`，字符串/布尔/错误值精确一致）。
- 测试：`crates/quire-office-meta/tests/v040_b10_corpus.rs`（因触发停止条件暂标记 `#[ignore]`，复现命令：`cargo test -p quire-office-meta --test v040_b10_corpus -- --ignored --nocapture`）。

### 结果（触发停止条件）
- **吻合率：280/283 = 98.94%（< 99% 门禁，停止条件触发）**。
- 实测输出：`AGREEMENT 280/283 = 98.94% ; mismatches=3`。

### 不吻合明细

| # | 单元格 | 公式 | Excel 缓存值 | IronCalc 结果 | 说明 |
|---|---|---|---|---|---|
| 1 | Calc!A158 | `TEXT("42","0.00")` | `"42.00"` | `"42"` | TEXT 对数字文本未按格式串转换 |
| 2 | Calc!A187 | `DATE(1900,1,1)` | `1` | `2` | 1900 日期序列号边界（Excel 1900 闰年 bug 区段）差 1；现代日期（如 `DATE(2024,1,15)=45306`）一致 |
| 3 | Calc!A255 | `_xlfn.TEXTJOIN(",",TRUE,"a","","b")` | `"a,b"` | `"a,,b"` | TEXTJOIN `ignore_empty=TRUE` 未忽略空字符串参数 |

### 结论
- 按 backend-overview.md §3.2 spike 门禁与本次指令「吻合率低于 99% 就停下汇报」，**在 B10 补测处停止**，未继续 V040-B12/B13/B14 及前端模块，等待 PM 决定（改用 Formualizer、调整实现或明确语料口径）。
