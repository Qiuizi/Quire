# PDF 批注写回验收记录（M3-T2）

记录时间：2026-12-28（本机 Windows，仅记录实际执行结果）

## 已实测

| 项 | 结果 |
|---|---|
| 四类注释映射 | highlight → `/Highlight`、underline → `/Underline`、strikeout → `/StrikeOut`、note → `/Text`；area 跳过并返回 `areaNotSupported` + warning `areaSkipped` |
| 外观流 `/AP /N` | 标记类注释生成 Form XObject（Highlight 使用 `/BM /Multiply`、`ca/CA 0.4`；Underline/StrikeOut 线段）；Text 不生成 `/AP` |
| 编码 | `/Contents`、`/T` 写入 UTF-16BE BOM（`FE FF`）十六进制字符串；`/NM (quire-ann-<id>)`；`/F 4`；`/M D:YYYYMMDDHHmmSSZ` |
| 坐标换算 | Rotate 0 与 90 + CropBox 不等于 MediaBox 的 PDF 通过 lopdf 回读断言 `/Rect`、`/QuadPoints`（左上、右上、左下、右下） |
| 幂等 | 同一批注集合连续导出 3 次，`quire-ann-` 注释数量恒为 4；再次应用 `removedPrevious = 4` |
| 第三方保护 | 预置 `/NM (acrobat-note-1)` 第三方注释在导出后对象及内容不变，统计 `preservedThirdParty = 1` |
| 守卫 | 加密 PDF 返回 `UNSUPPORTED_FORMAT`（reason `encrypted`）；显式 `/ByteRange` 签名样本 inspect 返回 `signed`、允许导出且导出结果带 warning `signed`；不注册 `pdf_annotations_overwrite` |
| 写后校验 | lopdf 重新打开校验页数、Quire 注释数、第三方数；hayro 渲染首页/末页/含注释页（抽检上限 10）通过 |
| 原文件保护 | 导出后原 PDF 字节不变；目标已存在且未允许覆盖返回 `TARGET_EXISTS`；目标指向原文件返回 `INVALID_ARGUMENT`；未知 `requestId` 取消返回 `cancelled = false` |

## 测试命令

- `cargo test -p quire-pdf --test m3_pdf_annot`：2 passed
- `cargo test -p quire --lib tests_m3_t2`：1 passed

## 未覆盖（需人工补测）

- G1 三端实机矩阵（Acrobat Reader、WPS、macOS Preview）未在本机环境执行，未记录为通过。
- `/Rotate 180 / 270`、继承式 CropBox/MediaBox 的样本未单独实测（当前算法实现四种角度，仅 0/90 有自动化断言）。