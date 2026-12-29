# Changelog

本项目的所有重要变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [0.3.0] - 2026-12-29

Quire 的首个 GitHub 发布版本。

### Added

- 多格式阅读：PDF（文本选择、复制、查找）、DOCX、PPTX（含全屏放映）、XLSX、Markdown、纯文本、无 DRM 的 EPUB、CSV/TSV 和代码文件。
- 浅色 / 深色主题，可跟随系统；4 档阅读纸张底色。
- 本地保存的批注、书签和阅读进度，批注与摘录可导出为 Markdown。
- PDF 划词高亮（4 色）、删除线和批注；导出带标准批注的新 PDF，不覆盖原件。
- 中文全文搜索和 `Ctrl+K` 命令面板。
- Office 文档大纲、幻灯片和工作表列表。
- Markdown / 纯文本编辑：所见、双栏、源码模式，双栏同步滚动，本地草稿和原子保存。
- DOCX 轻量编辑、XLSX 轻量单元格编辑、CSV/TSV 和代码文件的轻量编辑，默认另存为新文件。
- PDF 页面管理：旋转、删除、合并、拆分导出。
- 同一窗口内的分屏对照阅读，以及可接收引用、能跳回原文的伴读 Markdown 笔记。
- 书库：星标收藏、标签、拖拽导入。
- 关闭窗口时拦截未保存的修改。
- Windows 文件关联、双击打开、单实例运行，以及系统打印。
- NSIS 安装包（按当前用户安装）和 `SHA256SUMS.txt` 校验文件。

### Known Issues

- DOCX 暂不支持编辑列表、超链接、页边距、插图、页眉页脚和修订；这些区域只读，导出时完整保留。
- PPTX 只能阅读和放映，不能编辑。
- EPUB 只能阅读和批注，不能编辑正文。
- 代码文件在编辑状态下没有行号和语法高亮。
- PDF 批注导出、DOCX 写回和 XLSX 另存尚未在 Acrobat、Word、WPS 等软件中人工核对。
- 应用内「设为默认应用」引导只登记 7 个扩展名，计划在 v0.3.1 修复。
- `.html` 文件按代码文件打开，不当网页渲染，计划在 v0.3.1 修复。
- 安装包和 `quire.exe` 未代码签名。

[0.3.0]: https://github.com/Qiuizi/Quire/releases/tag/v0.3.0
