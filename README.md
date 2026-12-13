<div align="center">

<img src="assets/brand/lino.png" alt="Lino" width="96">

# Lino

**An open-source Markdown and LaTeX editor for macOS.**

Visual editing. LaTeX with a live PDF. Your own files.

[![Version](https://img.shields.io/badge/v0.5.0-Stable-28584b)](https://github.com/yruichen/lino/releases/tag/v0.5.0)
[![macOS](https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-555555)](https://github.com/yruichen/lino/releases/tag/v0.5.0)
[![License: MIT](https://img.shields.io/badge/License-MIT-3b82f6)](LICENSE)

[**Download**](https://github.com/yruichen/lino/releases/download/v0.5.0/Lino-v0.5.0-macos-arm64.zip) · [Homebrew](#homebrew) · [Features](#features) · [Build](#build-from-source) · [Report an issue](https://github.com/yruichen/lino/issues) · [简体中文](README.zh-CN.md)

</div>

![Lino’s light appearance, showing an illustrated Markdown document and the outline sidebar](assets/screenshots/writing.png)

Lino combines visual Markdown editing with a LaTeX workspace in one window. Write notes, documentation and technical articles with code, tables, equations and diagrams, or typeset a paper with its PDF beside the source. Browse your folders, navigate the outline, and switch between documents in tabs.

## Features

- **Visual and source editing** — Read formatted Markdown as you edit. Switch to source with **⌘/**; both modes share the same undo history.
- **Code, math and diagrams** — Syntax-highlighted code blocks, editable tables, KaTeX equations, Mermaid diagrams and image previews. Callouts written as `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` show as coloured boxes, as on GitHub and in Obsidian, and keep their colours in HTML and PDF exports.
- **Visual and source editing** — Read formatted Markdown as you edit. Switch to source with **⌘/**; both modes share the same undo history. Type **/** at the start of an empty line for a menu of blocks (headings, lists, tasks, quote, code, table, formula, diagram, image, footnote, contents, divider, today's date), each shown with the Markdown it writes.
- **Code, math and diagrams** — Syntax-highlighted code blocks, editable tables, KaTeX equations, Mermaid diagrams and image previews.
- **Citations in Markdown** — Type `[@` to cite with Pandoc's syntax: Lino suggests keys from the `.bib` files the front matter's `bibliography:` names, or those beside the document, then from My Library. Hover a key to see its entry; a key no bibliography has is underlined. HTML and PDF export show citations as author–year text linked to a reference list at the end.
- **Cross-references in Markdown** — Label a figure, table, equation or section the way pandoc-crossref does (`{#fig:sunrise}`, `$$ {#eq:energy}`, `Table: Results {#tbl:results}`, `# Methods {#sec:methods}`) and refer to it with `@fig:sunrise`. Labels are numbered in order; the visual view shows “Figure 2” in place of the reference, typing `@fig:` suggests your figures, and a reference to a missing label is underlined. **⌘-click** a reference to go to it. Export numbers the captions and equations and links each reference.
- **Markdown to LaTeX** — **File ▸ Export LaTeX…** writes the Markdown document as a `.tex` file that compiles on its own and reads as if written by hand: sections, figures and tables with their captions, numbered equations, `\ref` for cross-references, natbib citations against the `.bib` the front matter names, and footnotes. Save it beside the document so its images are found, then compile it or paste its body into a journal's template.
- **Code, math and diagrams** — Syntax-highlighted code blocks, editable tables, KaTeX equations, Mermaid diagrams and image previews. Type `\` inside `$…$` or `$$…$$` for LaTeX commands and symbols, each shown with what it draws; `\begin{` writes a matrix, cases or aligned block with its `\end` and cells to Tab through.
- **LaTeX documents** — Edit `.tex` source and compile it to a PDF preview beside it, with XeLaTeX, LuaLaTeX or pdfLaTeX. Warnings and errors are listed by line, **⌘J** and double-clicking the PDF jump between source and page with SyncTeX, references and citations complete as you type, and a citation or reference the project doesn't define is underlined before you compile — hover it to see the entry, **⌘-click** to open it. Compiling requires `latexmk` and a TeX distribution such as MacTeX.
- **Code, math and diagrams** — Syntax-highlighted code blocks, editable tables, KaTeX equations, Mermaid diagrams and image previews.
- **LaTeX documents** — Edit `.tex` source and compile it to a PDF preview beside it, with XeLaTeX, LuaLaTeX or pdfLaTeX. Warnings and errors are listed by line, **⌘J** and double-clicking the PDF jump between source and page with SyncTeX, references and citations complete as you type, and a citation or reference the project doesn't define is underlined before you compile — hover it to see the entry, **⌘-click** to open it. Hover a formula to see it typeset, with the macros the document defines, without compiling. Compiling requires `latexmk` and a TeX distribution such as MacTeX.
- **Code, math and diagrams** — Syntax-highlighted code blocks, editable tables, KaTeX equations, Mermaid diagrams and image previews.
- **LaTeX documents** — Edit `.tex` source and compile it to a PDF preview beside it, with XeLaTeX, LuaLaTeX or pdfLaTeX. Warnings and errors are listed by line, **⌘J** and double-clicking the PDF jump between source and page with SyncTeX, references and citations complete as you type, and a citation or reference the project doesn't define is underlined before you compile — hover it to see the entry, **⌘-click** to open it. Rename an environment's `\begin` and its `\end` follows as you type; **Toggle Starred Environment** and **Select Environment** are in the command palette. Compiling requires `latexmk` and a TeX distribution such as MacTeX.
- **LaTeX documents** — Edit `.tex` source and compile it to a PDF preview beside it, with XeLaTeX, LuaLaTeX or pdfLaTeX. Warnings and errors are listed by line, **⌘J** and double-clicking the PDF jump between source and page with SyncTeX, references and citations complete as you type, and a citation or reference the project doesn't define is underlined before you compile — hover it to see the entry, **⌘-click** to open it. Cells copied from a spreadsheet paste as a ready-made `table`, with the header ruled off and number columns aligned right (one Undo keeps the plain cells). Compiling requires `latexmk` and a TeX distribution such as MacTeX.
- **LaTeX projects** — A multi-file project gets its own sidebar: the main file, its chapters in reading order, bibliographies, figures and per-file warning counts, plus a structure view of every section, label and citation across the project. **⌘B** in any chapter compiles the main file.
- **LaTeX Document view** — **Document** in the title bar, or **⌥⌘/**, shows a `.tex` file the way its PDF reads: section titles as headings, `\emph` and `\textbf` as italic and bold, formulas typeset, citations as their authors and years from the project's `.bib`, cross-references by what their label names (`fig:arch` reads *Figure arch*), lists with their bullets and numbers, a figure as its name, caption, label and the image itself (PNG, JPEG or SVG, found the way graphicx finds it, `\graphicspath` included; a PDF figure shows as its file name), units such as `\si{\metre\per\second}` as *m s⁻¹*, tables as tables, with their rules, column alignment and merged cells, theorems and proofs as boxes named as the preamble prints them, and layout commands such as `\maketitle`, `\newpage` and `\input{intro}` as small labels. Every other command keeps its source, drawn quietly as code. Put the cursor on a structure to edit its source; the file on disk stays exactly as you wrote it, byte for byte. **Source** shows the plain TeX again, and **⌘/** still comments out a line.
- **BibTeX library** — A `.bib` file opens as a searchable, sortable library with a side panel for the chosen entry. Edit fields, keys and types, or add, duplicate and delete entries; each change is one undo step and leaves the rest of your file untouched. Add an entry by pasting its DOI or arXiv ID: Lino looks it up on doi.org, tidies it and shows it before adding it. Entries that look like the same work are flagged. **Cite** writes `\cite{key}` into the LaTeX document you were last in, and copies the entry into the paper's own `.bib` when it isn't there yet. **⌘/** switches to the source.
- **CSV tables** — A `.csv` or `.tsv` file opens as a table with its header row kept in view. Click a cell and type to change it, type in the last row to add one, paste cells from a spreadsheet, and filter rows with **⌘F**. Right-click a cell to insert, delete or sort rows and columns, or to copy the table as Markdown. Each change is one undo step that touches only the cells it changes, so the file is never reformatted. **⌘/** switches to the text.
- **My Library** — Keep one `.bib` of everything you've read, in a place you choose; it can be a file exported by Zotero or another reference manager. While you type `\cite{`, its entries are offered alongside the project's, and choosing one brings it into the paper's `.bib`.
- **Reading PDFs** — PDFs open in a tab of their own, right where they are in your folders. Lino remembers your page, bookmarks (**⌘D**) and highlights in a small hidden file beside each PDF and never changes the PDF itself. Highlighting text (**⌃⌘H**) quotes it, with a link back to its page, in a Markdown note shown beside the PDF in the same tab. **⌘F** finds words on every page, ignoring case, accents and words hyphenated across lines.
- **Reading PDFs** — PDFs open in a tab of their own, right where they are in your folders. Lino remembers your page, bookmarks (**⌘D**) and highlights in a small hidden file beside each PDF and never changes the PDF itself. Highlighting text (**⌃⌘H**) quotes it, with a link back to its page, in a Markdown note shown beside the PDF in the same tab. **Read Aloud** (in the selection's buttons, or Quick Open) reads the paper from the first line in view, or just the selected text, and frames each sentence as it's read.
- **Papers and My Library** — Lino reads a PDF's DOI or arXiv ID on your Mac and shows its My Library entry above the pages, with **Cite**; a paper that isn't there can be looked up and added in one step. The sidebar's **Papers** page lists every PDF in your folder with where you stopped, highlights, notes and whether it's in My Library, and filters by them.
- **Review and comments** — Suggest edits and leave comments in plain Markdown with CriticMarkup (`{++added++}`, `{--removed--}`, `{~~old~>new~~}`, `{>>note<<}`); they show as tracked changes. Turn on **Suggest Edits** (**⇧⌘E**) and what you type and delete becomes suggestions; select text and press **⇧⌘C** to comment on it. Put the caret in a mark to accept, reject or resolve it, step through them from the status bar or **Format ▸ Review**, or accept all suggestions at once. Export shows them as tracked changes too.
- **Reading PDFs** — PDFs open in a tab of their own, right where they are in your folders. Lino remembers your page, bookmarks (**⌘D**) and highlights in a small hidden file beside each PDF and never changes the PDF itself. Highlighting text (**⌃⌘H**) quotes it, with a link back to its page, in a Markdown note shown beside the PDF in the same tab.
- **Reading PDFs** — PDFs open in a tab of their own, right where they are in your folders. Lino remembers your page, bookmarks (**⌘D**) and highlights in a small hidden file beside each PDF and never changes the PDF itself. Highlighting text (**⌃⌘H**) quotes it, with a link back to its page, in a Markdown note shown beside the PDF in the same tab. Right-click a highlight to **Add Comment…**: a small dot marks it on the page, and the sidebar shows your comment beside the passage.
- **Papers and My Library** — Lino reads a PDF's DOI or arXiv ID on your Mac and shows its My Library entry above the pages, with **Cite**; a paper that isn't there can be looked up and added in one step. The sidebar's **Papers** page lists every PDF in your folder with where you stopped, highlights, notes and whether it's in My Library, and filters by them. Put papers on a **reading list** from their menu, and mark one finished from its last page; **To Read** and **Finished** show each list.
- **File navigation** — A file tree and outline sidebar, **⌘P** Quick Open for files and headings, **⇧⌘P** for commands, and find and replace with regular expressions.
- **Writing tools** — Focus and typewriter modes, word and selection counts, a word goal with a progress bar (click the word count, or View ▸ Set Word Goal…; it is kept in the front matter as `word-goal: 1500`), adjustable fonts, line spacing and page width.
- **Linked notes** — Write `[[Note name]]` to link another Markdown note, `[[Note name|shown text]]` to choose the words shown, or `[[#Heading]]` for a heading in the same note. **⌘-click** opens the note from beside the document or anywhere in the open folder; exports keep the shown text.
- **Linked notes** — Write `[[Note name]]` to link another Markdown note, `[[Note name|shown text]]` to choose the words shown, or `[[#Heading]]` for a heading in the same note. Typing `[[` suggests the notes in the folder by name. **⌘-click** opens the note from beside the document or anywhere in the open folder; exports keep the shown text.
- **Linked notes** — Write `[[Note name]]` to link another Markdown note, `[[Note name|shown text]]` to choose the words shown, or `[[#Heading]]` for a heading in the same note. Typing `[[` suggests the notes in the folder by name. **⌘-click** opens the note from beside the document or anywhere in the open folder; exports keep the shown text. The Outline lists the notes that link to the one you are reading under **Linked from**.
- **Linked notes** — Write `[[Note name]]` to link another Markdown note, `[[Note name|shown text]]` to choose the words shown, or `[[#Heading]]` for a heading in the same note. Typing `[[` suggests the notes in the folder by name. **⌘-click** opens the note from beside the document or anywhere in the open folder, and makes a note that does not exist yet beside the document; exports keep the shown text. The Outline lists the notes that link to the one you are reading under **Linked from**.
- **File navigation** — A file tree and outline sidebar, **⌘P** Quick Open for files and headings, **⇧⌘P** for commands, find and replace with regular expressions, and **⇧⌘F** Find in Folder, which lists every matching line in the folder's files under its file and opens the one you choose.
- **Copy as rich text** — **⌥⌘C** copies the selection, or the whole note, with its formatting, so it pastes into Mail, Word or Google Docs as headings, lists and tables; apps that take plain text get clean text with bullets.
- **File navigation** — A file tree and outline sidebar that shows each section's word count, **⌘P** Quick Open for files and headings, **⇧⌘P** for commands, and find and replace with regular expressions.
- **Writing tools** — Focus and typewriter modes, word and selection counts, adjustable fonts, line spacing and page width.
- **Flashcards** — Turn a line of your notes into a card with `Term :: definition` (`:::` makes it work both ways), or put a line holding only `?` between a question and its answer. **View ▸ Review Flashcards**, or the count of due cards in the status bar, shows them one at a time; rate each Again, Hard, Good or Easy and Lino schedules its next review. The schedule is kept in a hidden comment after the card, so it travels with the note.
- **Writing tools** — Focus and typewriter modes, word and selection counts, adjustable fonts, line spacing and page width. Fold a section from the arrow beside its heading, or fold every section at once from **View** to see a long draft as its outline.
- **Writing tools** — Focus and typewriter modes, word and selection counts, adjustable fonts, line spacing and page width. Fold a section from the arrow beside its heading, or fold every section at once from **View** to see a long draft as its outline. **Format** and the outline's right-click menu move a section up or down past its neighbour, or promote and demote it with all its subheadings.
- **Writing check** — **View ▸ Check Writing** underlines words written twice, extra spaces, spaces before punctuation, very long sentences and, in English, wordy phrases such as “in order to”. Hover an underline to apply the suggested fix or ignore it. Nothing changes until you choose a fix.
- **Writing check** — **View ▸ Check Writing** underlines words written twice, extra spaces, spaces before punctuation, very long sentences and, in English, wordy phrases such as “in order to”. Hover an underline to apply the suggested fix or ignore it. Nothing changes until you choose a fix. The status bar counts the suggestions, and clicking the count steps from one to the next. Turn it on for every document in **Settings ▸ Writing**.
- **Changes since saved** — **View ▸ Show Changes Since Saved** tints what you added and shows what you removed, struck through, where it was. Hover a change to see what it said before and put it back with **Revert**.
- **Changes since saved** — **View ▸ Show Changes Since Saved** tints what you added and shows what you removed, struck through, where it was. Hover a change to see what it said before and put it back with **Revert**. The status bar counts the changes; click the count, or use **Next Change** in the command palette, to step through them.
- **Templates** — A new, empty document offers templates for an essay, a paper, reading notes, lecture notes, meeting notes and a journal entry, also under **Format ▸ Insert ▸ Template**. Headings come in your interface language and the caret starts where the first thing goes.
- **Writing tools** — Focus and typewriter modes, word and selection counts, adjustable fonts, line spacing and page width, and optional smart quotes and dashes (**Settings ▸ Writing**) that turn "straight" quotes into “curly” ones, `--` into – and `...` into … while leaving code alone.
- **Version history** — Lino keeps a copy each time you save (saves within ten minutes count as one, up to 100 per document, in its own data folder). **File ▸ Version History…** lists the earlier saves; choose one to see what changed since then, marked the same way, and **Restore** to put it back as one step you can undo.
- **Flashcards** — Turn a line of your notes into a card with `Term :: definition` (`:::` makes it work both ways), or put a line holding only `?` between a question and its answer. For a cloze card, select words and press **Shift-Command-C** to write them as `{{c1::words}}`: the review blanks them out of the sentence, and each number becomes its own card. **View ▸ Review Flashcards**, or the count of due cards in the status bar, shows them one at a time; rate each Again, Hard, Good or Easy and Lino schedules its next review. The schedule is kept in a hidden comment after the card, so it travels with the note.
- **Writing sprints** — View ▸ Writing Sprint (or **⇧⌘P**, "sprint") starts a 15, 25 or 45 minute sprint. The status bar counts down and counts the words you add, across every note you write in; when time is up it shows what you wrote until you dismiss it.
- **Flashcards** — Turn a line of your notes into a card with `Term :: definition` (`:::` makes it work both ways), or put a line holding only `?` between a question and its answer. For a cloze card, select words and press **Option-Command-B** to write them as `{{c1::words}}`: the review blanks them out of the sentence, and each number becomes its own card. **View ▸ Review Flashcards**, or the count of due cards in the status bar, shows them one at a time; rate each Again, Hard, Good or Easy and Lino schedules its next review. The schedule is kept in a hidden comment after the card, so it travels with the note.
- **Read aloud** — **Edit → Speech → Read Aloud** reads your Markdown from the cursor, or just the selection, in the system voice and marks each sentence as it goes, which helps when proofreading or learning a language. Markup, code and equations are skipped; Escape stops.
- **Snippets** — Type `;` and a short name, such as `;table`, `;date` or `;fig`, then press **Tab** to insert a table, today's date or a LaTeX figure with its fields ready to fill in. **Format ▸ Insert ▸ Snippet…** lists them all.
- **Snippets** — Type `;` and a short name, such as `;table`, `;date` or `;fig`, then press **Tab** to insert a table, today's date or a LaTeX figure with its fields ready to fill in. **Format ▸ Insert ▸ Snippet…** lists them all. Make your own in **Settings ▸ Snippets**, or select some text and choose **Save Selection as Snippet…** in the command palette.
- **Light and dark themes** — Six paired themes, custom theme import and export, and background images.
- **Window layout and density** — Choose a project or focus layout and a comfortable or compact interface in **Settings**.
- **Local files** — Open and save ordinary `.md` and `.tex` files, with optional autosave, draft recovery and external-change detection.
- **Text tools** — **Edit ▸ Lines** sorts in natural order, reverses, deduplicates, joins and tidies lines, and **Edit ▸ Change Case** changes letter case, in Markdown and LaTeX alike.
- **Export and print** — Standalone HTML, PDF export and printing.
- **Export and print** — Standalone HTML, PDF and Word (.docx) export, and printing. A Word document keeps real headings, lists, tables, links and images, so it can be edited and restyled in Word, Pages or LibreOffice.
- **Export and print** — Standalone HTML, PDF export and printing. **File ▸ Export Slides…** turns a Markdown document into a web page of full-window slides: a line of `---` starts each slide (or each `#`/`##` heading does), the front matter's title makes the first one, the arrow keys move between them, and printing it gives one slide per page.
- **Export and print** — Standalone HTML, PDF and Word (.docx) export, and printing. A Word document keeps real headings, lists, tables, links and images, so it can be edited and restyled in Word, Pages or LibreOffice. **EPUB** export makes an e-book with a chapter for each top heading, a contents list, formulas and pictures, for any e-reader.

The interface is available in **English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français and Deutsch**.

![Lino’s dark appearance, showing syntax-highlighted Rust code and rendered equations](assets/screenshots/code-and-math.png)

## Download

Requires **macOS 14 or later on Apple Silicon**.

### Homebrew

```bash
brew install --cask yruichen/tap/lino
```

### Direct download

**[Download Lino v0.5.0 for macOS →](https://github.com/yruichen/lino/releases/download/v0.5.0/Lino-v0.5.0-macos-arm64.zip)**

Unzip the download and move **Lino.app** to **Applications**, or open the DMG and drag Lino to Applications. Release notes and checksums are on the [release page](https://github.com/yruichen/lino/releases/tag/v0.5.0).

Use **⌘N** for a new document, **⌘O** for a file or **⇧⌘O** for a folder. Opening files from Finder with **Open With** is not supported yet. macOS may request access to protected locations when you open them. If you previously denied access, review **System Settings → Privacy & Security → Files and Folders**, then reopen the location. Lino does not require an account, Accessibility access or Full Disk Access.

The macOS build is ad-hoc signed and **not notarized**. If macOS blocks the first launch, use **System Settings → Privacy & Security → Open Anyway** to approve the app.

Lino is under active development. Markdown compatibility, accessibility and print layout still need testing. Windows and Linux builds are not yet available.

## Getting started

Open a Markdown file with **⌘O**, or create one with **⌘N**. The [showcase document](examples/showcase/Lino-Showcase.md) includes writing, images, code, tables, equations and a diagram; keep its image folder alongside it.

| Action                      | Shortcut |
| --------------------------- | -------- |
| Quick Open                  | ⌘P       |
| Commands                    | ⇧⌘P      |
| Save / Save As              | ⌘S / ⇧⌘S |
| Find / Find next            | ⌘F / ⌘G  |
| Switch visual / source mode | ⌘/       |
| Compile LaTeX               | ⌘B       |
| Settings                    | ⌘,       |
| Action | Shortcut |
| --- | --- |
| Quick Open | ⌘P |
| Commands | ⇧⌘P |
| Save / Save As | ⌘S / ⇧⌘S |
| Find / Find next | ⌘F / ⌘G |
| Next match / all matches as extra cursors | ⌘D / ⇧⌘D |
| Add a cursor above / below (Option-drag for a column) | ⌥⌘↑ / ⌥⌘↓ |
| Paste as plain text | ⌥⇧⌘V |
| Switch visual / source mode | ⌘/ |
| Compile LaTeX | ⌘B |
| Settings | ⌘, |

Change the interface language in **Settings → Language**.

<details>
<summary>File and recovery support</summary>

Lino currently supports ordinary UTF-8 files up to 64 MiB, preserving BOM and mixed line endings. Recovery opens an unsaved copy; input that was never persisted cannot be recovered. Since v0.2.1 Lino keeps its settings and recovery data in a new location; settings, folders and recovery copies from v0.2.0 and earlier are not imported.

</details>

## Build from source

Requires an Apple Silicon Mac with macOS 14 or later, the Xcode command line tools, Rust/Cargo, and Node.js 24.11 or later with npm.

```bash
git clone https://github.com/yruichen/lino.git
cd lino
npm ci
npm run desktop:build
open ".local/build/Lino Dev.app"
```

`Lino Dev` is a development copy: it keeps its own settings and drafts and never opens files you double-click, so it can sit beside an installed Lino. To build the app you install, run `npm run desktop:package` and use the DMG in `.local/distribution`.

Lino's window, menus and file access are written in Rust, and its interface and editor are web pages shown in the system WebView; shared document services are also Rust. The built app requires neither Node.js nor a development server. Quit Lino before rebuilding. See [apps/desktop](apps/desktop/README.md) for options and smoke tests.

Releases up to v0.2.0 shipped a Swift/AppKit app. Its code was removed after v0.3.0 and remains in the Git history.

## Contributing

Bug reports, feature suggestions and pull requests are welcome. [Open an issue](https://github.com/yruichen/lino/issues) with your macOS version, steps to reproduce and a small sample document when relevant.

## License

[MIT](LICENSE). Lino is independent of Typora and its developers. See [NOTICE.md](NOTICE.md) for attribution and licensing scope.

Thanks to [REA — Reverse Engineer Anything](https://github.com/morluto/rea) for its application analysis tools and workflows.
