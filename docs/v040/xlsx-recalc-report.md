# V040-B10 XLSX 公式重算（IronCalc）

## Spike（先于实现）
- 依赖 `ironcalc = "=0.9.1"`（MIT OR Apache-2.0，未引入 formualizer 作为依赖；formualizer 0.18.0 仅用于仓库外临时 crate 的对照测试，见下文）。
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
- 测试：`crates/quire-office-meta/tests/v040_b10_corpus.rs`（已移除 `#[ignore]`，进入常规门禁，断言语料恰好 283 格且逐格全部吻合；运行命令：`cargo test -p quire-office-meta --test v040_b10_corpus -- --nocapture`）。

### 修复前结果（触发停止条件）

- **吻合率：280/283 = 98.94%（< 99% 门禁，当时停止并上报）**。
- 实测输出：`AGREEMENT 280/283 = 98.94% ; mismatches=3`。

### 不吻合明细（修复前）

| # | 单元格 | 公式 | Excel 缓存值 | IronCalc 结果 | 说明 |
|---|---|---|---|---|---|
| 1 | Calc!A158 | `TEXT("42","0.00")` | `"42.00"` | `"42"` | TEXT 对数字文本未按格式串转换 |
| 2 | Calc!A187 | `DATE(1900,1,1)` | `1` | `2` | 1900 日期序列号边界（Excel 1900 闰年 bug 区段）差 1；现代日期（如 `DATE(2024,1,15)=45306`）一致 |
| 3 | Calc!A255 | `_xlfn.TEXTJOIN(",",TRUE,"a","","b")` | `"a,b"` | `"a,,b"` | TEXTJOIN `ignore_empty=TRUE` 未忽略空字符串参数 |

### Formualizer 0.18.0 对照（仅仓库外临时 crate，不引入正式依赖）

- 方式：在仓库外独立临时 crate 中引入 `formualizer = "=0.18.0"`（`default-features = false, features = ["xlsx-recalc"]`）与 `calamine = "=0.41.0"`，对同一份 `v040_b10_formula_corpus.xlsx` 调用 `recalculate_xlsx_bytes` 后用 calamine 读取重算结果与文件内 Excel 缓存值逐格比对。未向 Quire 的 `Cargo.toml` / `Cargo.lock` 添加 formualizer。
- 结果：**283/283 = 100.00%，mismatches=0**；重算汇总 `status=ErrorsFound`、evaluated=283、errors=20（与 Excel 缓存错误值一致：`#DIV/0!`×4、`#N/A`×9、`#NAME?`×1、`#NUM!`×1、`#REF!`×2、`#VALUE!`×3），`formula_cells=283 cache_cells_changed=0`。
- 许可证：Formualizer 为 MIT OR Apache-2.0。

### IronCalc 修复（3 处，vendor 到 `third_party/ironcalc`）

- 保留 `ironcalc = "=0.9.1"`。3 处不吻合均源于 IronCalc 内部求值/日期转换，Quire 封装层无法对任意嵌套公式通用修正，因此将 `ironcalc` 0.9.1 与 `ironcalc_base` 0.9.1 原样复制到 `third_party/ironcalc/ironcalc`、`third_party/ironcalc/ironcalc_base`（保留原 `LICENSE-MIT`、`LICENSE-APACHE-2.0`、`THIRD-PARTY-NOTICES.md`），并在根 `Cargo.toml` 增加 `[patch.crates-io]` 指向两目录；仅修改 `ironcalc_base` 的以下 3 处，均以 `Quire patch (V040-B10)` 注释标出，详见 `third_party/ironcalc/README.md` 与仓库根 `THIRD_PARTY.md`：
  1. `src/functions/text/common.rs` `fn_text`：字符串先 `trim()` 再尝试解析为有限 `f64`，成功则按格式串 `format_number`（标量与数组元素均处理），非数字文本原样返回。`TEXT("42","0.00")` → `"42.00"`。
  2. `src/functions/text/common.rs` `fn_textjoin`：`ignore_empty` 为真时，区域与标量分支中的空字符串同样跳过。
  3. `src/formatter/dates.rs` + `src/functions/date_and_time.rs`：改为 Excel 1900 日期体系。`convert_to_serial_number` 对 1900-01-01–1900-02-28（原序列 2–60）减 1，使 1900-01-01=1、1900-02-28=59、1900-03-01=61；`from_excel_date` 对 1–59 以 `1900-01-01 + (days-1)` 映射，60 返回最接近的可表示日期 1900-02-28，≥61 按 `days-2` 映射；`permissive_date_to_serial_number` 的日偏移改为在序列号空间相加（先算归一化月首日序列号再 `+day-1`），自然得到 `DATE(1900,2,29)=60`、`DATE(1900,3,0)=60`、`DATE(1900,1,60)=60`；`date_part_fn` 改用既有的 `excel_serial_to_ymd`，使 `YEAR/MONTH/DAY(60)=(1900,2,29)`（`DAY(60)=29`）。
- 说明：`ironcalc_base` 上游自带单测中有少量用例按旧行为写死（如 `DATE(1900,1,1)=2`、`DAY(60)=28`），这些测试不在 Quire workspace 门禁中编译运行；Quire 侧以门禁测试与语料比对为准。
- 依赖树与 `Cargo.lock`：`ironcalc`/`ironcalc_base` 来源变为本地 path patch，其余依赖不变；未新增第三方 crate（formualizer 仅存在于仓库外临时 crate）。

### 修复后结果

- 实测输出：`AGREEMENT 283/283 = 100.00% ; mismatches=0`。
- `v040_b10_corpus` 测试已移除 `#[ignore]`，作为常规门禁测试运行并通过，要求 **283/283（100%）**。
- 结论：达到 283/283 目标，未触发「修完仍非 100% 或需改动 IronCalc 超过 3 处」的停止条件，继续 V040-B12、B13、B14 及前端工单。
