# daynight-v1 验收夹具

日夜主题版（浅色/深色）真实 Windows exe 的隔离验证脚本、基线截图与基准脚本。
本轮已实际运行并产出全部证据；交付报告见同目录 `Quire-0.2.0-日夜主题-交付报告.md`。

## 目录

```
daynight-v1/
├── scripts/
│   ├── start-quire.ps1     # 启动单个隔离实例，记录 PID 到 pid 文件
│   ├── stop-quire.ps1      # 仅按 PID 文件精确停止，核对 exe 路径
│   ├── lib.mjs             # Node 22 CDP 通用封装（connect / evaluate / waitFor / ...）
│   ├── capture-baseline.mjs# 旧版 0.2.0 深色基线：阅读页 + 首页两张截图
│   ├── capture-four.mjs    # 预留：新 exe 四态截图（浅色/深色 × 阅读/首页）
│   ├── bench.mjs           # 预留：长文档性能基准（冷启动/渲染/跳转/缩放/主题/标签/内存）
│   └── make-pdf-200.mjs    # 生成确定性 200 页合成 PDF（bench 用）
├── samples/                # 样本文档（只读，来自交付包）
├── profiles/              # 各隔离实例的 WebView2 数据目录（运行时生成）
├── screens/                # 截图证据
├── logs/                   # 运行日志与 JSON 结果
└── data/                   # 基准用 200 页 PDF（运行时生成）
```

## 隔离原则（重要）

- **不按进程名杀进程**：全仓库脚本里没有任何 `Get-Process quire | Stop-Process` 之类的
  全局按名匹配。停止只认 `quire.pid` 文件里记录的 PID，并在停止前核对 live 进程的
  可执行路径与记录一致；PID 被复用给无关进程时直接拒绝停止。
- **独立 WebView2 profile**：每个实例用自己的 `WEBVIEW2_USER_DATA_FOLDER`，互不污染
  localStorage / 缓存；基准每一轮还会在 profile 基名后追加 `-r<round>`。
- **独立调试端口**：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>`，
  脚本通过参数传入，默认互不冲突。
- **不覆盖旧证据**：基线截图固定命名 `baseline-reader.png` / `baseline-home.png`；
  新 exe 的四态截图写入独立文件名。旧版 `builds/` 目录只读。
- **残留 WebView2 帮助进程**：stop 脚本只清理命令行里**引用了本 profile 目录**的
  `msedgewebview2.exe`，按 profile 路径过滤，而不是按名字全局清理。

## 脚本说明

### start-quire.ps1

启动单个隔离 Quire 实例，并把 PID、exe 路径、profile、端口、启动时间、文件参数写入
`<ProfileDir>\quire.pid`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `-Exe` | 是 | 待测 quire.exe 绝对路径 |
| `-ProfileDir` | 是 | 隔离 WebView2 数据目录（不存在则创建） |
| `-Port` | 否 | 远程调试端口，默认 `9341` |
| `-Files` | 否 | 作为 CLI 参数冷启动打开的文件路径数组 |

行为：
- pid 文件已存在且记录的 PID 仍存活 → 直接报错退出，不重复启动。
- 旧 pid 文件（进程已退出）会被清除。
- GUI 进程的 stdout/stderr 重定向到 profile 内 `quire.out.log` / `quire.err.log`，
  避免长生命周期 GUI 占住编排进程的 stdout 管道造成死锁。
- 标准输出只打印一行 JSON：`{pid, exe, profile, port}`。

### stop-quire.ps1

仅停止 pid 文件记录的那一个实例。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `-ProfileDir` | 是 | 与启动时相同的隔离目录 |
| `-WaitSeconds` | 否 | 等待进程退出的秒数，默认 `10` |

行为：读取 pid 文件 → 核对 live 进程 exe 路径一致 → `Stop-Process -Id <PID>` →
等待退出 → 清理本 profile 对应的残留 WebView2 帮助进程 → 删除 pid 文件。
输出一行 JSON：`{stopped, pid, exe, helpersScoped, profile}`。

### lib.mjs

Node 22 通用 CDP 封装（全局 `fetch` / `WebSocket`）。

- `connect(port, { timeoutMs })`：轮询 `/json` 找到 page target，建立 WebSocket，返回客户端。
- `evaluate(expr, awaitPromise)`、`waitFor(expr, { timeout, interval, label })`
- `screenshot(path)`、`click(locator)`（CSS 选择器或可见文本定位）
- `insertText(text)`、`key(name, { ctrl, shift, alt, meta, code, modifiers })`
- `viewportInfo()`：`{innerWidth, innerHeight, devicePixelRatio}`
- `getTheme()`、`setWindowBounds(w, h)`、`waitForText(text, opts)`
- `waitNoQuire(port, { timeoutMs })`：调试端口上不再有 page target。
- `pngSize(file)`：从 PNG IHDR 读取宽高。
- 常量：`repoRoot`、`here`、`sleep`。

### capture-baseline.mjs（本次已跑通）

对旧版 `0.2.0-4b58c18` 静态深色 exe 采集基线。

用法：
```
node verification/daynight-v1/scripts/capture-baseline.mjs
  [--exe PATH] [--profile DIR] [--port 9341] [--sample PATH]
  [--out-dir DIR] [--info JSON]
```

流程：start 脚本冷启动旧 exe 并带上样本 `samples/图的遍历.md` → 若出现引导页就点真实
控件「先逛逛（跳过设置）」→ 等正文渲染 → 截 `baseline-reader.png` → 点 `.tb-brand` 回首页
等最近列表 → 截 `baseline-home.png` → 把截图尺寸、视口、DPR、运行元数据写入
`logs/baseline-info.json` → stop 脚本只停本实例并核验进程退出。

### 本轮新增/实际使用的脚本

- `verify-daynight.mjs`：综合真实 exe 验收（Phase A–D，70 项；`logs/verify-daynight.txt` 70/70 通过）。用 Node 直接 `spawn` exe 写 pid 文件（避免 pwsh 管道被 GUI 继承），其余停止仍走 `stop-quire.ps1`。
- `capture-u01.mjs`：U01 四图采集，支持 `--dsf`（默认 1554/1320 使截图为 1554×1012）与 `--prefix`（`ba2-` 用于 2640×1720 前后对照）。`--dsf 2 --prefix ba2-` 产出 `ba2-home-dark.png` / `ba2-reader-dark.png`。
- `make-u01-pairs.ps1`：用 System.Drawing 拼接「参考 | 本次」四组同尺寸对照与「旧基线 | 本次」两组 2640×1720 前后对照。
- `run-unit.mjs` + `unit-libs.test.mjs`：用项目 Vite SSR 把 `src/lib/*` 打包成 `data/unit-libs.bundle.mjs`（可再生，跑完已删）再 `node --test`，15/15 通过（`logs/unit-libs.txt`）。
- `summarize-bench.mjs`：汇总 `data/bench-old.json`、`data/bench-new.json` 的 5 轮中位数/原始值到 `logs/bench-summary.json`。
- `look.mjs`：CDP 调试小工具（非验收）。
- `capture-four.mjs`：早期预留脚本，选择器与最终界面不符，**未使用**，以 `capture-u01.mjs` 为准。

### bench.mjs（本轮已实跑，旧 5 轮 + 新 5 轮）

长文档性能基准，思路对齐 `verification/next-stage/scripts/real-q09.mjs`。

用法：
```
node verification/daynight-v1/scripts/bench.mjs --exe PATH --label old|new --port 9343
  --profile DIR [--out result.json] [--rounds 5] [--pdf PATH] [--samples DIR]
```

指标：冷启动→可操作耗时、首张位图耗时、连续翻页、跳第 100 页、缩放一次（以 `.zoom-pct` 读数变化计）、主题切换
（仅 new）、标签切换（仅 new）、进程树内存（WS/Private MiB：初始 / 峰值 / 空闲 30s）。
内存按「本次记录的 quire PID 及其子孙进程」树统计（不依赖命令行匹配，因此能包含全部 WebView2 帮助进程，
且不误算其他 Quire 实例）；Private 取 `PrivatePageCount`。基准 PDF 默认 `data/bench-200.pdf`。
启动用 `spawnSync(stdio:"ignore")` + 读 pid 文件，避免 GUI/WebView2 继承 stdout 管道造成
`execFileSync` 永不返回（本轮踩过并修复）。结束只停自己启动的 PID。
原始结果：`data/bench-old.json`、`data/bench-new.json`、`logs/bench-old-r1..5.json`、`logs/bench-new-r1..5.json`、`logs/bench-summary.json`。
测量期间机器上曾有其他进程的 Rust 编译（非本次构建）与日常桌面程序，绝对值受背景负载影响；
new 第 2 轮冷启动为明显离群值（5.6 s），已在报告中注明。

## 本次基线结果（旧版 0.2.0，深色）

- 被测 exe：`D:\Qiuizi\project\Quire\builds\0.2.0-4b58c18\quire.exe`
- 样本：`verification/daynight-v1/samples/图的遍历.md`
- 视口：`innerWidth=1320, innerHeight=860, devicePixelRatio=2`
- 截图（物理像素，2× DPR）：

| 截图 | 绝对路径 | 宽 × 高 |
| --- | --- | --- |
| 阅读页 | `D:\Qiuizi\project\Quire\verification\daynight-v1\screens\baseline-reader.png` | 2640 × 1720 |
| 首页 | `D:\Qiuizi\project\Quire\verification\daynight-v1\screens\baseline-home.png` | 2640 × 1720 |

- 元数据：`verification/daynight-v1/logs/baseline-info.json`
- 旧版行为：0.2.0 为静态深色界面，**没有浅色主题**；本次冷启动带文件参数直接进入阅读
  页，未出现引导页（`onboardingSkipped=false`）。基线两张图均为深色，作为新 exe 浅色/
  深色对比的旧版深色参照。
- 结束核验：记录 PID 已退出，调试端口关闭，机器上无遗留 `quire.exe`，无本 profile 残留
  WebView2 进程。

## 复用到新 exe

1. 确认新 exe 路径，用独立 profile / 端口启动：
   `pwsh scripts/start-quire.ps1 -Exe <新exe> -ProfileDir profiles/new -Port 9342 -Files <样本>`
2. 跑 `capture-four.mjs`（必要时用 `--selectors` 覆盖选择器）产出四态截图。
3. 基准用 `bench.mjs --label new`，与旧版 `--label old` 结果对比。
4. 结束用 `stop-quire.ps1 -ProfileDir <对应目录>` 精确停止。
