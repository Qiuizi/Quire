# V040-B5 DOCX 列表

## 改动
- 新增 `crates/quire-office-meta/src/docx_edit/numbering.rs`：解析 `word/numbering.xml`（abstractNum/num、lvl numFmt、max 编号），`ensure_num` 复用已有 bullet/decimal 定义或新建 abstractNum（9 级）与 num（restart 时新建带 `w:lvlOverride/w:startOverride` 的 num），`ensure_numbering_registered` 补齐 rels 的 numbering 关系与 `[Content_Types].xml` 的 Override，`parse_num_pr` 解析段落 `w:numPr`。
- `mod.rs`：`DocxPatch` 新增 `SetList { paragraphIndexes, baseTextHashes, listKind, numberingMode? }`、`ChangeListLevel { paragraphIndexes, baseTextHashes, delta }`；`DocxBlock` 新增 `list: { numId, level, listKind } | null`；新增 `DocxListInfo`、`paragraph_indexes()/is_multi()`。
- `parse.rs`：`parse_document_full` 携带 numbering/rels 解析；段落 `w:numPr` 输出列表信息；hyperlink 书签等解析同时在此实现（B6 复用）。
- `patch.rs`：`DocxState { xml, rels, numbering, content_types }` 状态级补丁 `apply_patch_to_state`：
  - `SetList`：整批校验长度（不等 → INVALID_ARGUMENT）、只读节点、hash（不匹配 → CONFLICT 整批不写）；`none` 删除 `w:numPr` 保留其他段落属性；写入 `w:numPr/w:ilvl,w:numId` 按 pPr 顺序（pStyle 之后、spacing/ind/jc 之前）；`restart` 新建带 startOverride 的 num；无 numbering.xml 时新建并登记 rels 与 Content_Types；
  - `ChangeListLevel`：非列表段落 → `INVALID_ARGUMENT reason=notListParagraph`；越界 0–8 不修改并告警 `listLevelLimit`；保留原 numId 只改 ilvl。
- `package.rs`：`validate_package` 回读使用 numbering/rels 完整解析并比较 `list`；新增校验：每个 numPr/numId 指向 numbering.xml 中存在的 num，且 numbering.xml 已在 `[Content_Types].xml` 与 rels 登记。
- `session.rs`：会话保存 `rels/numbering/content_types` 的原值/当前值；`apply_patches` 走状态级补丁并在回读中刷新 blocks/bookmarks；另存时按与原包差异推导 `AllowedChanges`（document 始终允许；rels/numbering/content_types 变更时允许替换或末尾新增），未变更部件仍原始压缩字节透传；`draft_get` 遇到无法解析的旧草稿（未知补丁类型等）按无草稿返回 `None`。
- 测试 `crates/quire-office-meta/tests/m3_docx_edit.rs`：新增 `v040_b5_list_roundtrip_and_validation`（长度不等/非列表 changeListLevel/冲突回滚、bullet 设置与升级/越界 warning、另存 zip 顺序与原条目一致、重新打开列表属性保留、numbering+restart 生成 startOverride 与登记、取消列表）与 `v040_b5_unknown_patch_draft_reads_as_none`。

## 门禁
- `cargo test --workspace`：通过，0 失败。
- `cargo check --all-targets`：通过，无新增警告。