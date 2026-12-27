# Quire M1 后端编码提示词与验收清单（M1-T1 → M1-T5）

> 依据：`/workspace/quire-m1-landing-pack.md`（契约唯一来源）。
> 编写：后端架构师，2026-12-27（北京时间）。
> 说明：编写本文时**没有访问** Qi 的 Windows 电脑，也没有读 Quire 源码。所有命令名、crate 目录、package name 都以编码助手动手前的实际核对为准；本文凡写“先核对”的地方，都不得凭猜测填写。
> 用法：第 0 节是总则，开发者 / PM 先看；第 1–5 节每节有一段 `text` 代码块，可整段复制给编码助手，代码块后面是该工单的验收 Checklist；第 6 节是给前端的过渡兼容层契约。

---

## 0. 执行前总则（开发者 / PM 统一把关）

### 0.1 保护现有未提交改动（最高优先级）

`D:\Qiuizi\project\Quire` 工作区目前有**未提交**的改动，包括 `quire-pdf/src/text.rs`、前端 `src/pdf/*`、`Reader.tsx` 等（hayro 自研文本层 / 搜索方向）。

动手前**必须**依次执行并记录输出：

~~~powershell
cd D:\Qiuizi\project\Quire
git status -sb
git diff --stat
git branch --show-current
~~~

然后做保护（二选一，推荐第一种）：

1. 在当前状态上新建分支：`git switch -c feat/m1-backend`。未提交改动会原样带到新分支，继续保留为未提交状态。
2. 若工作区改动较多、担心被误改：先把现有未提交改动单独提交为 WIP：`git add -A` 后 `git commit -m "wip: hayro text layer and pdf reader changes before M1"`；或导出补丁备份：`git diff > ..\quire-wip-before-m1.patch`（补丁放在仓库外的同级目录，不要放进仓库）。

**严禁**：

- `git checkout -- <file>`、`git restore`、`git reset --hard`、`git clean -fd`、`git stash drop` 等任何会丢弃工作区改动的命令。
- 覆盖、重写、删除或“顺手格式化” `quire-pdf/src/text.rs` 与前端 `src/pdf/*`、`Reader.tsx`。
- 在未记录 `git status -sb` 的情况下开始改代码。

每张工单结束时再跑一次 `git status -sb`，确认受保护文件的改动仍然存在（与开工前的记录对比）。

### 0.2 许可与合规红线

- 新增依赖只允许 **MIT / Apache-2.0 / BSD / ISC / CC0**（含双许可中含上述之一的）。**严禁 AGPL / GPL / LGPL**。每张工单结束时用 `cargo tree -p <crate> -e normal` 或 `cargo metadata` 核对新增依赖的 `license` 字段。
- 纯 Rust 路线：默认**不引入任何 C++ DLL**（不启用 pdfium feature，不链接 PDFium、MuPDF 等）。
- 代码、注释、提交信息、报告中不出现真实姓名或学校信息；需要署名时只用公开名 `Qiuizi`。
- 只做**本地 commit**，**禁止 `git push`**。
- 压测样本不提交到公开仓库，除非确认可以再分发。
- 不碰真实 Obsidian 库、`私人/` 目录，不扫描全盘。

### 0.3 照顾 Windows 电脑

- 5 张工单**串行**执行，同一时间只跑一个编码任务和一个编译 / 测试进程。
- 编译与测试用**包级**命令：`cargo check -p <crate>`、`cargo test -p <crate>`，不要频繁全量 `cargo build --workspace`。
- 不改与本工单无关的 crate；不改前端代码。
- 测试中的并发用例线程数控制在小规模（例如 4–8 个线程），避免压垮机器。

### 0.4 通用开工检查（每张工单都做）

~~~powershell
rustc --version
cargo --version
git status -sb
~~~

- `rustc` 版本必须 **≥ 1.92**（hayro 0.10.0 的 MSRV）。低于 1.92 时**停止**并汇报，不要自行降级 hayro。
- 查看根目录 `Cargo.toml` 与 `src-tauri/Cargo.toml` 的 `[profile.*]`，确认**没有** `panic = "abort"`（catch_unwind 依赖 unwind）。若存在，停止并汇报，不要擅自修改 profile。
- 确认各 crate 的实际目录（`crates/quire-core` 还是 `quire-core/` 等）和 workspace 成员列表。

### 0.5 工单顺序与提交

顺序：`M1-T1 → M1-T2 → M1-T3 → M1-T4 → M1-T5`（落地包允许 T5 与 T4 并行，但为照顾 Windows 电脑，这里要求串行）。每张工单单独本地提交，提交信息形如 `feat(m1): T1 core errors, limits and text decoding`。

---

## 1. M1-T1 错误、预算与编码基础（quire-core）

~~~text
【M1-T1】Quire 错误、预算与编码基础（quire-core）

工作目录：D:\Qiuizi\project\Quire

一、前置检查（只读，先做完再改代码）
1. git status -sb 与 git diff --stat，记录当前未提交改动清单（重点确认 quire-pdf/src/text.rs、src/pdf/*、Reader.tsx 的状态）。若尚未在 feat/m1-backend 分支，执行 git switch -c feat/m1-backend。
2. rustc --version，必须 >= 1.92；否则停止并汇报。
3. 打开根目录 Cargo.toml：确认 workspace 成员、quire-core 的实际路径、[profile.*] 中没有 panic = "abort"。
4. 打开 quire-core 的 Cargo.toml 与 src/：记录已有错误类型、公共类型、已有依赖，避免重复定义或改名破坏现有调用方。
5. 搜索现有文本解码位置（搜索 GB18030、MultiByteToWideChar、windows 等关键词），记录它在哪个 crate、哪个文件、被谁调用。本工单只在 quire-core 提供新的解码函数，替换调用点放到 M1-T4，不要在本工单删除旧解码代码。

二、目标文件
- 只改 quire-core（新增或扩展 src/error.rs、src/limits.rs、src/encoding.rs、src/ids.rs，或按现有模块结构放置）及其 Cargo.toml。
- 可新增依赖：thiserror、serde、serde_json、encoding_rs（均为宽松许可证）。

三、禁止触碰
- quire-pdf/src/text.rs、quire-pdf 下任何文件。
- 前端 src/pdf/*、Reader.tsx 及其他前端文件。
- src-tauri、quire-docs、quire-md、quire-automation。
- 严禁 git checkout --、git restore、git reset --hard、git clean -fd；严禁 git push。

四、核心接口与实现要点
1. 标识类型（若现有代码已有 docId 类型，保留现有类型并做兼容转换，不要破坏调用方）：
   #[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Serialize, Deserialize)]
   pub struct DocId(pub u64);
   #[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Serialize, Deserialize)]
   pub struct Rev(pub u32);

2. 类型化错误：
   #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
   #[serde(rename_all = "SCREAMING_SNAKE_CASE")]
   pub enum ErrorCode {
       FileTooLarge, UnsupportedFormat, ParseFailed, RenderTimeout, BudgetExceeded,
       SnapshotGone, RenderCancelled, IoError, EncodingError, InvalidArgument,
   }
   #[derive(Debug, thiserror::Error)]
   pub enum AppError { /* 每个变体对应一个 ErrorCode */ }
   #[derive(Serialize)]
   #[serde(rename_all = "camelCase")]
   pub struct AppErrorPayload {
       pub code: ErrorCode,
       pub message: String,
       pub retryable: bool,
       #[serde(skip_serializing_if = "Option::is_none")]
       pub details: Option<serde_json::Value>,
   }
   - thiserror 只负责 Display/Error；为 AppError 手写 Serialize，序列化为 AppErrorPayload。
   - 提供 fn code(&self) -> ErrorCode、fn retryable(&self) -> bool。
   - retryable 固定为：RENDER_TIMEOUT、BUDGET_EXCEEDED、SNAPSHOT_GONE、IO_ERROR 为 true；其余为 false。
   - 触发条件约定：
     FILE_TOO_LARGE：文件超过 max_file_bytes。
     UNSUPPORTED_FORMAT：格式不支持；需要密码的加密 PDF，details.reason = "encrypted"。
     PARSE_FAILED：解析失败、畸形或截断、引擎 panic 被捕获（details.reason = "panic"）。
     RENDER_TIMEOUT / BUDGET_EXCEEDED / SNAPSHOT_GONE / RENDER_CANCELLED / IO_ERROR：按名称。
     ENCODING_ERROR：仅用于非法参数；GB18030 兜底出现替换字符不算错误。
     INVALID_ARGUMENT：页码越界、scale 非正数或非有限值、rot 不是 0/90/180/270。
   - message 用中文短句，不包含文档内容；路径只在必要时放 details。
   - 若现有代码已有错误类型被其他 crate 使用，保留旧类型并实现到 AppError 的转换，不破坏编译。

3. 预算配置 QuireLimits（全部可配置，提供 Default）：
   max_file_bytes                = 512 MiB
   max_page_pixels               = 32_000_000（32 MP）
   max_snapshot_pool_bytes       = 512 MiB
   max_render_cache_bytes        = 256 MiB
   max_inflight_render_bytes     = 256 MiB
   render_timeout_ms             = 15_000
   render_threads                = available_parallelism().clamp(2, 4)
   lopdf_max_decompressed_bytes  = 64 MiB
   prefetch_adjacent_pages       = 1
   - 提供覆盖逻辑：从可选配置文件（JSON 或 TOML，按仓库现有配置方式选择）或环境变量覆盖，未提供的字段保持默认；非法值（0、负数）回退默认并记录日志。
   - 提供像素预算函数：
     pub fn fit_scale(width_pt: f32, height_pt: f32, scale: f32, limits: &QuireLimits) -> f32
     目标像素 = ceil(宽_pt × scale) × ceil(高_pt × scale)（按旋转后的尺寸）；超过 max_page_pixels 时返回 scale × sqrt(max_page_pixels / 目标像素)；同时保证单边不超过 65535（hayro 的 u16 上限）。scale 非正数或非有限值返回 INVALID_ARGUMENT 由调用方处理。
     另提供 fn needs_tiles(...) -> bool，用于降低后仍超预算的极大页面。

4. encoding_rs 解码（替换 Windows API 绑定的基础）：
   #[derive(Serialize)]
   #[serde(rename_all = "camelCase")]
   pub struct DecodedText {
       pub text: String,
       pub encoding: String,            // "UTF-8" | "UTF-16LE" | "UTF-16BE" | "GB18030"
       pub had_replacement_chars: bool,
   }
   pub fn decode_text(bytes: &[u8]) -> DecodedText;
   顺序固定：
   (1) Encoding::for_bom(bytes)：有 BOM 时按 BOM 指定编码解码（UTF-8、UTF-16LE、UTF-16BE），去掉 BOM。
   (2) 无 BOM：encoding_rs::UTF_8.decode_without_bom_handling_and_without_replacement(bytes)，返回 Some 即为 UTF-8。
   (3) 否则：encoding_rs::GB18030.decode_without_bom_handling(bytes)，第二个返回值即 had_replacement_chars。
   (4) 纯 ASCII 识别为 UTF-8，是正确结果。

五、测试先行（TDD）
先写以下测试并确认红灯，再实现到绿灯：
- 错误序列化快照：10 个 ErrorCode 序列化后的字符串逐一等于 "FILE_TOO_LARGE" 等；AppError 序列化后字段为 code/message/retryable，details 为 None 时不输出该字段；retryable 取值符合上表。
- 加密 PDF 错误：UNSUPPORTED_FORMAT 且 details.reason == "encrypted"。
- decode_text：UTF-8 带 BOM、UTF-8 不带 BOM、UTF-16LE BOM、UTF-16BE BOM、GB18030 中文、GBK 中文、纯 ASCII、空输入、含非法字节序列的输入（had_replacement_chars == true 且不报错）。
- QuireLimits：默认值逐项断言；部分覆盖只改指定字段；非法值回退默认；render_threads 在 2..=4。
- fit_scale：普通页面不降采样；超大 scale 时输出像素 <= max_page_pixels；单边超过 65535 时被限制。

六、验收命令
cargo check -p quire-core
cargo test -p quire-core
cargo tree -p quire-core -e normal
git status -sb

七、停止条件
- cargo check -p quire-core 0 错误；cargo test -p quire-core 全部通过。
- 新增依赖许可证均为 MIT/Apache-2.0/BSD/ISC/CC0。
- git status -sb 显示受保护的未提交改动仍然存在，且没有修改 quire-pdf、src-tauri、前端文件。
- 本地提交一次，不 push。汇报：commit hash、测试通过数、修改文件列表、核对到的 crate 路径与 rustc 版本。然后停止，不进入 M1-T2。
~~~

**M1-T1 验收 Checklist**

- [ ] 开工前已记录 `git status -sb` / `git diff --stat`，已在 `feat/m1-backend`（或已做 WIP 提交 / 补丁备份）。
- [ ] `rustc --version` ≥ 1.92；profile 无 `panic = "abort"`。
- [ ] `ErrorCode` 10 个值序列化为 SCREAMING_SNAKE_CASE；`AppError` 输出 `{ code, message, retryable, details? }`，`details` 为空时省略。
- [ ] `retryable` 仅 `RENDER_TIMEOUT`、`BUDGET_EXCEEDED`、`SNAPSHOT_GONE`、`IO_ERROR` 为 true。
- [ ] `QuireLimits` 默认值与落地包一致（512 MiB / 32 MP / 512 MiB / 256 MiB / 256 MiB / 15000 ms / clamp(2,4) / 64 MiB / 1）。
- [ ] `decode_text` 按 BOM → UTF-8 → GB18030 顺序，覆盖 9 类输入用例。
- [ ] `cargo check -p quire-core` 0 错，`cargo test -p quire-core` 全绿。
- [ ] 未改 `quire-pdf/src/text.rs`、`src/pdf/*`、`Reader.tsx`；未删除旧 Windows 解码代码。
- [ ] 新增依赖无 AGPL/GPL；仅本地提交，未 push。

---

## 2. M1-T2 引用计数快照池与按字节 LRU（quire-docs）

~~~text
【M1-T2】Quire 引用计数快照池与按字节 LRU（quire-docs）

工作目录：D:\Qiuizi\project\Quire
前置依赖：M1-T1 已本地提交且 cargo test -p quire-core 通过。

一、前置检查（只读）
1. git status -sb、git diff --stat，与 M1-T1 结束时的记录对比，确认受保护的未提交改动仍在。
2. rustc --version >= 1.92；根目录与相关 Cargo.toml 的 profile 无 panic = "abort"。
3. 打开 quire-docs 的 Cargo.toml 与 src/：记录现有快照池结构、容量固定 12 的淘汰逻辑、docId 生成方式、按 docId 读取字节的接口，以及 src-tauri/src/commands.rs 中哪些地方调用了这些接口（只读查看，不修改 src-tauri）。
4. 确认 quire-docs 是否已依赖 quire-core；没有则添加 path 依赖。

二、目标文件
- 只改 quire-docs（快照池模块及其测试）和 quire-docs/Cargo.toml（可新增 blake3，MIT OR Apache-2.0）。

三、禁止触碰
- quire-pdf/src/text.rs 与 quire-pdf 全部文件。
- 前端 src/pdf/*、Reader.tsx。
- src-tauri（旧命令的接入放到 M1-T4）。
- 严禁 git checkout --、git restore、git reset --hard、git clean -fd；严禁 git push。

四、核心接口与实现要点
pub struct SnapshotKey {            // 复用判定
    pub canonical_path: PathBuf,
    pub size: u64,
    pub mtime_ns: i128,
    pub blake3: [u8; 32],
}
pub struct Snapshot {
    pub doc_id: DocId,
    pub rev: Rev,
    pub key: SnapshotKey,
    pub bytes: Arc<[u8]>,
    pub refs: usize,                // 打开它的标签页数量
    pub last_access: Instant,       // LRU
    // PDF 句柄的惰性缓存字段：若 quire-docs 不依赖 quire-pdf，用类型擦除（例如 Mutex<Option<Arc<dyn Any + Send + Sync>>>）或留给上层缓存，避免反向依赖。
}
pub struct SnapshotHandle { pub doc_id: DocId, pub rev: Rev, pub bytes: Arc<[u8]> }

impl DocSnapshotStore {
    pub fn open(&self, path: &Path) -> Result<OpenedDocument, AppError>;            // refs += 1
    pub fn acquire(&self, doc_id: DocId, rev: Rev) -> Result<SnapshotHandle, AppError>;
    pub fn release(&self, doc_id: DocId, rev: Rev) -> Result<(), AppError>;          // refs -= 1，最低到 0
    pub fn stats(&self) -> MemoryStats;  // 至少含 snapshotBytes、snapshotPinnedBytes
}

规则：
1. 打开：先 fs::metadata 取大小，超过 limits.max_file_bytes（默认 512 MiB）直接返回 FILE_TOO_LARGE，不读取内容；否则读取一次到 Arc<[u8]>，计算 blake3。
2. 复用：(canonical_path, size, mtime_ns) 相同且 blake3 相同 -> 复用已有快照，refs += 1，返回同一 (docId, rev)。
3. 路径相同但内容变化 -> 同一 docId 下新建 rev（递增）；旧标签继续持有旧 rev，读到旧字节，不串档。
4. 释放：release 使 refs -= 1；refs == 0 的快照进入可淘汰集合，可暂时保留作缓存。release 多于 open 时 refs 不下溢（保持 0）。
5. 淘汰：只在 refs == 0 的快照中按 LRU 淘汰，直到总字节数 <= max_snapshot_pool_bytes（默认 512 MiB）。删除原来“固定 12 个、不看标签是否打开”的淘汰逻辑，但保留旧公开接口的行为（必要时加兼容包装）。
6. 全部被钉住且超预算：不淘汰仍被标签使用的快照，新打开返回 BUDGET_EXCEEDED，details 给出 pinnedBytes 和 limitBytes。
7. 在途保护：渲染任务持有 SnapshotHandle（Arc 克隆）；即使标签关闭且快照被淘汰，字节在任务结束后才释放。
8. 访问已淘汰或不存在的 (docId, rev)：返回 SNAPSHOT_GONE。
9. 内部状态用一把锁或分片锁保护，保证并发 open/release 的计数正确；不要在持锁时做文件 IO 以外的长时间操作（读取可在锁外完成后在锁内登记）。
10. 提供测试辅助：允许注入较小的 limits，便于用小文件构造超预算场景。

五、测试先行（TDD）
先写红灯测试，再实现：
- 同一文件打开两次：复用同一 (docId, rev)，refs == 2。
- 文件被修改后再次打开：得到新 rev；旧 rev 通过 acquire 仍读到旧字节。
- refs > 0 的快照在超预算时不被淘汰。
- 全部钉住且超预算：打开新文件返回 BUDGET_EXCEEDED，details 含 pinnedBytes、limitBytes。
- refs == 0 的快照按 LRU 被淘汰；被淘汰后 acquire 返回 SNAPSHOT_GONE。
- 超过 max_file_bytes：返回 FILE_TOO_LARGE，且没有读取文件内容（用读取计数器或在测试中构造只检查大小的路径验证）。
- release 次数多于 open：refs 保持 0，不下溢，不 panic。
- 并发：4–8 个线程同时 open/release 同一文件和不同文件，结束后 refs 与预期一致，无死锁（测试加超时）。
- 在途保护：持有 SnapshotHandle 后 release 并触发淘汰，句柄中的字节仍可读取。
- 旧接口：现有按 docId 读字节的接口行为不变（如有现成测试，保持通过）。

六、验收命令
cargo check -p quire-docs
cargo test -p quire-docs
cargo check -p quire-core
cargo tree -p quire-docs -e normal
git status -sb

七、停止条件
- cargo check -p quire-docs 0 错误；cargo test -p quire-docs 全部通过（含并发用例）。
- 旧接口行为不变或有兼容层。
- 新增依赖许可证合规。
- 受保护的未提交改动仍在；未修改 quire-pdf、src-tauri、前端。
- 本地提交一次，不 push。汇报 commit hash、测试通过数、修改文件列表、现有快照池与 docId 的核对结果。然后停止。
~~~

**M1-T2 验收 Checklist**

- [ ] 已核对现有快照池、容量 12 的淘汰逻辑与 docId 生成方式，并在汇报中说明。
- [ ] 打开前先查大小，超 `max_file_bytes` 返回 `FILE_TOO_LARGE` 且不读内容。
- [ ] 同文件重复打开复用 `(docId, rev)`；内容变化产生新 rev，旧 rev 可读旧字节。
- [ ] 只淘汰 `refs == 0` 的快照（LRU，按字节）；全部钉住超预算返回 `BUDGET_EXCEEDED`（`pinnedBytes`、`limitBytes`）。
- [ ] 淘汰后访问返回 `SNAPSHOT_GONE`；`release` 过多不下溢。
- [ ] `SnapshotHandle` 保证在途渲染期间字节不释放。
- [ ] 并发用例通过、无死锁。
- [ ] `cargo check -p quire-docs` 0 错，`cargo test -p quire-docs` 全绿。
- [ ] 未碰 `quire-pdf`、`src-tauri`、前端；仅本地提交。

---

## 3. M1-T3 PdfEngine、PureRustPdfEngine 与有界渲染池（quire-pdf）

~~~text
【M1-T3】Quire PdfEngine、PureRustPdfEngine 与有界渲染池（quire-pdf）

工作目录：D:\Qiuizi\project\Quire
前置依赖：M1-T1、M1-T2 已本地提交且各自测试通过。

一、前置检查（只读）
1. git status -sb、git diff --stat；确认 quire-pdf/src/text.rs 的未提交改动仍在，并阅读它（只读），记录它提供的函数、返回结构和中文处理方式。
2. rustc --version >= 1.92；profile 无 panic = "abort"（catch_unwind 依赖 unwind）。
3. 打开 quire-pdf/Cargo.toml：记录 hayro、hayro-syntax、lopdf 的实际版本与 feature；确认是否已有搜索相关模块。
4. 列出 quire-pdf/src/ 的模块结构，确认现有渲染入口和 RenderCache 的当前用法（是否每页新建）。

二、目标文件
- 只改 quire-pdf：新增 src/engine.rs（trait 与 DTO）、src/pure_rust.rs（PureRustPdfEngine）、src/render_pool.rs、src/bitmap_cache.rs、src/outline.rs、src/text_adapter.rs（或按现有结构放置），以及测试。
- 可新增依赖：lopdf（若尚未引入）、tokio-util（CancellationToken）、tokio（Semaphore、timeout）。均为宽松许可证。不引入 pdfium、mupdf 等 C/C++ 绑定。

三、禁止触碰
- quire-pdf/src/text.rs：只能通过适配器复用或与新代码并存，不得覆盖、重写、删除或格式化它。若它的接口不满足 PageTextLayer，在 src/text_adapter.rs 中做转换。
- 前端 src/pdf/*、Reader.tsx。
- src-tauri（协议与命令放到 M1-T4）。
- 严禁 git checkout --、git restore、git reset --hard、git clean -fd；严禁 git push。

四、核心接口与实现要点
1. PdfEngine 抽象（方法全部同步；异步、排队、取消、超时由 RenderPool 负责）：
   #[serde(rename_all = "kebab-case")]
   pub enum EngineId { HayroLopdf, Pdfium }   // 序列化为 "hayro-lopdf" / "pdfium"；Pdfium 仅 feature = "pdfium" 时可用，M1 不启用
   pub trait PdfEngine: Send + Sync {
       fn id(&self) -> EngineId;
       fn open(&self, bytes: Arc<[u8]>, password: Option<&str>) -> Result<Box<dyn PdfDoc>, AppError>;
   }
   pub trait PdfDoc: Send + Sync {
       fn info(&self) -> &PdfDocumentInfo;
       /// 只能在渲染线程上调用。实现内部自行处理缓存。
       fn render(&self, req: &RenderRequest, budget: &RenderBudget) -> Result<RenderedBitmap, AppError>;
       fn outline(&self) -> Result<Outline, AppError>;
       fn page_text(&self, page: u32) -> Result<PageTextLayer, AppError>;
   }
   DTO（serde camelCase，与落地包 1.1 完全一致）：
   PageSize { widthPt, heightPt, rotation }；PdfDocumentInfo { pageCount, pages, encrypted, pdfVersion, engine }；
   Rotation { R0, R90, R180, R270 }（小写序列化，用户附加旋转，叠加在页面自身 /Rotate 之上）；
   RectPt { x, y, w, h }（pt，原点左上）；BitmapFormat { Rgba, Png }（Rgba = 非预乘 RGBA8，行优先，无填充）；
   RenderRequest { doc_id, rev, page(0 基), scale, rotation, clip_rect: Option<RectPt>, format, generation }；
   RenderedBitmap { width, height, format, effective_scale, bytes }；
   OutlineItem { title, page: Option<u32>(0 基), children }；Outline { items, warnings }；
   Quad { x, y, w, h }；TextSpan { text, bbox, fontSizePt, dir }；
   PageTextLayer { page, spans(按阅读顺序), plainText, source: HayroGlyphs | LopdfFallback, hadUnmappedGlyphs }。

2. PureRustPdfEngine（engine id "hayro-lopdf"）：
   - 打开：hayro_syntax::Pdf::new(PdfData::from(bytes.clone()))，bytes 为 Arc<[u8]>，零拷贝。LoadPdfError::Decryption(_) -> UNSUPPORTED_FORMAT（details.reason = "encrypted"）；LoadPdfError::Invalid -> PARSE_FAILED。
   - 渲染：hayro::render / hayro::render_into。用户附加旋转和瓦片通过 render_into 的 transform 组合实现。hayro 输出的 Pixmap 是预乘 alpha 的 RGBA8：fmt=rgba 时用 take_rgba8(非预乘) 转成非预乘 RGBA；fmt=png 时用 into_png()。
   - 页面尺寸用 Page::render_dimensions()（已计入页面自身 /Rotate）。
   - 像素预算：调用前用 quire_core 的 fit_scale 计算 effective_scale；目标像素 = ceil(宽_pt × scale) × ceil(高_pt × scale)；超过 max_page_pixels（32 MP）时降采样；单边不得超过 65535；降低后仍超的极大页面走瓦片（clip_rect）。
   - 大纲：lopdf Document::load_mem_with_options(&bytes, LoadOptions { max_decompressed_size: Some(limits.lopdf_max_decompressed_bytes /* 64 MiB */), .. }) 后调用 get_toc()。Toc.toc 是扁平列表（TocType { level, title, page }），按 level 还原成 OutlineItem 树；page 从 1 基转 0 基；Toc.errors 原样放进 Outline.warnings。大纲只在首次请求时解析，结果缓存到文档句柄，lopdf Document 用完即释放。
   - 文本层：首选 hayro 自研 Device（draw_glyph_run 收集 Glyph::as_unicode() 与字形位置）。先核对现有未提交的 quire-pdf/src/text.rs，能复用就通过适配器复用，不重写。无法映射 Unicode 的字形计入 had_unmapped_glyphs。若 hayro 文本层为空或无法映射比例过高，用 lopdf extract_text_with_limit(&self, page_numbers, max_decompressed_size) 取纯文本兜底：source = LopdfFallback，spans 为空。
   - 参数校验：页码越界、scale 非正数或非有限值、旋转非法 -> INVALID_ARGUMENT。

3. hayro::RenderCache 的线程归属（方案 B）：
   - hayro::RenderCache<'a> 内部是 Rc<RefCell<_>>，不是 Send/Sync，且 'a 指向文档字节，不能作为 PdfDoc 字段跨线程共享。
   - 启动固定数量的 std::thread 渲染线程，数量 = limits.render_threads（默认 available_parallelism().clamp(2, 4)，最多 4）。
   - 每个线程循环中用局部变量持有当前文档的 Pdf 和 RenderCache::new()；新任务 (doc_id, rev) 与当前会话相同则复用，否则丢弃旧会话并新建；切换文档时二者一起离开作用域释放。
   - 任务按 doc_id 哈希固定分配到某个渲染线程。
   - 文档句柄释放时向对应线程发送 DropSession { doc_id, rev }。
   - 记录会话重建次数（供 get_memory_stats 的 hayroSessionRebuilds 使用）。
   - 不使用 unsafe 生命周期延长，不引入 ouroboros/yoke。

4. RenderPool：
   pub struct RenderPool { threads, queue: Mutex<BinaryHeap<PrioritizedJob>>, wake: Condvar, inflight_bytes: AtomicU64 }
   pub struct ViewportKey { pub tab_id: String, pub doc_id: DocId }
   pub struct ViewportState { pub generation: AtomicU64, pub cancel: Mutex<CancellationToken> }
   - 优先级：排序键 (priority, submitted_at)，Visible = 0，AdjacentPrefetch = 1，Background = 2。
   - 入队并发：tokio::sync::Semaphore 限制同时在途的请求和预取任务（线程数 × 4）。
   - generation：请求携带 generation，小于该 ViewportKey 当前值即过期。取消时机：入队前过期直接返回 RENDER_CANCELLED；出队后、开始渲染前再检查 generation 与 CancellationToken::is_cancelled()；渲染中 hayro 同步调用无法中途打断；渲染完成后再次检查，过期结果丢弃，不写缓存、不回传。
   - cancel_generation(tab, doc, generation)：把 generation 提升到 max(current, generation)，并取消旧 token。
   - 超时：等待方用 tokio::time::timeout(render_timeout_ms) 等待，超时返回 RENDER_TIMEOUT，但不终止渲染线程；任务自然结束后结果丢弃。
   - 在途字节：inflight_bytes 统计正在渲染和排队的位图估算字节，超过 max_inflight_render_bytes（256 MiB）且无法淘汰时返回 BUDGET_EXCEEDED。
   - panic 隔离：每个任务外层 std::panic::catch_unwind(AssertUnwindSafe(...))，panic 转 PARSE_FAILED（details.reason = "panic"），线程继续；会话被破坏则丢弃该会话。
   - 渲染任务持有 SnapshotHandle，保证字节在任务结束前不释放。

5. 位图结果缓存 BitmapLru（注意与 hayro::RenderCache 区分）：
   BitmapKey { doc_id, rev, page, scale_milli: round(effective_scale × 1000), rot, tile_key: Option<(col, row, tile_size)>, format, engine }
   - 按字节计费 LRU，上限 max_render_cache_bytes（256 MiB）；命中直接返回，不进渲染队列。
   - 可见页渲染完成后，前后 prefetch_adjacent_pages（默认 1）页以 AdjacentPrefetch 入队，带 generation。
   - 内存紧张时先淘汰预取页和 refs == 0 文档的位图。
   - 提供 remove_document(doc_id, rev)，快照释放时删除该 (doc_id, rev) 的全部位图。

五、测试先行（TDD）
测试 PDF 用代码生成的最小 PDF（或仓库已有可分发样本），不引入版权不明文件：
- 页数、页面尺寸、旋转页尺寸；渲染输出尺寸；fmt=rgba 输出为非预乘 RGBA（构造含半透明内容的页面，验证 alpha < 255 的像素颜色已反预乘）。
- 大纲：构造含 UTF-16BE BOM 标题、多级嵌套的 PDF，验证层级还原与 0 基页码；无法解析目标的条目出现在 warnings。
- 文本层：适配器能把 text.rs 的结果转换为 PageTextLayer；hayro 文本为空时走 LopdfFallback 且 spans 为空。
- 像素预算：超大 scale 时 effective_scale 降低，输出像素 <= max_page_pixels；极大页面返回瓦片路径或 needs_tiles。
- 取消：排队中的过期任务不执行并返回 RENDER_CANCELLED；渲染完成后过期的结果不写入缓存。
- 并发上限：同时运行的渲染数不超过 render_threads。
- 优先级：可见页任务先于预取任务执行。
- 超时：用可控的慢任务验证等待方返回 RENDER_TIMEOUT，且线程之后仍能处理下一个任务。
- 畸形 PDF：截断文件、随机字节返回 PARSE_FAILED，不 panic；模拟任务内 panic，验证被捕获且线程存活。
- 加密 PDF（需要密码）：返回 UNSUPPORTED_FORMAT，details.reason = "encrypted"。
- 会话复用：同一文档连续渲染多页，会话重建次数不增加；切换文档后增加。
- 位图 LRU：字节上限不被突破；remove_document 后对应位图被删除；命中不进队列。
- 参数非法：页码越界、scale <= 0 / NaN、rot 非 0/90/180/270 返回 INVALID_ARGUMENT。

六、验收命令
cargo check -p quire-pdf
cargo test -p quire-pdf
git diff --stat -- quire-pdf/src/text.rs
git status -sb
cargo tree -p quire-pdf -e normal

七、停止条件
- cargo check -p quire-pdf 0 错误；cargo test -p quire-pdf 全部通过。
- git diff 显示 quire-pdf/src/text.rs 相对开工前没有被本工单改动（其未提交内容保持原样），或汇报中明确说明并存 / 适配方式。
- 对外 DTO 与落地包第 1 节一致；默认构建不含 pdfium 或任何 C++ DLL。
- 新增依赖许可证合规。
- 本地提交一次，不 push。汇报 commit hash、测试通过数、修改文件列表、text.rs 的复用方式。然后停止。
~~~

**M1-T3 验收 Checklist**

- [ ] 已只读核对 `quire-pdf/src/text.rs`，文本层通过适配器复用或并存，原文件未被覆盖。
- [ ] `PdfEngine` / `PdfDoc` 与全部 DTO 字段、serde 命名与落地包一致；元数据带 `engine: "hayro-lopdf"`。
- [ ] 加密 PDF → `UNSUPPORTED_FORMAT`（`reason: "encrypted"`）；畸形 / 截断 → `PARSE_FAILED`，不 panic。
- [ ] `fmt=rgba` 输出为非预乘 RGBA8；`fmt=png` 为 PNG。
- [ ] 大纲由 `lopdf get_toc()` 按 level 还原为树，页码 0 基，`Toc.errors` 进入 `warnings`；lopdf 解压上限 64 MiB。
- [ ] 渲染线程为专用 `std::thread`，数量 ≤ 4；`hayro::RenderCache` 只在线程局部会话中复用（方案 B）。
- [ ] 优先级、generation 三处检查、超时不杀线程、`catch_unwind` 隔离均有测试。
- [ ] 像素预算：输出像素 ≤ 32 MP，单边 ≤ 65535，极大页面走瓦片。
- [ ] `BitmapLru` 按字节上限淘汰，`remove_document` 生效。
- [ ] `cargo check -p quire-pdf` 0 错，`cargo test -p quire-pdf` 全绿；仅本地提交。

---

## 4. M1-T4 异步命令、quire-asset 协议与 CSP（src-tauri）

~~~text
【M1-T4】Quire 异步命令、quire-asset 协议与 CSP（src-tauri）

工作目录：D:\Qiuizi\project\Quire
前置依赖：M1-T1、M1-T2、M1-T3 已本地提交且各自测试通过。

一、前置检查（只读）
1. git status -sb、git diff --stat；确认 quire-pdf/src/text.rs、src/pdf/*、Reader.tsx 的未提交改动仍在。
2. rustc --version >= 1.92；profile 无 panic = "abort"。
3. 打开 src-tauri/Cargo.toml：记录 [package] name（下文用 <tauri-pkg> 表示），以及 tauri 版本、已有依赖。
4. 打开 src-tauri/tauri.conf.json：记录 csp 当前值（预期为 null）、是否已注册自定义协议。
5. 打开 src-tauri/src/commands.rs 与 lib.rs（或 main.rs）：逐个记录现有命令的名称、参数、返回类型、是否同步，特别是 open_path、read_bytes 和旧 PDF 渲染命令的实际名称与返回格式（PNG 字节数组、base64 或其他）。
6. 在前端代码中搜索 invoke( 调用（只读），记录前端正在调用哪些旧命令、依赖什么返回格式。不要修改前端文件。
7. 找到现有 GB18030 / Windows API 解码的调用点。

二、目标文件
- src-tauri/src/commands.rs（旧命令改为 async 薄包装）、新增 src-tauri/src/commands_v2.rs、src-tauri/src/state.rs、src-tauri/src/protocol.rs（quire-asset）、src-tauri/src/lib.rs（注册状态、命令、协议）、src-tauri/tauri.conf.json（CSP）、src-tauri/Cargo.toml（依赖），以及 src-tauri 下的测试。
- 如需把旧文本解码调用点切换到 quire_core::decode_text，可修改该调用点所在文件，但不得改变其对前端的返回格式。

三、禁止触碰
- 前端 src/pdf/*、Reader.tsx 及其他前端文件（前端切换由前端按兼容层契约另行进行）。
- quire-pdf/src/text.rs。
- 旧命令的参数名、参数类型和返回格式不得改变。
- 严禁 git checkout --、git restore、git reset --hard、git clean -fd；严禁 git push。

四、核心接口与实现要点
1. AppState 与引擎选择：
   pub struct AppState {
       pub pdf_engine: Arc<dyn PdfEngine + Send + Sync>,
       pub snapshots: Arc<quire_docs::DocSnapshotStore>,
       pub render_pool: Arc<quire_pdf::RenderPool>,
       pub limits: Arc<quire_core::QuireLimits>,
   }
   select_pdf_engine 默认返回 PureRustPdfEngine；pdfium 分支用 #[cfg(feature = "pdfium")] 包住，M1 默认 feature 不含 pdfium。

2. 新增 8 个 async 命令（全部 async fn，返回 Result<T, AppError>；参数用拥有所有权类型；IO/CPU 放渲染线程或 tauri::async_runtime::spawn_blocking）：
   open_document(path: String, tab_id: String) -> OpenedDocument
     OpenedDocument { docId, rev, kind: "pdf"|"markdown"|"text"|"docx"|"pptx"|"xlsx"|"unknown", sizeBytes, meta, engine?, rawUrl }
   release_document(doc_id: u64, rev: u32, tab_id: String) -> ()
   get_document_meta(doc_id: u64, rev: u32) -> DocumentMeta
   get_pdf_outline(doc_id: u64, rev: u32) -> Outline
   get_pdf_page_text(doc_id: u64, rev: u32, page: u32) -> PageTextLayer
   cancel_render_generation(tab_id: String, doc_id: u64, generation: u64) -> ()
     把该 tab 的 generation 提升到 max(current, generation)，并取消旧 token
   decode_text_document(doc_id: u64, rev: u32) -> DecodedText { text, encoding, hadReplacementChars }
   get_memory_stats() -> MemoryStats { snapshotBytes, snapshotPinnedBytes, bitmapCacheBytes, inflightRenderBytes, queuedJobs, renderThreads, hayroSessionRebuilds }
   - 页面位图不设命令，统一走 quire-asset 协议。
   - 错误统一序列化为 { code, message, retryable, details? }。
   - 在 lib.rs 的 generate_handler! 中同时注册旧命令与新命令。

3. 旧命令兼容层：
   - 把核对到的旧同步命令（如 open_path、read_bytes、旧 PDF 渲染命令）改为 async fn（或 #[tauri::command(async)]），内部用 spawn_blocking 或 RenderPool，委托给 DocSnapshotStore / RenderPool。
   - 保持原有参数和返回格式，确保现有 Reader.tsx 与 src/pdf/* 不改也能工作。旧命令若原来返回字符串错误，继续返回字符串，但字符串内容可包含错误码以便排查。
   - 旧命令每次被调用时记录一次 deprecation 日志（不记录文档内容）。
   - 旧命令打开的文档也计入 refs；若旧前端没有对应的释放调用，按现有行为处理并在汇报中说明。

4. quire-asset 异步协议：
   tauri::Builder::default().register_asynchronous_uri_scheme_protocol("quire-asset", handler)
   handler 把工作交给 RenderPool 或快照池，完成后调用 responder.respond(response)。
   路径（逻辑形式）：
   - 页面位图：/pdf/{docId}/{rev}/page/{page}?scale=1.5&rot=0&gen=12&fmt=rgba
   - 瓦片：    /pdf/{docId}/{rev}/page/{page}/tile/{col}/{row}?scale=4&tile=512&rot=0&gen=12&fmt=rgba
   - 原始字节：/doc/{docId}/{rev}/raw（支持 Range）
   Windows 上实际 URL 为 http://quire-asset.localhost/...，macOS/Linux 为 quire-asset://localhost/...；解析时只看 path 与 query，兼容两种形式。
   响应：
   - fmt=rgba：Content-Type: application/octet-stream，响应头 X-Quire-Width、X-Quire-Height、X-Quire-Effective-Scale、X-Quire-Pixel-Format: rgba8、X-Quire-Generation。
   - fmt=png：Content-Type: image/png。
   - 错误：HTTP 状态码 + JSON 体（AppError 的 JSON）：SNAPSHOT_GONE 404，RENDER_CANCELLED 409，RENDER_TIMEOUT 504，BUDGET_EXCEEDED 507，FILE_TOO_LARGE 413，PARSE_FAILED 422，UNSUPPORTED_FORMAT 422，参数非法 / 路径非数字 400。
   - Range：raw 支持单段 Range: bytes=start-end、bytes=start-、bytes=-suffix；成功 206 + Content-Range + Accept-Ranges: bytes；非法或越界 416；多段不支持，返回 416 或按无 Range 处理（选定一种并写测试）。无 Range 时 200 + Accept-Ranges: bytes。
   CORS：
   - 读取请求头 Origin，在 [http://tauri.localhost, https://tauri.localhost, tauri://localhost] 内则 Access-Control-Allow-Origin 回显该 Origin 并加 Vary: Origin；否则不加。
   - Access-Control-Expose-Headers: X-Quire-Width, X-Quire-Height, X-Quire-Effective-Scale, X-Quire-Pixel-Format, X-Quire-Generation, Content-Range, Accept-Ranges
   - OPTIONS 预检返回 204 并带上述 CORS 头。
   缓存：
   - 成功响应 Cache-Control: private, max-age=3600, immutable。
   - 错误响应 Cache-Control: no-store。
   安全：
   - 只接受 docId/rev 数字，不接受任何文件路径；路径中出现非数字或 ".." 返回 400。
   - 只服务已在快照池中的文档。
   小块二进制且需同时返回元数据的场景（如缩略图）可用 tauri::ipc::Response::new(bytes)；页面位图不走 IPC；不使用 base64 或 JSON 数字数组。

5. 严格 CSP（tauri.conf.json，替换 null）：
   "csp": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: quire-asset: http://quire-asset.localhost https://quire-asset.localhost; connect-src 'self' ipc: http://ipc.localhost quire-asset: http://quire-asset.localhost https://quire-asset.localhost; worker-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
   - script-src 不得包含 data: 或 blob:。
   - 该字符串是起点，需在 Windows release 构建中实际打开 PDF、DOCX、PPTX、XLSX 验证无 CSP 报错；worker-src blob: 若不需要可删除。手工验证若本次无法进行，在汇报中标为“待手工验证”。

6. 文本解码：把调用点切换到 quire_core::decode_text，保持对前端的返回格式不变（如旧接口只返回字符串，则返回 DecodedText.text）。

五、测试先行（TDD）
- 协议路径解析：三种合法 URL（含 Windows 形式 http://quire-asset.localhost）；非法 scale、非法 rot、非法 fmt；页码越界；路径中出现非数字、".."、文件路径。
- Range：完整请求、合法闭区间、bytes=start-、后缀 bytes=-n、越界区间 416、多段。
- CORS：三种允许 Origin 回显并带 Vary: Origin；未知 Origin 不回显；OPTIONS 返回 204；Expose-Headers 完整。
- 缓存头：成功 immutable；错误 no-store。
- 错误映射：各错误码到 HTTP 状态码逐一断言，错误体为 AppError JSON。
- 命令层：release 后访问返回 SNAPSHOT_GONE；cancel_render_generation 后旧 generation 请求返回 RENDER_CANCELLED；open_document 超过大小上限返回 FILE_TOO_LARGE。
- 兼容层：旧命令的参数与返回格式与改造前一致（用改造前记录的返回结构做对照测试）；旧命令声明为 async。
- CSP：测试读取 tauri.conf.json，断言 csp 不为 null，且 script-src 不含 data: 与 blob:。

六、验收命令
先用 src-tauri/Cargo.toml 中核对到的 <tauri-pkg> 替换：
cargo check -p <tauri-pkg>
cargo test --manifest-path src-tauri/Cargo.toml
若 -p 找不到该包，改用：cargo check --manifest-path src-tauri/Cargo.toml
cargo tree --manifest-path src-tauri/Cargo.toml -e normal
git status -sb

七、停止条件
- src-tauri check 0 错误；src-tauri 测试全部通过。
- csp 不再为 null。
- 旧命令在兼容层下保持原参数与返回格式；前端文件未被修改。
- 受保护的未提交改动仍在。
- 本地提交一次，不 push。汇报：commit hash、<tauri-pkg> 实际名称、测试通过数、修改文件列表、核对到的旧命令清单（名称、原返回格式、前端调用位置）、CSP 手工验证状态。然后停止。
~~~

**M1-T4 验收 Checklist**

- [ ] 已核对 `src-tauri/Cargo.toml` 的 package name，并用它执行 check / test。
- [ ] 已列出旧命令实际名称、参数、返回格式及前端调用位置。
- [ ] 8 个新命令均为 `async fn`，返回 `Result<T, AppError>`，错误体为 `{ code, message, retryable, details? }`。
- [ ] 旧命令改为 async 薄包装，参数与返回格式不变，有 deprecation 日志。
- [ ] `quire-asset` 支持页面、瓦片、raw + 单段 Range（206 / 416）。
- [ ] CORS 三种 Origin 回显、未知 Origin 不回显、`Expose-Headers` 完整、OPTIONS 204。
- [ ] 成功响应 `immutable`，错误响应 `no-store`；协议拒绝路径与非数字。
- [ ] 错误码 → HTTP 状态码映射正确。
- [ ] `csp` 不为 null，`script-src` 不含 `data:` / `blob:`；release 构建手工验证状态已记录。
- [ ] 文本解码已切换到 `encoding_rs` 实现，返回格式不变。
- [ ] 前端 `src/pdf/*`、`Reader.tsx` 未被修改；仅本地提交。

---

## 5. M1-T5 纯 Rust 中文 PDF 压测工具与回归集

~~~text
【M1-T5】Quire 纯 Rust 中文 PDF 压测工具与回归集（quire-pdf）

工作目录：D:\Qiuizi\project\Quire
前置依赖：M1-T3 已本地提交且 cargo test -p quire-pdf 通过（按串行顺序，在 M1-T4 之后执行）。

一、前置检查（只读）
1. git status -sb、git diff --stat；确认受保护的未提交改动仍在。
2. rustc --version >= 1.92；profile 无 panic = "abort"。
3. 查看 quire-pdf 是否已有 examples/、benches/ 或 tests/ 目录，以及 [[bench]] 配置。
4. 确认本机是否已有测试样本目录；没有则只创建目录说明与标注格式，不下载版权不明文件。

二、目标文件
- quire-pdf/examples/pdf_bench.rs（或 benches/），quire-pdf/tests/bench_smoke.rs，以及样本说明文件（例如 quire-pdf/tests/fixtures/pdf-bench/README.md 与标注格式示例）。
- 可新增仅用于开发的 dev-dependency（如计算 Unicode NFKC 的 unicode-normalization，MIT/Apache-2.0），不得进入正式依赖。

三、禁止触碰
- quire-pdf/src/text.rs 的原有逻辑（只能通过 M1-T3 的适配器调用）。
- 前端 src/pdf/*、Reader.tsx；src-tauri。
- 不提交样本 PDF 到仓库（除非确认可再分发）；CNKI 等平台下载的论文只在本机测试。
- 严禁 git checkout --、git restore、git reset --hard、git clean -fd；严禁 git push。

四、实现要点
1. 压测程序直接调用 PdfEngine / RenderPool（不经过 Tauri），输入样本目录与标注目录，输出 JSON 报告，并可选输出 Markdown 汇总。
2. 报告字段至少包含：样本编号与类别、engine（"hayro-lopdf"）、构建模式、CPU 与内存信息（能获取则填，不能则标记 unknown）、每页渲染耗时、首屏耗时 p50/p95、缓存命中翻页耗时 p95、峰值内存、连续翻页 200 次后的内存增长比例、文本字符准确率、阅读顺序正确率、无法映射字形比例、大纲标题正确率、大纲层级是否正确、大纲跳转页码正确率、错误码（S7）、panic 次数、hayro 会话重建次数、方案 A（每页新建 RenderCache）的对照耗时。
3. 文本准确率固定算法：标注文本与提取文本统一做 Unicode NFKC 归一化并去除空白，按字符级编辑距离计算 1 - 距离 / 标注长度。
4. 标注文件格式：每个样本一个 JSON，包含 expectedText（按页）、expectedReadingOrder（按页的段落顺序）、expectedOutline（标题、层级、0 基页码）。
5. 每个样本外层用 catch_unwind 或子进程隔离，记录 panic，不让单个样本中断整轮。
6. 判定：按下列阈值给每个指标 Pass / Watch / Fallback，并给出总体 Go / 局部兜底 / 建议评估 PDFium 的结论。

样本矩阵（8 类）：
S1 中文双栏学术论文：至少 3 份，含公式、页眉页脚、参考文献、脚注。
S2 特殊/内嵌/未内嵌 CJK 字体：宋体、仿宋、楷体、思源黑体；CIDFontType0 与 CIDFontType2；GBK/GB18030；至少 1 份竖排古籍或红头公文。
S3 多级书签大纲的中文教材/技术书：至少 3 份，含 UTF-16BE BOM 标题、PDFDocEncoding 标题、3 层以上嵌套、空目标或命名目标。
S4 超大体积 PDF：150–400 MB 扫描件或图册，另备 1 份超过 512 MiB 的文件（应返回 FILE_TOO_LARGE）。
S5 超高分辨率单页/复杂矢量图纸：CAD 导出，海量路径、透明度、渐变。
S6 扫描件 + 隐藏 OCR 文本层：至少 2 份。
S7 加密/权限受限/畸形/截断 PDF：需密码的加密文件（UNSUPPORTED_FORMAT，reason encrypted）、仅权限限制但空密码可打开的文件（应能正常阅读）、截断文件与随机字节改后缀（PARSE_FAILED）。
S8 快速连续翻页 + 多标签并发：同时打开 4–8 个标签，快速翻页、缩放、关闭。

阈值（建议门槛，非实测结果）：
指标 | Pass | Watch | Fallback
首屏渲染耗时 | p50 <= 300 ms 且 p95 <= 800 ms | p95 800–1500 ms | p95 > 1500 ms，或常见样本首屏 > 3 s
翻页响应（缓存命中） | p95 <= 50 ms | 50–150 ms | > 150 ms
主线程阻塞 | 0 次 > 50 ms | 偶发 50–100 ms | > 100 ms 且由后端命令引起
峰值内存（S4） | <= 快照字节 × 2 + 1 GiB | 超出但稳定 | 持续增长或接近可用内存
连续翻页 200 次后内存 | 增长 <= 10% | 10–25% | > 25% 且关闭标签后不回落
中文文本字符准确率 | >= 98% | 95–98% | < 95%
阅读顺序正确率 | >= 95% | 90–95% | < 90%
无法映射字形比例 | <= 1% | 1–5% | > 5%
大纲标题正确率 | >= 98% 且层级正确 | 95–98% | < 95% 或层级错乱
大纲跳转页码正确率 | >= 99% | 97–99% | < 97%
崩溃/panic 泄漏到进程 | 0 | — | 任何一次进程退出或无响应
畸形文件处理 | 全部返回明确错误码 | — | 挂起超过 render_timeout_ms × 2
主线程阻塞需要在桌面端运行时测量；纯后端压测程序无法测量时，报告中标记为 "notMeasured"，不得填 0。

结论规则：
- Go（进入 M2）：S1–S8 无崩溃、无卡死；性能与内存全部 Pass 或仅 Watch 且有优化方案；文本、阅读顺序、大纲均为 Pass；S7 全部返回正确错误码。
- 局部兜底：只有文本不达标 -> 保留 hayro 渲染，文本用 lopdf 兜底；只有大纲不达标 -> 改进 get_toc 后处理。均不引入 PDFium。
- 建议评估 PDFium（由 Qi 决定）：常见中文样本 hayro 渲染错误且升级无法解决；首屏 p95 > 1500 ms 或 S5 频繁 RENDER_TIMEOUT；lopdf 兜底后文本仍 < 95% 或无法映射字形 > 5%；无法捕获的崩溃或内存持续增长。需同时说明代价：Windows x64 约 7.5 MiB pdfium.dll，且 PDFium 非线程安全、调用被全局锁串行化。

五、测试先行（TDD）
- 准确率函数：完全相同为 1.0；全角/半角经 NFKC 后相同；空白差异不影响；已知编辑距离的样例结果正确；标注为空时不 panic。
- 阈值判定函数：每个指标在 Pass / Watch / Fallback 边界值上的判定正确。
- 大纲树对比：层级错乱能被识别。
- 冒烟测试：用代码生成的小 PDF 跑完整流程，输出的 JSON 含全部必需字段。
- S7 类：生成截断 PDF 与随机字节文件，验证报告记录 PARSE_FAILED。

六、验收命令
cargo check -p quire-pdf --examples
cargo test -p quire-pdf --test bench_smoke
cargo test -p quire-pdf
cargo run -p quire-pdf --release --example pdf_bench -- --samples <样本目录> --labels <标注目录> --out <报告目录>/quire-pdf-bench.json --markdown <报告目录>/quire-pdf-bench.md
（参数名以实现为准；报告目录放在仓库外或已被 .gitignore 忽略的位置。样本不全时，先用已有样本运行并在报告中列出缺失的样本类别。）

七、停止条件
- 压测程序在小样本上跑通，JSON 与 Markdown 报告字段完整，每个指标有 Pass / Watch / Fallback 结论。
- cargo test -p quire-pdf 全部通过。
- 样本文件未被加入 git；受保护的未提交改动仍在。
- 本地提交一次，不 push。汇报：commit hash、测试通过数、修改文件列表、报告路径、各类样本的结论与缺失样本。然后停止。
~~~

**M1-T5 验收 Checklist**

- [ ] 压测程序直接调用引擎 / 渲染池，输出 JSON（可选 Markdown）报告，字段完整。
- [ ] 文本准确率按 NFKC + 去空白 + 字符级编辑距离计算，有单测。
- [ ] 覆盖或明确列出缺失的 S1–S8 八类样本。
- [ ] 每个指标按 Pass / Watch / Fallback 判定，边界值有单测。
- [ ] 主线程阻塞无法测量时标记 `notMeasured`，不填 0。
- [ ] 报告记录 panic 次数、会话重建次数与方案 A 对照耗时。
- [ ] 给出 Go / 局部兜底 / 建议评估 PDFium 的总体结论。
- [ ] 样本未入库；`cargo test -p quire-pdf --test bench_smoke` 与 `cargo test -p quire-pdf` 全绿；仅本地提交。

---

## 6. M1-T4 前端过渡兼容层契约（给前端平滑切换用）

> 旧命令名称、参数和返回格式以 M1-T4 汇报中核对到的 `src-tauri/src/commands.rs` 为准。下表中的 `open_path`、`read_bytes` 来自此前的代码摸底；旧 PDF 渲染命令的名称尚未核对，表中写作“旧 PDF 渲染命令”。

### 6.1 保留的旧命令兼容层

| 旧命令（需核对实际名称） | M1 改造方式 | 参数 | 返回格式 | 内部委托 | 前端影响 |
|---|---|---|---|---|---|
| `open_path` | 同步 → `async` 薄包装 | 不变 | 不变 | `DocSnapshotStore::open`（含大小上限检查） | 无需改动；超大文件现在会收到错误而不是内存暴涨 |
| `read_bytes` | 同步 → `async` 薄包装 | 不变 | 不变 | 从快照 `Arc<[u8]>` 取字节 | 无需改动；后续可改走 `quire-asset` raw |
| 旧 PDF 渲染命令 | 同步 → `async` 薄包装 | 不变 | 不变（原 PNG / base64 等格式） | `RenderPool` + `BitmapLru`，按原格式编码 | 无需改动；渲染不再阻塞主线程 |
| 旧文本解码相关命令（若有） | 内部改用 `quire_core::decode_text` | 不变 | 不变 | `encoding_rs` | 无需改动；GB18030 跨平台一致 |

约定：

- 旧命令每次调用记录一次 deprecation 日志，便于确认前端是否已全部切换。
- 旧命令若原来以字符串返回错误，继续返回字符串；新命令才统一返回结构化错误体。
- 兼容层在前端完成第 6.3 节第 4 步之前不删除。

### 6.2 新增 M1 v2 命令与 `quire-asset` 二进制协议

**统一错误体**（命令 reject 值与协议错误响应体相同）：

~~~ts
type QuireError = {
  code:
    | "FILE_TOO_LARGE" | "UNSUPPORTED_FORMAT" | "PARSE_FAILED" | "RENDER_TIMEOUT"
    | "BUDGET_EXCEEDED" | "SNAPSHOT_GONE" | "RENDER_CANCELLED" | "IO_ERROR"
    | "ENCODING_ERROR" | "INVALID_ARGUMENT";
  message: string;      // 中文短句，可直接展示
  retryable: boolean;
  details?: unknown;    // 例如 { reason: "encrypted" }、{ pinnedBytes, limitBytes }
};
~~~

**8 个新增 async 命令**（Tauri 调用时参数名按 camelCase 传入）：

| 命令 | 入参 | 出参 | 主要错误 |
|---|---|---|---|
| `open_document` | `{ path: string, tabId: string }` | `{ docId, rev, kind, sizeBytes, meta, engine?, rawUrl }`，`kind` 为 `"pdf" \| "markdown" \| "text" \| "docx" \| "pptx" \| "xlsx" \| "unknown"` | `FILE_TOO_LARGE`、`BUDGET_EXCEEDED`、`IO_ERROR`、`UNSUPPORTED_FORMAT` |
| `release_document` | `{ docId: number, rev: number, tabId: string }` | `void` | `SNAPSHOT_GONE` |
| `get_document_meta` | `{ docId, rev }` | `DocumentMeta`（PDF 为 `PdfDocumentInfo`，含 `pageCount`、`pages`、`encrypted`、`pdfVersion`、`engine`） | `SNAPSHOT_GONE`、`PARSE_FAILED` |
| `get_pdf_outline` | `{ docId, rev }` | `{ items: OutlineItem[], warnings: string[] }`，`OutlineItem = { title, page: number \| null, children }`，`page` 为 0 基 | `SNAPSHOT_GONE`、`PARSE_FAILED` |
| `get_pdf_page_text` | `{ docId, rev, page }` | `{ page, spans, plainText, source, hadUnmappedGlyphs }`，`source` 为 `HayroGlyphs` 或 `LopdfFallback` | `INVALID_ARGUMENT`、`SNAPSHOT_GONE` |
| `cancel_render_generation` | `{ tabId, docId, generation }` | `void` | — |
| `decode_text_document` | `{ docId, rev }` | `{ text, encoding, hadReplacementChars }` | `SNAPSHOT_GONE` |
| `get_memory_stats` | 无 | `{ snapshotBytes, snapshotPinnedBytes, bitmapCacheBytes, inflightRenderBytes, queuedJobs, renderThreads, hayroSessionRebuilds }` | — |

> `source` 的序列化大小写落地包未明确规定，前端接入前以 M1-T3 的实际序列化结果为准。

**`quire-asset` 协议**（页面位图不设命令）：

| 用途 | 逻辑路径 | 成功响应 |
|---|---|---|
| 页面位图 | `/pdf/{docId}/{rev}/page/{page}?scale=1.5&rot=0&gen=12&fmt=rgba`（或 `fmt=png`） | `rgba`：`application/octet-stream` + `X-Quire-Width`、`X-Quire-Height`、`X-Quire-Effective-Scale`、`X-Quire-Pixel-Format: rgba8`、`X-Quire-Generation`；`png`：`image/png` |
| 瓦片 | `/pdf/{docId}/{rev}/page/{page}/tile/{col}/{row}?scale=4&tile=512&rot=0&gen=12&fmt=rgba` | 同上 |
| 原始文件 | `/doc/{docId}/{rev}/raw` | 200，或带 `Range` 时 206 + `Content-Range`；非法范围 416 |

协议错误：HTTP 状态码 + `QuireError` JSON。`SNAPSHOT_GONE` 404、`RENDER_CANCELLED` 409、`RENDER_TIMEOUT` 504、`BUDGET_EXCEEDED` 507、`FILE_TOO_LARGE` 413、`PARSE_FAILED` / `UNSUPPORTED_FORMAT` 422、参数非法 400。错误响应 `Cache-Control: no-store`，成功响应 `private, max-age=3600, immutable`。

**前端迁移示例**（URL 一律用 `convertFileSrc` 生成，不手写协议前缀；Windows 上实际是 `http://quire-asset.localhost/...`）：

~~~ts
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

// 1. 打开文档并持有引用
const doc = await invoke<OpenedDocument>("open_document", { path, tabId });

// 2. 页面位图（RGBA，直接放入 Canvas）
const pagePath = ["pdf", doc.docId, doc.rev, "page", page].join("/")
  + "?scale=" + scale + "&rot=0&gen=" + gen + "&fmt=rgba";
const res = await fetch(convertFileSrc(pagePath, "quire-asset"));
if (!res.ok) {
  const err = (await res.json()) as QuireError;
  if (err.code === "SNAPSHOT_GONE") { /* 重新 open_document */ }
  else if (err.code === "RENDER_CANCELLED") { /* 忽略，已有更新的视口 */ }
  throw err;
}
const w = Number(res.headers.get("X-Quire-Width"));
const h = Number(res.headers.get("X-Quire-Height"));
const effectiveScale = Number(res.headers.get("X-Quire-Effective-Scale"));
const rgba = new Uint8ClampedArray(await res.arrayBuffer()); // 非预乘 RGBA8
ctx.putImageData(new ImageData(rgba, w, h), 0, 0);

// 3. PNG 形式可直接作为 <img src>
img.src = convertFileSrc(pagePath.replace("fmt=rgba", "fmt=png"), "quire-asset");

// 4. 瓦片
const tilePath = ["pdf", doc.docId, doc.rev, "page", page, "tile", col, row].join("/")
  + "?scale=4&tile=512&rot=0&gen=" + gen + "&fmt=rgba";
const tileUrl = convertFileSrc(tilePath, "quire-asset");

// 5. Office 文件交给 @silurus/ooxml：直接 fetch 原始字节，不再经 IPC 整份拷贝
const rawUrl = convertFileSrc(["doc", doc.docId, doc.rev, "raw"].join("/"), "quire-asset");
const raw = await fetch(rawUrl).then((r) => r.arrayBuffer());

// 6. 翻页 / 缩放时提升代数，旧请求会被丢弃
await invoke("cancel_render_generation", { tabId, docId: doc.docId, generation: gen + 1 });

// 7. 关闭标签
await invoke("release_document", { docId: doc.docId, rev: doc.rev, tabId });
~~~

CSP 已允许 `quire-asset:`、`http://quire-asset.localhost`、`https://quire-asset.localhost` 出现在 `img-src` 与 `connect-src`，前端无需额外配置。

### 6.3 分步切换顺序（零“大爆炸”断链）

| 步骤 | 前端改动 | 后端状态 | 完成标志 |
|---|---|---|---|
| 0 | 不改前端 | M1-T4 合入：旧命令变 async 薄包装，新命令与协议并存 | 现有 `Reader.tsx` / `src/pdf/*` 行为不变，主线程不再被旧命令阻塞 |
| 1 | 统一错误处理：识别 `QuireError.code`（兼容旧字符串错误）；打开改用 `open_document`，关闭标签调用 `release_document` | 新旧命令同时可用 | 超大文件、加密文件、预算不足有明确提示；关闭标签后内存可回收 |
| 2 | PDF 页面渲染改走 `quire-asset` 位图 / 瓦片协议；翻页、缩放、关闭时调用 `cancel_render_generation` 并递增 `gen`；Office 文件改用 raw URL `fetch` | 旧 PDF 渲染命令保留 | 快速翻页无旧页回闪；IPC 不再传整页 PNG |
| 3 | 大纲、文本层改用 `get_pdf_outline` / `get_pdf_page_text`；文本文件改用 `decode_text_document` | 兼容层保留 | 目录与选中文本可用 |
| 4 | 确认前端不再 `invoke` 任何旧命令（后端 deprecation 日志为零） | 删除旧命令兼容层，单独提交 | 只剩 v2 命令与 `quire-asset` |

每一步都可单独回退到上一步，因为旧命令在第 4 步之前一直保留。

---

## 7. 待编码前核对的事项

- 各 crate 的实际目录与 `src-tauri` 的 package name。
- `src-tauri/src/commands.rs` 中旧命令的实际名称、参数与返回格式，以及前端调用位置。
- Qi 电脑的 Rust 工具链是否 ≥ 1.92，profile 是否设置了 `panic = "abort"`。
- 未提交的 `quire-pdf/src/text.rs` 的接口与完成度。
- CSP 字符串需在 Windows release 构建中实测。
