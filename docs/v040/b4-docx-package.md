# V040-B4 DOCX 包校验：允许改动集合

## 改动
- `crates/quire-office-meta/src/docx_edit/package.rs`
  - 新增 `AllowedChanges`（`parts` 允许改动的已有部件、`added` 允许在 zip 末尾新建的部件）：
    - `AllowedChanges::document_only()` 默认集合只含 `word/document.xml`；
    - `allow(name)` 允许替换已有部件；`allow_new(name)` 允许在末尾追加新部件；
    - `contains / is_added / parts / added_parts`。
  - 新增 `PackageParts { document_xml, replacements, additions }` 与 `build_package_with`：
    - 已有条目保持原始顺序，只有 `document_xml` / `replacements` 中列出的部件会被重写（沿用原压缩方式与时间戳），其余条目仍 `raw_copy_file` 透传压缩字节；
    - `additions` 只在 zip 末尾追加（Deflate）。
  - `build_package` 保留原签名，等价于只替换 `word/document.xml`、无新增部件。
  - `validate_package` 增加 `allowed: &AllowedChanges` 参数：
    1. 输出 zip 条目不得少于原包；已有条目数量与顺序必须一致（重排即失败）；
    2. 不在允许集合内的条目压缩字节必须逐字节一致；允许集合内的条目可以变化；
    3. 超出原包长度的条目（末尾追加）必须都已通过 `allow_new` 登记、不得重复；登记了却没写入视为失败；
    4. `word/document.xml` 回读字节必须等于预期内容；
    5. 被允许改动的 `[Content_Types].xml`、`word/numbering.xml` 以及 rels 额外做 XML 良构校验；
    6. 其余既有校验（段落回读一致、未改段落不变、XML 良构、rels r:id 校验）保持不变。
- `crates/quire-office-meta/src/docx_edit/session.rs`：`write_validated_temp` 调用 `validate_package` 时传入 `AllowedChanges::document_only()`（本票默认行为与 M3 一致，后续 B5–B7 按补丁类型扩展集合）。
- `crates/quire-office-meta/tests/m3_docx_edit.rs`：
  - 既有篡改 header 校验测试适配新参数；
  - 新增 `v040_b4_allowed_change_set_controls_passthrough_and_additions`：默认集合通过原样保存；篡改 `word/header1.xml` 默认失败、加入允许集合后通过；条目重排失败；末尾追加未登记新部件失败、`allow_new` 后通过、声明缺失失败；替换 `rels` 未允许失败、允许后通过、被允许但 XML 不良构失败。

## 门禁
- `cargo test --workspace`：通过，0 失败（新增测试 1 个；`m3_docx_edit` 7 passed）。
- `cargo check --all-targets`：通过；`quire-office-meta` lib 4 条既有警告，无新增警告。