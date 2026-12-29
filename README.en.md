<div align="center">

# Quire

**Gather scattered pages into one quire.**

A local document reader and light editor for Windows: PDF, Word, PowerPoint, Excel, Markdown, plain text, EPUB, CSV/TSV and source code, all in one window.

[![Release](https://img.shields.io/github/v/release/Qiuizi/Quire)](https://github.com/Qiuizi/Quire/releases)
[![Downloads](https://img.shields.io/github/downloads/Qiuizi/Quire/total)](https://github.com/Qiuizi/Quire/releases)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#license)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](#download-and-installation)

[简体中文](README.md) · **English**

</div>

## Features

- **Many formats**: PDF with text selection, copy and find; outlines or lists for Office documents; GFM Markdown with outline and find; plain text with UTF-8 / UTF-16 / GBK detection.
- **Annotations, bookmarks and progress**: stored locally; annotations and excerpts can be exported to Markdown. PDF selections can get one of four highlight colors, strikeout or a note, and annotations can be exported into a new PDF with standard annotations, leaving the original untouched.
- **Search and commands**: Chinese full-text search; the `Ctrl+K` command palette searches documents, full text and commands.
- **Light editing**: Markdown, plain text, DOCX, XLSX, CSV/TSV and source code can be edited and are saved as a new file by default. Overwriting the original requires confirmation and creates a backup first. Markdown and plain text have local draft protection.
- **PDF page management**: rotate, delete, merge and split/export pages into a new file.
- **Split view and companion notes**: side-by-side reading in one window with optional synchronized scrolling; selected text can be quoted into a companion Markdown note, and quotes link back to the source.
- **Library**: star favorites, tags and drag-and-drop import.
- **Appearance**: light and dark themes, following the system or chosen manually; four reading paper backgrounds.
- **Windows integration**: the installer registers file associations for common document formats; double-click to open, reusing the existing window; closing the window asks first if there are unsaved changes; printing through the system print dialog (`Ctrl+P`).
- **Local first**: documents and annotations stay on your computer; remote images and external links are blocked by default.

## Screenshots

![Quire 0.3.0 library](design/preview-0.3.0-library.png)

![Quire 0.3.0 PDF reading with a split companion note](design/preview-0.3.0-reading.png)

## Download and Installation

1. Download the latest `Quire_<version>_x64-setup.exe` from [Releases](https://github.com/Qiuizi/Quire/releases).
2. Run it. It installs for the current user and does not need administrator rights.
3. The installer is not code-signed. If Windows shows "Windows protected your PC", click "More info", then "Run anyway".

Releases also include `quire.exe`, the main executable. It is not a portable edition; most users should download the installer. Verify downloads against the `SHA256SUMS.txt` attached to the release:

```powershell
Get-FileHash .\Quire_0.3.0_x64-setup.exe -Algorithm SHA256
```

Requirements: Windows 10 / 11 x64 and the Microsoft Edge WebView2 Runtime (included in Windows 11; the installer downloads it if missing).

See the [CHANGELOG](https://github.com/Qiuizi/Quire/blob/main/CHANGELOG.md) for changes.

## Supported Formats

| Format | Read | Edit |
| --- | --- | --- |
| PDF | ✅ | Page management (rotate, delete, merge, split/export) |
| DOCX | ✅ | ✅ Light editing |
| PPTX | ✅ Including full-screen presentation | ❌ |
| XLSX | ✅ | ✅ Light cell editing |
| Markdown | ✅ | ✅ |
| Plain text | ✅ | ✅ |
| EPUB | ✅ | ❌ |
| CSV / TSV | ✅ | ✅ Light editing |
| Source code | ✅ | ✅ Light editing |
| `.html` | Opens as source code | Same as source code |
| `.doc` / `.ppt` / `.xls` | ❌ | ❌ |

## Known Limitations

- DOCX editing does not yet support lists, hyperlinks, page margins, images, headers/footers or tracked changes; those areas are read-only and preserved intact on export.
- PPTX is view and present only.
- EPUB is read and annotate only; DRM-protected EPUB files cannot be opened.
- Code files use a plain text box while editing, without line numbers or syntax highlighting (the reading view has both); code files larger than 5 MiB or 100,000 lines are read-only.
- PDF annotation export and DOCX write-back are covered by automated tests but have not been checked manually in Acrobat, WPS, Word or macOS Preview.
- XLSX save-as has only been verified programmatically; a test sample with pivot tables lost chart and pivot-table parts after saving. For workbooks with complex objects, save a copy and check it.
- The in-app "set as default app" onboarding only registers 7 extensions (`.pdf`, `.docx`, `.pptx`, `.xlsx`, `.md`, `.markdown`, `.txt`); associations for EPUB, CSV/TSV and source code are registered by the installer. Planned for v0.3.1.
- `.html` files open as source code and are not rendered as web pages. Planned for v0.3.1.
- `.doc`, `.ppt` and `.xls` are not supported.

## Build from Source

Requires Windows 10/11, WebView2, Rust (edition 2024, 1.85+) and Node 20+.

```powershell
git clone https://github.com/Qiuizi/Quire.git
cd Quire
npm install
npm run tauri dev      # desktop development
npm run tauri build    # build the NSIS installer
npm run dev            # browser preview, no Rust required, does not touch the registry
npm test               # frontend tests
cargo test --workspace # Rust tests
```

## Project Structure

| Path | Contents |
| --- | --- |
| `crates/quire-core` | Document model, independent of the UI |
| `crates/quire-md` | Markdown rendering and outline |
| `crates/quire-pdf` | PDF rendering, page operations and annotation export |
| `crates/quire-docs` | Document snapshots |
| `crates/quire-office-meta` | Office metadata and outlines, DOCX editing, EPUB parsing, XLSX reading and writing |
| `crates/quire-store` | Local database: annotations, bookmarks, progress, library tags and full-text index |
| `crates/quire-automation` | `quire-cli` command-line entry |
| `src-tauri/` | Tauri 2 desktop shell and Windows integration |
| `src/` | React frontend |

## Roadmap

- v0.3.1: make the in-app "set as default app" onboarding support every extension registered by the installer.
- v0.3.1: render `.html` files as web pages instead of opening them as source code.

## Contributing

Issues and pull requests are welcome. Please run `npm test` and `cargo test --workspace` before submitting.

## License

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi
