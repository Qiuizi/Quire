# Codex 执行提示词：替换 Quire 应用图标、标题栏 Logo 与 README 顶部横幅（04 · 收页浮玻）

> **使用前准备（Qi 操作）**：先将 Box 上的 `/workspace/quire-logo/final/` 整个目录拷贝到本机（例如 `D:\Qiuizi\project\Quire\assets\brand\` 或临时目录，下方提示词默认假设你已拷到 `assets/brand/`；如果拷在别处，把 `<BRAND_SRC_DIR>` 改成实际绝对路径即可）。

---

请直接复制以下虚线之间的全部内容发送给本地 Codex：

```text
你现在要为 Windows 桌面应用 Quire（Tauri 2 + React/TypeScript）全量替换定稿品牌视觉「04 · 收页浮玻（Gathered Glass Sheets）」。请严格按以下步骤执行，任何前置检查不通过都立即停下并向我汇报，不要自行绕过。

## 0. 安全与边界红线
- 仅做本地改动和本地 git commit，**严禁执行 `git push`**，**严禁打 tag 或发布 GitHub Release**。
- 严禁读取、打印或写入任何环境变量密钥或敏感信息。
- 公开文本、注释或署名如需出现作者名，仅使用 `Qiuizi`，不要出现真实姓名或学校信息。

## 1. 仓库与基线检查（必做）
1. 进入仓库 `D:\Qiuizi\project\Quire`。
2. 检查当前分支、HEAD commit 与工作区状态：
   - 预期分支：`main`
   - 预期 HEAD commit：`db5db49`
   - 预期工作区：干净（仅允许存在我刚拷入的新品牌资源目录，如 `assets/brand/`）
   - 如果当前分支不是 `main`、HEAD 不是 `db5db49`，或存在无关未提交改动，**立即停止并汇报现状**。

## 2. 确认新品牌资源路径
- 新定稿资源目录：`<BRAND_SRC_DIR>`（默认为 `D:\Qiuizi\project\Quire\assets\brand\`，请先检查该目录下是否存在 `tauri-icons/`、`titlebar-logo-light.svg`、`titlebar-logo-dark.svg`、`readme-header-light.svg`、`readme-header-dark.svg`；如果未找到，立即停止并提示我补充路径）。
- 建议将供 README 和前端引用的最终 SVG 保留在仓库 `assets/brand/` 下（若源目录不在仓库内，则把需要的 SVG 复制到 `assets/brand/`）。

## 3. 替换 Tauri 2 应用图标（`src-tauri/icons/`）
1. 先读取 `src-tauri/tauri.conf.json`，核对 `bundle.icon` 字段以及 Windows/NSIS/WiX 相关配置中引用的所有图标文件名。
2. 将 `<BRAND_SRC_DIR>\tauri-icons\` 中的全套图标覆盖到 `src-tauri/icons/`，包括：
   - `32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.png`
   - `icon.ico`（6 层手调位图：16/24/32/48/64/256）、`icon.icns`
   - `Square30x30Logo.png`、`Square44x44Logo.png`、`Square71x71Logo.png`、`Square89x89Logo.png`、`Square107x107Logo.png`、`Square142x142Logo.png`、`Square150x150Logo.png`、`Square284x284Logo.png`、`Square310x310Logo.png`、`StoreLogo.png`
3. 核对 `tauri.conf.json` 中 `bundle.icon` 引用的每一个文件在 `src-tauri/icons/` 中均真实存在；若原项目有额外自定义尺寸图标文件名，检查并同步更新，不要残留旧蓝色书本图标。

## 4. 替换应用标题栏左上角 Logo 组件
1. 在前端源码中全局搜索现有标题栏左上角的蓝色小书本图标组件（例如搜索 `Quire` 标题栏区域、`titlebar`、`BookOpen` 或内联 `<svg>`）。
2. 将其替换为新的无底板标题栏专属标：
   - 浅色主题（冷雾纸白）：使用 `titlebar-logo-light.svg`
   - 深色主题（深墨专注）：使用 `titlebar-logo-dark.svg`
   - 可通过主题状态切换资源，或封装为干净的轻量 React SVG 组件按主题切换配色。
3. **严格保持原有尺寸（约 16–20 px 高度）与水平/垂直对齐间距不变**，不改变顶栏 2 行 74 px 壳层高度，不引入多余外框或背景。
4. 同时检查浏览器/WebView favicon（如 `index.html` 引用的图标）及关于页/设置页是否也引用了旧图标，如有则一并替换。

## 5. 替换 README 顶部 Logo（按浅/深主题自动切换）
1. 确保 `assets/brand/readme-header-light.svg` 与 `assets/brand/readme-header-dark.svg` 已存放在仓库中（路径清晰、无中文空格）。
2. 编辑仓库根目录 `README.md` 顶部，使用 GitHub 官方支持的 `<picture>` 语法按主题切换（居中展示，保持原有标语/徽章结构整洁不重复）：
   ```html
   <p align="center">
     <picture>
       <source media="(prefers-color-scheme: dark)" srcset="assets/brand/readme-header-dark.svg" />
       <source media="(prefers-color-scheme: light)" srcset="assets/brand/readme-header-light.svg" />
       <img src="assets/brand/readme-header-light.svg" alt="Quire — 把散落的纸页，收成一册。" width="480" />
     </picture>
   </p>
   ```
   注意：因为 `readme-header-*.svg` 内已自带「把散落的纸页，收成一册。」标语，请检查 `README.md` 原先紧跟其后的大标题/重复标语，避免视觉重复，让顶部排版干净利落。

## 6. 全量门禁与桌面打包核验
按顺序执行以下检查，全部通过再提交：
1. `npx tsc --noEmit`
2. `npm test`
3. `npm run build`
4. `npm run tauri build`（如 `package.json` 中打包脚本名不同，请使用项目实际的 Tauri release 打包命令）
5. 打包完成后，核对以下 4 处图标均已更新为「收页浮玻」新标：
   - 生成的安装包（NSIS / MSI）文件图标；
   - `src-tauri/target/release/quire.exe`（或实际 exe 名）文件图标；
   - 启动或安装后的窗口标题栏左上角图标（浅色 + 深色主题均验证）与任务栏图标；
   - 安装后的开始菜单快捷方式图标。
   - **Windows 图标缓存提示**：如果资源管理器或任务栏仍短暂显示旧蓝色书本图标，属于 Windows Icon Cache 缓存未刷新；可先将 exe 复制改名测试，或通过刷新图标缓存（`ie4uinit.exe -show` 或重启 `explorer.exe`）后再核对，并在汇报中注明。

## 7. 本地提交（禁止推送）
- 确认 `git status` 和 `git diff --stat` 仅包含本次品牌替换相关文件（不要把无关临时构建产物提交进仓库）。
- 执行本地提交：
  `git commit -m "chore(brand): replace app icon and logo with Gathered Glass"`
- **绝对不要执行 `git push`**。

## 8. 完成后汇报格式
请按以下清单简洁汇报给我：
1. 修改/新增的文件列表；
2. 4 项门禁命令（`tsc` / `test` / `build` / `tauri build`）的执行结果；
3. 安装包、exe、任务栏、开始菜单及窗口标题栏（浅/深）图标的核对结果与截图路径；
4. 本地新生成的 commit hash。
```
