# V040-B12：图片查看器与书库迁移 v3

日期：2026-12-30
分支：`feat/v040`（仅本地提交，未 push）

## 1. 范围与交付

- 新增 `crates/quire-image`：六种格式（PNG/JPEG/WebP/GIF/BMP/SVG）分析、EXIF 1–8 方向摆正、GIF 原图/逐帧 PNG、SVG 净化 + resvg 栅格化、缩略图，以及 200 MB / 2.5 亿像素限制。
- `quire-store` schema `user_version 2 → 3`：`documents.kind` CHECK 增加 `'image'`，幂等修复 `unknown` 的 `.html`/`.htm` 为 `html`，保留既有行数/外键/备份。
- `quire-core`：新增 `DocumentKind::Image` 与 `ErrorCode::ImageTooLarge`（HTTP 422，details `{width,height,maxPixels:250000000}`）。
- `quire-asset` 图片路由：`/image/{docId}/{rev}/display|original|screen?maxEdge=|raw|frame/{index}|raster?scale=|svg|thumb?size=` 与 `/image/key/{docKey}/thumb?size=`。
- 命令：`image_info`、`image_list_siblings`（natural/name/mtime，natural 数字按数值且不区分大小写）、`image_open_sibling`（仅允许最近一次列表返回的 path，否则 `INVALID_ARGUMENT` + `details.reason = "pathNotAllowed"`）。
- `library_preview` 对图片返回 `coverUrl` → `/image/key/{docKey}/thumb?size=256`。

## 2. 依赖与许可证

| 依赖 | 版本 | 许可证 | 说明 |
|---|---|---|---|
| `image` | 0.25（workspace 已有） | MIT OR Apache-2.0 | 增加 png/jpeg/webp/gif/bmp 特性 |
| `resvg` | `=0.51.0` | Apache-2.0 OR MIT | SVG 栅格化 |
| `quick-xml` | 0.38（workspace 已有） | MIT | SVG 净化遍历 |
| `kamadak-exif` | 未引入 | BSD-2-Clause | 实测 `image` 解码器 `orientation()` 覆盖 EXIF 1–8，无需额外依赖 |

未新增 GPL 依赖；未引入 shells/外部进程。

## 3. 迁移与 v0.3.0 兼容性实测

### 3.1 迁移实现

- `crates/quire-store/src/migrations/0003_v040.sql`：重建 `documents`（CHECK 加 `'image'`）、重建 3 个索引、`UPDATE documents SET kind='html' WHERE kind='unknown' AND (lower(canonical_path) LIKE '%.html' OR lower(canonical_path) LIKE '%.htm')`。
- `db.rs`：`LATEST_SCHEMA_VERSION = 3`；`run_v3` 关闭外键 → 事务 → 校验 documents/annotations/doc_tags/companion_notes 行数 → `foreign_key_check` → 单行 `schema_migrations(3,'0003_v040')` → `user_version=3` → 恢复外键。迁移前仍保留 `pre-migrate` 备份。

### 3.2 v0.3.0 代码读取 v3 库实测（通过）

方法：用当前 v0.4.0 代码创建真实 v3 库（3 条文档：`markdown`/`html`/`image` + 1 条批注，配套真实磁盘文件）；用 `git archive 055423e` 导出 v0.3.0 基线到仓库外临时目录，加入只读兼容测试 `v030_reads_v3.rs` 后执行：

```text
running 1 test
v0.3.0 read docs: 3
kinds: ["html", "image", "markdown"]
preview html_v3 kind=html cover=None
preview img_v3 kind=image cover=None
preview md_v3 kind=markdown cover=None
test v030_code_reads_v3_library ... ok
test result: ok. 1 passed; 0 failed
```

结论：v0.3.0 的 `LibraryDb::open` 在 `user_version=3` 时不会报错或降级（仅对 `current > LATEST` 也不迁移），`schema_version` 读回 3，`identity::list_documents`、`m3_library::library_list`、`m3_library::library_preview`（含 `kind=image`）和 `annotations::list_annotations` 均正常读取。**因此保留入库 `image` 的方案，无需回退为按扩展名判断。**

## 4. 限制与安全行为

- 文件 > 200 MB → `FILE_TOO_LARGE`；像素 > 2.5 亿（宽×高）→ `IMAGE_TOO_LARGE`（HTTP 422）。
- GIF 帧数 > 2000：分析返回 `frameCount=1`、`animated=false`、warning `"gifTooManyFrames"`；`raw`/`original`/`display` 输出首帧 PNG，`frame/index>0` 返回 `INVALID_ARGUMENT`。
- SVG 净化（quick-xml）：移除 `script`/`foreignObject` 子树、`on*` 属性、`javascript:`、非安全 `href`/`xlink:href`（仅允许 `#` 与 `data:image/(png|jpeg|jpg|gif|webp|bmp)...`）、含 `@import`/外部 `url(...)` 的 `<style>` 与 `style` 属性、任意属性值里的外部 `url(...)`；丢弃 Decl/PI/DocType；统计 `strippedScripts` 与 `blockedExternal`。
- SVG 响应带 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:` 与 `X-Content-Type-Options: nosniff`。
- resvg 输出长边 `≤ 8192`（按比例缩放后再夹取）。
- 损坏文件 → `PARSE_FAILED`；非图片文档调用 → `UNSUPPORTED_FORMAT`。

## 5. 测试与门禁（本机实跑）

- `cargo test -p quire-image --test b12_image`：`7 passed; 0 failed`（六格式分析、EXIF 1–8 尺寸/像素/方向 6 与 8 像素核对、display 原始 vs PNG、GIF 3 帧 raw/frame、2001 帧限制、恶意 SVG 净化与 200×100 栅格、10000px SVG 栅格 8192×8192、缩略图、超大 PNG IHDR 返回 `ImageTooLarge`、损坏 PNG/SVG 错误码）。
- `cargo test -p quire-store --test v040_b12_schema`：`2 passed; 0 failed`（v2→v3 迁移 HTML 修复/行数保留/外键/单行 schema_migrations/备份/幂等/可写入 image 且非法 kind 仍被 CHECK 拒绝；`library_preview` 图片 coverUrl）。
- `cargo test -p quire --lib tests_v040_image`：`2 passed; 0 failed`（图片信息与协议各操作、SVG 净化与 CSP、GIF raw/frame、超像素 `IMAGE_TOO_LARGE`、非图片 `UNSUPPORTED_FORMAT`、自然/name/mtime 排序、同目录外 path 被 `pathNotAllowed` 拒绝、打开同目录图片登记书库、`/image/key/{docKey}/thumb` 200）。
- 既有 `m3_t1` 测试中把 PNG 当作“不支持格式”的夹具改为 `.bin`（B12 起 PNG 已被支持）。
- `cargo check --workspace --all-targets`：0 error；`quire-image` 0 warning，`quire`/`quire-store` 仅有既有 warning，无新增。
- `cargo test --workspace`：全绿（0 failed）。
- 临时兼容测试与 v0.3.0 导出快照位于会话工作区，不提交仓库。