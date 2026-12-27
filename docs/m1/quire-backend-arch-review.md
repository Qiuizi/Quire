# Quire Rust 后端架构评审与选型建议

> 面向：产品经理 · 阅读器（汇总前端设计师方案用）
> 数据核对时间：2026-12-27（北京时间）。星标、许可证均取自当日 GitHub 仓库页、仓库 LICENSE 文件、crates.io 或 npm registry。
> 范围说明：本次**没有访问** Qi 的 Windows 机器，也没有读 Quire 源码。下文对现状的描述全部来自产品经理的代码摸底，落地设计是在此基础上给的方案，实施前需要对照实际代码确认。

---

## 0. 结论先看

1. **P0 先修稳定性，不动引擎**：命令异步化并放进有界渲染池、加上取消机制；文件体积、像素和内存设上限；快照池改成按标签页引用计数并钉住；位图改走二进制传输并跨页复用缓存；补上 CSP 和类型化错误；GB18030 换成 encoding_rs。这些都不依赖换 PDF 引擎。
2. **PDF 选型**：**继续用 hayro 做默认渲染器**，同时把渲染、文本、大纲抽象成 PdfEngine 接口。**PDFium（pdfium-render + bblanchon 预编译库）作为可选后端**，用来补书签大纲、带坐标的文本层、表单和注释，并在 hayro 渲染失败或超时时兜底。PDF.js 不做主渲染器，只在以后需要它的文本层交互时再评估。MuPDF（AGPL-3.0）和 Poppler（GPL）按许可证直接排除。
3. **Office 选型**：只读阶段保留 @silurus/ooxml（MIT）在前端渲染，同时**在 Rust 后端补一层 OOXML 解析**，负责文本、大纲、工作表和页数，供检索和索引使用。编辑阶段**不采用 Univer 的导入导出**：它的 XLSX/DOCX/PPTX 导入导出属于商业 Server SDK。SuperDoc 是 AGPL-3.0，排除。可编辑路线采用“统一壳层契约 + 分格式原生引擎”，DOCX 走保留原始包的局部改写，XLSX 用 IronCalc 或 umya-spreadsheet，PPTX 最后再做。
4. **演进路线**：M1 只读底座加固，M2 统一索引、全文检索和批注侧车，M3 原生可编辑与安全落盘，M4 办公编辑演进。**不要用一个强统一 AST 去吞 DOCX/XLSX/PPTX**，否则来回转换会丢格式。

---

## 1. 现有 Rust 后端：最优先的硬伤与改造方案

### P0（影响稳定性和正确性，必须先做）

#### P0-1 同步命令阻塞主线程
- **现状**：commands.rs 里的命令全是同步的，没有 async，也没有 spawn_blocking。Tauri 官方文档明确写了：不带 async 的命令在主线程执行，除非标成 #[tauri::command(async)]；async 命令则通过 async_runtime::spawn 放到单独的异步任务上执行。
- **改造**：
  - 所有涉及文件 IO、解析、渲染的命令改成 async fn，内部用 tauri::async_runtime::spawn_blocking 执行 CPU 密集的渲染，避免占住异步运行时的工作线程。
  - 加一个**有界渲染池**：用 tokio::sync::Semaphore 限制并发渲染数，建议取 min(CPU 核数, 2~4)，具体值用实测确定。排队的请求按“当前可见页优先”排序，可以用优先级队列或把可见页插到队首。
  - **取消令牌**：每个渲染请求带 (docId, page, scale, generation)。前端翻页、缩放或关闭标签时调用 cancel_render(requestId)，后端把对应的 AtomicBool 或 tokio_util::sync::CancellationToken 置位。hayro 的 render 是同步调用，中途没法打断，所以取消只能做到两点：排队中的请求直接丢弃；渲染完成后如果 generation 已经过期，结果直接丢弃，不回传。如果以后接入 PDFium，可以用它的渐进式渲染接口（pdfium 头文件里有 fpdf_progressive.h）在分片之间检查取消。
  - 给单页渲染加**超时**：超时后向前端返回“该页渲染超时”，并考虑降级到备用引擎。注意：超时不能强杀线程，只能放弃结果，所以真正防 OOM 要靠下面的预算上限。

#### P0-2 open_path 全量读取，没有大小和像素上限
- **现状**：open_path 直接 fs::read 整个文件，没有文件大小上限，也没有像素预算；hayro 在大文件上有内存暴涨的风险。
- **hayro 自身的情况（已核对源码与 README）**：
  - README 原文承认：尽管已经做了大量检查来避免在不可信输入上 panic 或超时，“there are still many ways to trigger timeouts and OOM errors”，健壮性仍是待改进项之一。
  - hayro 0.10.0 的 render 内部把目标尺寸向上取整到 128 像素的倍数，并且限制在 u16 范围内（源码常量 MAX_TARGET_SIZE）。这只是防止尺寸溢出，**不是内存预算**。
  - hayro 的 MSRV 是 Rust 1.92，升级时要确认项目的工具链版本。
- **改造**：
  - 打开文件时先用 fs::metadata 取大小。超过阈值（例如 512 MB，可配置）就拒绝，或者走“只读元数据和按需分页”的模式。
  - 读取改成内存映射或分块读取：可以用 memmap2（需要评估其 unsafe 映射在文件被外部截断时的风险），或者直接把文件字节放进 Arc<[u8]>，只读一次。
  - **像素预算**：渲染前根据页面尺寸和缩放算出目标宽高，超过单页像素上限（例如 32 MP）就自动降低缩放，或者改成按瓦片渲染。
  - **全局内存预算**：维护一个进程级的字节计数器，统计快照字节、渲染缓存和正在渲染的位图。超过预算时先淘汰未钉住的缓存，再拒绝新的渲染请求并返回可识别的错误码。
  - 对畸形文件做隔离：解析和渲染放在 spawn_blocking 里，并用 catch_unwind 兜住 panic（前提是 panic 策略不是 abort），把崩溃转成错误返回，避免一个坏文件拖垮整个进程。如果要彻底隔离，可以考虑把渲染放到独立子进程，这属于 P1 以后的加固项。

#### P0-3 快照池固定 12 个，淘汰最早的快照时不看标签页是否还开着
- **改造**：把“按数量淘汰”改成“引用计数 + 钉住 + 按字节预算淘汰”。
  - 每个快照记录 refs: usize（打开它的标签页数）和 pinned: bool（只要 refs > 0 就钉住）。
  - open_path 或新标签打开时 refs += 1；关闭标签时 refs -= 1；refs == 0 的快照进入可淘汰集合。
  - 淘汰策略：只在**未钉住**的快照里按 LRU 淘汰，并且以**总字节数**为预算，而不是固定 12 个。
  - 如果所有快照都被钉住且超出预算，就不要淘汰仍在使用的快照，而是拒绝打开新文件，或者提示用户关闭部分标签。这样可以保证“旧标签读到新文件”这类串档问题不会因为淘汰而出现。
  - 同一路径重复打开时，用 (规范化路径, 文件大小, mtime, 内容哈希) 判断是否复用已有快照；文件已变化时生成新的快照版本，旧标签继续持有旧版本。

#### P0-4 PDF 位图传输与缓存
- **现状**：每页都重新编码成 PNG 再经 IPC 传输；read_bytes 会整份拷贝文件；RenderCache 没有跨页复用。
- **Tauri 2 的二进制通道（已核对官方文档与 docs.rs，tauri 2.13.1）**：
  - 命令返回值如果实现了 serde::Serialize，会序列化成 JSON。官方文档指出，返回大文件这类数据时这样会拖慢应用，要用 tauri::ipc::Response 以优化方式返回 ArrayBuffer。InvokeResponseBody 有 Json(String) 和 Raw(Vec<u8>) 两个变体。
  - 自定义协议：Builder::register_asynchronous_uri_scheme_protocol 允许在单独线程里处理请求并异步响应，适合按 URL 取页面、瓦片或原始文件字节，前端可以直接用 <img src> 或 fetch 加载。注意官方警告：自定义协议页面的 Origin 在不同平台不一样，需要处理 CORS 响应头。
- **改造**：
  - 页面位图优先走**自定义异步协议**，例如 quire-pdf://localhost/{docId}/{page}?scale=...&gen=...，由 WebView 自己发起请求并缓存，天然支持取消（前端不再引用即可）。小块数据或需要和元数据一起返回的场景，用 tauri::ipc::Response 返回原始字节。
  - **传输格式**：屏幕显示用原始 RGBA 像素加宽高头，省掉 PNG 编码和解码；如果协议层压缩更划算，可以用无损 WebP 或 PNG，按实测选择。不要用 base64。
  - read_bytes 改为返回 Arc 引用或走自定义协议按范围读取，避免整份拷贝。Office 文件交给前端 WASM 解析时，同样通过协议 URL 让前端 fetch，不要经 IPC 传 JSON 数组。
  - **RenderCache 跨页复用**：hayro 0.10.0 的 RenderCache 文档注释写明它是“A cache shared across renders of pages from the same PDF”，内部包含字形缓存等。因此应当**每个文档快照持有一个 RenderCache**，同一文档的各页共用，快照释放时一起释放。注意它带生命周期参数 RenderCache<'a>，需要和文档数据的生命周期一起设计存放方式。
  - **渲染结果缓存**：另建一个以 (docId, snapshotVersion, page, scale, rotation) 为键、**按字节数上限**淘汰的 LRU，缓存已编码或原始的页面位图，并在后台预渲染相邻页。

### P1（影响可维护性、安全性和跨平台）

#### P1-1 CSP 为 null
- Tauri 官方文档说明：只有在配置文件里设置了 CSP，保护才会启用。csp: null 等于没有这层防护。
- 改造：设置严格 CSP，例如 default-src 'self'；script-src 'self'；按需允许 img-src 和自定义协议；wasm 解析需要时加 'wasm-unsafe-eval'，具体写法以当前 WebView 支持情况实测为准。官方提醒不要在 script-src 里放开 data: 和 blob:。
- 这一点对 Office 和以后的 EPUB 尤其重要：@silurus/ooxml 和 foliate-js 都会解析不可信文档内容，foliate-js 的 README 也明确要求用 CSP 阻止除 'self' 以外的脚本。

#### P1-2 命令统一返回 String 错误
- 改造：定义 thiserror 错误枚举，例如 FileTooLarge、UnsupportedFormat、ParseFailed、RenderTimeout、BudgetExceeded、SnapshotGone、PermissionDenied、Io，并为它实现 serde::Serialize，序列化成 { code, message, details }。Tauri 官方文档给出了用 thiserror 定义错误并自定义序列化的示例，前端可以按 code 分支处理，而不是匹配字符串。
- 错误信息里不要带完整本地路径以外的敏感信息；日志里不要输出文档内容。

#### P1-3 GB18030 解码绑定 Windows API
- 改造：改用 encoding_rs（crates.io 0.8.44，许可证 (Apache-2.0 OR MIT) AND BSD-3-Clause），它提供 GB18030 和 GBK 编码，跨平台可用。TXT 和 MD 的解码顺序建议为：BOM 判断 UTF-8/UTF-16，然后严格 UTF-8，失败再按 GB18030 解码，并把实际使用的编码返回给前端显示。

#### P1-4 PDF 缺书签大纲
- 见第 2 节：短期可以用 lopdf 的 Document::get_toc() 读取大纲，或者接入 PDFium 的书签接口。

#### P1-5 Office 后端拿不到文本、大纲和页数
- 见第 2 节 Office 部分：在 Rust 后端增加 OOXML 解析层。

---

## 2. 禁用 AGPL/GPL 前提下的引擎选型

### 2.1 已核实的仓库信息

| 项目 | 仓库 | 许可证（核实来源） | 星标（2026-12-27） | 关键结论 |
|---|---|---|---|---|
| hayro | github.com/LaurenzV/hayro | MIT OR Apache-2.0（LICENSE-MIT / LICENSE-APACHE；crates.io 0.10.0） | 945 | 纯 Rust、只读渲染，正确性有 1600+ PDF 的视觉回归测试支撑；作者承认仍可能超时或 OOM；没有现成的大纲和文本提取 API |
| pdfium-render | github.com/ajrcarey/pdfium-render | MIT OR Apache-2.0（LICENSE.md；crates.io 0.9.8） | 740 | PDFium 的 Rust 绑定，支持动态或静态链接；PDFium 本身非线程安全，绑定库用全局互斥锁把调用串行化 |
| pdfium-binaries | github.com/bblanchon/pdfium-binaries | 仓库本身 MIT；PDFium 本体 BSD-3-Clause | 1,550 | 最新发布 chromium/8230；Windows x64 的 pdfium.dll 为 7,876,608 字节（约 7.5 MiB），不含 V8 |
| PDFium | pdfium.googlesource.com/pdfium（GitHub 镜像 pdfium/pdfium） | BSD-3-Clause | 镜像 455 | Chrome 使用的 PDF 引擎 |
| PDF.js | github.com/mozilla/pdf.js | Apache-2.0 | 54,323 | 浏览器端 JS 渲染器，文本层、大纲、注释、表单能力完整 |
| lopdf | github.com/J-F-Liu/lopdf | MIT | 2,316 | 可读写 PDF；源码有 Document::get_toc() 和 extract_text()，后者带 max_decompressed_size 限制版本 |
| MuPDF | github.com/ArtifexSoftware/mupdf | AGPL-3.0 | 3,110 | 排除 |
| Poppler | gitlab.freedesktop.org/poppler/poppler | GPL（COPYING 为 GPL v2） | 未取到 | 排除 |
| Univer | github.com/dream-num/univer | 核心 Apache-2.0；导入导出等为商业模块 | 32,785 | 见 2.3 |
| IronCalc | github.com/ironcalc/IronCalc | MIT OR Apache-2.0 | 4,348 | Rust 表格引擎，含 xlsx 读写；crates.io 版本 0.9.1，尚未到 1.0 |
| calamine | github.com/tafia/calamine | MIT | 2,497 | 只读 xls、xlsx、xlsm、xlsb、ods 等 |
| umya-spreadsheet | github.com/MathNya/umya-spreadsheet | MIT | 497 | 纯 Rust 读写 xlsx |
| docx-rs | github.com/bokuweb/docx-rs | MIT | 561 | 读写 docx；README 说明支持段落、表格、样式、图片、页眉页脚、批注、修订等，但“support is not exhaustive” |
| @silurus/ooxml | npm @silurus/ooxml，源码 github.com/yukiyokotani/office-open-xml-viewer | MIT | 929 | Rust/WASM 解析加 Canvas 渲染；README 明确是只读查看器，编辑、可保存的文档模型、round-trip 都不在范围内 |
| SuperDoc | github.com/superdoc-dev/superdoc | **AGPL-3.0**（另有商业授权） | 1,195 | 排除 |
| Tiptap | github.com/ueberdosis/tiptap | MIT（Pro 扩展需订阅） | 39,391 | 基于 ProseMirror 的富文本编辑器 |
| ProseMirror | github.com/ProseMirror/prosemirror | MIT | 8,683 | 富文本编辑内核 |
| docx-preview（docxjs） | github.com/VolodymyrBaydalka/docxjs | Apache-2.0 | 2,174 | 浏览器端 docx 渲染，只读 |
| mammoth.js | github.com/mwilliamson/mammoth.js | BSD-2-Clause | 6,373 | docx 转 HTML，偏语义转换，不追求还原排版 |
| foliate-js | github.com/johnfactotum/foliate-js | LICENSE 文件为 MIT；GitHub 页面标注 BSD-3-Clause（两者都是宽松许可证） | 1,188 | 支持 EPUB、MOBI、KF8(AZW3)、FB2、CBZ，PDF 为实验性且依赖 PDF.js |
| encoding_rs | github.com/hsivonen/encoding_rs | (Apache-2.0 OR MIT) AND BSD-3-Clause | 485 | 跨平台 GB18030/GBK |
| tempfile | github.com/Stebalien/tempfile | MIT OR Apache-2.0 | 1,483 | persist 可原子替换目标文件，但不负责 fsync |
| notify | github.com/notify-rs/notify | CC0-1.0 | 3,510 | 跨平台文件监听 |

### 2.2 PDF 引擎裁决

**hayro 的能力与限制（已核对 README 和源码）**
- 定位：只读。README 说明 hayro-syntax 提供只读访问，文档修改不在范围内。
- 渲染：作者称大多数能在 Chrome（PDFium）或 Firefox（PDF.js）里正常渲染的 PDF，在 hayro 里也基本能正确渲染；knockout groups、CMYK blending、3D 等少见特性除外。
- 注释：hayro-interpret 能渲染注释的外观流（RenderContent::ANNOTATIONS），但这只是“画出来”，不是注释的读取和编辑接口。
- 文本：没有现成的文本提取 API。hayro-interpret 的字形对象提供 as_unicode()，Device 接口会输出带位置的字形序列，所以可以自己实现一个 Device 来收集文本和坐标。这正是目前未提交代码在做的方向，可行，但阅读顺序、空格和换行的还原需要自己处理。
- 大纲：hayro-syntax 里定义了 OUTLINES 等字典键，但 Pdf 的公开方法里没有大纲接口，需要自己遍历字典，或者交给 lopdf。
- CJK：hayro-cmap 内置了预定义 CMap，包括 Adobe-GB1 相关映射，具备中日韩编码支持的基础。实际中文 PDF 的效果仍要用样本集测试。
- 成熟度：版本 0.10.0，仍在调整 API；性能方面作者提到还缺一些优化；健壮性方面仍可能超时或 OOM。

**PDFium 的能力**
- pdfium 头文件中有 FPDFBookmark_GetFirstChild（书签）、FPDFText_GetUnicode（文本）、fpdf_formfill.h（表单）、fpdf_annot.h（注释）、FPDF_RenderPageBitmapWithMatrix（可按矩阵渲染局部，适合瓦片）。
- pdfium-render 的示例覆盖页面及局部渲染、文本和图片提取、表单字段读取与填写、注释、链接、签名、附件、多页瓦片渲染等。
- 代价：需要随应用分发 pdfium.dll（Windows x64 约 7.5 MiB）；PDFium 非线程安全，pdfium-render 用互斥锁串行化调用，多线程下没有并行收益，渲染池的并发设计要考虑这一点；动态库的加载路径要在 Tauri 打包配置里处理好（例如放到资源目录，启动时按路径绑定）。

**PDF.js**
- 优点：Apache-2.0，成熟，文本层选择、大纲、注释、表单交互都是现成的。
- 缺点：在 WebView 里运行，文件字节要送到前端，内存占用和原生侧重复；后端拿不到统一的渲染结果和索引数据；和 Rust 侧的缓存、预算难以统一管理。

**裁决**
- **推荐：hayro 作为默认渲染器 + PdfEngine 抽象层 + PDFium 作为可选后端。**
  - 理由：hayro 纯 Rust、无额外动态库、许可证宽松，适合作为默认；但它缺少大纲接口，文本提取要自研，健壮性仍有风险。PDFium 正好补齐大纲、带坐标文本、表单和注释，并且可以作为 hayro 失败或超时后的兜底。
  - 接口建议：trait PdfEngine { page_count; page_size; render(page, scale, tile); text_page; outline; }，hayro 和 PDFium 各实现一份，运行时按配置或按失败情况选择。
  - 如果不想引入动态库，**备选方案**是 hayro 渲染 + lopdf 读取大纲（get_toc）和文本（extract_text_with_limit）。代价是 lopdf 的文本提取质量需要用中文样本验证，而且它会把文档解析成可修改的内部结构，内存占用通常高于只读解析。
- PDF.js 不作为主渲染器；如果以后前端特别需要它的文本层交互，可以作为可选的前端查看模式，但要接受数据和缓存分成两套。
- MuPDF 为 AGPL-3.0，Poppler 为 GPL，都不符合 MIT/Apache-2.0 的要求，排除。

### 2.3 Office 引擎裁决

**Univer 的开源与商业边界（已核对 README 和官网对比页）**
- 仓库 README 写明：本仓库提供 Web SDK 核心，采用 Apache-2.0，包括内容模型、插件与命令系统、公式与渲染引擎、Sheets 和 Docs 编辑能力；商业 Web SDK 插件、Server SDK 和商业 AI SDK 另行分发和授权。
- README 还写明：快照持久化和 XLSX 导入导出是两回事，导入导出使用单独分发的文件转换能力；Slides 目前属于单独分发的商业产品。
- 官网对比页的问答明确说：导入导出运行在 Univer 的 Server SDK 上，这是商业模块；Freemium 试用带水印和限制，生产环境需要 Business 或 Enterprise 授权。另一处总结为：Slides、画布、Office 文件导入导出、实时协作、图表、数据透视表和 AI SDK 属于商业部分。
- **结论**：Univer 开源核心适合做“已经是 Univer 快照格式”的表格或文档编辑界面，但**不能指望它免费完成 XLSX/DOCX/PPTX 的导入导出**。Quire 要读写本地 Office 文件，所以不把 Univer 作为导入导出方案；除非以后决定购买商业授权。

**其他候选**
- @silurus/ooxml：MIT，只读，渲染质量是它的目标。README 提到 headless 引擎可以输出面向全文检索的 Markdown 投影，DOCX 有 getOutline()，也有 pageCount。但它运行在前端 WASM 里，后端默认拿不到这些结果。
- SuperDoc：AGPL-3.0，排除。
- Tiptap / ProseMirror：MIT，适合做富文本编辑界面，但它们的文档模型是 HTML/JSON 风格，和 DOCX 之间的转换会丢格式，而且 Tiptap 的部分导入导出扩展属于 Pro 订阅。
- IronCalc：MIT/Apache-2.0，Rust 表格引擎，自带 xlsx 读写，版本 0.9.1，适合作为 XLSX 编辑和公式计算的候选，但保真度需要样本验证。
- calamine：MIT，只读，覆盖面广，适合后端提取 XLSX 单元格文本做索引。
- umya-spreadsheet：MIT，读写 xlsx，适合做保留样式的局部修改。
- docx-rs：MIT，读写 docx，覆盖常见结构，但 README 承认支持并不完整。

**裁决**
- **只读阶段**：前端继续用 @silurus/ooxml 渲染；Rust 后端新增 OOXML 解析层：DOCX 用 docx-rs 或直接解析 XML 提取文本和标题大纲，XLSX 用 calamine 提取单元格文本，PPTX 解析 zip 内的 slide XML 提取文本。后端解析结果用于索引、检索和大纲，不替代前端渲染。
- **编辑阶段**：DOCX 以“保留原始包，只改动被编辑的 XML 部分”为原则，docx-rs 可用于结构化读写，但复杂格式要靠保留原始 XML；XLSX 在 IronCalc 和 umya-spreadsheet 之间用样本测试后选定；PPTX 编辑放到最后。
- 不采用 Univer 导入导出（商业），不采用 SuperDoc（AGPL-3.0）。

### 2.4 后续格式
- EPUB、MOBI、AZW3、FB2、CBZ 可以用 foliate-js（宽松许可证），它在前端渲染。接入时必须配置严格 CSP，并继续由 Rust 后端负责文件读取、预算和索引。

---

## 3. 从“稳定全格式只读”到“可编辑”的分阶段路线

### 为什么不用“单一强统一 AST”
- DOCX、XLSX、PPTX 的 OOXML 包含大量 Quire 不一定理解的内容：样式继承、主题、编号、修订、批注、图表、SmartArt、嵌入对象、兼容性标记等。
- 如果把文件完整转换成一个自定义 AST，再从 AST 写回文件，所有没建模的内容都会丢失或被改写，用户用 Word、WPS 打开时就会发现格式变了。
- 所以采用**统一壳层契约 + 分格式原生引擎**：
  - 壳层统一的是：打开、快照、标签页、索引、检索、批注侧车、保存流程、冲突检测、撤销栈接口、错误码。
  - 各格式保留自己的原生模型：PDF 用 hayro/PDFium，DOCX 保留原始 zip 包和 XML，XLSX 用表格引擎模型，MD/TXT 用文本模型。
  - 统一的只读“内容视图”（纯文本、大纲、页或工作表列表）只用于检索和展示，**不作为写回的来源**。

### M1 只读底座加固
- 完成第 1 节全部 P0 和 P1：异步化、有界渲染池、取消、大小与像素与内存预算、引用计数快照池、二进制传输、跨页 RenderCache、严格 CSP、类型化错误、encoding_rs。
- 建立样本集：中文 PDF、超大 PDF、畸形 PDF、各类 DOCX/PPTX/XLSX、GB18030 文本，作为回归基准。
- 验收：大文件打开时界面不卡死；关闭标签后资源释放；超限文件返回明确错误；内存峰值在预算内。

### M2 统一索引、全文检索与批注侧车
- 后端统一提取文本：PDF 用 hayro 自研文本层或 PDFium/lopdf；Office 用后端 OOXML 解析层；MD/TXT 直接读取。
- 建立本地全文索引（SQLite FTS 只做索引，原文仍以文件为准）。
- 批注、书签、阅读进度写入**侧车文件**或应用数据目录，不改原文件，保证只读阶段绝不破坏用户文档。
- PDF 大纲在这一阶段补齐。

### M3 原生可编辑与安全落盘
- 先支持 MD/TXT 编辑，再做 DOCX 的基础编辑。
- **原子保存**：
  1. 在目标文件**同一目录**创建临时文件（tempfile::NamedTempFile::new_in），保证在同一文件系统内。
  2. 写入后调用 sync_all（fsync），确保内容落盘。
  3. 替换目标文件。tempfile 的 persist 文档说明它可以原子替换已存在的目标文件，但也说明文件内容和所在目录都不会被同步。
  4. Rust 标准库的 fs::rename 在 Windows 上使用 MoveFileExW，并在失败时回退到 SetFileInformationByHandle；跨文件系统会失败，所以临时文件必须和目标同目录。
  5. 需要保留原文件 ACL、属性或备份时，可以在 Windows 上使用 ReplaceFileW。它支持指定备份文件；文档列出了部分失败的错误码，例如 1176 和 1177，失败处理要覆盖这些情况。
  6. Windows 上如果目标文件被其他程序以不允许删除共享的方式打开，替换会失败。此时应保留临时文件，提示用户重试或另存为，绝不能先删原文件再写。
  7. 保存前保留一份备份，保存成功后再清理。
- **外部修改检测**：
  - 用 notify 监听文件变化，同时记录保存时的大小、mtime 和内容哈希。
  - 保存前重新计算哈希：如果和打开或上次保存时不一致，说明外部修改过，进入冲突处理：重新加载、另存为、或者由用户决定覆盖。
  - 自己保存触发的监听事件要用哈希或时间窗口过滤掉，避免误报。
- **撤销与重做**：
  - 每个文档维护一个命令栈，命令记录可逆操作（例如文本替换的前后内容，或 OOXML 节点修改前后的片段）。
  - 大文档不要每次都保存完整副本，优先保存差异；必要时定期存快照。
  - 撤销栈和保存点关联，用于判断是否有未保存修改。

### M4 办公编辑演进
- DOCX：逐步支持段落、样式、表格、图片；始终保留原始包中未修改的部分。
- XLSX：引入 IronCalc 或 umya-spreadsheet，支持单元格编辑和公式计算，保存时验证图表、样式、数据验证等是否保留。
- PPTX：最后做，先支持文本框内容修改。
- 导出 PDF 可以作为独立功能评估。
- 每个格式都用 round-trip 测试：打开后不修改直接保存，比较关键部件是否保持一致；修改后再用 Word、WPS、Excel 打开检查。

---

## 4. 需要进一步确认的事项
- 本次没有读 Quire 源码，P0/P1 的具体改动点需要对照 commands.rs、quire-docs 快照池和 RenderCache 的实际实现确认。
- hayro 自研文本层的中文效果、lopdf 文本提取的中文效果、PDFium 的打包体积影响，都需要用样本实测后再最终定案。
- foliate-js 的许可证以 LICENSE 文件的 MIT 为准，GitHub 页面显示 BSD-3-Clause，两者都可用，但发布时的第三方声明建议按 LICENSE 文件原文附上。
