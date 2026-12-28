# XLSX 往返实测样本

本目录样本仅用于 `docs/m2/xlsx-roundtrip-report.md` 的 `umya-spreadsheet 3.1.1` 写回往返实测：

- `issue_281.xlsx`：含多张图表与绘图的真实工作簿（来自 umya-spreadsheet 3.1.1 测试样本，MIT）。
- `issue_219.xlsx`：含嵌入图片与绘图的真实工作簿（同上）。
- `64450.xlsx`：含透视表、图表与绘图的真实工作簿（同上）。
- `libre.xlsm`：含 VBA 宏、图表、图片的真实启用宏工作簿（同上）。

其余（纯数据、样式与数字格式、公式、合并单元格、数据验证/条件格式/定义名称）由
`crates/quire-office-meta/examples/xlsx_roundtrip_report.rs` 在运行时用 umya-spreadsheet 现场生成。