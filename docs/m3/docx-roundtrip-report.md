# Quire M3-T3 DOCX 局部节点改写 Roundtrip 实测报告

- 日期：2026-12-28
- 范围：`crates/quire-office-meta/src/docx_edit/*`、`src-tauri/src/commands_m3_docx_edit.rs`
- 实测命令与结果（本机真实执行）：
  - `cargo test -p quire-office-meta --test m3_docx_edit`：6 passed，0 failed
  - `cargo test -p quire --lib tests_m3_docx_edit`：2 passed，0 failed
- 依赖：零新增 crate（复用现有 `zip`、`quick-xml`、`tempfile`、`blake3`、`serde`/`serde_json`，未引入 `docx-rs`）。

## 程序化样本集与实测结果

| 样本 | 条目数（构造） | 覆盖测试 | 未改条目压缩字节透传 | 备注 |
|---|---:|---|---|---|
| 纯正文 + 标题样式 + 表格单元格 + 图片 drawing + 超链接 + 混合 run | 9 | `parse_blocks_matches_m2_paragraph_index_and_metadata`、`roundtrip_save_as_preserves_raw_zip_entries_and_patch_semantics` | 通过（除 `word/document.xml` 外 8 个条目 `by_index_raw` 逐字节相等） | 8 个 `w:p` 的 `paragraphIndex` 与 M2 `DocxAnchor`/正文单元逐段一致；另存后重新打开回读一致 |
| 纯正文 2 段（Tauri 命令链路） | 3 | `tests_m3_docx_edit::docx_edit_flow_via_commands`、`docx_overwrite_via_commands_backup_and_conflict` | 通过（保存后重新打开 / 磁盘指纹校验） | 走 `open_document_impl` + `docx_edit_open_impl` 等 9 命令底层实现 |
| 修订 `w:ins` | 9 | `complex_nodes_and_feature_risks_and_track_revisions` | 未执行另存（只读） | 补丁返回 `DOCX_READ_ONLY_NODE` |
| 公式 `m:oMath` | 9 | 同上 | 未执行另存（只读） | 补丁返回 `DOCX_READ_ONLY_NODE` |
| 域 `w:fldSimple` | 9 | 同上 | 未执行另存（只读） | 补丁返回 `DOCX_READ_ONLY_NODE` |
| 内容控件 `w:sdt` | 9 | 同上 | 未执行另存（只读） | 补丁返回 `DOCX_READ_ONLY_NODE` |
| 书签 `w:bookmarkStart/End` | 9 | 同上 | 未执行另存（只读） | 补丁返回 `DOCX_READ_ONLY_NODE` |
| `.docm` + `word/vbaProject.bin` | 10 | 同上 | 未执行另存 | `overwriteAllowed=false`，`warnings` 含 `docm`、`macro`；`docx_overwrite` 返回 `DOCX_FEATURE_RISK` |
| `_xmlsignatures/sig1.xml` | 10 | 同上 | 未执行另存 | `overwriteAllowed=false`，`warnings` 含 `digitalSignature`；`docx_overwrite` 返回 `DOCX_FEATURE_RISK` |
| `settings.xml` 含 `<w:trackRevisions/>` | 9 | 同上 | 未执行另存 | `editable=false`、`readOnlyReason="trackRevisions"`，整篇段落只读 |

> 注：编号列表 `numbering.xml` 与前三个样本一并纳入“未改条目原压缩字节逐字节透传”断言（`word/numbering.xml` 在 8 个未改条目之中）；页眉/页脚条目 `word/header1.xml`、`word/footer1.xml` 同样在原字节透传断言内。

## 补丁、原子性与安全门实测

- 5 种补丁：`replaceText`（保留首个文本 run 的 `w:rPr`、清空其余 run 文本、`mixedRunsCollapsed` 告警）、`setRunStyle`、`setRunFormat`（`b/i/u/strike/rFonts/sz+szCs/color`）、`setParagraphStyle`、`setParagraphFormat` 均在 `roundtrip_save_as_preserves_raw_zip_entries_and_patch_semantics` 中回读断言通过。
- 批量原子性：第 1 条合法、第 2 条 `baseTextHash` 失配 → 返回 `CONFLICT`，第 1 条被回滚，会话段落仍为原文。
- 非法补丁：越界段落 / 不存在样式 / 非法颜色均为 `INVALID_ARGUMENT`；只读段落为 `DOCX_READ_ONLY_NODE`。
- 写前安全门：`validate_package` 篡改未改条目（header）构造包被拒绝为 `DOCX_VALIDATION_FAILED`；正常另存另在内部通过完整包校验（条目数/顺序、未改条目 raw 字节、`[Content_Types].xml` 与 rels、XML 良构与关系引用、回读 blocks 与 expected 一致）。
- 另存为：已存在目标（`overwriteExisting=false`）返回 `TARGET_EXISTS`；另存到原路径返回 `INVALID_ARGUMENT`。
- 覆盖：指纹不符返回 `CONFLICT`；未 `acknowledgeWarnings` 返回 `DOCX_FEATURE_RISK`；确认后先备份到 `<app_data_dir>/backups/<doc_key>/*.bak`（备份内容与原磁盘字节一致）再原子替换，成功后原草稿自动清理。
- 草稿：`docx_draft_put/get/delete` 使用 `<app_data_dir>/drafts/<doc_key>.docx-draft.json` 原子写；源文件字节变化后 `stale=true`；删除幂等。
- 会话：最多 4 个会话；关闭后再次读块/关闭返回 `NOT_FOUND`。

## Word / WPS 人工复核表（留空，未执行）

| 样本 / 输出 | Microsoft Word 打开 | WPS 打开 | 复核人 | 日期 |
|---|---|---|---|---|
| 纯正文样本另存输出 `out.docx` | 未复核 | 未复核 | — | — |
| 纯正文样本覆盖输出 | 未复核 | 未复核 | — | — |

## 未覆盖 / 已知边界

- 仅以程序化 zip + `quick-xml` 回读断言验证，未在真实 Microsoft Word / WPS 中打开人工复核（上表留空，不编造）。
- 读取 `word/document.xml` 局部重写测试样本为 UTF-8 无 BOM 的 OOXML；含 `mc:AlternateContent`、复杂嵌套表格、真实 Word 生成的大型文档未做样本覆盖。
- 图像媒体的 `r:embed` 关系未纳入 `validate_relationships` 校验（当前仅校验 `r:id` 引用子集）。
- 按 D2 锁定，不做列表/超链接/页边距/节结构（`w:sectPr`）编辑；含复杂节点段落一律只读。