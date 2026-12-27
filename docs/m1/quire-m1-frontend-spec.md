# Quire M1 前端落地规范（Frontend Spec）

> 项目：Quire · Tauri 2 + React 19 + Vite 8 · Windows 桌面全格式阅读器 · PDF 后端为纯 Rust `hayro` + `lopdf`
> 编写：前端设计师，2026-12-27（北京时间）
> 契约依据：`/workspace/quire-m1-landing-pack.md`（后端 M1 定稿）。本文中所有命令名、参数名、字段名、错误码、协议名均逐字取自该文件。
> 视觉依据：`/workspace/quire-design/a-crisp-library.html`、`a-crisp-reader.html`（方案 A · 冷雾纸白）、`c-obsidian-reader.html`、`c-obsidian-library.html`（方案 C · 深墨专注）、`b-editorial-reader.html`（仅取其 `Aa` 面板中的 4 档纸感色值与排印默认值）。
> 范围说明：本次没有访问 Qi 的 Windows 电脑，也没有读 Quire 源码。凡写“先核对”的地方，编码助手必须先只读打开实际文件确认，再动手。

---

## 0. 已拍板决策与硬性边界

### 0.1 视觉与产品决策（Qi 已拍板，不得更改）

| 项 | 决策 |
|---|---|
| 默认浅色主题 | 方案 A · 冷雾纸白：`#F3F5F8` 外壳、`#FFFFFF` 纸面、`#E5E9F0` 分隔线、`#2B4C7E` 靛青墨蓝主色、`#141923` 深炭墨字 |
| 配套深色主题 | 方案 C · 深墨专注：`#14161B` 石墨外壳、`#1B1E26` 抬升面板、`#181A20` 低眩光画布、`#D8DCE3` 柔和米白字、`#7BA4E0` 同源提亮主色。日夜主色必须同源，消除旧版浅色偏蓝 `#174bdd` / 深色偏紫 `#c3a3ff` 的割裂 |
| 阅读纸感 | 阅读页 `Aa` 面板保留 4 档：`white` 纯白 `#FFFFFF`、`ivory` 暖米纸 `#FAF7F0`、`almond` 杏仁 `#F1E8D2`、`sage` 豆绿 `#E4E8E1`；与 App 外壳明暗主题解耦 |
| 深色反色 | 深色模式下提供「深色反色显示文档」**逐文档**开关，默认关闭；只改变显示，不改动文件 |
| 字体双轨 | UI 一律无衬线；正文阅读默认衬线；`Aa` 面板可切衬线 / 无衬线 / 等宽，可调字号、行高、版心宽度 |
| 工作台 | 5 槽位自适应：Row 1 36px 合并标题 + 文档标签栏（含 Win11 原生 `— □ ×`）；Row 2 38px 单行上下文工具栏；Slot 3 240px 可折叠左侧三合一抽屉（大纲 / 缩略图 / 批注）；Slot 4 中央 `DocumentAdapter` 画布；Slot 5 264px 可折叠右侧检查器。顶部 2 行封顶 |
| 书库 | 彻底移除 `LakeScene` 装饰画；3:4 统一多格式卡片（PDF / EPUB / MD / PPTX / XLSX） |
| PDF 路线 | 纯 Rust `hayro` + `lopdf`，不带 DLL；界面只依赖统一 `DocumentAdapter`，不绑定底层引擎 |
| 署名 | 公开内容只用 `Qiuizi`，不出现真实姓名、学校、专业或任何密钥 |

### 0.2 编码助手硬性边界

1. 动手前先只读核对：`src/` 目录结构、`Reader.tsx`、现有 IPC 调用层、`src-tauri/src/commands.rs`、`tauri.conf.json` 的 CSP、`package.json` 依赖。**不要覆盖或丢弃未提交的改动**（先 `git status`）。
2. 不自造、不改名任何后端命令、参数、字段、错误码、协议名。若实际后端实现与 landing pack 不一致，**停下来记录差异并上报**，不要在前端“兼容”出一个新名字。
3. 只做本地改动和本地 commit，禁止 `git push`、发布、删除用户文件。
4. 不打印、不写入任何密钥；界面示例文案与截图中的作者署名只用 `Qiuizi`。
5. 照顾 Qi 的 Windows 电脑：构建、测试一次只跑一个；不要同时启动多个 dev server。
6. 界面必须逐处按本规范打磨，不得用通用模板或组件库默认皮肤替换。

### 0.3 契约中未完全写死、需编码前核对的点（不得自行假定后写死）

| 点 | landing pack 的写法 | 前端处理 |
|---|---|---|
| `DocumentMeta` 的序列化形式 | 注释：“PDF: `DocumentMeta::Pdf(PdfDocumentInfo)`；文本类: `{ encoding, lineCount }`；其他: 基础信息”。未给出 serde 标签方式 | 在 `services/contract.ts` 中把 `DocumentMeta` 定义为判别联合，**以实际 Rust 序列化结果为准**；首次联调时打印一次结构（不含文档内容）核对 |
| `TextDir`、`TextSource` 的序列化值 | 只写了变体名 `Horizontal \| Vertical`、`HayroGlyphs \| LopdfFallback`，未写 `rename_all` | 前端比较时先经 `services/contract.ts` 归一化函数处理，核对实际值后只在这一处写映射 |
| `OpenedDocument.rawUrl` 的内容 | 只写 `rawUrl: String` | 优先直接使用后端返回的 `rawUrl`；仅当它为空时才用 `quireAssetUrl` 自行拼接 `doc/{docId}/{rev}/raw` |
| `rot` 查询参数取值 | URL 示例为 `rot=0` | 前端传 `0 / 90 / 180 / 270` |
| 命令参数在 JS 侧的键名 | Rust 参数为 snake_case（如 `doc_id`、`tab_id`） | Tauri 2 默认把 JS 侧 camelCase 参数映射到 Rust snake_case，因此 JS 传 `{ docId, tabId }`。**以实际 commands.rs 是否设置 `rename_all` 为准**，封装只在 `services/ipc.ts` 一处 |

---

## 1. 视觉与设计 Token 规范

落地文件：`src/styles/tokens.css`（主题与纸感）、`src/styles/base.css`（重置与全局排版）、`src/styles/fonts.css`（本地字体声明）。主题写在 `<html data-theme="light|dark">`，纸感写在阅读画布容器 `[data-paper]`，反色写在同一容器 `[data-doc-invert="true"]`。

### 1.1 完整 CSS Variables

~~~css
/* src/styles/tokens.css */

/* =========================================================
   方案 A · 冷雾纸白（默认浅色）
   ========================================================= */
:root,
:root[data-theme="light"] {
  color-scheme: light;

  /* Surface */
  --surface-0: #F3F5F8;          /* 外壳：Row 1、Slot 3、Slot 5 */
  --surface-1: #F7F8FB;          /* 次级面板 */
  --surface-2: #FFFFFF;          /* 抬升面：Row 2、激活标签、卡片、弹层 */
  --surface-toolbar: #FFFFFF;    /* Row 2 */
  --surface-canvas: #E9EDF2;     /* Slot 4 画布底（页面四周的桌面） */
  --surface-hover: #EAEDF3;      /* 悬停 */
  --surface-selected: #E3E9F2;   /* 选中项（大纲当前节、侧栏当前项） */
  --surface-segment: #E6EAF1;    /* 分段控件轨道 */
  --surface-input: #FFFFFF;

  /* Border */
  --border-hairline: rgba(20, 25, 35, 0.07);
  --border-subtle: #E5E9F0;
  --border-strong: #D6DCE6;

  /* Text */
  --text-primary: #141923;
  --text-secondary: #5A6577;
  --text-muted: #8A94A6;
  --text-body-ui: #2C3442;       /* 列表、大纲条目 */
  --text-control: #3A4353;       /* 工具栏图标与窗口按钮 */
  --text-on-accent: #FFFFFF;

  /* Accent（靛青墨蓝） */
  --accent-primary: #2B4C7E;
  --accent-hover: #233F6B;
  --accent-pressed: #1C345A;
  --accent-subtle: #E7EDF6;
  --accent-on-selected-muted: #5C76A0;  /* 选中项里的页码/计数 */
  --focus-ring: rgba(43, 76, 126, 0.45);

  /* Highlight 标注色（选区工具条三色 + 批注列表标识色） */
  --highlight-blue: #7BA4E0;
  --highlight-amber: #E2C27A;
  --highlight-rose: #D98C8C;
  --highlight-blue-mark: rgba(43, 76, 126, 0.16);
  --highlight-amber-mark: rgba(201, 162, 74, 0.28);
  --highlight-rose-mark: rgba(180, 101, 95, 0.22);
  --annotation-blue: #2B4C7E;
  --annotation-amber: #C9A24A;
  --annotation-rose: #B4655F;
  --selection-fill: rgba(43, 76, 126, 0.18);

  /* Status（设计稿未给出，按同一低饱和体系补充） */
  --status-success: #2F7D57;
  --status-warning: #9A6A1F;
  --status-danger: #B4453F;
  --status-info: #2B4C7E;
  --status-success-bg: #E6F1EB;
  --status-warning-bg: #F7EFDF;
  --status-danger-bg: #F8E9E8;

  /* 浮层（选区工具条在两种主题下都用深色） */
  --overlay-bg: #1E2430;
  --overlay-text: #E6EAF1;
  --overlay-divider: rgba(255, 255, 255, 0.14);
  --scrim: rgba(20, 25, 35, 0.28);

  /* Shadow */
  --shadow-page: 0 0 0 1px rgba(20, 25, 35, 0.07), 0 1px 2px rgba(20, 25, 35, 0.05), 0 12px 32px -14px rgba(20, 25, 35, 0.22);
  --shadow-cover: 0 0 0 1px rgba(20, 25, 35, 0.09), 0 1px 2px rgba(20, 25, 35, 0.05), 0 6px 16px -8px rgba(20, 25, 35, 0.14);
  --shadow-cover-selected: 0 0 0 2px var(--accent-primary), 0 6px 16px -8px rgba(20, 25, 35, 0.18);
  --shadow-thumb: 0 0 0 1px rgba(20, 25, 35, 0.10), 0 1px 3px rgba(20, 25, 35, 0.06);
  --shadow-thumb-current: 0 0 0 2px var(--accent-primary), 0 2px 6px rgba(43, 76, 126, 0.18);
  --shadow-popover: 0 0 0 1px rgba(20, 25, 35, 0.08), 0 2px 4px rgba(20, 25, 35, 0.06), 0 14px 30px -12px rgba(20, 25, 35, 0.28);
  --shadow-float: 0 1px 2px rgba(10, 14, 22, 0.18), 0 10px 24px -8px rgba(10, 14, 22, 0.38);
  --shadow-segment-on: 0 0 0 1px rgba(20, 25, 35, 0.06), 0 1px 2px rgba(20, 25, 35, 0.06);
  --tab-active-shadow: inset 0 0 0 1px var(--border-subtle), inset 0 2px 0 var(--accent-primary);
  --tab-active-bg: #FFFFFF;
}

/* =========================================================
   方案 C · 深墨专注（配套深色）
   ========================================================= */
:root[data-theme="dark"] {
  color-scheme: dark;

  --surface-0: #14161B;
  --surface-1: #1B1E26;
  --surface-2: #21252F;
  --surface-toolbar: #1B1E26;
  --surface-canvas: #181A20;
  --surface-hover: #21252F;
  --surface-selected: rgba(123, 164, 224, 0.14);
  --surface-segment: #101217;
  --surface-input: #14161B;

  --border-hairline: rgba(255, 255, 255, 0.05);
  --border-subtle: #272B36;
  --border-strong: #323847;

  --text-primary: #D8DCE3;
  --text-secondary: #9AA3B2;
  --text-muted: #6E7787;
  --text-body-ui: #C3C9D4;
  --text-control: #C3C9D4;
  --text-on-accent: #10141C;

  --accent-primary: #7BA4E0;
  --accent-hover: #8FB3E6;
  --accent-pressed: #6A95D4;
  --accent-subtle: rgba(123, 164, 224, 0.14);
  --accent-on-selected-muted: #9DBBE8;
  --focus-ring: rgba(123, 164, 224, 0.55);

  --highlight-blue: #7BA4E0;
  --highlight-amber: #E2C27A;
  --highlight-rose: #D98C8C;
  --highlight-blue-mark: rgba(123, 164, 224, 0.26);
  --highlight-amber-mark: rgba(226, 194, 122, 0.26);
  --highlight-rose-mark: rgba(217, 140, 140, 0.26);
  --annotation-blue: #7BA4E0;
  --annotation-amber: #D6B468;
  --annotation-rose: #D98C8C;
  --selection-fill: rgba(123, 164, 224, 0.26);

  --status-success: #7FB394;
  --status-warning: #D6B468;
  --status-danger: #E08A84;
  --status-info: #7BA4E0;
  --status-success-bg: rgba(127, 179, 148, 0.14);
  --status-warning-bg: rgba(214, 180, 104, 0.14);
  --status-danger-bg: rgba(224, 138, 132, 0.14);

  --overlay-bg: #262B36;
  --overlay-text: #E6EAF1;
  --overlay-divider: rgba(255, 255, 255, 0.12);
  --scrim: rgba(0, 0, 0, 0.48);

  --shadow-page: 0 0 0 1px rgba(255, 255, 255, 0.05), 0 18px 40px -24px rgba(0, 0, 0, 0.80);
  --shadow-cover: 0 0 0 1px rgba(255, 255, 255, 0.06), 0 6px 16px -8px rgba(0, 0, 0, 0.60);
  --shadow-cover-selected: 0 0 0 2px var(--accent-primary), 0 6px 16px -8px rgba(0, 0, 0, 0.60);
  --shadow-thumb: 0 0 0 1px rgba(255, 255, 255, 0.07), 0 1px 3px rgba(0, 0, 0, 0.40);
  --shadow-thumb-current: 0 0 0 2px var(--accent-primary), 0 2px 6px rgba(0, 0, 0, 0.45);
  --shadow-popover: 0 0 0 1px rgba(255, 255, 255, 0.06), 0 14px 30px -12px rgba(0, 0, 0, 0.70);
  --shadow-float: 0 1px 2px rgba(0, 0, 0, 0.40), 0 10px 24px -8px rgba(0, 0, 0, 0.60);
  --shadow-segment-on: inset 0 0 0 1px var(--border-strong);
  --tab-active-shadow: inset 0 0 0 1px var(--border-strong);
  --tab-active-bg: #21252F;
}

/* =========================================================
   4 档阅读纸感（只作用于阅读画布内的“纸”，与外壳主题解耦）
   ========================================================= */
[data-paper="white"] {
  --paper-bg: #FFFFFF;
  --paper-ink: #171B24;
  --paper-ink-2: #3A4353;
  --paper-ink-muted: #7B8494;
  --paper-rule: #E3E7EE;
  --paper-block-bg: #F6F8FB;
  --paper-code-bg: #F1F0EB;
}
[data-paper="ivory"] {
  --paper-bg: #FAF7F0;
  --paper-ink: #1F1D1A;
  --paper-ink-2: #4A453E;
  --paper-ink-muted: #7A7368;
  --paper-rule: #E2DDD2;
  --paper-block-bg: #F3EFE6;
  --paper-code-bg: #EFEAE0;
}
[data-paper="almond"] {
  --paper-bg: #F1E8D2;
  --paper-ink: #221E17;
  --paper-ink-2: #4D463A;
  --paper-ink-muted: #7C7260;
  --paper-rule: #DDD1B6;
  --paper-block-bg: #EADFCB;
  --paper-code-bg: #E6DAC1;
}
[data-paper="sage"] {
  --paper-bg: #E4E8E1;
  --paper-ink: #1B1F1B;
  --paper-ink-2: #434A43;
  --paper-ink-muted: #6F776E;
  --paper-rule: #CFD6CC;
  --paper-block-bg: #DCE2D8;
  --paper-code-bg: #D8DED4;
}

/* 深色反色显示文档：逐文档开关，仅在深色主题下生效 */
:root[data-theme="dark"] [data-doc-invert="true"] {
  --paper-bg: #1E2129;
  --paper-ink: #D8DCE3;
  --paper-ink-2: #B9C0CC;
  --paper-ink-muted: #8A93A3;
  --paper-rule: #2C313D;
  --paper-block-bg: #232730;
  --paper-code-bg: #272C37;
}

/* =========================================================
   字体、尺寸、圆角、动效（与主题无关）
   ========================================================= */
:root {
  --font-ui: "IBM Plex Sans", "Inter", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", "Segoe UI", sans-serif;
  --font-reading-serif: "Source Serif 4", "Literata", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif;
  --font-reading-sans: "IBM Plex Sans", "Inter", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", sans-serif;
  --font-mono: "IBM Plex Mono", "JetBrains Mono", "Noto Sans Mono CJK SC", "Cascadia Mono", "Consolas", monospace;

  /* 5 槽位尺寸（CSS px） */
  --slot-row1-h: 36px;
  --slot-row2-h: 38px;
  --slot-left-w: 240px;
  --slot-right-w: 264px;
  --slot-statusbar-h: 26px;     /* 仅编辑态/文本类文档显示，M1 阅读态默认隐藏 */
  --caption-btn-w: 46px;
  --caption-btn-h: 36px;
  --left-w-min: 200px;
  --left-w-max: 360px;
  --right-w-min: 240px;
  --right-w-max: 360px;

  /* 圆角 */
  --radius-xs: 3px;
  --radius-sm: 5px;
  --radius-md: 6px;
  --radius-lg: 7px;
  --radius-xl: 8px;
  --radius-cover: 4px;

  /* 间距基准 4px */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-9: 36px;

  /* 动效 */
  --motion-fast: 120ms;
  --motion-base: 180ms;
  --motion-panel: 220ms;
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);
}

@media (prefers-reduced-motion: reduce) {
  :root { --motion-fast: 0ms; --motion-base: 0ms; --motion-panel: 0ms; }
}
~~~

说明：
- 方案 A 设计稿中的衬线字体写作 `"Source Serif Pro"`，这是 Source Serif 4 的旧名；落地统一用 `"Source Serif 4"`。
- 方案 C 设计稿使用 Geist / Newsreader，属于该方案自身的字体搭配；本次拍板的双轨字体以 IBM Plex Sans / Source Serif 4 为准，深色主题**不**另换字体。
- 4 档纸感的底色取自方案 B `Aa` 面板：米纸 `#FAF7F0`、纯白 `#FFFFFF`、杏仁 `#F1E8D2`、豆绿 `#E4E8E1`。纸面上的文字与分隔色为本文按对比度补充，正文对比度均 ≥ 7:1。

### 1.2 语义层级说明

| 层级 | Token | 用途 |
|---|---|---|
| Surface 0 | `--surface-0` | 窗口外壳：Row 1、左侧抽屉 |
| Surface 1 | `--surface-1` | 次级面板；深色下即方案 C 的抬升面板 `#1B1E26` |
| Surface 2 | `--surface-2` | 抬升面：卡片、弹层、深色激活标签 |
| Toolbar | `--surface-toolbar` | Row 2：浅色 `#FFFFFF`，深色 `#1B1E26` |
| Canvas | `--surface-canvas` | Slot 4 画布底色，页面浮在其上 |
| Paper | `--paper-bg` 等 | 只由 `data-paper` 决定。PDF 页面位图本身带白底，纸感影响的是流式文档（EPUB / Markdown / 文本）的纸面；PDF 页面四周仍用 `--surface-canvas` |
| Border | `--border-hairline / --border-subtle / --border-strong` | 页面描边 / 区域分隔线 / 输入框与控件描边 |
| Text | `--text-primary / --text-secondary / --text-muted` | 标题与主要文字 / 次要说明 / 计数与占位 |
| Accent | `--accent-primary / --accent-hover / --accent-subtle` | 主按钮、选中、焦点；浅 `#2B4C7E`，深 `#7BA4E0` |

### 1.3 双轨字体与排印尺寸

| 用途 | 字体栈 | 默认值 |
|---|---|---|
| UI（工具栏、标签、侧栏、书库、弹层） | `--font-ui` | 13px，行高 1.45 |
| 正文阅读（EPUB / Markdown / 文本） | 默认 `--font-reading-serif`；`Aa` 可切 `--font-reading-sans` / `--font-mono` | 17px，行高 1.85，版心 68 字宽（取自方案 B 的 `Aa` 面板） |
| 代码、等宽 | `--font-mono` | 13px |
| 页码、计数、缩放百分比 | `--font-ui` + `font-variant-numeric: tabular-nums` | — |

UI 字号层级（取自设计稿）：品牌 13px/600；标签 12.5px；工具栏 12.5px；大纲条目 12.5px；侧栏分组标题 11.5px/500；书库标题 20px/600；卡片标题 13px/500，最多 2 行；卡片元信息 12px；格式徽标 10.5px/600。

字体文件必须**本地打包**（放 `src/assets/fonts/`，在 `fonts.css` 用 `@font-face` 声明，`font-display: swap`），不得引用在线字体 CDN，否则会被严格 CSP 的 `font-src 'self' data:` 拦截。中文字体体积大，优先使用系统已装的 Noto / 思源 / 微软雅黑 UI / 宋体作为 CJK 回退，不随包分发完整 CJK 字体；若要打包，只打包子集并记录体积。

`Aa` 面板可调范围：

| 项 | 取值 | 默认 |
|---|---|---|
| 字体 | 衬线 / 无衬线 / 等宽 | 衬线 |
| 字号 | 12–28px，步进 1 | 17px |
| 行高 | 1.4–2.2，步进 0.05 | 1.85 |
| 版心宽度 | 40–100 字宽，步进 2 | 68 字宽 |
| 纸感 | `white` / `ivory` / `almond` / `sage` | `white` |
| 深色反色显示文档 | 开 / 关（仅深色主题显示此项，逐文档记忆） | 关 |

PDF 为固定版式，`Aa` 中的字体、字号、行高、版心对 PDF 位图无效：PDF 标签下这几项置灰并显示说明“PDF 为固定版式，仅反色影响页面显示”。反色对 PDF 位图的处理见 3.4。

### 1.4 5 槽位精确尺寸

| 槽位 | 尺寸 | 关键样式 |
|---|---|---|
| Row 1 标题 + 标签栏 | 高 36px | 背景 `--surface-0`，底边 1px `--border-subtle`；左侧区宽 240px（折叠侧栏、书库按钮、品牌 Quire）；标签高 30px（浅色，底部对齐，圆角 7px 7px 0 0，激活态 `--tab-active-shadow`）/ 26px（深色，垂直居中，圆角 6px）；窗口按钮每个 46×36，使用 Win11 原生 `— □ ×` 样式，通过 Tauri 无边框窗口 + `data-tauri-drag-region` 实现拖动，关闭按钮悬停为系统红 |
| Row 2 上下文工具栏 | 高 38px | 背景 `--surface-toolbar`；按钮高 28px，圆角 6px；分隔线 1×18；按文档类型与模式原位替换内容 |
| Slot 3 左侧抽屉 | 宽 240px（可拖 200–360） | 背景 `--surface-0`，右边 1px；顶部三段切换「大纲 / 缩略图 / 批注」，项高 24px；缩略图两列，单张 96×128（3:4） |
| Slot 4 画布 | 自适应剩余宽度 | 背景 `--surface-canvas`，顶部内边距 22px；页面阴影 `--shadow-page` |
| Slot 5 右侧检查器 | 宽 264px（可拖 240–360） | 头部高 40px，分段标签带 2px 主色下划线；分区内边距 14px |

书库页复用同一外壳：Row 1 相同；Row 2 为书库工具行（标题「全部文档」在内容区，Row 2 放搜索、网格/列表切换、排序、打开）；Slot 3 为书库导航（全部文档、最近阅读、收藏、正在阅读、按格式、按文件夹），宽 240px；Slot 4 为书库网格；Slot 5 在书库页默认收起，选中文档时可展开显示文档信息。

响应式折叠规则（按窗口 CSS 宽度）：
- ≥ 1280：两侧都可展开。
- 1024–1279：右侧检查器默认收起，打开时以覆盖层形式出现，不把画布挤到 560px 以下。
- < 1024：左侧抽屉也默认收起，以覆盖层出现。
- 任何宽度下顶部始终只有 Row 1 + Row 2 两行。

### 1.5 Windows 125% / 150% DPI 适配注意

1. 布局全部使用 CSS px，交给 WebView2 按系统缩放处理；不要用 JS 手动乘缩放系数去改布局。
2. 1px 分隔线保持 1 CSS px。125% 下 1 CSS px = 1.25 设备像素，可能出现轻微发虚，可接受；不要改成 0.5px（部分缩放下会消失）。
3. PDF 位图必须按**设备像素**请求：`scale = zoom × devicePixelRatio × (96 / 72)`。其中 `zoom = 1` 表示 100%（1pt = 96/72 CSS px）；后端约定 `scale = 1.0` 为 72dpi 下 1pt = 1px。例：100% 缩放、150% DPI 时 `scale = 1 × 1.5 × 1.3333 = 2.0`。
4. 监听 `devicePixelRatio` 变化：用 `matchMedia` 注册一次性监听，变化后重新注册；窗口拖到不同缩放的显示器时，递增 generation 并按新 DPR 重新请求可见页。
5. 位图显示尺寸用 CSS px 固定（`width = 页宽_pt × 96/72 × zoom`），不要让图片按固有像素尺寸撑开。
6. 图标使用 SVG，描边 1.25–1.3px（与设计稿一致），不用位图图标。
7. 验收截图需分别在 100%、125%、150% 缩放下各截一组。

---

## 2. 5 槽位工作台与 `Reader.tsx` 拆分架构规范

### 2.1 目标目录树

~~~text
src/
├─ app/
│  ├─ App.tsx                  # 只负责挂载 Workbench、主题初始化、全局错误边界
│  └─ ErrorBoundary.tsx
├─ workbench/                  # 5 槽位外壳：不感知底层文档格式
│  ├─ Workbench.tsx            # 5 槽位布局容器（CSS Grid）
│  ├─ TitleTabBar.tsx          # Row 1：折叠按钮、书库入口、品牌、文档标签、标签搜索、窗口按钮
│  ├─ WindowControls.tsx       # Win11 — □ ×（调用 Tauri window API）
│  ├─ ContextToolbar.tsx       # Row 2：按 activeTab 的 kind + mode 选择工具组
│  ├─ toolbars/
│  │  ├─ LibraryToolbar.tsx
│  │  ├─ PdfReadToolbar.tsx    # 页码、缩放、适合宽度、单页/双页、旋转、查找、书签、阅读/编辑、检查器
│  │  ├─ FlowReadToolbar.tsx   # EPUB / Markdown / 文本
│  │  └─ OfficeReadToolbar.tsx # DOCX / PPTX / XLSX
│  ├─ LeftDrawer.tsx           # Slot 3：三段切换容器
│  │  ├─ OutlinePanel.tsx
│  │  ├─ ThumbnailPanel.tsx    # 虚拟滚动
│  │  └─ AnnotationPanel.tsx
│  ├─ CanvasHost.tsx           # Slot 4：按 kind 取 DocumentAdapter 并挂载其视图
│  ├─ Inspector.tsx            # Slot 5：信息 / 排印(Aa) / 批注
│  │  ├─ DocumentInfoPanel.tsx
│  │  ├─ TypographyPanel.tsx   # Aa：字体、字号、行高、版心、4 档纸感、深色反色
│  │  └─ AnnotationInspector.tsx
│  ├─ StatusBar.tsx            # 26px，M1 阅读态默认隐藏
│  ├─ overlays/
│  │  ├─ SelectionToolbar.tsx
│  │  ├─ ToastHost.tsx
│  │  ├─ DialogHost.tsx
│  │  └─ FindBar.tsx
│  └─ workbench.css
├─ viewers/                    # 文档格式适配层：通过 DocumentAdapter 接入
│  ├─ adapter.ts               # DocumentAdapter 接口与类型
│  ├─ registry.ts              # kind -> AdapterFactory
│  ├─ pdf/
│  │  ├─ PdfAdapter.ts
│  │  ├─ PdfViewer.tsx         # 连续滚动 / 单页 / 双页
│  │  ├─ PdfPage.tsx           # 单页：位图画布 + 文本层 + 标注层
│  │  ├─ PdfTextLayer.tsx
│  │  ├─ pageWindow.ts         # 可见页窗口、预取、回收
│  │  └─ pdfSearch.ts          # 基于 get_pdf_page_text 的前端搜索
│  ├─ epub/EpubAdapter.ts
│  ├─ markdown/MarkdownAdapter.ts
│  ├─ text/TextAdapter.ts
│  ├─ office/
│  │  ├─ DocxAdapter.ts
│  │  ├─ PptxAdapter.ts
│  │  └─ XlsxAdapter.ts
│  └─ unsupported/UnsupportedAdapter.ts   # kind = "unknown"
├─ library/
│  ├─ LibraryView.tsx
│  ├─ LibraryNav.tsx
│  ├─ LibraryGrid.tsx          # 3:4 卡片网格
│  ├─ LibraryList.tsx
│  ├─ DocumentCard.tsx         # 统一 3:4 卡片
│  ├─ covers/                  # 各格式封面：PdfCover / EpubCover / MarkdownCover / PptxCover / XlsxCover / FallbackCover
│  └─ library.css
├─ stores/
│  ├─ workspaceStore.ts        # 标签、激活标签、每个标签的文档句柄与状态
│  ├─ layoutStore.ts           # 两侧栏开合与宽度、抽屉当前段、检查器当前段
│  ├─ appearanceStore.ts       # 主题、纸感、排印偏好、逐文档反色
│  ├─ libraryStore.ts          # 书库条目、筛选、排序、视图模式
│  ├─ viewerStore.ts           # 每个标签的页码、缩放、旋转、视图模式、搜索状态
│  └─ notificationStore.ts     # Toast / 对话框队列
├─ services/                   # 与后端 IPC / 协议对齐的唯一出口
│  ├─ ipc.ts                   # 8 个命令的类型化封装
│  ├─ contract.ts              # 与后端逐字对应的 TS 类型、错误归一化
│  ├─ assetProtocol.ts         # quire-asset URL 生成与位图加载
│  ├─ bitmapCache.ts           # 前端位图 LRU 与内存预算
│  ├─ generation.ts            # 每个标签的 generation 递增与取消
│  └─ errors.ts                # 错误码 -> UI 呈现策略
├─ styles/
│  ├─ tokens.css
│  ├─ base.css
│  └─ fonts.css
└─ assets/fonts/
~~~

若现有项目目录与此不同，以“职责边界”为准做等价映射，并在提交说明中列出映射关系。

### 2.2 模块职责边界

| 模块 | 负责 | 禁止 |
|---|---|---|
| `workbench/` | 5 槽位布局、标签、工具栏排布、抽屉与检查器容器、浮层宿主 | **不感知底层文档格式**：不得出现 `if (kind === "pdf")` 去调用 PDF 专用逻辑；不得直接 `invoke` 后端命令；不得拼接 `quire-asset` URL。它只读取当前 adapter 暴露的 `capabilities`、`outline`、`thumbnails` 等通用数据 |
| `viewers/` | 各格式的打开、渲染、大纲、缩略图、搜索、选区、批注锚点；实现 `DocumentAdapter` | 不渲染 Row 1 / Row 2 / 侧栏外壳；不直接弹 Toast，错误通过 adapter 状态交给上层 |
| `library/` | 书库导航、3:4 卡片网格与列表、筛选排序 | 不包含 `LakeScene` 或任何装饰插画；不直接打开文件，打开动作交给 `workspaceStore.openPath` |
| `stores/` | 状态与动作；调用 `services/` | 不持有 DOM 引用；不存位图二进制（位图在 `bitmapCache`） |
| `services/` | 8 个命令、`quire-asset` 协议、错误归一化 | 只有这里可以 `import { invoke } from "@tauri-apps/api/core"` 和 `convertFileSrc` |
| `styles/` | Token 与全局样式 | 组件内不得硬编码主题色值，一律用 Token |

**禁止 `Reader.tsx` 巨石组件回潮**：
- 迁移完成后，`Reader.tsx` 若保留，只能是 `CanvasHost` 的薄包装（≤ 80 行），或直接删除。
- 任何单个组件文件不超过 300 行；超过即拆分。
- 新增格式只能通过新增 adapter + 在 `registry.ts` 注册完成，不修改 `workbench/`。

### 2.3 组件 Props / State 边界

~~~ts
// workbench/CanvasHost.tsx
interface CanvasHostProps {
  tabId: string;                 // 只接收标签 id，自行从 store 取 adapter
}

// workbench/ContextToolbar.tsx
interface ContextToolbarProps {
  tabId: string | null;          // null = 书库
}
// 工具栏按钮的可用性来自 adapter.capabilities，不来自 kind 判断

// workbench/LeftDrawer.tsx
interface LeftDrawerProps {
  tabId: string;
  segment: "outline" | "thumbnails" | "annotations";
}

// library/DocumentCard.tsx
interface DocumentCardProps {
  item: LibraryItem;             // 书库条目（前端本地模型）
  selected: boolean;
  onOpen(path: string): void;
}
~~~

状态归属：
- 标签与文档句柄（`docId`、`rev`、`kind`、`rawUrl`、`meta`）→ `workspaceStore`。
- 页码、缩放、旋转、单页/双页、搜索词与命中 → `viewerStore`，按 `tabId` 分片。
- 侧栏开合、宽度、当前段 → `layoutStore`，持久化到本地。
- 主题、纸感、字体、字号、行高、版心 → `appearanceStore`，全局持久化；反色按文档路径持久化。

### 2.4 `DocumentAdapter` 接口

~~~ts
// viewers/adapter.ts
import type {
  DocumentKind, DocumentMeta, Outline, PageTextLayer, AppErrorPayload,
} from "../services/contract";

export type ViewerMode = "read" | "edit";
export type DrawerSegment = "outline" | "thumbnails" | "annotations";

export interface DocumentHandle {
  tabId: string;
  docId: number;          // OpenedDocument.docId
  rev: number;            // OpenedDocument.rev
  kind: DocumentKind;     // OpenedDocument.kind
  path: string;           // 仅前端本地使用（标签标题、重新定位），不拼进协议 URL
  rawUrl: string;         // OpenedDocument.rawUrl
  sizeBytes: number;
  meta: DocumentMeta;
  engine?: string;        // PDF 时为 "hayro-lopdf"
}

export interface AdapterCapabilities {
  outline: boolean;
  thumbnails: boolean;
  search: boolean;
  selection: boolean;
  annotations: boolean;
  zoom: boolean;
  rotation: boolean;
  pageNavigation: boolean;   // 分页文档为 true，流式文档为 false
  typography: boolean;       // 是否响应 Aa 的字体/字号/行高/版心
  edit: boolean;             // M1 全部为 false，预留给后续编辑态
}

export interface OutlineNode {
  id: string;
  title: string;
  page: number | null;       // 0 基；无法定位为 null
  depth: number;
  children: OutlineNode[];
}

export interface ThumbnailRequest {
  index: number;             // 0 基页序或幻灯片序
  cssWidth: number;          // 目标 CSS 宽，PDF 缩略图默认 96
  dpr: number;
  generation: number;
  signal?: AbortSignal;
}

export interface ThumbnailResult {
  index: number;
  width: number;
  height: number;
  source: ImageBitmap | string;  // PDF：ImageBitmap；其他格式可为 URL
  release(): void;
}

export interface SearchHit {
  id: string;
  page: number | null;
  snippet: string;
  quads: Array<{ x: number; y: number; w: number; h: number }>; // pt，原点左上
}

export interface SearchState {
  query: string;
  hits: SearchHit[];
  activeIndex: number;
  partial: boolean;          // 仍在后台扫描后续页面
}

export interface SelectionInfo {
  text: string;
  page: number | null;
  rects: DOMRect[];          // 视口坐标，用于定位选区工具条
  anchor: unknown;           // 各格式自己的锚点（PDF 为页码 + quad 列表）
}

export interface Annotation {
  id: string;
  kind: "highlight" | "underline" | "note";
  color: "blue" | "amber" | "rose";
  quote: string;
  note?: string;
  page: number | null;
  anchor: unknown;
  createdAt: string;
}

export interface LocationState {
  page: number | null;       // 0 基
  pageCount: number | null;
  progress: number;          // 0..1
  zoom: number;              // 1 = 100%
  rotation: 0 | 90 | 180 | 270;
}

export type AdapterStatus =
  | { state: "idle" }
  | { state: "opening" }
  | { state: "ready" }
  | { state: "degraded"; reason: AppErrorPayload }   // 局部降级，仍可阅读
  | { state: "error"; error: AppErrorPayload };

export interface DocumentAdapter {
  readonly kind: DocumentKind;
  readonly handle: DocumentHandle;
  readonly capabilities: AdapterCapabilities;

  /** 打开：读取元数据、准备首屏。可被 close 中断。 */
  open(signal?: AbortSignal): Promise<void>;
  /** 关闭：取消在途请求、释放位图、调用 release_document。必须幂等。 */
  close(): Promise<void>;

  getStatus(): AdapterStatus;
  subscribe(listener: () => void): () => void;

  /** 大纲。无大纲能力时返回空数组。 */
  outline(): Promise<{ items: OutlineNode[]; warnings: string[] }>;

  /** 缩略图。不支持时 capabilities.thumbnails = false。 */
  thumbnail(req: ThumbnailRequest): Promise<ThumbnailResult>;

  search(query: string, signal?: AbortSignal): AsyncIterable<SearchHit>;

  getSelection(): SelectionInfo | null;

  annotations: {
    list(): Promise<Annotation[]>;
    add(input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation>;
    update(id: string, patch: Partial<Annotation>): Promise<Annotation>;
    remove(id: string): Promise<void>;
  };

  location(): LocationState;
  goToPage(page: number): void;             // 0 基
  goToOutline(node: OutlineNode): void;
  setZoom(zoom: number | "fit-width" | "fit-page"): void;
  setRotation(rotation: 0 | 90 | 180 | 270): void;

  mode: ViewerMode;                          // M1 固定 "read"
  setMode(mode: ViewerMode): void;           // M1 中 edit 不可用，按钮置灰

  /** 画布视图组件，由 CanvasHost 渲染。 */
  View: React.ComponentType<{ tabId: string }>;
}

export type AdapterFactory = (handle: DocumentHandle) => DocumentAdapter;
~~~

生命周期：
1. `workspaceStore.openPath(path, tabId)` 调用 `open_document`，得到 `OpenedDocument`，构造 `DocumentHandle`。
2. `registry.ts` 按 `kind` 创建 adapter，放入该标签的记录。
3. `CanvasHost` 挂载时调用 `adapter.open()`；状态从 `opening` 进入 `ready` / `degraded` / `error`。
4. 标签切换：不关闭 adapter，只隐藏视图；位图缓存按 LRU 回收非激活标签的远端页面。
5. 标签关闭或窗口关闭：调用 `adapter.close()`，内部递增 generation、调用 `cancel_render_generation`、释放前端位图，最后调用 `release_document`。
6. 收到 `SNAPSHOT_GONE`：adapter 用原 `path` 重新调用 `open_document`（同一 `tabId`），成功后更新 `docId` / `rev` 并重绘；失败则进入 `error`。

各格式 M1 能力：

| kind | Adapter | outline | thumbnails | search | selection | annotations | zoom | rotation | pageNavigation | typography |
|---|---|---|---|---|---|---|---|---|---|---|
| `"pdf"` | `PdfAdapter` | 是（`get_pdf_outline`） | 是（协议小比例页面） | 是（前端基于 `get_pdf_page_text`） | 是（文本层；兜底时仅复制全文） | 是（本地存储，M1 不写回 PDF） | 是 | 是 | 是 | 否 |
| `"markdown"` | `MarkdownAdapter` | 是（标题树） | 否 | 是 | 是 | 是 | 是（字号） | 否 | 否 | 是 |
| `"text"` | `TextAdapter` | 否 | 否 | 是 | 是 | 否 | 是（字号） | 否 | 否 | 是 |
| `"docx"` | `DocxAdapter` | 视现有实现 | 否 | 视现有实现 | 是 | 否 | 是 | 否 | 否 | 部分 |
| `"pptx"` | `PptxAdapter` | 否 | 是（幻灯片） | 视现有实现 | 视现有实现 | 否 | 是 | 否 | 是 | 否 |
| `"xlsx"` | `XlsxAdapter` | 否（工作表切换） | 否 | 视现有实现 | 是 | 否 | 是 | 否 | 否 | 否 |
| `"unknown"` | `UnsupportedAdapter` | 否 | 否 | 否 | 否 | 否 | 否 | 否 | 否 | 否 |

说明：
- landing pack 的 `kind` 枚举为 `"pdf" | "markdown" | "text" | "docx" | "pptx" | "xlsx" | "unknown"`，**没有 `"epub"`**。EPUB 在 M1 的 `kind` 取值需编码前核对现有实现：若后端把 EPUB 归为 `"unknown"`，前端可按文件扩展名 `.epub` 在 `registry.ts` 中二次判定并交给 `EpubAdapter`，但不得要求后端新增枚举值；若现有版本已有 EPUB 处理，保持其现状。
- Office 文件通过 `rawUrl`（`quire-asset` 的 raw 路径，支持 Range）交给现有前端解析库（landing pack 提到 `@silurus/ooxml`），不再经 IPC 整份拷贝。
- 文本类通过 `decode_text_document` 获取解码结果。

### 2.5 `PdfViewer` 结构（M1 核心）

- 数据来源：页数与页面尺寸来自 `DocumentMeta` 中的 `PdfDocumentInfo`（`pageCount`、`pages[].widthPt / heightPt / rotation`）；页面位图来自 `quire-asset` 协议；大纲来自 `get_pdf_outline`；文本层来自 `get_pdf_page_text`。
- 页面 DOM 分三层，尺寸完全重合：
  1. 位图层：`<canvas>`（`fmt=rgba`）或 `<img>`（`fmt=png`）。默认用 `fmt=png` + `<img>`，实现简单、解码交给浏览器；需要逐像素处理时再用 `rgba`。
  2. 文本层：按 `spans[].bbox`（pt，原点左上）绝对定位透明文字，用于选择与复制。`source` 为 lopdf 兜底（`spans` 为空）时不渲染定位文本层，改为在页面角落显示小按钮“复制本页文字”，复制 `plainText`。
  3. 标注层：搜索命中、选区、高亮、下划线，使用 `--highlight-*-mark`。
- 连续滚动模式：按页面尺寸预先占位，只挂载可见页 ± 2 页的 DOM；离开窗口的页面释放位图。
- 文本层中 `hadUnmappedGlyphs = true` 时，选择与搜索仍可用，但在检查器“信息”中显示一行提示“部分文字无法识别，搜索结果可能不全”。

### 2.6 分阶段无回归迁移顺序

每一步单独本地提交，提交后应用可启动、既有格式可打开。

| 步骤 | 内容 | 完成标准 |
|---|---|---|
| Step 1 | 引入 `styles/tokens.css`、`fonts.css`；全局替换旧色值（含 `#174bdd`、`#c3a3ff`）；移除 `LakeScene` 及其样式与资源引用 | 浅色为方案 A，深色为方案 C；全局搜索不到 `LakeScene`；旧功能不变 |
| Step 2 | 搭建 `workbench/` 5 槽位外壳，把现有阅读视图整体挂进 `CanvasHost`（先不拆内部） | 顶部只有 2 行；Row 1 含标签与原生窗口按钮；两侧栏可折叠 |
| Step 3 | 拆分 Store：`workspaceStore / layoutStore / appearanceStore / viewerStore / libraryStore / notificationStore` | `Reader.tsx` 不再持有全局状态 |
| Step 4 | 建立 `services/`：`contract.ts`、`ipc.ts`（8 个命令）、`assetProtocol.ts`、`errors.ts` | 所有后端调用只经 `services/`；类型与契约逐字一致 |
| Step 5 | 定义 `DocumentAdapter` 与 `registry.ts`；把现有 EPUB / Markdown / 文本 / Office 视图包成 adapter | 各格式在新外壳中行为与迁移前一致 |
| Step 6 | 实现 `PdfAdapter` + `PdfViewer`：协议位图、文本层、大纲、缩略图、搜索、generation 取消、错误态 | 第 5 节 PDF 相关验收项通过 |
| Step 7 | 书库改为 3:4 统一卡片，网格与列表视觉统一 | 五种格式卡片比例一致，无大面积留白或渐变占位 |
| Step 8 | 左侧三合一抽屉与右侧 `Aa` 检查器接入 adapter 数据；4 档纸感与逐文档反色 | 切换主题不改变纸感；反色逐文档记忆 |
| Step 9 | 清理旧代码：删除旧顶栏、旧侧栏、旧 PDF 加载路径（旧 PNG/base64 调用）、无用样式；`Reader.tsx` 降为薄包装或删除 | 全局搜索无旧命令调用残留；构建 0 错 |

---

## 3. 前后端 M1 契约严格对齐（服务层 + 资源加载 + 状态流）

### 3.1 契约类型（`src/services/contract.ts`）

字段名与大小写逐字对应 landing pack 中的 serde 规则（结构体 `camelCase`，`EngineId` 为 `kebab-case`，`Rotation` 与 `BitmapFormat` 为 `lowercase`，`ErrorCode` 为 `SCREAMING_SNAKE_CASE`）。

~~~ts
// src/services/contract.ts

export type EngineId = "hayro-lopdf" | "pdfium";          // M1 只会返回 "hayro-lopdf"
export type Rotation = "r0" | "r90" | "r180" | "r270";
export type BitmapFormat = "rgba" | "png";

export type DocumentKind =
  | "pdf" | "markdown" | "text" | "docx" | "pptx" | "xlsx" | "unknown";

export interface PageSize {
  widthPt: number;
  heightPt: number;
  rotation: number;        // 0/90/180/270，来自页面自身 /Rotate
}

export interface PdfDocumentInfo {
  pageCount: number;
  pages: PageSize[];
  encrypted: boolean;
  pdfVersion: string;
  engine: EngineId;
}

/** 序列化形式待核对，见 0.3 */
export type DocumentMeta =
  | { pdf: PdfDocumentInfo }
  | { encoding: string; lineCount: number }
  | Record<string, unknown>;

export interface OpenedDocument {
  docId: number;
  rev: number;
  kind: DocumentKind;
  sizeBytes: number;
  meta: DocumentMeta;
  engine?: EngineId;
  rawUrl: string;
}

export interface OutlineItem {
  title: string;
  page: number | null;     // 0 基；无法解析目标时为 null
  children: OutlineItem[];
}
export interface Outline {
  items: OutlineItem[];
  warnings: string[];
}

export interface Quad { x: number; y: number; w: number; h: number } // pt，原点左上，已按页面旋转归一

export type TextDir = string;      // 变体 Horizontal | Vertical，序列化值待核对
export type TextSource = string;   // 变体 HayroGlyphs | LopdfFallback，序列化值待核对

export interface TextSpan {
  text: string;
  bbox: Quad;
  fontSizePt: number;
  dir: TextDir;
}

export interface PageTextLayer {
  page: number;
  spans: TextSpan[];             // 已按阅读顺序排列
  plainText: string;
  source: TextSource;
  hadUnmappedGlyphs: boolean;
}

export interface DecodedText {
  text: string;
  encoding: "UTF-8" | "UTF-16LE" | "UTF-16BE" | "GB18030" | string;
  hadReplacementChars: boolean;
}

export interface MemoryStats {
  snapshotBytes: number;
  snapshotPinnedBytes: number;
  bitmapCacheBytes: number;
  inflightRenderBytes: number;
  queuedJobs: number;
  renderThreads: number;
  hayroSessionRebuilds: number;
}

export type ErrorCode =
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_FORMAT"
  | "PARSE_FAILED"
  | "RENDER_TIMEOUT"
  | "BUDGET_EXCEEDED"
  | "SNAPSHOT_GONE"
  | "RENDER_CANCELLED"
  | "IO_ERROR"
  | "ENCODING_ERROR"
  | "INVALID_ARGUMENT";

export interface AppErrorPayload {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: unknown;
}
~~~

错误归一化：`invoke` 失败时抛出的是 `AppErrorPayload` 对象；协议请求失败时响应体也是同一个 JSON。`services/errors.ts` 提供 `toAppError(e: unknown): AppErrorPayload`，无法识别时归为 `{ code: "IO_ERROR", message: "", retryable: true }` 并记录原始值（不含文档内容）。

### 3.2 8 个 async 命令逐一映射

所有命令只在 `src/services/ipc.ts` 中封装。下表 Rust 签名逐字取自 landing pack 1.5 节。

| # | Rust 签名（逐字） | JS 调用 | 入参（JS） | 出参 |
|---|---|---|---|---|
| 1 | `async fn open_document(state: State<'_, AppState>, path: String, tab_id: String) -> Result<OpenedDocument, AppError>` | `invoke("open_document", { path, tabId })` | `path: string`，`tabId: string` | `OpenedDocument` |
| 2 | `async fn release_document(state: State<'_, AppState>, doc_id: u64, rev: u32, tab_id: String) -> Result<(), AppError>` | `invoke("release_document", { docId, rev, tabId })` | `docId: number`，`rev: number`，`tabId: string` | `void` |
| 3 | `async fn get_document_meta(state: State<'_, AppState>, doc_id: u64, rev: u32) -> Result<DocumentMeta, AppError>` | `invoke("get_document_meta", { docId, rev })` | `docId`，`rev` | `DocumentMeta` |
| 4 | `async fn get_pdf_outline(state: State<'_, AppState>, doc_id: u64, rev: u32) -> Result<Outline, AppError>` | `invoke("get_pdf_outline", { docId, rev })` | `docId`，`rev` | `Outline` |
| 5 | `async fn get_pdf_page_text(state: State<'_, AppState>, doc_id: u64, rev: u32, page: u32) -> Result<PageTextLayer, AppError>` | `invoke("get_pdf_page_text", { docId, rev, page })` | `docId`，`rev`，`page`（0 基） | `PageTextLayer` |
| 6 | `async fn cancel_render_generation(state: State<'_, AppState>, tab_id: String, doc_id: u64, generation: u64) -> Result<(), AppError>` | `invoke("cancel_render_generation", { tabId, docId, generation })` | `tabId`，`docId`，`generation` | `void` |
| 7 | `async fn decode_text_document(state: State<'_, AppState>, doc_id: u64, rev: u32) -> Result<DecodedText, AppError>` | `invoke("decode_text_document", { docId, rev })` | `docId`，`rev` | `DecodedText` |
| 8 | `async fn get_memory_stats(state: State<'_, AppState>) -> Result<MemoryStats, AppError>` | `invoke("get_memory_stats")` | 无 | `MemoryStats` |

~~~ts
// src/services/ipc.ts
import { invoke } from "@tauri-apps/api/core";
import type {
  OpenedDocument, DocumentMeta, Outline, PageTextLayer, DecodedText, MemoryStats,
} from "./contract";

export const ipc = {
  openDocument: (path: string, tabId: string) =>
    invoke<OpenedDocument>("open_document", { path, tabId }),
  releaseDocument: (docId: number, rev: number, tabId: string) =>
    invoke<void>("release_document", { docId, rev, tabId }),
  getDocumentMeta: (docId: number, rev: number) =>
    invoke<DocumentMeta>("get_document_meta", { docId, rev }),
  getPdfOutline: (docId: number, rev: number) =>
    invoke<Outline>("get_pdf_outline", { docId, rev }),
  getPdfPageText: (docId: number, rev: number, page: number) =>
    invoke<PageTextLayer>("get_pdf_page_text", { docId, rev, page }),
  cancelRenderGeneration: (tabId: string, docId: number, generation: number) =>
    invoke<void>("cancel_render_generation", { tabId, docId, generation }),
  decodeTextDocument: (docId: number, rev: number) =>
    invoke<DecodedText>("decode_text_document", { docId, rev }),
  getMemoryStats: () =>
    invoke<MemoryStats>("get_memory_stats"),
};
~~~

#### 各命令的调用时机与策略

**1. `open_document`**
- 时机：从书库卡片、Row 2「打开」、拖放文件、系统文件关联打开时。每次打开都生成或复用一个 `tabId`（同一标签重新定位文件时沿用原 `tabId`）。
- 同一路径已在某标签打开时，直接激活该标签，不重复调用。
- 成功后：保存 `docId / rev / kind / sizeBytes / meta / engine / rawUrl`；`open_document` 已返回 `meta`，正常流程不再调用 `get_document_meta`。
- 失败：按第 4 节错误表呈现。
- 不做自动重试；用户点「重试」才再次调用。

**2. `release_document`**
- 时机：标签关闭、标签被替换为另一个文件、窗口关闭前。
- 顺序：先递增 generation → `cancel_render_generation` → 中止该标签所有前端 `fetch`（`AbortController`）→ 释放该 `(docId, rev)` 的前端位图 → `release_document`。
- 必须幂等：前端记录“已释放”标记，避免重复调用。窗口关闭前的释放尽力而为，失败不阻塞关闭。

**3. `get_document_meta`**
- 时机：`SNAPSHOT_GONE` 恢复后需要刷新元数据；或检查器“信息”面板需要而后端返回的 `meta` 不完整时。
- 结果按 `(docId, rev)` 缓存在 `workspaceStore`。

**4. `get_pdf_outline`**
- 时机：PDF 首次打开后，左侧抽屉第一次切到「大纲」或首屏渲染完成后空闲时预取一次。
- 每个 `(docId, rev)` 只请求一次并缓存（后端也会缓存到文档句柄）。
- `warnings` 非空时不弹窗，只在大纲列表底部显示一行弱提示“部分目录项无法定位”。
- `page === null` 的条目显示为不可点击的灰色文字。
- 显示页码时用 `page + 1`。

**5. `get_pdf_page_text`**
- 时机：页面进入可见窗口时请求该页文本层；搜索时按页顺序扫描。
- 缓存：按 `(docId, rev, page)` 的 LRU，最多保留 40 页文本层。
- 并发：同一标签同时最多 2 个文本请求；可见页优先于搜索扫描。
- 页面离开可见窗口且未被搜索使用时，可取消等待（结果到达后若页面已不可见，只写缓存不触发渲染）。

**6. `cancel_render_generation`**
- 语义：把该 tab 的 generation 提升到 `max(current, generation)`，并取消旧 token。
- 时机：翻页、缩放、旋转、切换单页/双页、DPR 变化、跳转大纲、关闭标签。前端先把本地 generation 加 1，再调用本命令，然后用新 generation 发起新请求。
- 合并：连续快速操作（如连续滚轮缩放）在 80ms 内合并为一次 generation 递增与一次调用。
- 旧请求返回 `RENDER_CANCELLED` 时静默丢弃。

**7. `decode_text_document`**
- 时机：`kind` 为 `"markdown"` 或 `"text"` 的标签打开后。
- `hadReplacementChars === true` 时，在画布顶部显示非阻塞提示条“部分字符无法识别，已用替代字符显示”，可关闭。
- `encoding` 显示在检查器“信息”中。

**8. `get_memory_stats`**
- 时机：仅开发/调试面板，或收到 `BUDGET_EXCEEDED` 后用于在详情中展示占用。
- 不做定时轮询；需要时手动刷新，避免无谓 IPC。

兼容性：landing pack 说明现有 `open_path`、`read_bytes` 等 v0.1 命令会先保留。迁移期间旧视图可以继续用旧命令；Step 9 清理时前端不得再调用旧命令。旧命令的具体名字以实际 `commands.rs` 为准。

### 3.3 `quire-asset` 异步协议前端接入

协议名逐字为 `quire-asset`。landing pack 规定的逻辑 URL：
- 页面位图：`quire-asset://localhost/pdf/{docId}/{rev}/page/{page}?scale=1.5&rot=0&gen=12&fmt=rgba`
- 瓦片：`quire-asset://localhost/pdf/{docId}/{rev}/page/{page}/tile/{col}/{row}?scale=4&tile=512&rot=0&gen=12&fmt=rgba`
- 原始字节：`quire-asset://localhost/doc/{docId}/{rev}/raw`（支持 Range）

Windows 上 WebView 实际访问 `http://quire-asset.localhost/...`，因此**前端一律用 `convertFileSrc(path, "quire-asset")` 生成 URL，不手写协议前缀**。

~~~ts
// src/services/assetProtocol.ts
import { convertFileSrc } from "@tauri-apps/api/core";

export function quireAssetUrl(path: string): string {
  return convertFileSrc(path, "quire-asset");
}

export interface PageBitmapParams {
  docId: number;
  rev: number;
  page: number;                 // 0 基
  scale: number;                // zoom × devicePixelRatio × (96 / 72)
  rot: 0 | 90 | 180 | 270;
  gen: number;
  fmt: "rgba" | "png";
}

export function pdfPageUrl(p: PageBitmapParams): string {
  const q = new URLSearchParams({
    scale: String(roundScale(p.scale)),
    rot: String(p.rot),
    gen: String(p.gen),
    fmt: p.fmt,
  });
  return quireAssetUrl("pdf/" + p.docId + "/" + p.rev + "/page/" + p.page + "?" + q.toString());
}

export function pdfTileUrl(
  p: PageBitmapParams & { col: number; row: number; tile: number },
): string {
  const q = new URLSearchParams({
    scale: String(roundScale(p.scale)),
    tile: String(p.tile),
    rot: String(p.rot),
    gen: String(p.gen),
    fmt: p.fmt,
  });
  return quireAssetUrl(
    "pdf/" + p.docId + "/" + p.rev + "/page/" + p.page + "/tile/" + p.col + "/" + p.row + "?" + q.toString(),
  );
}

export function rawDocUrl(docId: number, rev: number): string {
  return quireAssetUrl("doc/" + docId + "/" + rev + "/raw");
}

/** scale 量化到 0.01，避免连续缩放产生大量近似 URL，提高后端位图缓存命中 */
function roundScale(s: number): number {
  return Math.round(s * 100) / 100;
}
~~~

注意：`convertFileSrc` 会对传入路径做编码，查询串中的 `?`、`&`、`=` 是否被原样保留需在 Windows 上实测一次；若被编码，改为只把路径部分交给 `convertFileSrc`，再手动拼接查询串。

#### 响应处理

| 情况 | 处理 |
|---|---|
| `fmt=png` 成功 | `Content-Type: image/png`，直接作为 `<img src>`；`<img>` 加载不需要 CORS |
| `fmt=rgba` 成功 | `Content-Type: application/octet-stream`；用 `fetch` 读取，宽高取响应头 `X-Quire-Width`、`X-Quire-Height`，另有 `X-Quire-Effective-Scale`、`X-Quire-Pixel-Format: rgba8`、`X-Quire-Generation`；body 为非预乘 RGBA8，行优先，无填充，放进 `ImageData` 后绘制到 canvas |
| `fetch` 读取自定义响应头 | 依赖后端 `Access-Control-Expose-Headers` 暴露上述头；若读不到，说明 CORS 配置有问题，上报而不是猜尺寸 |
| 错误 | HTTP 状态码 + JSON 体（即 `AppErrorPayload`）：`SNAPSHOT_GONE` → 404，`RENDER_CANCELLED` → 409，`RENDER_TIMEOUT` → 504，`BUDGET_EXCEEDED` → 507，`FILE_TOO_LARGE` → 413，`PARSE_FAILED` → 422，参数非法 → 400。前端以 JSON 中的 `code` 为准，HTTP 状态只作兜底 |
| 缓存 | 成功响应 `Cache-Control: private, max-age=3600, immutable`，同一 rev 内容不变，可放心复用；错误响应 `no-store`，重试会真正重新请求 |

~~~ts
export interface RgbaBitmap {
  width: number;
  height: number;
  effectiveScale: number;
  generation: number;
  image: ImageBitmap;
}

export async function fetchRgbaPage(url: string, signal?: AbortSignal): Promise<RgbaBitmap> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    let payload: unknown = null;
    try { payload = await res.json(); } catch { /* 非 JSON 错误体 */ }
    throw payload ?? { httpStatus: res.status };
  }
  const width = Number(res.headers.get("X-Quire-Width"));
  const height = Number(res.headers.get("X-Quire-Height"));
  const effectiveScale = Number(res.headers.get("X-Quire-Effective-Scale"));
  const generation = Number(res.headers.get("X-Quire-Generation"));
  const buf = await res.arrayBuffer();
  if (!width || !height || buf.byteLength !== width * height * 4) {
    throw { code: "PARSE_FAILED", message: "", retryable: false };
  }
  const data = new ImageData(new Uint8ClampedArray(buf), width, height);
  const image = await createImageBitmap(data);
  return { width, height, effectiveScale, generation, image };
}
~~~

#### DPR 与 scale

- `scale = zoom × devicePixelRatio × (96 / 72)`，并量化到 0.01。
- 后端在超过 `max_page_pixels`（默认 32 MP）时自动降低 scale，并通过 `X-Quire-Effective-Scale` 告知。前端仍按 CSS 尺寸显示，不因降采样改变布局；若 `effectiveScale` 明显小于请求值且处于高倍放大，改用瓦片。
- 缩放过程中：先用当前已有位图做 CSS 拉伸过渡，缩放停止 120ms 后再按新 scale 请求清晰位图，避免每个滚轮刻度都触发渲染。

#### 懒加载、预取窗口与虚拟滚动

- 可见窗口：可见页 + 前后各 2 页挂载 DOM；其中前后各 1 页为预取（与后端 `prefetch_adjacent_pages = 1` 一致），后端也会在可见页完成后以相邻预取优先级入队。
- 请求优先级（前端侧）：可见页先发，其次相邻页，缩略图最后。同一标签同时在途的页面位图请求不超过 4 个，缩略图不超过 2 个。
- 缩略图面板虚拟滚动：只为可视区 ± 1 屏的缩略图发请求；缩略图用 `fmt=png`，目标宽 96 CSS px，`scale = 96 / 页宽_pt × devicePixelRatio`（按页面实际宽度换算），离开可视区 2 屏后释放。
- 缩略图与页面位图共用 `bitmapCache`，键包含用途，避免缩略图挤掉页面。
- 书库卡片封面：M1 若没有封面生成命令，PDF 卡片可用该文档打开后的首页缩略图缓存；未打开过的文档使用统一的格式化封面样式（与方案 A 书库设计一致的排版微缩样式），不使用渐变占位。封面生成不属于 landing pack 的 8 个命令，不得为此自造命令。

#### 取消与过期

- 每次视口变化按 3.2 第 6 条递增 generation，并中止旧 generation 的前端 `fetch`。
- 响应头 `X-Quire-Generation` 小于该标签当前 generation 的结果直接丢弃。
- `<img>` 无法读取响应头，过期判断依赖：切换 `src` 前中止（移除 `src` 或替换为新 URL），并在 `onload` 时比对发起时记录的 generation。

#### 失败重试

| 错误 | 重试策略 |
|---|---|
| `RENDER_CANCELLED` | 不重试，静默 |
| `RENDER_TIMEOUT` | 该页显示“此页渲染超时”与「重试」；自动重试最多 1 次，且只在该页仍可见时 |
| `SNAPSHOT_GONE` | 重新 `open_document` 一次，成功后用新 `docId / rev` 重新请求；失败进入错误态 |
| `BUDGET_EXCEEDED` | 不自动重试；提示关闭部分标签后由用户重试 |
| 网络/协议异常（无 JSON） | 最多重试 1 次，间隔 300ms |

#### 内存回收（避免高 DPI 下 WebView 爆显存）

- 前端位图 LRU 预算：默认 192 MiB（按 `width × height × 4` 估算），可在设置中调整；超预算时先淘汰非激活标签的页面，再淘汰远离可见窗口的页面，最后淘汰缩略图。
- `ImageBitmap` 淘汰时必须调用 `close()`；`<img>` 淘汰时把 `src` 置空并从 DOM 移除；canvas 淘汰时把 `width = height = 0`。
- 150% DPI、400% 放大时单页像素可能很大：单页请求像素超过 16 MP 时优先走瓦片（`tile=512`），只请求可见瓦片 + 周边一圈。
- 标签关闭时释放该标签全部位图与文本层缓存。
- 开发面板可调用 `get_memory_stats` 对照后端 `bitmapCacheBytes`、`inflightRenderBytes`、`queuedJobs`。

### 3.4 深色反色对 PDF 位图的显示处理

- 仅当主题为深色且该文档开启「深色反色显示文档」时生效。
- 对位图层使用 CSS `filter: invert(1) hue-rotate(180deg)`，保持色相大体不变；文本层与标注层不加滤镜。
- 缩略图同步应用同一滤镜，保证与画布一致。
- 该处理只影响显示，不重新请求位图，不改动文件。

### 3.5 状态流

~~~text
用户打开文件
  └─ workspaceStore.openPath(path)
       └─ ipc.openDocument(path, tabId)
            ├─ 成功 → 建立 DocumentHandle → registry 创建 adapter → adapter.open()
            │         ├─ pdf：meta 中取 pageCount/pages → 请求首屏位图（gen=当前）
            │         │        → 首屏完成后空闲预取 outline 与相邻页
            │         ├─ markdown/text：ipc.decodeTextDocument(docId, rev)
            │         └─ docx/pptx/xlsx：fetch(rawUrl)
            └─ 失败 → errors.ts 映射 → 画布空态 / Toast / 对话框

翻页 / 缩放 / 旋转 / DPR 变化
  └─ generation += 1 → ipc.cancelRenderGeneration(tabId, docId, generation)
       → 中止旧 fetch → 以新 gen 请求可见页 → 预取相邻页

关闭标签
  └─ generation += 1 → ipc.cancelRenderGeneration → 中止 fetch → 释放位图
       → adapter.close() → ipc.releaseDocument(docId, rev, tabId)
~~~

### 3.6 CSP 对前端的约束

landing pack 给出的严格 CSP 起点中：`img-src` 允许 `quire-asset:`、`http://quire-asset.localhost`、`https://quire-asset.localhost`、`data:`、`blob:`；`connect-src` 允许 `quire-asset:` 与对应主机；`font-src 'self' data:`；`script-src` 不含 `data:` 与 `blob:`。因此：
- 字体本地打包。
- 不通过 `eval` 或远程脚本加载任何内容。
- Windows release 构建中打开 PDF、DOCX、PPTX、XLSX，开发者工具中不得出现 CSP 报错。

---

## 4. 10 个类型化错误码的 UI 映射与降级交互表

错误对象字段：`code`、`message`、`retryable`、`details`（可选）。前端优先显示下表规定的文案；后端 `message` 是中文短句，可作为补充说明显示在“详情”折叠区，但不显示 Rust 内部栈、不显示原始 JSON。路径只在用户需要重新定位文件时显示文件名，不显示完整路径。

通用原则：
- `RENDER_CANCELLED` 永远不提示。
- 能局部降级的错误不遮挡整个画布。
- 所有错误态都保留 Row 1 标签栏，用户始终可以关闭标签或切回书库。
- 错误态插画不使用装饰图，只用一个 20px 线性图标 + 标题 + 一句说明 + 操作按钮，居中于画布。

| # | 错误码 | retryable（契约） | 展示载体 | 用户文案 | 操作按钮 | 备注 |
|---|---|---|---|---|---|---|
| 1 | `FILE_TOO_LARGE` | false | 内联画布空态 | 标题「文件过大，无法打开」；说明「该文件超过 512 MiB 的打开上限。」 | 「返回书库」「在文件夹中显示」 | 上限值以后端 `details` 为准，没有时用默认 512 MiB |
| 2 | `UNSUPPORTED_FORMAT` | false | 一般情况：内联画布空态；`details.reason = "encrypted"`：模态对话框 | 一般：「暂不支持这种文件格式」；加密：「此 PDF 需要密码」/「当前版本暂不支持打开需要密码的 PDF。」 | 一般：「返回书库」「在文件夹中显示」；加密：「知道了」「返回书库」 | **M1 后端不支持需要密码的加密文档，也没有提交密码的命令**，因此不提供密码输入框，避免用户输入后无处提交。密码输入留到后端支持后再加 |
| 3 | `PARSE_FAILED` | false | 内联画布空态；若发生在单页渲染，则为该页占位内的局部错误 | 标题「无法读取此文件」；说明「文件可能已损坏或不完整。」；单页：「此页无法显示」 | 「重试」「返回书库」；单页：「重试此页」 | 「重试」仅用于排除偶发情况，不做自动重试 |
| 4 | `RENDER_TIMEOUT` | true | 页面占位内的局部错误（不影响其他页） | 「此页渲染超时」；说明「页面内容较复杂，可以重试或降低缩放。」 | 「重试此页」「适合宽度」 | 自动重试最多 1 次，且仅当该页仍可见 |
| 5 | `BUDGET_EXCEEDED` | true | 打开文件时：内联画布空态；渲染过程中：顶部非阻塞 Toast | 打开时：「内存不足，暂时无法打开更多文档」/「请关闭部分标签后再试。」；渲染时：「内存紧张，部分页面暂未渲染」 | 打开时：「查看已打开标签」「重试」；渲染时：「重试」 | 「查看已打开标签」打开 Row 1 的标签搜索列表。若 `details` 含 `pinnedBytes`、`limitBytes`，在详情折叠区显示 |
| 6 | `SNAPSHOT_GONE` | true | 默认不直接展示：自动恢复；恢复失败时内联画布空态 | 恢复失败：「文档已失效」/「请重新打开此文件。」 | 「重新打开」「返回书库」 | 自动用原路径重新调用 `open_document`（同一 `tabId`），成功后静默重绘并尽量保持原页码与滚动位置 |
| 7 | `RENDER_CANCELLED` | false | 不展示 | — | — | 属于正常取消（generation 过期），静默丢弃结果 |
| 8 | `IO_ERROR` | true | 内联画布空态 | 标题「无法读取文件」；说明「文件可能已被移动、删除，或没有访问权限。」 | 「重试」「重新定位文件」「返回书库」 | 「重新定位文件」打开系统文件选择框，选中后用同一 `tabId` 再次 `open_document` |
| 9 | `ENCODING_ERROR` | false | 画布顶部非阻塞提示条；若完全无法显示文本则内联空态 | 提示条：「文本编码无法识别，显示可能不正确」；空态：「无法解码此文本文件」 | 提示条：「关闭」；空态：「重试」「返回书库」 | 契约说明正常情况下 GB18030 兜底会给出替换字符而不报错；出现替换字符时依据 `DecodedText.hadReplacementChars` 显示「部分字符无法识别，已用替代字符显示」 |
| 10 | `INVALID_ARGUMENT` | false | 开发期：控制台错误 + 顶部 Toast；面向用户：页面局部错误 | 「请求参数有误，请重试」 | 「重试」 | 通常是前端 bug（页码越界、scale 非正数或非有限值、rot 不是 0/90/180/270）。前端在发请求前自行校验：页码夹在 `[0, pageCount - 1]`，scale 为有限正数，rot 只取 0/90/180/270 |

补充的非错误降级提示：

| 情况 | 载体 | 文案 |
|---|---|---|
| `PageTextLayer.source` 为 lopdf 兜底且 `spans` 为空 | 页面角落小按钮 + 检查器信息一行 | 「此页无法按位置选中文字」「复制本页文字」 |
| `hadUnmappedGlyphs = true` | 检查器“信息”一行弱提示 | 「部分文字无法识别，搜索结果可能不全」 |
| `Outline.warnings` 非空 | 大纲列表底部一行弱提示 | 「部分目录项无法定位」 |
| PDF 无大纲 | 大纲段空态 | 「此文档没有目录」 |
| 搜索无结果 | 查找框内计数 | 「无结果」 |

错误态视觉：图标颜色 `--text-muted`；标题 14px/600 `--text-primary`；说明 12.5px `--text-secondary`；主按钮使用 `--accent-primary` 底 + `--text-on-accent` 字，次按钮为描边按钮。Toast 位于 Row 2 下方居中，距顶 8px，4 秒后自动消失（带操作按钮的保留到用户操作或 8 秒）。

---

## 5. M1 前端验收清单（Definition of Done）

### 5.1 视觉一致性
- [ ] 默认浅色为方案 A：外壳 `#F3F5F8`、Row 2 `#FFFFFF`、分隔线 `#E5E9F0`、主色 `#2B4C7E`、主文字 `#141923`。
- [ ] 深色为方案 C：外壳 `#14161B`、面板 `#1B1E26`、画布 `#181A20`、主文字 `#D8DCE3`、主色 `#7BA4E0`。
- [ ] 全局搜索不到旧主色 `#174bdd`、`#c3a3ff`。
- [ ] 全局搜索不到 `LakeScene`，书库无装饰插画。
- [ ] 顶部只有 Row 1（36px）与 Row 2（38px）两行；Row 1 右侧为 Win11 风格 `— □ ×`，可拖动窗口、可最小化/最大化/关闭。
- [ ] 左侧抽屉 240px，含「大纲 / 缩略图 / 批注」三段；右侧检查器 264px。
- [ ] 书库卡片统一 3:4，PDF / EPUB / MD / PPTX / XLSX 视觉一致；网格与列表风格统一。
- [ ] UI 文字全部使用 `--font-ui`；流式正文默认 `--font-reading-serif`。
- [ ] 组件样式中没有硬编码主题色，全部引用 Token。
- [ ] 与 `/workspace/quire-design/a-crisp-library.png`、`a-crisp-reader.png`、`c-obsidian-reader.png` 对照截图，间距、圆角、层级无明显偏差。

### 5.2 明暗与纸感
- [ ] 切换浅色/深色不改变已选纸感。
- [ ] 4 档纸感 `white` / `ivory` / `almond` / `sage` 均可切换，重启后保持。
- [ ] 「深色反色显示文档」只在深色主题出现，逐文档记忆，默认关闭；PDF 位图与缩略图同步反色；不影响文件内容。
- [ ] `Aa` 面板可切换衬线 / 无衬线 / 等宽，可调字号、行高、版心；PDF 标签下这些项置灰并有说明。

### 5.3 DPI 清晰度
- [ ] 100%、125%、150% 系统缩放下，文字与 1px 分隔线清晰，无明显错位。
- [ ] 125%、150% 下 PDF 页面位图清晰，不发虚（按设备像素请求）。
- [ ] 窗口在不同缩放的显示器之间拖动后，页面按新 DPR 重新渲染。

### 5.4 PDF 功能
- [ ] 打开普通中文 PDF，首屏显示正确，页码显示为 1 基。
- [ ] 翻页、页码输入跳转、缩放、适合宽度、单页/双页、旋转可用。
- [ ] 大纲显示层级，点击跳转到正确页；无大纲时显示空态。
- [ ] 缩略图面板虚拟滚动，当前页高亮，点击跳转。
- [ ] 文本可选择、复制；搜索可定位并高亮命中，上一个/下一个可用。
- [ ] 文本层兜底（`spans` 为空）时显示“复制本页文字”，不出现错位的透明文字。
- [ ] 快速连续翻页、缩放时，旧页面不会覆盖新页面（generation 生效）。
- [ ] 多标签（4–8 个）打开、切换、关闭正常。

### 5.5 错误态
- [ ] 10 个错误码均按第 4 节的载体、文案、按钮呈现。
- [ ] 加密 PDF 显示“当前版本暂不支持打开需要密码的 PDF”，没有无效的密码输入框。
- [ ] `RENDER_CANCELLED` 不出现任何提示。
- [ ] 文件被移动或删除后显示 `IO_ERROR` 空态，「重新定位文件」可用。
- [ ] 错误界面不显示 Rust 栈、原始 JSON 或完整本地路径。

### 5.6 性能红线（与 landing pack 3.2 建议阈值对齐，需在 Qi 的 Windows 电脑 release 构建实测）
- [ ] 普通中文页面首屏 p95 ≤ 800 ms 为通过；800–1500 ms 记录为观察。
- [ ] 缓存命中的翻页 p95 ≤ 50 ms。
- [ ] 翻页、滚动、缩放期间主线程无 > 50 ms 的长任务（用 Performance 面板检查）。
- [ ] 连续翻页 200 次后，关闭标签，前端位图缓存回落；`ImageBitmap` 均已 `close()`。
- [ ] 150% DPI + 高倍放大时不出现 WebView 崩溃或白屏，超大页走瓦片。

### 5.7 契约与零回归
- [ ] 前端调用的命令名只有：`open_document`、`release_document`、`get_document_meta`、`get_pdf_outline`、`get_pdf_page_text`、`cancel_render_generation`、`decode_text_document`、`get_memory_stats`（迁移期旧视图除外，Step 9 后清零）。
- [ ] 协议 URL 全部经 `convertFileSrc(path, "quire-asset")` 生成，代码中没有手写的 `quire-asset://` 或 `http://quire-asset.localhost`。
- [ ] `invoke` 与 `convertFileSrc` 只出现在 `src/services/`。
- [ ] EPUB、Markdown、文本、DOCX、PPTX、XLSX 的打开、阅读、切换与迁移前一致。
- [ ] `Reader.tsx` 已降为薄包装或删除；单个组件文件不超过 300 行。
- [ ] `pnpm build`（或项目实际构建命令）0 错误；TypeScript 0 错误。
- [ ] Windows release 构建中开发者工具无 CSP 报错。
- [ ] 界面、截图、示例数据中只出现 `Qiuizi`，无真实姓名、学校、专业或密钥。
- [ ] 所有改动仅本地提交，未 push。

---

## 6. 交付物与汇报格式

编码助手完成后汇报：
1. 每个 Step 的本地 commit hash。
2. 修改、新增、删除的文件列表。
3. 构建与类型检查结果。
4. 100% / 125% / 150% 缩放下的浅色书库、浅色阅读页、深色阅读页截图。
5. 0.3 节中各“待核对”点的实际结论。
6. 与本规范不一致之处及原因。
