# V040-B11 保存写回重算缓存值

- `crates/quire-office-meta/src/xlsx_edit/recalc.rs` 新增 `sync_recalc_to_book`：保存前将状态为 `recalculated` 的公式格结果经 umya `set_formula_result_number/string/bool/error` 写入对应单元格缓存；不支持函数与循环引用保留原缓存；公式文本不变；不写 fullCalcOnLoad/calcChain。
- `save.rs` 的 `write_validated_temp_impl` 在写出前调用 `sync_recalc_to_book`，并同步更新 `baseline_samples` 对应项，保证写后 calamine 回读校验一致。
- 测试 `v040_b11_save_writes_cached_values_and_keeps_formulas`：重算后改 A1 使 B1=45，save_as 后 calamine 回读 B1=Float(45.0)，sheet XML 保留 `SUM(A1:A2)` 公式文本。
- 门禁：cargo test --workspace 全通过；cargo check --all-targets 无新增警告。
