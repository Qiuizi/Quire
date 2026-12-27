# Quire M1 纯 Rust 落地方案（Landing Pack）

> 面向：产品经理 · 阅读器（与前端设计师方案汇总后呈 Qi）
> 编写：后端架构师，2026-12-27（北京时间）
> 已锁定决策：双线并行启动；PDF 走**纯 Rust 轻量路线（hayro + lopdf，不带 C++ DLL）**，同时保留可插拔的 PdfEngine 扩展位；许可证只用 MIT/Apache-2.0（及 BSD 类宽松许可证），不用 AGPL/GPL。
> 范围说明：本次**没有访问** Qi 的 Windows 电脑，也没有读 Quire 源码。现状描述来自产品经理的代码摸底和上一份 /workspace/quire-backend-arch-review.md。下文所有“先核对”的文件，都要由编码助手在动手前实际打开确认。

## 0. 本次核对过的依赖事实（写契约的依据）

| 依赖 | 版本（crates.io，2026-12-27） | 许可证 | 核对到的关键事实 |
|---|---|---|---|
| hayro | 0.10.0 | Apache-2.0 OR MIT | MSRV 为 Rust 1.92。公开入口：pub fn render<'a>(page: &'a Page<'a>, cache: &RenderCache<'a>, interpreter_settings: &InterpreterSettings, render_settings: &RenderSettings, pixmap_settings: &PixmapSettings) -> Pixmap，另有 pub fn render_into<'a>(page, cache, interpreter_settings, render_settings, ctx: &mut RenderContext, transform: Affine)，可用来做旋转、裁剪和瓦片。默认 feature 含 embed-fonts、embed-cmaps。 |
| hayro::RenderCache | 0.10.0 | 同上 | 文档注释为“A cache shared across renders of pages from the same PDF”。源码字段：interpreter_cache: InterpreterCache<'a>、outline_cache: Rc<RefCell<OutlineCache>>、glyph_cache: Rc<RefCell<GlyphCache>>、hinting_cache。**Rc/RefCell 意味着 RenderCache 不是 Send，也不是 Sync。** 生命周期 'a 经 InterpreterCache<'a> → FontCache<'a> → Font<'a> 最终指向 PDF 字节（Dict<'a> 内部是 &'a [u8]）。 |
| hayro-syntax | 0.10.0 | 同上 | Pdf::new(data: impl Into<PdfData>) -> Result<Pdf, LoadPdfError>，LoadPdfError 只有 Decryption(DecryptionError) 和 Invalid 两种。Pdf::new_with_password(data, password)。PdfData 可由 Arc<T> 构造（T: AsRef<[u8]> + Send + Sync + 'static），也可由 Vec<u8> 构造，所以快照字节可以零拷贝共享给 hayro。Page 提供 render_dimensions()（已计入页面自身 /Rotate）、rotation()、media_box()、crop_box()、intersected_crop_box()、initial_transform(invert_y)。 |
| hayro 输出尺寸 | 0.10.0 | 同上 | render 内部用 (width * x_scale) as u16 计算目标尺寸。Rust 中浮点转整数是饱和转换，所以单边最大 65535 像素，超出会被截到 65535，**这不是内存预算**，像素上限必须由 Quire 自己在调用前算好。 |
| hayro 文本 | 0.10.0 | 同上 | 没有现成的文本提取 API。hayro-interpret 的 Device<'a> trait 有 draw_glyph_run(&mut self, glyph_run, props, draw_mode)，Glyph::as_unicode() -> Option<BfString>，GlyphRun 有 glyphs() 和 writing_mode()。可以自研带坐标的文本层（即当前未提交代码的方向）。hayro 仓库里有 examples/extract_html.rs，可作参考。 |
| vello_common Pixmap（hayro 返回类型） | 随 hayro 引入 | — | 像素是**预乘 alpha 的 RGBA8**。可用 data_as_u8_slice()、take_rgba8(alpha_type)（可转成非预乘）、into_png()。宽高类型为 u16。 |
| lopdf | 0.48.0 | MIT | Document::load_mem(buffer: &[u8])、load_mem_with_options(buffer, LoadOptions)。LoadOptions 有 password、max_decompressed_size（默认 DEFAULT_MAX_DECOMPRESSED_SIZE = 256 MiB）等字段。Document::get_toc() -> Result<Toc>，Toc { toc: Vec<TocType>, errors: Vec<String> }，TocType { level: usize, title: String, page: usize }。get_toc 源码处理 UTF-16BE（FE FF）、UTF-16LE（FF FE）、UTF-8 BOM 和无 BOM 的 PDFDocEncoding/UTF-8；目标不是本文档页面的条目（如 GoToR、无法解析的目标）会被跳过并写进 Toc.errors。文本：extract_text(&self, page_numbers: &[u32]) -> Result<String>、extract_text_with_limit(&self, page_numbers, max_decompressed_size) -> Result<String>，**只返回纯字符串，没有坐标**。另有 is_encrypted()、decrypt(&mut self, password)。 |
| tauri | 2.13.1（稳定版） | — | Builder::register_asynchronous_uri_scheme_protocol(uri_scheme, handler)，handler 形如 Fn(UriSchemeContext<'_, R>, Request<Vec<u8>>, UriSchemeResponder)。官方警告：自定义协议在不同平台的 Origin 不同，macOS/iOS/Linux 为 <scheme>://localhost，Windows/Android 默认为 http://<scheme>.localhost。前端用 convertFileSrc(path, protocol) 生成平台正确的 URL。tauri::ipc::Response::new(body)，InvokeResponseBody 有 Json(String) 和 Raw(Vec<u8>)，且实现了 From<Vec<u8>>。不带 async 的命令在主线程执行；async 命令在独立异步任务上执行；async 命令带借用参数（如 State<'_, T>）时返回类型必须是 Result。tauri::async_runtime::spawn_blocking 可用。 |
| Tauri CSP | 官方文档 | — | 只有在配置里设置了 CSP 才启用保护。官方提醒不要在 script-src 放 data: 和 blob:。使用 WebAssembly 时 script-src 需要 'wasm-unsafe-eval'。Tauri 编译时会自动给 script-src/style-src 追加 nonce 和 hash。 |
| encoding_rs | 0.8.44 | (Apache-2.0 OR MIT) AND BSD-3-Clause | Encoding::for_bom(buffer) -> Option<(&'static Encoding, usize)>；decode(&self, bytes) -> (Cow<str>, &'static Encoding, bool)（带 BOM 嗅探）；decode_without_bom_handling_and_without_replacement(&self, bytes) -> Option<Cow<str>>；decode_without_bom_handling(&self, bytes) -> (Cow<str>, bool)。提供 GB18030 静态编码。 |
| thiserror / tokio-util / tokio | 2.0.24 / 0.7.20 / — | MIT OR Apache-2.0 / MIT | tokio_util::sync::CancellationToken 有 cancel、cancelled、child_token、is_cancelled、drop_guard。tokio::sync::Semaphore 有 acquire、acquire_owned、try_acquire 等。 |

注意：hayro 0.10.0 要求 Rust ≥ 1.92。编码前先用 rustc --version 确认 Qi 电脑的工具链；本方案没有检查那台电脑。

---

## 1. M1 核心 Rust Trait 与 Tauri 2 Command / 错误 / 协议 / CSP 契约

### 1.1 PdfEngine 抽象（quire-pdf）

设计原则：
- trait 方法全部是**同步**的，因为 hayro 和 lopdf 都是同步 CPU 调用。异步、排队、取消、超时由外层 RenderPool 负责，trait 本身不感知运行时。
- 引擎实例按文档创建：PdfEngine::open 返回 Box<dyn PdfDoc>。文档句柄持有解析结果和（在渲染线程内的）缓存。
- 所有输入都是不可变快照字节 Arc<[u8]>，不传路径，避免渲染期间文件被外部改写。

~~~rust
// quire-pdf/src/engine.rs
use std::sync::Arc;
use quire_core::{AppError, DocId, Rev};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineId { HayroLopdf, Pdfium }   // Pdfium 仅在 feature = "pdfium" 时可用

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize { pub width_pt: f32, pub height_pt: f32, pub rotation: u16 } // rotation: 0/90/180/270，来自页面自身 /Rotate

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfDocumentInfo {
    pub page_count: u32,
    pub pages: Vec<PageSize>,
    pub encrypted: bool,
    pub pdf_version: String,
    pub engine: EngineId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Rotation { R0, R90, R180, R270 }   // 用户附加旋转，叠加在页面自身 /Rotate 之上

#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub struct RectPt { pub x: f32, pub y: f32, pub w: f32, pub h: f32 } // 页面坐标系，单位 pt，原点左上

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BitmapFormat { Rgba, Png }  // Rgba = 非预乘 RGBA8，行优先，无填充

#[derive(Debug, Clone)]
pub struct RenderRequest {
    pub doc_id: DocId,
    pub rev: Rev,
    pub page: u32,                 // 0 基
    pub scale: f32,                // 1.0 = 72 dpi 下 1pt = 1px；前端传 CSS 像素比后的值
    pub rotation: Rotation,
    pub clip_rect: Option<RectPt>, // None = 整页；Some = 瓦片
    pub format: BitmapFormat,
    pub generation: u64,           // 视口代数，用于丢弃过期请求
}

#[derive(Debug, Clone)]
pub struct RenderedBitmap {
    pub width: u32,
    pub height: u32,
    pub format: BitmapFormat,
    pub effective_scale: f32,      // 因像素预算被降采样时，小于请求的 scale
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    pub title: String,
    pub page: Option<u32>,         // 0 基；无法解析目标时为 None
    pub children: Vec<OutlineItem>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outline { pub items: Vec<OutlineItem>, pub warnings: Vec<String> }

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quad { pub x: f32, pub y: f32, pub w: f32, pub h: f32 } // pt，原点左上，已按页面旋转归一

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSpan {
    pub text: String,
    pub bbox: Quad,
    pub font_size_pt: f32,
    pub dir: TextDir,              // Horizontal | Vertical
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageTextLayer {
    pub page: u32,
    pub spans: Vec<TextSpan>,      // 已按阅读顺序排列
    pub plain_text: String,
    pub source: TextSource,        // HayroGlyphs | LopdfFallback
    pub had_unmapped_glyphs: bool, // 有字形无法映射到 Unicode（常见于缺 ToUnicode 的 CJK 字体）
}

pub trait PdfEngine: Send + Sync {
    fn id(&self) -> EngineId;
    fn open(&self, bytes: Arc<[u8]>, password: Option<&str>) -> Result<Box<dyn PdfDoc>, AppError>;
}

pub trait PdfDoc: Send + Sync {
    fn info(&self) -> &PdfDocumentInfo;
    /// 只能在渲染线程上调用（见 1.1.2 的 !Send 约束）。实现内部自行处理缓存。
    fn render(&self, req: &RenderRequest, budget: &RenderBudget) -> Result<RenderedBitmap, AppError>;
    fn outline(&self) -> Result<Outline, AppError>;
    fn page_text(&self, page: u32) -> Result<PageTextLayer, AppError>;
}
~~~

说明：PdfDoc: Send + Sync 是对外约束；hayro 的 RenderCache 不满足 Send，所以它**不能作为 PdfDoc 的字段跨线程共享**，处理方式见 1.1.2。

#### 1.1.1 默认实现 PureRustPdfEngine（engine id "hayro-lopdf"）

- 打开：hayro_syntax::Pdf::new(PdfData::from(bytes.clone()))，bytes 为 Arc<[u8]>，零拷贝。LoadPdfError::Decryption(_) 映射为 UNSUPPORTED_FORMAT（M1 不支持需要密码的加密文档，details 里写 reason: "encrypted"）；LoadPdfError::Invalid 映射为 PARSE_FAILED。
- 渲染：hayro::render / hayro::render_into。用户附加旋转和瓦片通过 render_into 的 transform 组合实现；输出 Pixmap 是预乘 alpha，交给前端前用 take_rgba8(非预乘) 转成非预乘 RGBA，或按 fmt=png 用 into_png()。
- 大纲：lopdf Document::load_mem_with_options(&bytes, LoadOptions { max_decompressed_size: Some(limits.lopdf_max_decompressed_bytes), .. }) 后调用 get_toc()。TocType 是扁平列表加 level，需要按 level 还原成 OutlineItem 树；page 从 1 基转成 0 基。Toc.errors 原样放进 Outline.warnings。lopdf 会跳过无法定位到本文档页面的条目，所以这类条目不会出现在结果里，只能从 warnings 看到。**lopdf 解析会构建可修改的对象模型，内存通常高于只读解析**，因此大纲只在首次请求时解析，结果缓存到文档句柄，lopdf Document 用完即释放。
- 文本层：首选 hayro 自研 Device，在 draw_glyph_run 中收集 Glyph::as_unicode() 和字形位置，得到带坐标的 TextSpan；无法映射 Unicode 的字形计入 had_unmapped_glyphs。若 hayro 文本层为空或 had_unmapped_glyphs 比例过高，则用 lopdf extract_text_with_limit 取纯文本作为兜底（source = LopdfFallback，spans 为空，前端退化为“仅可复制全文、不可按坐标选中”）。**先核对现有未提交的 hayro 文本层代码，能复用就复用，不重写。**

#### 1.1.2 RenderCache 的生命周期与线程归属（如实说明借用检查的取舍）

事实：
1. RenderCache<'a> 不是 Send/Sync（内部 Rc<RefCell<_>>）。
2. 'a 指向文档字节。缓存是在第一次渲染时才装入借用文档的字体数据，所以它在逻辑上借用了那个 Pdf。
3. 把 Pdf 和借用它的 RenderCache<'a> 放进同一个普通结构体会形成自引用结构，安全 Rust 无法直接表达。

可选方案与取舍：

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| A. 每次渲染新建 RenderCache | 在 spawn_blocking 闭包里 RenderCache::new()，渲染完即丢 | 最简单，无生命周期问题，可直接用 spawn_blocking | 失去跨页字形/轮廓缓存复用，连续翻页会重复解析字体 |
| B. 专用渲染线程 + 局部变量会话（**M1 推荐**） | 启动固定数量的 std::thread 渲染线程。每个线程的循环里用局部变量持有当前文档的 Pdf 和 RenderCache::new()；同一文档的后续任务继续用这组局部变量；切换文档时离开作用域，二者一起释放 | 纯安全代码；同一文档连续渲染时跨页复用成立；RenderCache 不跨线程 | 一个线程同一时刻只保留一个文档的缓存；多个文档在同一线程上交错时会重建缓存 |
| C. ouroboros / yoke 自引用封装 | 用第三方 crate 把 Pdf 与 RenderCache 绑成自引用结构 | 可以把多个文档的缓存放进线程内的 HashMap | 引入 unsafe 封装和额外依赖；RenderCache 仍是 !Send，封装后依然只能留在所属线程，收益有限 |
| D. unsafe 生命周期延长 + thread_local | 把 'a 延长为 'static 存进 thread_local | 灵活 | 释放顺序一旦出错就是悬垂引用，M1 不采用 |

**M1 决定：采用方案 B。** 具体规则：
- 渲染线程数 = limits.render_threads（默认 available_parallelism().clamp(2, 4)）。
- 任务按 doc_id 哈希固定分配到某个渲染线程（同一文档总落在同一线程），减少交错导致的缓存重建。
- 每个线程维护“当前会话”：若新任务的 (doc_id, rev) 与当前会话相同则复用 RenderCache，否则丢弃旧会话并新建。
- 文档句柄被释放时，向对应线程发送 DropSession { doc_id, rev }，避免已关闭文档的缓存滞留。
- 在 M1-T5 压测中记录“缓存重建次数”和方案 A 的对照耗时；如果方案 B 的收益不明显，可以退回方案 A，不影响对外契约。
- 方案 C 只作为 M2 以后的备选，前提是压测证明多文档交错是瓶颈。

#### 1.1.3 可插拔扩展位

~~~rust
// src-tauri/src/state.rs
pub struct AppState {
    pub pdf_engine: Arc<dyn PdfEngine + Send + Sync>,
    pub snapshots: Arc<quire_docs::DocSnapshotStore>,
    pub render_pool: Arc<quire_pdf::RenderPool>,
    pub limits: Arc<quire_core::QuireLimits>,
}

pub fn select_pdf_engine(limits: &QuireLimits) -> Arc<dyn PdfEngine + Send + Sync> {
    #[cfg(feature = "pdfium")]
    if limits.preferred_pdf_engine == EngineId::Pdfium {
        return Arc::new(pdfium_engine::PdfiumEngine::new(/* 动态库路径 */));
    }
    Arc::new(quire_pdf::PureRustPdfEngine::new(limits.clone()))
}
~~~

- M1 默认 feature 不包含 pdfium，构建产物里没有 pdfium.dll。
- 所有 PDF 元数据响应带 engine 字段（"hayro-lopdf"），便于压测和问题定位。
- 运行时兜底切换（hayro 失败后自动改用 PDFium）只在启用 pdfium feature 后才有意义；M1 只保留接口和错误码，不做自动切换。

### 1.2 异步有界渲染池与取消（quire-pdf / src-tauri）

~~~rust
pub struct RenderPool {
    threads: Vec<RenderThreadHandle>,      // 专用 std::thread，数量 = limits.render_threads
    queue: Mutex<BinaryHeap<PrioritizedJob>>, // 可见页优先，其次按提交时间
    wake: Condvar,
    inflight_bytes: AtomicU64,             // 正在渲染的位图估算字节
}

pub struct ViewportKey { pub tab_id: String, pub doc_id: DocId }

pub struct ViewportState {
    pub generation: AtomicU64,                       // 前端每次翻页/缩放/关闭时递增
    pub cancel: Mutex<CancellationToken>,            // 与 generation 同步更换
}
~~~

规则：
1. **并发上限**：渲染线程数 = available_parallelism().clamp(2, 4)，照顾 Qi 的 Windows 电脑，最多 4 个并行渲染。tokio::sync::Semaphore 用于限制**同时在途的协议请求和预取任务**进入队列的数量（例如 线程数 × 4），防止队列无限增长；真正的 CPU 并行度由渲染线程数决定。
2. **优先级**：PrioritizedJob 排序键为 (priority, submitted_at)，priority：Visible = 0，AdjacentPrefetch = 1，Background = 2。
3. **代数（generation）**：每个 ViewportKey 一个 AtomicU64。请求携带 generation；若小于当前值，视为过期。
4. **取消时机**：
   - 入队前：过期请求直接返回 RENDER_CANCELLED。
   - 出队后、开始渲染前：再检查一次 generation 和 CancellationToken::is_cancelled()，过期则丢弃。
   - 渲染中：hayro 的 render 是同步调用，**无法中途打断**。
   - 渲染完成后：再次检查 generation，过期结果直接丢弃，不写缓存、不回传。
5. **超时**：协议处理端用 tokio::time::timeout(render_timeout_ms) 等待结果。超时只代表“放弃等待并返回 RENDER_TIMEOUT”，**不会终止渲染线程**。该任务仍占用线程直到自然结束，结束后结果丢弃。因此防内存暴涨必须依靠像素预算和文件上限，而不是超时。
6. **panic 隔离**：渲染线程在每次任务外层用 std::panic::catch_unwind(AssertUnwindSafe(...)) 包住 hayro/lopdf 调用，panic 转成 PARSE_FAILED（details.reason = "panic"），线程继续处理下一个任务；若 panic 破坏了当前会话，则丢弃该会话。前提是 panic 策略为 unwind（默认）；若 Cargo profile 设置了 panic = "abort"，catch_unwind 无效，需要改回 unwind 或接受进程退出。编码时先核对 Cargo.toml 的 profile。
7. **主线程**：所有命令声明为 async fn，文件读取、解析、渲染都不在主线程执行。

### 1.3 引用计数快照池与内存/像素预算（quire-docs）

~~~rust
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, serde::Serialize, serde::Deserialize)]
pub struct DocId(pub u64);
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, serde::Serialize, serde::Deserialize)]
pub struct Rev(pub u32);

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
    pub pdf: Mutex<Option<Arc<dyn PdfDoc>>>, // 惰性打开的 PDF 句柄
}

pub struct SnapshotHandle { pub doc_id: DocId, pub rev: Rev, pub bytes: Arc<[u8]> } // 渲染任务持有 Arc，保证渲染期间字节不被释放

impl DocSnapshotStore {
    pub fn open(&self, path: &Path) -> Result<OpenedDocument, AppError>;   // refs += 1
    pub fn acquire(&self, doc_id: DocId, rev: Rev) -> Result<SnapshotHandle, AppError>; // 内部使用者 +1，或只克隆 Arc
    pub fn release(&self, doc_id: DocId, rev: Rev) -> Result<(), AppError>; // refs -= 1，最低到 0
    pub fn stats(&self) -> MemoryStats;
}
~~~

规则：
- **打开**：先 fs::metadata 取大小，超过 max_file_bytes 直接返回 FILE_TOO_LARGE，不读取内容。然后读取一次到 Arc<[u8]>，计算 blake3。
- **复用**：(canonical_path, size, mtime_ns) 相同且 blake3 相同 → 复用已有快照，refs += 1。路径相同但内容变化 → 新建 rev（递增），旧标签继续持有旧 rev，不会串档。
- **释放**：release_document 使 refs -= 1。refs == 0 的快照进入可淘汰集合，但可以暂时保留作为缓存。
- **淘汰**：只在 refs == 0 的快照中按 LRU 淘汰，直到总字节数 ≤ max_snapshot_pool_bytes。
- **全部被钉住且超预算**：不淘汰仍被标签使用的快照，新打开返回 BUDGET_EXCEEDED，details 给出 pinnedBytes 和 limitBytes，前端提示关闭部分标签。
- **在途保护**：渲染任务持有 SnapshotHandle（Arc 克隆）。即使标签关闭且快照被淘汰，字节也会在任务结束后才释放。
- **访问已淘汰快照**：返回 SNAPSHOT_GONE，前端重新 open_document。

QuireLimits 默认值（全部可配置，放在 quire-core）：

| 字段 | 默认值 | 说明 |
|---|---|---|
| max_file_bytes | 512 MiB | 超过则拒绝打开 |
| max_page_pixels | 32 MP（32 × 10^6 像素） | 超过则自动降低 scale；若降低后仍超（极大页面）则改瓦片 |
| max_snapshot_pool_bytes | 512 MiB | 快照字节总量 |
| max_render_cache_bytes | 256 MiB | 渲染结果位图 LRU |
| max_inflight_render_bytes | 256 MiB | 正在渲染和排队的位图估算总量 |
| render_timeout_ms | 15 000 | 单页等待上限 |
| render_threads | available_parallelism().clamp(2, 4) | 渲染线程数 |
| lopdf_max_decompressed_bytes | 64 MiB | 传给 lopdf LoadOptions.max_decompressed_size，低于 lopdf 默认的 256 MiB，防止解压炸弹 |
| prefetch_adjacent_pages | 1 | 当前页前后各预取 1 页 |

像素预算计算：目标像素 = ceil(宽_pt × scale) × ceil(高_pt × scale)（按旋转后的尺寸）。超过 max_page_pixels 时 effective_scale = scale × sqrt(max_page_pixels / 目标像素)。另外单边不得超过 65535（hayro 的 u16 上限），超过时同样降采样或瓦片。

### 1.4 Tauri 2 二进制传输与跨页 RenderCache 复用（src-tauri）

#### 自定义异步协议 quire-asset

注册：tauri::Builder::default().register_asynchronous_uri_scheme_protocol("quire-asset", handler)。handler 内把实际工作交给 RenderPool 或快照池，完成后调用 responder.respond(response)。

URL（逻辑形式）：
- 页面位图：quire-asset://localhost/pdf/{docId}/{rev}/page/{page}?scale=1.5&rot=0&gen=12&fmt=rgba
- 瓦片：quire-asset://localhost/pdf/{docId}/{rev}/page/{page}/tile/{col}/{row}?scale=4&tile=512&rot=0&gen=12&fmt=rgba
- 原始字节：quire-asset://localhost/doc/{docId}/{rev}/raw（支持 Range）

**平台 URL 差异**：Windows 上 WebView 实际访问的是 http://quire-asset.localhost/...，macOS/Linux 上是 quire-asset://localhost/...。前端统一用 convertFileSrc(path, "quire-asset") 生成 URL，不手写协议前缀。

响应约定：
- fmt=rgba：Content-Type: application/octet-stream，响应头 X-Quire-Width、X-Quire-Height、X-Quire-Effective-Scale、X-Quire-Pixel-Format: rgba8、X-Quire-Generation。前端用响应头拿宽高，body 直接放进 ImageData 或 Canvas。
- fmt=png：Content-Type: image/png，可直接作为 <img src>。
- 错误：HTTP 状态码 + application/problem+json 风格的 JSON 体，内容就是 AppError 的 JSON。对应关系：SNAPSHOT_GONE → 404，RENDER_CANCELLED → 409，RENDER_TIMEOUT → 504，BUDGET_EXCEEDED → 507，FILE_TOO_LARGE → 413，PARSE_FAILED → 422，参数非法 → 400。
- Range：raw 支持单段 Range: bytes=start-end，成功返回 206、Content-Range、Accept-Ranges: bytes；范围非法返回 416。不支持多段。Office 文件交给前端 @silurus/ooxml 时通过这个 URL fetch，不再经 IPC 整份拷贝。

CORS 与 Origin：
- 发起请求的页面 Origin：Windows 为 http://tauri.localhost，macOS/Linux 为 tauri://localhost（若启用 https scheme 则为 https://tauri.localhost）。
- 处理方式：读取请求头 Origin，若在允许列表 [http://tauri.localhost, https://tauri.localhost, tauri://localhost] 内，则 Access-Control-Allow-Origin 回显该 Origin，并加 Vary: Origin；否则不加该头。<img> 加载不需要 CORS，fetch 需要。
- 暴露自定义响应头：Access-Control-Expose-Headers: X-Quire-Width, X-Quire-Height, X-Quire-Effective-Scale, X-Quire-Pixel-Format, X-Quire-Generation, Content-Range, Accept-Ranges。
- 预检：对 OPTIONS 返回 204 并带上述 CORS 头。

缓存：
- URL 中含 rev，同一 rev 的内容不可变，所以 Cache-Control: private, max-age=3600, immutable。
- 错误响应一律 Cache-Control: no-store，避免 WebView 缓存住一次失败。

安全：
- 协议只接受 docId/rev 数字，不接受任何文件路径，杜绝路径穿越。
- 只服务已在快照池中的文档。

#### tauri::ipc::Response

小块二进制且需要同时返回结构化元数据的场景（例如缩略图）可以用命令直接返回 tauri::ipc::Response::new(bytes)，前端得到 ArrayBuffer。页面位图默认走协议，不走 IPC。不要用 base64 或 JSON 数字数组。

#### 跨页渲染结果缓存 RenderCache（注意与 hayro::RenderCache 区分）

~~~rust
#[derive(Hash, Eq, PartialEq, Clone)]
pub struct BitmapKey {
    pub doc_id: DocId,
    pub rev: Rev,
    pub page: u32,
    pub scale_milli: u32,       // round(effective_scale × 1000)
    pub rot: u16,
    pub tile_key: Option<(u16, u16, u16)>, // (col, row, tile_size)
    pub format: BitmapFormat,
    pub engine: EngineId,
}

pub struct BitmapLru { /* 按字节计费的 LRU，上限 max_render_cache_bytes */ }
~~~

- 命中直接返回，不进渲染队列。
- 预取：可见页渲染完成后，把前后 prefetch_adjacent_pages 页以 AdjacentPrefetch 优先级入队；预取任务同样带 generation，翻页后过期即丢弃。
- 淘汰顺序：内存紧张时先淘汰预取页和 refs == 0 文档的位图，再淘汰其他。
- 快照释放时，删除该 (doc_id, rev) 的全部位图。

### 1.5 Tauri 2 Command 清单、类型化错误、严格 CSP 与 encoding_rs

#### 命令清单

所有命令为 async fn，返回 Result<T, AppError>；涉及 CPU 或 IO 的部分放到渲染线程或 tauri::async_runtime::spawn_blocking。参数一律用拥有所有权的类型（String 等），状态用 tauri::State<'_, AppState>。

~~~rust
#[tauri::command]
async fn open_document(state: State<'_, AppState>, path: String, tab_id: String)
    -> Result<OpenedDocument, AppError>;
// OpenedDocument { docId, rev, kind: "pdf"|"markdown"|"text"|"docx"|"pptx"|"xlsx"|"unknown",
//                  sizeBytes, meta: DocumentMeta, engine?: EngineId, rawUrl: String }

#[tauri::command]
async fn release_document(state: State<'_, AppState>, doc_id: u64, rev: u32, tab_id: String)
    -> Result<(), AppError>;

#[tauri::command]
async fn get_document_meta(state: State<'_, AppState>, doc_id: u64, rev: u32)
    -> Result<DocumentMeta, AppError>;
// PDF: DocumentMeta::Pdf(PdfDocumentInfo)；文本类: { encoding, lineCount }；其他: 基础信息

#[tauri::command]
async fn get_pdf_outline(state: State<'_, AppState>, doc_id: u64, rev: u32)
    -> Result<Outline, AppError>;

#[tauri::command]
async fn get_pdf_page_text(state: State<'_, AppState>, doc_id: u64, rev: u32, page: u32)
    -> Result<PageTextLayer, AppError>;

#[tauri::command]
async fn cancel_render_generation(state: State<'_, AppState>, tab_id: String, doc_id: u64, generation: u64)
    -> Result<(), AppError>;
// 把该 tab 的 generation 提升到 max(current, generation)，并取消旧 token

#[tauri::command]
async fn decode_text_document(state: State<'_, AppState>, doc_id: u64, rev: u32)
    -> Result<DecodedText, AppError>;

#[tauri::command]
async fn get_memory_stats(state: State<'_, AppState>)
    -> Result<MemoryStats, AppError>;
// MemoryStats { snapshotBytes, snapshotPinnedBytes, bitmapCacheBytes, inflightRenderBytes,
//               queuedJobs, renderThreads, hayroSessionRebuilds }
~~~

兼容性：现有 open_path、read_bytes 等 v0.1 命令先保留，内部改为调用新快照池，前端切换完成后再删除。具体命令名以实际 commands.rs 为准。

页面位图不设命令，统一通过 quire-asset 协议获取。

#### 类型化错误

~~~rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    FileTooLarge,
    UnsupportedFormat,
    ParseFailed,
    RenderTimeout,
    BudgetExceeded,
    SnapshotGone,
    RenderCancelled,
    IoError,
    EncodingError,
    InvalidArgument,
}

#[derive(Debug, thiserror::Error)]
pub enum AppError { /* 每个变体对应一个 ErrorCode */ }

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorPayload {
    pub code: ErrorCode,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

impl serde::Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        self.to_payload().serialize(s)
    }
}
~~~

| code | retryable | 触发条件 |
|---|---|---|
| FILE_TOO_LARGE | false | 文件大小超过 max_file_bytes |
| UNSUPPORTED_FORMAT | false | 格式不支持；需要密码的加密 PDF（details.reason = "encrypted"） |
| PARSE_FAILED | false | 解析失败、文件畸形或截断、引擎内部 panic 被捕获 |
| RENDER_TIMEOUT | true | 单页等待超过 render_timeout_ms |
| BUDGET_EXCEEDED | true | 所有快照都被钉住且超出预算，或在途渲染字节超限且无法淘汰 |
| SNAPSHOT_GONE | true | docId/rev 不存在或已被淘汰 |
| RENDER_CANCELLED | false | 请求的 generation 已过期或被取消 |
| IO_ERROR | true | 文件读取失败、权限不足 |
| ENCODING_ERROR | false | 文本解码失败（正常情况下 GB18030 兜底会给出替换字符，不报错；仅在输入非法参数时使用） |
| INVALID_ARGUMENT | false | 页码越界、scale 非正数或非有限值、rot 不是 0/90/180/270 |

message 面向用户，用中文短句，不包含文档内容；路径只在必要时出现在 details 中。thiserror 只负责 Display/Error，Serialize 需要手写，如上所示。

#### 严格 CSP（tauri.conf.json）

~~~json
{
  "app": {
    "security": {
      "csp": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: quire-asset: http://quire-asset.localhost https://quire-asset.localhost; connect-src 'self' ipc: http://ipc.localhost quire-asset: http://quire-asset.localhost https://quire-asset.localhost; worker-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    }
  }
}
~~~

- script-src 只允许 'self' 和 'wasm-unsafe-eval'（@silurus/ooxml 的 WASM 需要），**不包含 data: 和 blob:**。
- img-src 中的 data: 和 blob: 只用于图片显示，不影响脚本保护。
- style-src 暂留 'unsafe-inline'，因为 Tauri 会注入 nonce，带 nonce 时 'unsafe-inline' 会被浏览器忽略；若前端运行时注入样式被拦截，再按实际情况调整，必要时使用 dangerousDisableAssetCspModification 的 style-src 选项，并记录原因。
- worker-src blob: 是否需要，取决于 @silurus/ooxml 是否用 blob Worker 加载；以实际运行时控制台的 CSP 报错为准，不需要就删掉。
- 以上字符串是起点，必须在 Windows 的 release 构建中实际打开 PDF、DOCX、PPTX、XLSX 验证无 CSP 报错。

#### encoding_rs 解码契约

~~~rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedText {
    pub text: String,
    pub encoding: String,             // "UTF-8" | "UTF-16LE" | "UTF-16BE" | "GB18030"
    pub had_replacement_chars: bool,
}
~~~

顺序：
1. Encoding::for_bom(bytes)：有 BOM 时按 BOM 指定的编码解码（UTF-8、UTF-16LE、UTF-16BE），去掉 BOM。
2. 无 BOM：UTF_8.decode_without_bom_handling_and_without_replacement(bytes)，返回 Some 即为 UTF-8。
3. 否则：GB18030.decode_without_bom_handling(bytes)，第二个返回值即 had_replacement_chars。
4. 纯 ASCII 会被识别为 UTF-8，这是正确结果。

替换掉现有绑定 Windows API 的 GB18030 解码，保证跨平台一致。

---

## 2. M1 实施清单与第一批编码任务拆解（Batch 1）

### 2.1 动手前必须先核对的现有文件

编码助手在改任何代码前，先只读检查以下内容（命令尽量短，一次看一个文件）：
- 根目录 Cargo.toml：workspace 成员、Rust 版本（hayro 需要 ≥ 1.92）、profile 中是否设置 panic = "abort"。
- src-tauri/Cargo.toml、src-tauri/tauri.conf.json：当前依赖、csp 是否为 null、已注册的协议。
- src-tauri/src/commands.rs 及 src-tauri/src/lib.rs（或 main.rs）：现有命令名、参数、返回值、是否同步；前端正在调用哪些命令。
- crates/quire-docs（或 quire-docs/）：快照池结构、容量 12 的淘汰逻辑、docId 生成方式。
- crates/quire-pdf（或 quire-pdf/）：hayro 版本、RenderCache 当前用法、未提交的文本层/搜索代码（先 git status 看未提交改动，**不要覆盖或丢弃**）。
- crates/quire-core：已有错误类型和公共类型。
- 文本解码所在文件：搜索 GB18030 或 Windows API 调用位置。
- 前端调用层：确认哪些地方依赖旧的 PNG/base64 返回格式，协议改造需要前端配合。

### 2.2 工单

#### M1-T1 错误、预算与编码基础（quire-core）
- 目标 crate：quire-core（若现有结构不同，放到实际的公共 crate）。
- 交付物：ErrorCode、AppError、AppErrorPayload 与 Serialize 实现；QuireLimits 及默认值、从配置文件或环境读取的覆盖逻辑；encoding_rs 解码函数 decode_text(bytes) -> DecodedText。
- 测试（先写失败测试，再实现）：
  - 每个错误码序列化后的 JSON 字段名和值固定（快照测试）。
  - UTF-8 带/不带 BOM、UTF-16LE/BE BOM、GB18030 中文、GBK 中文、非法字节序列产生替换字符、空输入。
  - QuireLimits 默认值与覆盖。
- DoD：cargo test -p quire-core 全部通过；不再依赖 Windows API 解码；无新增 AGPL/GPL 依赖（cargo tree 检查许可证）。

#### M1-T2 引用计数快照池与按字节 LRU（quire-docs）
- 依赖：M1-T1。
- 交付物：DocSnapshotStore、SnapshotHandle、DocId/Rev、打开前大小检查、blake3 复用判定、refs 计数、只淘汰 refs == 0 的 LRU、BUDGET_EXCEEDED、SNAPSHOT_GONE、MemoryStats 的快照部分。
- 测试：
  - 同一文件打开两次复用同一 (docId, rev)，refs == 2。
  - 文件被修改后再次打开得到新 rev，旧 rev 仍可读到旧字节。
  - refs > 0 的快照在超预算时不被淘汰。
  - 全部钉住且超预算时，打开新文件返回 BUDGET_EXCEEDED。
  - 超过 max_file_bytes 返回 FILE_TOO_LARGE，且没有读取文件内容（可用计数器或只读大小判断验证）。
  - 并发测试：多线程同时 open/release，最终 refs 与预期一致，无死锁。
  - release 次数多于 open 时 refs 不会下溢。
- DoD：单测与并发测试通过；旧接口行为不变或有兼容层。

#### M1-T3 PdfEngine、PureRustPdfEngine 与有界渲染池（quire-pdf）
- 依赖：M1-T1、M1-T2。
- 交付物：PdfEngine/PdfDoc trait 与 DTO；PureRustPdfEngine（hayro 渲染、lopdf 大纲、hayro 文本层 + lopdf 文本兜底）；专用渲染线程（方案 B）与 hayro::RenderCache 会话复用；优先级队列；generation 与 CancellationToken；超时；catch_unwind；像素预算降采样与瓦片；按字节计费的位图 LRU 与相邻页预取；EngineId 标记。
- 测试：
  - 用程序生成的最小 PDF（或仓库已有样本）验证页数、页面尺寸、渲染尺寸、非预乘 RGBA 输出。
  - 大纲：构造含 UTF-16BE 标题、多级嵌套的 PDF，验证层级还原和 0 基页码。
  - 像素预算：超大 scale 时 effective_scale 被降低，输出像素 ≤ max_page_pixels。
  - 取消：排队中的过期任务不执行；完成后过期的结果不写入缓存。
  - 并发上限：同时运行的渲染数不超过 render_threads。
  - 畸形 PDF：截断文件、随机字节返回 PARSE_FAILED，不 panic。
  - 位图 LRU 字节上限不被突破；快照释放后对应位图被删除。
- DoD：cargo test -p quire-pdf 通过；现有未提交的文本层代码被保留或明确合并；对外 DTO 与第 1 节一致。

#### M1-T4 异步命令、quire-asset 协议与 CSP（src-tauri）
- 依赖：M1-T2、M1-T3。
- 交付物：第 1.5 节全部 async 命令；AppState 注册；quire-asset 异步协议（页面、瓦片、raw + Range）；CORS 与缓存头；错误到 HTTP 状态码映射；tauri.conf.json 严格 CSP；旧命令兼容层。
- 测试：
  - 协议路径解析：合法 URL、非法参数、页码越界、路径中出现非数字。
  - Range：完整请求、合法区间、越界区间 416、后缀区间。
  - CORS：三种 Origin 的回显与未知 Origin 不回显。
  - 命令层：release 后访问返回 SNAPSHOT_GONE；取消后返回 RENDER_CANCELLED。
  - 手工验证：Windows 上 release 构建打开各格式文件，开发者工具中无 CSP 报错，主线程无明显卡顿。
- DoD：cargo build 与相关测试通过；CSP 不再为 null；旧前端在兼容层下仍可使用。

#### M1-T5 纯 Rust 中文 PDF 压测工具与回归集
- 依赖：M1-T3（可与 M1-T4 并行，但注意 Windows 电脑同时只跑少量任务）。
- 交付物：quire-pdf 下的基准/压测程序（例如 examples/ 或 benches/），输出 JSON 报告：每页耗时、首屏耗时、峰值内存、文本准确率、大纲准确率、panic 次数、缓存重建次数；第 3 节样本清单对应的样本目录说明与标注文件格式（期望文本、期望大纲）。
- 测试：压测程序自身能在小样本上跑通并输出完整字段。
- DoD：在样本集上生成一份完整报告，按第 3 节阈值给出 Pass / Watch / Fallback 结论。样本文件不提交到公开仓库，除非确认可以再分发。

建议顺序：M1-T1 → M1-T2 → M1-T3 → M1-T4，M1-T5 在 M1-T3 之后开始。每张工单单独本地提交，不 push。

---

## 3. 纯 Rust PDF（hayro + lopdf）中文样本压测清单与验收/兜底阈值

### 3.1 样本矩阵（8 类）

| 编号 | 类别 | 样本要求 | 重点验证 |
|---|---|---|---|
| S1 | 中文双栏学术论文 | 至少 3 份，含数学公式、页眉页脚、参考文献、脚注 | 双栏阅读顺序、公式字符、页眉页脚是否混入正文 |
| S2 | 特殊/内嵌/未内嵌 CJK 字体 | 宋体、仿宋、楷体、思源黑体；CIDFontType0 与 CIDFontType2；GBK/GB18030 编码；至少 1 份竖排古籍或红头公文 | 字形是否正确显示、缺字体时的替代效果、文本能否映射到 Unicode、竖排方向 |
| S3 | 多级书签大纲的中文教材/技术书 | 至少 3 份，含 UTF-16BE BOM 标题、PDFDocEncoding 标题、3 层以上嵌套、空目标或命名目标 | 标题乱码、层级还原、跳转页码、被跳过条目是否出现在 warnings |
| S4 | 超大体积 PDF | 150–400 MB 扫描件或高分辨率图册，另备 1 份超过 512 MiB 的文件 | 文件上限门控、打开耗时、低内存翻页、峰值内存 |
| S5 | 超高分辨率单页/复杂矢量图纸 | CAD 导出图纸，海量路径、透明度、渐变 | 像素预算降级、超时门控、界面不卡死 |
| S6 | 扫描件 + 隐藏 OCR 文本层 | 至少 2 份 | 文本层坐标与图像文字对齐、选中体验 |
| S7 | 加密/权限受限/畸形/截断 PDF | 需要密码的加密文件、仅权限限制但空密码可打开的文件、截断文件、随机字节改后缀 | 不 panic；错误码准确（UNSUPPORTED_FORMAT 或 PARSE_FAILED）；空密码可打开的权限受限文件应能正常阅读 |
| S8 | 快速连续翻页 + 多标签并发打开/关闭 | 同时打开 4–8 个标签，快速翻页、缩放、关闭 | 取消生效、旧请求不回传、refs == 0 后内存回收、无泄漏 |

样本来源注意版权：优先使用可自由分发或自行生成的文件；CNKI 等平台下载的论文只在本机测试，不入库、不再分发。

### 3.2 量化阈值

以下阈值是**建议的验收门槛**，不是实测结果；第一轮压测后可以根据基线调整，但调整需要记录原因。测试机器为 Qi 的 Windows 电脑，记录 CPU、内存和构建模式（release）。

| 指标 | Pass | Watch | 触发 PDFium 兜底评估 |
|---|---|---|---|
| 首屏渲染耗时（普通中文页面，适合窗口缩放） | p50 ≤ 300 ms，p95 ≤ 800 ms | p95 在 800–1500 ms | p95 > 1500 ms，或常见样本首屏 > 3 s |
| 翻页响应（缓存命中） | p95 ≤ 50 ms | 50–150 ms | > 150 ms |
| 主线程阻塞 | 0 次 > 50 ms 的阻塞 | 偶发 50–100 ms | 出现 > 100 ms 阻塞且由后端命令引起 |
| 峰值内存（S4 大文件翻页） | ≤ 快照字节 × 2 + 1 GiB | 超出但稳定不增长 | 持续增长或接近系统可用内存导致失败 |
| 连续翻页 200 次后内存 | 回到稳定平台，增长 ≤ 10% | 增长 10–25% | 增长 > 25% 且关闭标签后不回落 |
| 中文文本提取字符准确率（与标注文本比较，去掉空白后） | ≥ 98% | 95–98% | < 95% |
| 阅读顺序正确率（按段落顺序标注） | ≥ 95% 页面顺序正确 | 90–95% | < 90% |
| 无法映射 Unicode 的字形比例 | ≤ 1% | 1–5% | > 5% |
| 大纲标题正确率 | ≥ 98%，层级正确 | 95–98% | < 95% 或层级错乱 |
| 大纲跳转页码正确率 | ≥ 99% | 97–99% | < 97% |
| 崩溃/panic 泄漏到进程 | 0 | — | 任何一次导致进程退出或界面无响应 |
| 畸形文件处理 | 全部返回明确错误码 | — | 出现挂起超过 render_timeout_ms × 2 且无法继续操作 |

文本准确率的计算方式要固定：用同一套标注文本，统一做 Unicode NFKC 归一化并去除空白后，按字符级编辑距离计算 1 − 距离 / 标注长度。

### 3.3 Go / 兜底切换规则

**纯 Rust 路线直接进入 M2（Go）**，需同时满足：
1. S1–S8 全部样本无进程崩溃，无界面卡死。
2. 首屏、翻页、主线程阻塞、内存指标全部为 Pass，或只有 Watch 且有明确的优化方案。
3. 中文文本准确率、阅读顺序、大纲指标均为 Pass。
4. S7 全部返回正确错误码。

**局部兜底（不换引擎）**：
- 只有文本层不达标，而渲染达标：保留 hayro 渲染，文本改用 lopdf 纯文本兜底，或在 M2 评估 PDF.js 仅用于文本层交互。
- 只有大纲不达标：改进 lopdf get_toc 结果的后处理（例如自行解析命名目标），仍不引入 PDFium。

**触发 PDFium 可选后端（启用 pdfium feature）**，满足任一条件即可提出，由 Qi 决定：
1. 常见中文样本出现 hayro 渲染错误（缺字、错位、空白页），且无法通过升级 hayro 版本解决。
2. 首屏 p95 > 1500 ms，或 S5 复杂图纸频繁 RENDER_TIMEOUT。
3. 文本层在采用 lopdf 兜底后仍 < 95%，或无法映射字形比例 > 5%。
4. 出现无法捕获的崩溃，或内存持续增长无法回收。

启用 PDFium 的代价需要一并说明：Windows x64 需随应用分发约 7.5 MiB 的 pdfium.dll；PDFium 非线程安全，pdfium-render 会用全局锁串行化调用，渲染并行度会下降。

---

## 4. 待确认事项
- 本次没有读 Quire 源码，命令名、crate 目录、快照池和 RenderCache 的实际实现需要编码前核对。
- Qi 电脑的 Rust 工具链是否 ≥ 1.92。
- 现有未提交的 hayro 文本层代码的完成度和中文效果。
- CSP 字符串需要在 Windows release 构建中实测。
