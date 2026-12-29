# V040-B6 DOCX 超链接

## 改动
- `mod.rs`：`DocxBlock` 新增 `hyperlinks: { charStart, charEnd, target }[]`；新增 `DocxHyperlink`、`DocxBookmark`、`DocxHyperlinkTarget`（`external { url } | anchor { bookmark }`）；`DocxPatch` 新增 `SetHyperlink` 与 `RemoveHyperlink`。
- `parse.rs`：`parse_document_full` 解析 `w:hyperlink`（r:id 通过 rels 解析为 URL，w:anchor 解析书签名）输出到段落 `hyperlinks`；收集 `bookmarkStart` 生成 `bookmarks`（name + paragraphIndex）；`inspect_paragraph` 记录超链接字节区间与字符区间供补丁使用。
- `patch.rs`：
  - 只读放宽：只读原因**只有** `hyperlink` 的段落允许 `ReplaceText / SetRunStyle / SetRunFormat / SetHyperlink / RemoveHyperlink`；含 `bookmark` 等其他原因的段落继续只读。
  - `SetHyperlink`：选区跨越同段 run 拆分并包裹 `w:hyperlink`；外部链接仅允许 `http://`、`https://`、`mailto:`（否则 `INVALID_ARGUMENT reason=unsupportedLinkScheme`）；锚点书签必须存在（否则 `reason=bookmarkNotFound`）；外部链接写入 `word/_rels/document.xml.rels`（复用相同 Target 的 hyperlink 关系，否则新建 `rIdN`、`TargetMode="External"`）；选区已在某链接内时视为修改该链接目标与可选 text；与已有链接部分重叠的选区拒绝。
  - `RemoveHyperlink`：去掉 `w:hyperlink` 外壳保留内部 run 及格式，并移除 `w:rStyle val="Hyperlink"`；若关系不再被任何 `r:id` 引用则从 rels 移除。
- `package.rs`：保存前校验 `w:hyperlink w:anchor` 指向存在的书签（`validate_hyperlink_anchors`）；回读比较包含 hyperlinks/bookmarks 对应解析。
- `session.rs`：会话维护 `bookmarks`，新增 `list_bookmarks`（过滤 `_GoBack`、`_Toc` 前缀）。
- 新增命令 `docx_list_bookmarks({ sessionId }) -> DocxBookmark[]`（`src-tauri/src/commands_m3_docx_edit.rs`，已在 `lib.rs` 注册）。
- 测试：`v040_b6_hyperlink_patch_roundtrip_and_safety`（书签列表、非法协议、缺失书签、含书签段落只读、外部链接与锚点链接、修改已有链接、保存后 rels 校验、移除链接与未引用关系清理、重新打开状态保留）；旧测试中"hyperlink 段落只读"断言按 B6 新规则更新为允许文字补丁。

## 门禁
- `cargo test --workspace`：通过，0 失败。
- `cargo check --all-targets`：通过，无新增警告。