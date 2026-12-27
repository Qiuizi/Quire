# Fonts

M1 不随包分发完整 CJK 字体（体积大、授权需逐份核对）。界面字体栈在 `src/styles/tokens.css` 中声明，按顺序回退到系统已安装的 IBM Plex Sans / Inter / Noto Sans CJK SC / 思源黑体 / 微软雅黑 UI / Segoe UI；正文衬线回退到 Source Serif 4 / Literata / Noto Serif CJK SC / 思源宋体 / SimSun。

若后续要本地打包西文字体子集：放在本目录并在 `src/styles/fonts.css` 用 `@font-face` + `font-display: swap` 声明，禁止在线 CDN（严格 CSP 为 `font-src 'self' data:`）。