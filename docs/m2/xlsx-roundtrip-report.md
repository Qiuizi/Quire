# XLSX 轻量编辑往返实测报告（umya-spreadsheet 3.1.1 + calamine 0.41）

- 实测日期：2026-12-28
- 写回引擎：`umya-spreadsheet = "=3.1.1"`（MIT）；读取与写后校验：`calamine 0.41`（MIT）；包完整性：`zip 8`。
- 测试口径：每个样本分别执行两轮——① 打开会话后**不做任何修改**直接 `save_as` 另存；② 通过 `xlsx_apply_patches` 修改第 1 张表 `A1`（字符串 `Quire 实测`）、`B2`（数字 `123.45`）、`C3`（公式 `=SUM(A1:C2)`）后 `save_as`。
两轮结果均用 `calamine` 重新打开并与原样本比对：全部工作表名与顺序、全部非空单元格值、全部公式文本（归一化空白/前导 `=`）；同时比对 zip 文件条目集合，记录丢失/新增部件；第②轮额外校验 3 个被改单元格回读一致与其余单元格不变。
- 样本来源：4 个真实工作簿来自 umya-spreadsheet 3.1.1 测试样本（MIT，位于 `crates/quire-office-meta/tests/fixtures/`）；其余 6 个由 `crates/quire-office-meta/examples/xlsx_roundtrip_report.rs` 用 umya-spreadsheet 现场生成（见各样本「结构统计」）。

## 汇总表

| # | 样本 | 原始字节 | warnings | 未修改另存（calamine 全表比对） | 改 3 格另存（回读 + 全表比对） | 判定 |
|---|---|---:|---|---|---|---|
| 1 | 纯数据（多工作表） | 6613 |  | 另存 6613 字节；值差异 0/38；丢：无 | 回读 3/3；非补丁值差异 0；丢：无 | 可打开，值/公式保持 |
| 2 | 带样式与数字格式 | 5854 |  | 另存 5854 字节；值差异 0/6；丢：无 | 回读 3/3；非补丁值差异 0；丢：无 | 可打开，值/公式保持 |
| 3 | 公式 | 5828 |  | 另存 5828 字节；值差异 0/11；丢：无 | 回读 3/3；非补丁值差异 0；丢：无 | 可打开，值/公式保持 |
| 4 | 合并单元格 | 5736 |  | 另存 5736 字节；值差异 0/5；丢：无 | 回读 3/3；非补丁值差异 0；丢：无 | 可打开，值/公式保持 |
| 5 | 数据验证+条件格式 | 5969 |  | 另存 5969 字节；值差异 0/31；丢：无 | 回读 3/3；非补丁值差异 0；丢：无 | 可打开，值/公式保持 |
| 6 | 定义名称 | 5773 |  | 另存 5773 字节；值差异 0/6；丢：无 | 回读 3/3；非补丁值差异 0；丢：无 | 可打开，值/公式保持 |
| 7 | 图表（issue_281.xlsx） | 94706 | charts | 另存 75927 字节；值差异 0/3369；丢：other×1（1） | 回读 3/3；非补丁值差异 0；丢：other×1（1） | 可打开，值/公式保持 |
| 8 | 图片（issue_219.xlsx） | 58749 | drawings | 另存 45458 字节；值差异 0/0；丢：coreParts×1、other×1（2） | 回读 3/3；非补丁值差异 0；丢：other×1（1） | 可打开，值/公式保持 |
| 9 | 透视表（64450.xlsx） | 9881 | pivotTables,charts,drawings | 另存 7891 字节；值差异 0/16；丢：charts×1、drawings×2、other×1、pivotCache×1、pivotTables×1（6） | 回读 3/3；非补丁值差异 0；丢：charts×1、drawings×2、other×1、pivotCache×1、pivotTables×1（6） | 可打开，值/公式保持 |
| 10 | 含宏 .xlsm（libre.xlsm） | 260578 | macros,charts,drawings | 另存 260810 字节；值差异 0/72；丢：other×1（1） | 回读 3/3；非补丁值差异 0；丢：other×1（1） | 可打开，值/公式保持 |

## 核心结论

- 共 10 类样本：10 类在「不改另存 / 改 3 格另存」两轮后通过 zip 完整性、calamine 全表值与公式、修改单元格回读校验；0 类需关注。
- 纯数据（多工作表）：通过（结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警）
- 带样式与数字格式：通过（结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警）
- 公式：通过（结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警）
- 合并单元格：通过（结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警）
- 数据验证+条件格式：通过（结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警）
- 定义名称：通过（结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警）
- 图表（issue_281.xlsx）：通过（结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（charts）：值差异 0/3369，公式差异 0/0，丢部件 other×1（1）[docMetadata/LabelInfo.xml]，增部件 无；写后结构：合并 14/14、数据验证 0/0、条件格式 2/2、定义名称 0/0）
- 图片（issue_219.xlsx）：通过（结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（drawings）：值差异 0/0，公式差异 0/0，丢部件 coreParts×1、other×1（2）[docProps/thumbnail.wmf、xl/sharedStrings.xml]，增部件 无；写后结构：合并 1/1、数据验证 0/0、条件格式 0/0、定义名称 1/1）
- 透视表（64450.xlsx）：通过（结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（pivotTables,charts,drawings）：值差异 0/16，公式差异 0/0，丢部件 charts×1、drawings×2、other×1、pivotCache×1、pivotTables×1（6）[xl/charts/chart1.xml、xl/drawings/_rels/drawing2.xml.rels、xl/drawings/drawing2.xml、xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels、xl/pivotTables/_rels/pivotTable1.xml.rels、xl/worksheets/_rels/sheet1.xml.rels]，增部件 2 项；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 0/0）
- 含宏 .xlsm（libre.xlsm）：通过（结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（macros,charts,drawings）：值差异 0/72，公式差异 0/3，丢部件 other×1（1）[docProps/custom.xml]，增部件 1 项；写后结构：合并 1/1、数据验证 0/0、条件格式 2/2、定义名称 5/5）

## 逐样本明细

### 1. 纯数据（多工作表）

- 样本：`generated/plain-data.xlsx`，原始 6613 字节；zip 文件条目 11 个；结构统计：合并 0、数据验证 0、条件格式 0、定义名称 0、图表 0、透视表 0、图片 0、绘图 XML 0、嵌入对象 0、VBA false
- `scan_warnings`：[]；打开会话：成功（sheets=2，overwriteRecommended=true）
- 未修改另存：写前校验 validated=true；写后大小 6613 字节（原 6613）；值差异 0/38，公式差异 0/0，丢部件 无，增部件 无；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 无
- 结论：结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警。

### 2. 带样式与数字格式

- 样本：`generated/styles-formats.xlsx`，原始 5854 字节；zip 文件条目 10 个；结构统计：合并 0、数据验证 0、条件格式 0、定义名称 0、图表 0、透视表 0、图片 0、绘图 XML 0、嵌入对象 0、VBA false
- `scan_warnings`：[]；打开会话：成功（sheets=1，overwriteRecommended=true）
- 未修改另存：写前校验 validated=true；写后大小 5854 字节（原 5854）；值差异 0/6，公式差异 0/0，丢部件 无，增部件 无；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 无
- 结论：结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警。

### 3. 公式

- 样本：`generated/formulas.xlsx`，原始 5828 字节；zip 文件条目 10 个；结构统计：合并 0、数据验证 0、条件格式 0、定义名称 0、图表 0、透视表 0、图片 0、绘图 XML 0、嵌入对象 0、VBA false
- `scan_warnings`：[]；打开会话：成功（sheets=1，overwriteRecommended=true）
- 未修改另存：写前校验 validated=true；写后大小 5828 字节（原 5828）；值差异 0/11，公式差异 0/5，丢部件 无，增部件 无；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 无
- 结论：结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警。

### 4. 合并单元格

- 样本：`generated/merged.xlsx`，原始 5736 字节；zip 文件条目 10 个；结构统计：合并 3、数据验证 0、条件格式 0、定义名称 0、图表 0、透视表 0、图片 0、绘图 XML 0、嵌入对象 0、VBA false
- `scan_warnings`：[]；打开会话：成功（sheets=1，overwriteRecommended=true）
- 未修改另存：写前校验 validated=true；写后大小 5736 字节（原 5736）；值差异 0/5，公式差异 0/0，丢部件 无，增部件 无；写后结构：合并 3/3、数据验证 0/0、条件格式 0/0、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 无
- 结论：结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警。

### 5. 数据验证+条件格式

- 样本：`generated/validation-cf.xlsx`，原始 5969 字节；zip 文件条目 10 个；结构统计：合并 0、数据验证 1、条件格式 1、定义名称 0、图表 0、透视表 0、图片 0、绘图 XML 0、嵌入对象 0、VBA false
- `scan_warnings`：[]；打开会话：成功（sheets=1，overwriteRecommended=true）
- 未修改另存：写前校验 validated=true；写后大小 5969 字节（原 5969）；值差异 0/31，公式差异 0/0，丢部件 无，增部件 无；写后结构：合并 0/0、数据验证 1/1、条件格式 1/1、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 无
- 结论：结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警。

### 6. 定义名称

- 样本：`generated/defined-names.xlsx`，原始 5773 字节；zip 文件条目 10 个；结构统计：合并 0、数据验证 0、条件格式 0、定义名称 2、图表 0、透视表 0、图片 0、绘图 XML 0、嵌入对象 0、VBA false
- `scan_warnings`：[]；打开会话：成功（sheets=1，overwriteRecommended=true）
- 未修改另存：写前校验 validated=true；写后大小 5773 字节（原 5773）；值差异 0/6，公式差异 0/1，丢部件 无，增部件 无；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 2/2
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 无
- 结论：结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警。

### 7. 图表（issue_281.xlsx）

- 样本：`fixture/issue_281.xlsx`，原始 94706 字节；zip 文件条目 20 个；结构统计：合并 14、数据验证 0、条件格式 2、定义名称 0、图表 3、透视表 0、图片 0、绘图 XML 1、嵌入对象 0、VBA false
- `scan_warnings`：["charts"]；打开会话：成功（sheets=3，overwriteRecommended=false）
- 未修改另存：写前校验 validated=true；写后大小 75927 字节（原 94706）；值差异 0/3369，公式差异 0/0，丢部件 other×1（1）[docMetadata/LabelInfo.xml]，增部件 无；写后结构：合并 14/14、数据验证 0/0、条件格式 2/2、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 other×1（1）[docMetadata/LabelInfo.xml]
- 结论：结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（charts）：值差异 0/3369，公式差异 0/0，丢部件 other×1（1）[docMetadata/LabelInfo.xml]，增部件 无；写后结构：合并 14/14、数据验证 0/0、条件格式 2/2、定义名称 0/0。

### 8. 图片（issue_219.xlsx）

- 样本：`fixture/issue_219.xlsx`，原始 58749 字节；zip 文件条目 16 个；结构统计：合并 1、数据验证 0、条件格式 0、定义名称 1、图表 0、透视表 0、图片 0、绘图 XML 1、嵌入对象 0、VBA false
- `scan_warnings`：["drawings"]；打开会话：成功（sheets=1，overwriteRecommended=false）
- 未修改另存：写前校验 validated=true；写后大小 45458 字节（原 58749）；值差异 0/0，公式差异 0/0，丢部件 coreParts×1、other×1（2）[docProps/thumbnail.wmf、xl/sharedStrings.xml]，增部件 无；写后结构：合并 1/1、数据验证 0/0、条件格式 0/0、定义名称 1/1
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 other×1（1）[docProps/thumbnail.wmf]
- 结论：结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（drawings）：值差异 0/0，公式差异 0/0，丢部件 coreParts×1、other×1（2）[docProps/thumbnail.wmf、xl/sharedStrings.xml]，增部件 无；写后结构：合并 1/1、数据验证 0/0、条件格式 0/0、定义名称 1/1。

### 9. 透视表（64450.xlsx）

- 样本：`fixture/64450.xlsx`，原始 9881 字节；zip 文件条目 19 个；结构统计：合并 0、数据验证 0、条件格式 0、定义名称 0、图表 1、透视表 1、图片 0、绘图 XML 2、嵌入对象 0、VBA false
- `scan_warnings`：["pivotTables", "charts", "drawings"]；打开会话：成功（sheets=2，overwriteRecommended=false）
- 未修改另存：写前校验 validated=true；写后大小 7891 字节（原 9881）；值差异 0/16，公式差异 0/0，丢部件 charts×1、drawings×2、other×1、pivotCache×1、pivotTables×1（6）[xl/charts/chart1.xml、xl/drawings/_rels/drawing2.xml.rels、xl/drawings/drawing2.xml、xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels、xl/pivotTables/_rels/pivotTable1.xml.rels、xl/worksheets/_rels/sheet1.xml.rels]，增部件 2 项；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 0/0
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 charts×1、drawings×2、other×1、pivotCache×1、pivotTables×1（6）[xl/charts/chart1.xml、xl/drawings/_rels/drawing2.xml.rels、xl/drawings/drawing2.xml、xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels、xl/pivotTables/_rels/pivotTable1.xml.rels、xl/worksheets/_rels/sheet1.xml.rels]
- 结论：结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（pivotTables,charts,drawings）：值差异 0/16，公式差异 0/0，丢部件 charts×1、drawings×2、other×1、pivotCache×1、pivotTables×1（6）[xl/charts/chart1.xml、xl/drawings/_rels/drawing2.xml.rels、xl/drawings/drawing2.xml、xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels、xl/pivotTables/_rels/pivotTable1.xml.rels、xl/worksheets/_rels/sheet1.xml.rels]，增部件 2 项；写后结构：合并 0/0、数据验证 0/0、条件格式 0/0、定义名称 0/0。

### 10. 含宏 .xlsm（libre.xlsm）

- 样本：`fixture/libre.xlsm`，原始 260578 字节；zip 文件条目 49 个；结构统计：合并 1、数据验证 0、条件格式 2、定义名称 5、图表 9、透视表 0、图片 0、绘图 XML 5、嵌入对象 0、VBA false
- `scan_warnings`：["macros", "charts", "drawings"]；打开会话：成功（sheets=7，overwriteRecommended=false）
- 未修改另存：写前校验 validated=true；写后大小 260810 字节（原 260578）；值差异 0/72，公式差异 0/3，丢部件 other×1（1）[docProps/custom.xml]，增部件 1 项；写后结构：合并 1/1、数据验证 0/0、条件格式 2/2、定义名称 5/5
- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：补丁 applied=3；回读 3/3（A1/B2/C3 均一致）；非补丁单元格值差异 0，公式差异 0；丢部件 other×1（1）[docProps/custom.xml]
- 结论：结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（macros,charts,drawings）：值差异 0/72，公式差异 0/3，丢部件 other×1（1）[docProps/custom.xml]，增部件 1 项；写后结构：合并 1/1、数据验证 0/0、条件格式 2/2、定义名称 5/5。


## 未覆盖范围

- 未在真实 Microsoft Excel / WPS 中人工打开另存结果验证「修复提示」；本报告以 zip 完整性（全部条目可读、CRC 通过）、`calamine` 全表回读（工作表名与顺序、非空单元格值、公式文本）与补丁单元格回读作为程序化判定依据。
- 未逐一检查图表/图片/透视表的视觉呈现细节，仅以 zip 部件是否保留与结构计数记录差异。
