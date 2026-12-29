# V040-B7 DOCX 页边距

## 改动
- 新增 `crates/quire-office-meta/src/docx_edit/sections.rs`：
  - `find_sections` 解析 document.xml 中全部 `w:sectPr`（含段落 pPr 内的分节符与 body 末尾节），记录字节区间与 `w:pgMar` 区间；
  - `page_setup` 返回 `DocxSectionSetup{ index, pageWidthCm, pageHeightCm, marginTopCm, marginBottomCm, marginLeftCm, marginRightCm, orientation }`，单位 cm 保留两位小数（1 cm = 1440/2.54 twips，缺省 A4 与 2.54cm 边距，横竖向依据 `w:orient` 或宽高判断）；
  - `apply_margins_patch`：校验 `applyTo`（`section|document`）、`applyTo=section` 必填 `sectionIndex`、每项 0–55.88 cm 且非负、左右之和小于页宽、上下之和小于页高，否则 `INVALID_ARGUMENT reason=marginTooLarge`；只重写目标节的 `w:pgMar` 的 `top/bottom/left/right`，保留 `header/footer/gutter` 与其他 sectPr 子元素；空 `<w:sectPr/>` 会展开并写入 pgMar。
- `mod.rs`：导出 `DocxSectionSetup`，注册 `sections` 模块；补丁 `SetSectionPageMargins{ applyTo, sectionIndex?, marginTopCm, marginBottomCm, marginLeftCm, marginRightCm }` 接入状态级补丁分发（不做文本 hash 校验，段落数保持不变）。
- `session.rs`：`page_setup(session_id)` 读取当前会话（含未保存补丁）的页面设置。
- `src-tauri/src/commands_m3_docx_edit.rs` + `lib.rs`：新增命令 `docx_get_page_setup({ sessionId }) -> { sections: DocxSectionSetup[] }`。
- 测试 `v040_b7_section_page_margins_roundtrip`：默认读数、非法参数（负值/左右之和≥页宽/缺 sectionIndex）、修改后仅目标字段变化并保留 header/footer、另存重开持久化、两节文档只改指定节。

## 门禁
- `cargo test --workspace`：通过，0 失败。
- `cargo check --all-targets`：通过，无新增警告。