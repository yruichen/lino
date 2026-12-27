# Lino features

Everything Lino does, by area. The [README](README.md) has the short version. Shortcuts are written for macOS; on Linux and Windows, ⌘ is Ctrl and ⌥ is Alt.

- [LaTeX](#latex)
- [Markdown](#markdown)
- [Notes](#notes)
- [Papers and references](#papers-and-references)
- [Reading PDFs](#reading-pdfs)
- [Review and history](#review-and-history)
- [Other file types](#other-file-types)
- [Finding your way](#finding-your-way)
- [Export](#export)
- [Settings and appearance](#settings-and-appearance)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Files and recovery](#files-and-recovery)

## LaTeX

### Writing

- **PDF beside the source.** Compile with **⌘B** and the PDF opens next to the `.tex` file. Warnings and errors are listed by line. **⌘J** and a double-click on the PDF jump between source and page with SyncTeX.
- **Twelve engines.** XeLaTeX, LuaLaTeX, pdfLaTeX, LaTeX through dvipdfmx or dvips, pLaTeX and upLaTeX for Japanese, plain pdfTeX, XeTeX or LuaTeX, Tectonic and ConTeXt. A project keeps its engine in its main file's `% !TEX program` line; choosing one on the Project page writes it there.
- **Completion and checks.** `\ref` and `\cite` complete as you type, each citation showing its authors and year. A label or citation the project doesn't define is underlined before you compile; hover it to see the entry, **⌘-click** to open it.
- **Formulas without compiling.** Hover a formula to see it typeset, with the macros the document defines.
- **Environments.** Rename a `\begin` and its `\end` follows. **Toggle Starred Environment** and **Select Environment** are in the command palette.
- **Tables and figures.** Cells copied from a spreadsheet paste as a ready-made `table`, with the header ruled off and number columns aligned right (one Undo keeps the plain cells). Drop a PNG or JPEG into the text and Lino copies it into `figures/` beside the main file and writes a whole `figure` environment with a label and the cursor in its caption. Pictures already in the project drag in from the sidebar's Figures list.

Compiling needs `latexmk` and a TeX distribution such as MacTeX or TeX Live, or Tectonic or ConTeXt for those engines.

### Document view

**Document** in the title bar, or **⌥⌘/**, shows a `.tex` file the way its PDF reads:

- section titles as headings, `\emph` and `\textbf` as italic and bold, formulas typeset;
- citations as authors and years from the project's `.bib`, and cross-references by what their label names (`fig:arch` reads _Figure arch_);
- lists with their bullets and numbers, figures with their caption, label and image (PNG, JPEG or SVG, found the way graphicx finds them);
- units such as `\si{\metre\per\second}` as _m s⁻¹_, tables as tables with their rules, alignment and merged cells;
- theorems and proofs as boxes named as the preamble prints them, and layout commands such as `\maketitle` and `\input{intro}` as small labels.

A chapter uses the macros and theorem names its main file defines. Every other command keeps its source, drawn quietly as code. Put the cursor on a structure to edit its source. The file on disk stays exactly as you wrote it, byte for byte. **Source** shows the plain TeX again.

### Projects

- The sidebar lists every folder with a `.tex` file under **Projects**. The project you're in opens to its main file, its chapters in reading order, bibliographies, figures and per-file warning counts.
- The Project page opens with the last compile: how it went, the engine and when, its errors and warnings grouped by chapter, and the PDF it made. Reopening a project shows its last PDF at once, marked out of date when a source changed since.
- **⌘B** in any chapter compiles the main file. The inspector (**⌥⌘I**) shows every section, label and citation across the project.
- **New LaTeX Project…** in the sidebar's right-click menu starts an article, a thesis or report, or Beamer slides: `main.tex`, a first chapter in `chapters/`, an empty `figures/` and a `refs.bib`, ready to compile.

## Markdown

- **Visual and source editing.** Read formatted Markdown as you edit; **⌘/** switches to the source. Both share one undo history.
- **Blocks.** Type **/** at the start of an empty line for headings, lists, tasks, quotes, code, tables, formulas, diagrams, images, footnotes, a table of contents, a divider or today's date.
- **Code, math and diagrams.** Highlighted code blocks, editable tables, KaTeX equations, Mermaid diagrams and image previews. Type `\` inside `$…$` or `$$…$$` for LaTeX commands and symbols, each shown with what it draws; `\begin{` writes a matrix, cases or aligned block with cells to Tab through.
- **Callouts.** `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` and `[!CAUTION]` show as coloured boxes and keep their colours in HTML and PDF.
- **Citations.** Type `[@` to cite with Pandoc's syntax, from the `.bib` the front matter's `bibliography:` names, the `.bib` files beside the document, then your library. Export shows author–year citations linked to a reference list.
- **Cross-references.** Label figures, tables, equations and sections the way pandoc-crossref does (`{#fig:sunrise}`, `$$ {#eq:energy}`, `Table: Results {#tbl:results}`, `# Methods {#sec:methods}`) and refer with `@fig:sunrise`. The visual view shows "Figure 2", and export numbers and links them.
- **Markdown to LaTeX.** **File ▸ Export LaTeX…** writes a `.tex` file that compiles on its own and reads as if written by hand, with `\ref` cross-references, natbib citations and footnotes.
- **Writing tools.** Focus and typewriter modes, word and selection counts, folding sections, moving a section up or down with its subheadings, and optional smart quotes and dashes that leave code alone.
- **Writing check.** **View ▸ Check Writing** underlines repeated words, extra spaces, very long sentences and, in English, wordy phrases. Nothing changes until you choose a fix.
- **Snippets.** Type `;` and a name such as `;table`, `;date` or `;fig`, then **Tab**. Make your own in **Settings ▸ Writing**.
- **Templates.** An empty document offers an essay, a paper, reading notes, lecture notes, meeting notes and a journal entry, also under **Format ▸ Insert ▸ Template**.
- **Read aloud.** **Edit ▸ Speech ▸ Read Aloud** reads from the cursor or the selection and marks each sentence as it goes.
- **Copy as rich text.** **⌥⌘C** copies with formatting, so it pastes into Mail, Word or Google Docs as headings, lists and tables.

## Notes

- The sidebar's **Files** section holds your notes, PDFs and pictures, apart from LaTeX projects.
- **Linked notes.** `[[Note name]]`, `[[Note name|shown text]]` or `[[#Heading]]`. Typing `[[` suggests notes by name, **⌘-click** opens one (or makes it), and the inspector lists the notes that link to the one you're reading.
- **Flashcards.** `Term :: definition` (`:::` works both ways), a line holding only `?` between a question and its answer, or a cloze from a selection with **⌥⌘B**. **View ▸ Review Flashcards** reviews a note, and **Papers ▸ Review** counts the cards due today across the folder and your library. The schedule is kept in a hidden comment in the note.

## Papers and references

- **Papers** in the sidebar is one library for everything you read. Drop PDFs on it, or add a paper by its DOI or arXiv ID. Each PDF is copied into the library's folder (**Documents ▸ Lino ▸ Library**) and yours stays where it is; back up that folder and you have it all.
- **Details** such as title, authors and year are filled in from the DOI or arXiv ID the PDF names, by asking doi.org. Click any of them to correct it.
- **Collections and tags** sort your papers; a paper can be in several collections. Search by any word of the details, sort by any column, and mark papers to read or finished.
- **Citing.** Your papers are offered while you type `\cite{`, and choosing one copies its entry into the document's own `.bib`. Import a `.bib` to start with, and export all papers or one collection as one.
- **BibTeX files** open as a searchable, sortable library. Edit fields, keys and types, or add, duplicate and delete entries; each change is one undo step and the rest of the file stays as it was. Paste a DOI or arXiv ID to look an entry up. Entries that look like the same work are flagged. **Cite** writes `\cite{key}` into the LaTeX document you were last in.

## Reading PDFs

- PDFs open in a tab, from your folders or your library. Lino remembers your page, bookmarks (**⌘D**) and highlights in a small hidden file beside each PDF and never changes the PDF.
- Highlighting (**⌃⌘H**) quotes the text, with a link to its page, in a Markdown note beside the PDF. Right-click a highlight to add a comment.
- **⌘F** finds words on every page, ignoring case, accents and hyphenation. **Read Aloud** reads from the first line in view.
- Lino reads a paper's DOI or arXiv ID and shows its library entry above the pages, with **Cite**, or **Add to Library** when it is not there yet.
- **Papers ▸ Highlights** gathers every marked passage in your library; drag one into a document and it goes in as a quotation with its citation.

## Review and history

- **Suggestions and comments** in plain Markdown with CriticMarkup (`{++added++}`, `{--removed--}`, `{~~old~>new~~}`, `{>>note<<}`), shown as tracked changes. **Suggest Edits** (**⇧⌘E**) turns what you type into suggestions, and **⇧⌘C** comments on a selection. Accept, reject or step through them from **Format ▸ Review** or the inspector.
- **Changes since saved.** **View ▸ Show Changes Since Saved** tints additions and shows removals in place; hover one to revert it.
- **Version history.** Lino keeps a copy each time you save (saves within ten minutes count as one, up to 100 per document). **File ▸ Version History…** shows what changed since an earlier save and restores it as one undoable step.

## Other file types

- **Pictures** open in a tab: zoom, fit, rotate the view, copy, show in Finder, and step through the folder with the arrow keys.
- **CSV and TSV** open as a table with the header kept in view. Edit cells, add rows, paste from a spreadsheet, filter with **⌘F**, and sort or insert from the right-click menu. Only the cells you change are rewritten.
- **⌘/** shows the text of a `.bib`, `.csv` or `.tsv` file.

## Finding your way

- The sidebar lists your folder as **Projects** and **Files**, with **Papers** above them.
- **⌘P** Quick Open for files and headings, **⇧⌘P** for commands, find and replace with regular expressions, and **⇧⌘F** Find in Folder.
- The inspector (**⌥⌘I**) shows the outline with each section's word count, and the notes that link here.
- **Edit ▸ Lines** sorts, reverses, deduplicates and joins lines; **Edit ▸ Change Case** changes letter case.

## Export

**File ▸ Export…** (**⌥⌘E**) lists every format the document can be saved as and remembers the last one:

- HTML, PDF and printing;
- Word (`.docx`) with real headings, lists, tables, links and images;
- **Export Slides…**: a web page of full-window slides, split at `---` or at headings;
- EPUB, with a chapter for each top heading, a contents list, formulas and pictures;
- LaTeX, from Markdown.

## Settings and appearance

- Six paired light and dark themes, custom theme import and export, and background images.
- A focus or project window layout, a comfortable or compact interface, documents in tabs or new windows, and reopening documents at launch.
- Adjustable fonts, line spacing and page width, and autosave after a pause.
- The interface is in English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français and Deutsch (**Settings ▸ Language**).

## Keyboard shortcuts

| Action                                                | Shortcut      |
| ----------------------------------------------------- | ------------- |
| Quick Open                                            | ⌘P            |
| Commands                                              | ⇧⌘P           |
| New document / open file / open folder                | ⌘N / ⌘O / ⇧⌘O |
| Save / Save As                                        | ⌘S / ⇧⌘S      |
| Find / find next                                      | ⌘F / ⌘G       |
| Find in Folder                                        | ⇧⌘F           |
| Next match / all matches as extra cursors             | ⌘D / ⇧⌘D      |
| Add a cursor above / below (Option-drag for a column) | ⌥⌘↑ / ⌥⌘↓     |
| Paste as plain text                                   | ⌥⇧⌘V          |
| Visual / source (Markdown)                            | ⌘/            |
| Document / source (LaTeX)                             | ⌥⌘/           |
| Compile LaTeX                                         | ⌘B            |
| Jump between source and PDF                           | ⌘J            |
| Inspector                                             | ⌥⌘I           |
| Export                                                | ⌥⌘E           |
| Copy as rich text                                     | ⌥⌘C           |
| Suggest Edits / comment                               | ⇧⌘E / ⇧⌘C     |
| Settings                                              | ⌘,            |

## Files and recovery

Lino opens ordinary UTF-8 files up to 64 MiB and keeps their BOM and line endings. It needs no account. Recovery opens an unsaved copy of a document that was open when Lino stopped; input that was never written down cannot be recovered. Since v0.2.1 Lino keeps its settings and recovery data in a new location, so settings and recovery copies from v0.2.0 and earlier are not imported.
