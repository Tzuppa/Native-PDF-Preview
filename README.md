# Native PDF Preview

Preview your Obsidian notes with exact Chromium page breaks before exporting with Obsidian's native **Export to PDF** dialog.

![Native PDF Preview](assets/native_pdf_preview_screenshot_01.png)

## Features

- **Exact native pagination**: Renders through Chromium's `printToPDF` engine inside an offscreen `<webview>` and displays pages with Obsidian's built-in PDF.js (`loadPdfJs`).
- **Theme, CSS snippet, and plugin parity**: Collects active stylesheets (`app.css`, community themes, enabled CSS snippets, dynamic CSSOM rules, `@media print`, `@page`), frontmatter `cssclasses`, MathJax SVG `<defs>`, `<canvas>` snapshots, Mermaid diagrams, Excalidraw drawings, and nested note/image embeds.
- **Export-matched controls**: Adjust **Page size** (`A4`, `Letter`, `Legal`, `A3`, `A5`, `Tabloid`), **Margins** (`Default`, `Minimum`, `None`, `Custom`), **Portrait/Landscape**, **Title** (`Include file name as title`), **PDF scale** (`50%`–`150%`), and **Preview zoom** (`50%`–`300%`) directly from the toolbar or plugin settings.
- **Live auto-refresh & scroll preservation**: Updates automatically as you edit notes, embedded files, frontmatter, themes, or CSS snippets while preserving your scroll position.
- **One-click native export**: Click **Export PDF** in the preview toolbar to focus the active note and open Obsidian's native **Export to PDF** dialog.
- **Fully offline**: Uses Obsidian's built-in PDF.js without external network scripts.

## Requirements

- **Obsidian Desktop only** (`isDesktopOnly: true`), as Chromium `<webview>.printToPDF()` is only available on desktop.

## Usage

1. Open any Markdown note.
2. Click the **Open live preview** ribbon icon or run **Native PDF Preview: Open live preview** from the Command Palette.
3. Match your **Page size**, **Margins**, **Portrait/Landscape**, **Title**, and **PDF scale** settings to your native export preferences.
4. Click **Export PDF** in the toolbar when you are ready to save the PDF using Obsidian's native exporter.

## Commands

- **Open live preview**: Opens (or focuses) the live PDF preview pane.
- **Refresh preview**: Forces a fresh render of open preview panes.

## Manual Installation

Copy `main.js`, `manifest.json`, and `styles.css` from a release into:

```text
<Vault>/.obsidian/plugins/native-pdf-preview/
```

Then enable **Native PDF Preview** in **Settings → Community plugins**.

## Development

Requirements: Node.js 18+.

```bash
npm install
npm run dev    # Watch and compile src/ to main.js
npm run build  # Type-check and build production main.js
npm run lint   # Run ESLint (including eslint-plugin-obsidianmd)
```
