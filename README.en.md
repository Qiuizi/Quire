<div align="center">

# Quire

**Gather scattered pages into one quire.**

A local document reader and light editor for Windows: PDF, Word, PowerPoint, Excel, Markdown, plain text, EPUB, CSV/TSV, HTML, images and source code, all in one window.

[![Release](https://img.shields.io/github/v/release/Qiuizi/Quire)](https://github.com/Qiuizi/Quire/releases)
[![Downloads](https://img.shields.io/github/downloads/Qiuizi/Quire/total)](https://github.com/Qiuizi/Quire/releases)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#license)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](#download-and-installation)

[简体中文](README.md) · **English**

</div>

## Features

- **Many formats**: PDF with text selection, copy and find; outlines or lists for Office documents; GFM Markdown with outline and find; plain text with UTF-8 / UTF-16 / GBK detection; HTML rendered safely as a web page; PNG, JPEG, WebP, GIF, BMP and SVG images.
- **Annotations, bookmarks and progress**: stored locally; annotations and excerpts can be exported to Markdown. PDF selections can get one of four highlight colors, strikeout or a note, and annotations can be exported into a new PDF with standard annotations, leaving the original untouched.
- **Search and commands**: Chinese full-text search; the `Ctrl+K` command palette searches documents, full text and commands.
- **New documents**: create Markdown, plain text, DOCX, XLSX and CSV files from the library's "New" button; Markdown and DOCX offer blank, reading-notes and meeting-notes templates.
- **Light editing**: Markdown, plain text, DOCX, XLSX, CSV/TSV, HTML source and source code can be edited and are saved as a new file by default. Overwriting the original requires confirmation and creates a backup first. Code editing uses CodeMirror 6 with line numbers and syntax highlighting. Drafts are stored in the app data folder, not next to the source file.
- **Spreadsheet formulas and views**: XLSX formulas are recalculated with IronCalc, with a formula bar, frozen panes, column filters, and status-bar count, numeric count, sum and average for the selection.
- **Print preview and export**: built-in print preview and PDF export (except PPTX); document content can be exported to Markdown, with images saved by default to a matching `_assets` folder.
- **PDF page management**: rotate, delete, merge and split/export pages into a new file.
- **Split view and companion notes**: side-by-side reading in one window with optional synchronized scrolling; selected text can be quoted into a companion Markdown note, and quotes link back to the source.
- **Library**: star favorites, tags and drag-and-drop import.
- **Appearance**: light and dark themes, following the system or chosen manually; four reading paper backgrounds.
- **Windows integration**: the installer registers file associations for common document formats, and the in-app "set as default app" onboarding covers the same formats; double-click to open, reusing the existing window; closing the window asks first if there are unsaved changes; printing through the system print dialog (`Ctrl+P`).
- **Local first**: documents and annotations stay on your computer; remote images and external links are blocked by default.

## Screenshots

<img src="design/preview-0.4.0-library.png" width="880" alt="Quire 0.4.0 library">

![Quire 0.4.0 DOCX reading](design/preview-0.4.0-reading.png)

![Quire 0.4.0 XLSX editing with the formula bar](design/preview-0.4.0-xlsx.png)

## Download and Installation

1. Download the latest `Quire_<version>_x64-setup.exe` from [Releases](https://github.com/Qiuizi/Quire/releases).
2. Run it. It installs for the current user and does not need administrator rights.
3. The installer is not code-signed. If Windows shows "Windows protected your PC", click "More info", then "Run anyway".

Releases also include `quire.exe`, the main executable. It is not a portable edition; most users should download the installer. Verify downloads against the `SHA256SUMS.txt` attached to the release:

```powershell
Get-FileHash .\Quire_0.4.0_x64-setup.exe -Algorithm SHA256
```

Requirements: Windows 10 / 11 x64 and the Microsoft Edge WebView2 Runtime (included in Windows 11; the installer downloads it if missing).

See the [CHANGELOG](https://github.com/Qiuizi/Quire/blob/main/CHANGELOG.md) for changes.

## Supported Formats

| Format | Read | Edit |
| --- | --- | --- |
| PDF | ✅ | Page management (rotate, delete, merge, split/export) |
| DOCX | ✅ | ✅ Light editing, including lists, hyperlinks and page margins |
| PPTX | ✅ Including full-screen presentation | ❌ |
| XLSX | ✅ With formula recalculation, frozen panes and filters | ✅ Light cell editing, including formulas |
| Markdown | ✅ | ✅ |
| Plain text | ✅ | ✅ |
| EPUB | ✅ | ❌ |
| CSV / TSV | ✅ | ✅ Light editing |
| Source code | ✅ | ✅ Light editing (CodeMirror 6) |
| HTML | ✅ Safe preview | ✅ Source editing |
| Images (PNG / JPEG / WebP / GIF / BMP / SVG) | ✅ | ❌ |
| `.doc` / `.ppt` / `.xls` | ❌ | ❌ |

## Known Limitations

- DOCX editing does not support images, headers/footers, tracked changes, equations or fields; those are read-only and preserved intact on export.
- PPTX is view and present only; it cannot be edited or exported to PDF.
- EPUB is read and annotate only; DRM-protected EPUB files cannot be opened. PDF export of an EPUB keeps chapter text only, without the book's styles or images.
- Code files larger than 5 MiB or 100,000 lines are read-only. Text files containing undecodable characters open read-only and can be saved as a UTF-8 copy.
- Exporting Markdown from a PDF only extracts the text layer, on a best-effort basis; PDFs without a text layer cannot be exported. Encrypted PDFs cannot be exported.
- PDF export of Word, Excel and CSV files is laid out by Quire, so pagination does not fully match Office.
- In XLSX, functions not supported by IronCalc and circular references keep the cached values stored in the file. XLSX save-as has only been verified programmatically; a test sample with pivot tables lost chart and pivot-table parts after saving. For workbooks with complex objects, save a copy and check it.
- Image files larger than 200 MB or 250 million pixels cannot be opened.
- PDF annotation export and DOCX write-back are covered by automated tests but have not been checked manually in Acrobat, WPS, Word or macOS Preview.
- The installer and `quire.exe` are not code-signed.
- The library is upgraded to a new storage version; older versions can still open the library afterwards.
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
| `crates/quire-image` | Image viewing: format detection, orientation, GIF frames, SVG sanitizing and thumbnails |
| `third_party/ironcalc` | Vendored IronCalc 0.9.1, used for XLSX formula recalculation |
| `crates/quire-store` | Local database: annotations, bookmarks, progress, library tags and full-text index |
| `crates/quire-automation` | `quire-cli` command-line entry |
| `src-tauri/` | Tauri 2 desktop shell and Windows integration |
| `src/` | React frontend |

## Roadmap

- [x] Make the in-app "set as default app" onboarding support every extension registered by the installer. (v0.4.0)
- [x] Render `.html` files as web pages instead of opening them as source code. (v0.4.0)
- [x] DOCX editing for lists, hyperlinks and page margins. (v0.4.0)

## Contributing

Issues and pull requests are welcome. Please run `npm test` and `cargo test --workspace` before submitting.

## License

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE) © 2026 Qiuizi

### Third-party components

- **IronCalc 0.9.1** (`ironcalc` and `ironcalc_base`): vendored in [`third_party/ironcalc`](third_party/ironcalc) under MIT OR Apache-2.0. `ironcalc_base` has three modifications for Excel compatibility: `TEXT` treats numeric text as a number, `TEXTJOIN` also skips empty string arguments when ignoring empty values, and date serials follow Excel's 1900 date system. See [`third_party/ironcalc/README.md`](third_party/ironcalc/README.md) for details; the original license files are kept in each crate directory.
