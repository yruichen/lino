<div align="center">

<img src="assets/brand/lino.png" alt="Lino" width="96">

# Lino

**Write LaTeX that reads like your paper, and keep every byte of the source.**

A local, open-source editor for papers, notes and the PDFs you read.

[Download](#install) · [Features](FEATURES.md) · [Build from source](#build-from-source) · [Report an issue](https://github.com/yruichen/lino/issues) · [简体中文](README.zh-CN.md)

</div>

![A LaTeX chapter in Lino's Document view, with the project in the sidebar and the compiled PDF beside it](assets/screenshots/latex-document.png)

## Why Lino

Writing LaTeX usually means choosing between reading raw source all day and handing control to a visual editor that rewrites your file. Lino doesn't make you choose.

- **Read it like the paper.** The Document view draws headings, formulas, citations, figures, tables and theorems the way the PDF will show them. Put the cursor on anything and its source is there to edit.
- **Keep exact control of the format.** Your `.tex` files stay exactly as you wrote them, byte for byte. Lino compiles them with your own TeX installation and any of twelve engines, so what you submit is what you wrote.
- **See the PDF as you go.** Compile with ⌘B and the PDF sits beside the source, with errors on their lines and a jump between text and page.
- **Keep the rest of your research nearby.** Markdown notes, a library of papers with highlights, and your BibTeX references live in the same window, as ordinary files in your folders. No account, no cloud.

## What's inside

- **LaTeX projects:** chapters in reading order, bibliographies, figures and warnings in the sidebar; citation and label completion; new projects from an article, thesis or slides template.
- **Notes:** Markdown that formats as you type, with linked notes, math, tables, diagrams, tasks and flashcards.
- **Papers:** read PDFs, highlight, comment, and drop quotes into your writing with their citations.
- **References:** `.bib` files as an editable table, DOI and arXiv lookup, and one My References file shared by all your papers.
- **Review:** tracked suggestions and comments, changes since you saved, and version history.
- **Export:** PDF, Word, HTML, EPUB, slides, and LaTeX from Markdown.

Everything, with shortcuts, is in [FEATURES.md](FEATURES.md).

![A Markdown note in Lino with a linked note, a task list, a table and a typeset formula](assets/screenshots/notes.png)

## Install

Lino is released for **macOS 14 or later on Apple Silicon**.

```bash
brew install --cask yruichen/tap/lino
```

Or download [Lino v0.5.0](https://github.com/yruichen/lino/releases/tag/v0.5.0) and move **Lino.app** to Applications. The app isn't notarized yet, so macOS may block its first launch: allow it in **System Settings ▸ Privacy & Security ▸ Open Anyway**.

To compile LaTeX you also need a TeX distribution with `latexmk`, such as [MacTeX](https://www.tug.org/mactex/).

> [!NOTE]
> v0.5.0 is older than most of what this page shows. The Document view, the Projects, Notes and Library sidebar, the twelve engines and the new design are on `main` and come in the next release. To try them now, build from source.

## Build from source

You need Rust, Node.js 24.11 or later, and on macOS the Xcode command line tools.

```bash
git clone https://github.com/yruichen/lino.git
cd lino
npm ci
npm run desktop:build
```

On macOS this makes `.local/build/Lino Dev.app`, a development copy with its own settings that can sit beside an installed Lino. `npm run desktop:package` makes the DMG you would install.

On Linux, install the WebKitGTK, GTK and xdo development packages first (on Debian and Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev`); the build writes `target/release/lino-desktop`. Linux and Windows builds are tested in CI but not released yet.

## Contributing

Bug reports, ideas and pull requests are welcome. [Open an issue](https://github.com/yruichen/lino/issues) with your system, the steps to reproduce and a small sample file if you can.

## License

[MIT](LICENSE). Lino is independent of Typora; [NOTICE.md](NOTICE.md) has the licensing scope and acknowledgements.
