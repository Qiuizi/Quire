# Quire 纯 Rust PDF 压测样本说明（M1-T5）

本目录只保留样本矩阵说明、标注 JSON 格式与示例标注；**不提交任何版权不明的 PDF 样本**。
样本与标注请放在仓库外或下列已加入 `.gitignore` 的目录中：

```text
assets/bench/samples/     # 压测 PDF 样本（不入库）
assets/bench/labels/      # 每个样本一个 <文件名去扩展名>.json 标注（不入库）
assets/bench/reports/     # 生成的 JSON / Markdown 报告（不入库）
```

## 1. 运行方式

```powershell
# 编译检查示例
cargo check -p quire-pdf --examples

# 冒烟测试（代码生成小 PDF，含 S7 截断 / 随机字节 / 加密，不依赖本地语料）
cargo test -p quire-pdf --test bench_smoke

# 正式压测（样本不全时用已有样本运行，报告会列出缺失类别）
cargo run -p quire-pdf --release --example pdf_bench -- `
  --samples assets/bench/samples `
  --labels  assets/bench/labels `
  --out     assets/bench/reports/quire-pdf-bench.json `
  --markdown assets/bench/reports/quire-pdf-bench.md
```

`pdf_bench` 不经过 Tauri，直接调用 `PdfEngine` / `PdfDoc` / `RenderPool`。
文件超过 `max_file_bytes`（默认 512 MiB）时与快照池一致：先看 metadata 直接返回
`FILE_TOO_LARGE`，不把文件内容读入内存。

## 2. 样本矩阵（S1–S8）

| 类别 | 说明 | 最低要求 |
|---|---|---|
| S1 | 中文双栏论文（正文、公式、脚注、参考文献） | ≥ 3 份 |
| S2 | 特殊 / 内嵌 / 未内嵌 CJK 字体：宋体、仿宋、楷体、思源黑体、CIDFontType0/2、GBK/GB18030 | ≥ 1 份竖排古籍或红头公文 |
| S3 | 多级书签教材：含 UTF-16BE BOM 标题、PDFDocEncoding、3 层以上嵌套、空目标或命名目标 | ≥ 3 份 |
| S4 | 超大扫描件 / 图册 150–400 MiB；另 1 份 > 512 MiB 应返回 `FILE_TOO_LARGE` | ≥ 1 份超大 + 1 份超限 |
| S5 | CAD 超高分辨率矢量图纸：海量路径、透明度、渐变 | ≥ 1 份 |
| S6 | 扫描件 + 隐藏 OCR 文本层 | ≥ 2 份 |
| S7 | 需要密码加密（`UNSUPPORTED_FORMAT` + `reason: encrypted`）、仅权限限制空密码可打开、截断 PDF 与随机字节（`PARSE_FAILED`） | 各 ≥ 1 份 |
| S8 | 4–8 标签并发快速翻页 / 缩放 / 关闭（由外部脚本或多标签驱动，用于人工复验） | — |

命名建议：`S1-001.pdf`、`S1-002.pdf` …；类别优先取标注 JSON 的 `category`，缺省从文件名前缀
`S1`–`S8` 推断，否则记为 `unclassified`。标注文件缺失时该样本仍会跑渲染性能，但文本 / 阅读顺序 /
大纲准确率记为 `notMeasured` 并在报告备注中说明。

## 3. 标注 JSON 格式

每个样本对应 `labels/<样本文件名去扩展名>.json`，字段为 camelCase，均可选（数组缺省为空）：

```json
{
  "sampleId": "S1-001",
  "category": "S1",
  "expectedText": ["第一页全文（去空白后按字符比较）", "第二页全文"],
  "expectedReadingOrder": [
    ["第一页第一段开头", "第一页第二段开头"],
    ["第二页第一段开头"]
  ],
  "expectedOutline": [
    { "title": "第一章 绪论", "level": 1, "page": 0 },
    { "title": "1.1 研究背景", "level": 2, "page": 0 },
    { "title": "第二章 方法", "level": 1, "page": 3 }
  ],
  "expectedError": null,
  "expectedErrorReason": null,
  "notes": "可选备注，不参与判定"
}
```

- `expectedText`：按页（0 基）的期望文本。比较前双方统一做 Unicode NFKC 归一化并去除所有空白，
  按字符级 Levenshtein 计算 `1 - 距离 / 标注长度`；标注为空且提取为空记 `1.0`，不 panic。
- `expectedReadingOrder`：按页的段落顺序；每段在提取出的 `plainText`（NFKC + 去空白）中按顺序
  查找，命中比例按期望段落数加权。
- `expectedOutline`：期望大纲（先序），`level` 从 1 开始，`page` 为 0 基页码；`page: null` 表示
  期望目标无法解析。标题准确率使用顺序保持的 LCS 除以较长序列长度；层级必须与展开后的每一项
  完全一致；跳转页码按位置比较。
- `expectedError`：用于 S7（加密 / 截断 / 随机字节）与 S4（`FILE_TOO_LARGE`）等预期错误样本，
  取值为 10 个错误码之一。`expectedErrorReason` 可选（如 `"encrypted"`），仅作记录。
  仅权限限制但空密码可打开的 PDF 不写 `expectedError`（或写 `"OK"`）。
- 未加密、可正常打开的样本不要写 `expectedError`；若写了但实际打开成功会判为不匹配。

## 4. 报告字段与判定阈值

`quire-pdf-bench.json` 顶层字段：`schemaVersion`、`generatedAtUnixSecs`、`engine`
（固定 `"hayro-lopdf"`）、`buildMode`（`debug` / `release`）、`environment`（os / arch / cpu /
totalMemoryBytes / processRssBytes）、`samplesDir`、`labelsDir`、`mainThreadBlock`
（纯后端压测无法测量，固定 `"notMeasured"`，不填 0）、`samples`、`coveredCategories`、
`missingCategories`、`summary`、`overall`（`conclusion` + `reasons`）、`notes`。

每个样本（`samples[]`）字段：`sampleId`、`category`、`engine`、`file`、`sizeBytes`、`status`
（`ok` / `expectedError` / `error` / `panic`）、`errorCode`、`errorReason`、`errorMessage`、
`expectedError`、`expectedErrorMatched`、`handledAsExpected`、`panicCount`、`pageCount`、
`perPageRenderMs`、`firstScreenMs`、`cacheHitTurnP95Ms`、`peakMemoryBytes`、
`memoryGrowthRatio200Turns`、`textAccuracy`、`readingOrderAccuracy`、`unmappedGlyphRatio`、
`outlineTitleAccuracy`、`outlineLevelsCorrect`、`outlineJumpPageAccuracy`、`schemeATotalMs`
（方案 A：每页直接调用 `PdfDoc::render`，每次新建 `RenderCache`）、`schemeBTotalMs`
（方案 B：`RenderPool` 会话复用 + 位图 LRU）、`hayroSessionRebuilds`、`elapsedMs`、`verdicts`、`notes`。

判定档位为 `Pass` / `Watch` / `Fallback` / `notMeasured`：

| 指标 | Pass | Watch | Fallback |
|---|---|---|---|
| 首屏渲染耗时 | p50 ≤ 300ms 且 p95 ≤ 800ms | 其余且 p95 ≤ 1500ms | p95 > 1500ms 或任一首屏 > 3000ms |
| 缓存命中翻页耗时 | p95 ≤ 50ms | p95 ≤ 150ms | p95 > 150ms |
| 峰值内存（S4） | ≤ 快照字节×2 + 1GiB | 超出但稳定 | 持续增长 |
| 连续翻页 200 次内存增长 | ≤ 10% | ≤ 25% | > 25% |
| 文本字符准确率 | ≥ 98% | ≥ 95% | < 95% |
| 阅读顺序正确率 | ≥ 95% | ≥ 90% | < 90% |
| 无法映射字形比例 | ≤ 1% | ≤ 5% | > 5% |
| 大纲标题 + 层级 | ≥ 98% 且层级正确 | ≥ 95% 且层级正确 | < 95% 或层级错乱 |
| 大纲跳转页码正确率 | ≥ 99% | ≥ 97% | < 97% |
| panic 泄漏 | 0 次 | — | ≥ 1 次 |
| S7 畸形文件处理 | 全部返回明确错误码且不挂起 | — | 否则 |

总体结论 `overall.conclusion`：

- `Go`：无崩溃无卡死；性能与内存全部 Pass 或仅 Watch；文本、阅读顺序、大纲均 Pass；S7 正确。
- `局部兜底`：仅文本 95–98% 未达 Pass（继续用 lopdf 文本兜底），或仅大纲未达 Pass（改进
  `get_toc` 后处理），均不引入 PDFium。
- `建议评估 PDFium`：常见中文样本首屏 p95 > 1500ms 或 S5 频繁 `RENDER_TIMEOUT`、lopdf 兜底后
  文本仍 < 95% 或无法映射字形 > 5%、不可捕获崩溃 / panic 泄漏、内存持续增长或畸形文件卡死。
  PDFium 代价：Windows x64 约 7.5 MiB `pdfium.dll`，非线程安全需全局锁串行化。

`summary` 中同时给出全部指标的汇总值、各指标判定 `verdicts`、方案 A/B 总耗时、
`hayroSessionRebuilds` 与 `panicCount`。