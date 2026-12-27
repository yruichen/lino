import { toggleComment } from '@codemirror/commands';
import { StreamLanguage, bracketMatching, codeFolding, foldKeymap } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { Compartment } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import type { EditorCommand, EditorHostEvent } from '@lino/protocol/editor-host';
import { latexCompletion, referenceInsertion, type LatexSymbols } from '../features/latex/completion.ts';
import { latexDiagnostics, setLatexDiagnostics, type LineDiagnostic } from '../features/latex/diagnostics.ts';
import { latexFolding, latexHeadings, type LatexHeading } from '../features/latex/structure.ts';
import { latexMarkup, latexMarkupCommands } from '../features/latex/markup.ts';
import { latexCounts } from '../features/latex/statistics.ts';
import { latexTablePaste } from '../features/latex/paste-table.ts';
import { sectionWords } from '../features/analysis/model.ts';
import { latexReferences, symbolsChanged } from '../features/latex/references.ts';
import { latexMathPreview, projectPreamble } from '../features/latex/math.ts';
import { bodyStart, latexVisual } from '../features/latex/visual.ts';
import { latexHighlighting } from '../features/latex/highlighting.ts';
import { environmentSync, selectEnvironment, toggleStarredEnvironment } from '../features/latex/environments.ts';
import { notices } from '../features/notice/notice.ts';
import { navigateSourcePosition } from '../features/navigation/line.ts';
import { foldMarks } from './fold-gutter.ts';
import { SourceEditor } from './source.ts';
import { setMediaHost, type MediaHost } from '../features/media/state.ts';
import {
  cancelFigureDrop,
  commitFigureDrop,
  figureDrop,
  insertFigures,
  prepareFigureDrop,
} from '../features/latex/figure-drop.ts';
import { LATEX_PROGRAMS, programEdit } from '../features/latex/magic-program.ts';

/**
 * LaTeX deliberately uses a source-only profile. It shares the document
 * transport and CodeMirror input model with Markdown, but does not run the
 * Markdown presentation or mutation extensions over TeX source. It adds what
 * TeX source needs instead: an outline of its sections, completion, folding,
 * line comments and the last compile's errors on their lines. Its Document view
 * draws common structures as the PDF shows them, over the same unchanged source.
 */
export class LatexEditor extends SourceEditor {
  private readonly symbols: { current: LatexSymbols };
  private outlineVisible = false;
  private outlineSequence = '0';
  private outlineVersion = 0;
  private headings: LatexHeading[] = [];
  /** The words under each heading, counted while the outline is shown. */
  private words: number[] = [];
  private outlineTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly visual: Compartment;
  private showingDocument = false;

  constructor(
    parent: HTMLElement,
    raw: string,
    emit: (event: EditorHostEvent) => void,
    onChange: (docChanged: boolean) => void = () => {},
    /** Reads the images a figure shows from beside the document. */
    media?: MediaHost,
  ) {
    const symbols = { current: { labels: [], citations: [] } as LatexSymbols };
    const visual = new Compartment();
    // The view exists only once the base editor is built.
    const own: { view?: EditorView; toggle?: () => boolean } = {};
    super(parent, raw, emit, onChange, {
      // Completion and closing an environment take Enter before a new line does.
      leading: [
        latexCompletion(
          () => symbols.current,
          key => emit({ kind: 'library-cite', key }),
        ),
        latexReferences({
          symbols: () => symbols.current,
          open: (file, line) => {
            const view = own.view;
            if (file !== symbols.current.current) emit({ kind: 'open-project-file', path: file, line });
            else if (view && line >= 1 && line <= view.state.doc.lines)
              navigateSourcePosition(view, view.state.doc.line(line).from);
          },
          bring: key => emit({ kind: 'library-cite', key }),
        }),
      ],
      keys: [
        { key: 'Mod-/', run: toggleComment },
        // ⌘/ comments a line in TeX, so the Document view switches with ⌥⌘/.
        { key: 'Mod-Alt-/', run: () => own.toggle?.() ?? false },
        ...foldKeymap,
      ],
      // TeX quotes are `` and ''; only brackets and braces close themselves.
      brackets: ['(', '[', '{'],
      extensions: [
        StreamLanguage.define(stex),
        latexHighlighting,
        latexFolding,
        codeFolding(),
        latexMathPreview,
        projectPreamble.of(() => symbols.current.preamble),
        environmentSync,
        notices,
        latexTablePaste,
        visual.of([]),
        figureDrop(() => symbols.current.labels),
      ],
      afterNumbers: [foldMarks(), bracketMatching(), latexDiagnostics],
    });
    this.symbols = symbols;
    this.visual = visual;
    own.view = this.view;
    if (media) setMediaHost(this.view, media);
    own.toggle = () => this.command('toggle-source');
    this.headings = latexHeadings(this.view.state.doc);
    this.publishStatistics();
    this.publish();
  }
  protected updated(update: ViewUpdate): void {
    if (update.docChanged) this.scheduleOutline();
    else if (update.selectionSet) {
      this.publishOutline();
      this.publishStatistics();
    }
  }
  /** Words in the prose a reader of the PDF sees, or in the selection's. A main file
   * counts the files it reads in too, so a thesis shows its whole length. */
  private publishStatistics(): void {
    if (this.disposed) return;
    const { state } = this.view;
    const ranges = state.selection.ranges.filter(range => !range.empty);
    const counts = latexCounts(
      ranges.length ? ranges.map(range => state.sliceDoc(range.from, range.to)).join('\n') : state.doc.toString(),
    );
    const included = ranges.length ? [] : (this.symbols.current.included ?? []);
    for (const file of included) counts.words += includedWords(file.text);
    this.emit({
      kind: 'statistics',
      counts,
      selection: ranges.length > 0,
      visible: false,
      ...(included.length ? { project: true } : {}),
    });
  }
  /** Counts the words under each heading as the status bar counts LaTeX: the prose the
   * PDF shows. True when a count changed. */
  private countSections(): boolean {
    if (!this.outlineVisible) return false;
    const words = sectionWords(this.view.state.doc, this.headings, text => latexCounts(text).words);
    const changed = words.length !== this.words.length || words.some((value, index) => value !== this.words[index]);
    this.words = words;
    return changed;
  }
  setOutlineVisible(visible: boolean, sequence: string): void {
    this.outlineVisible = visible;
    this.countSections();
    this.outlineSequence = sequence;
    this.outlineVersion++;
    this.publishOutline();
  }
  continueOutline(): void {}
  /** `visual` while the Document view draws the source. */
  protected mode(): 'visual' | 'source' {
    return this.showingDocument ? 'visual' : 'source';
  }
  acceptsHeading(from: number, token: string): boolean {
    return token === this.outlineToken() && this.headings.some(heading => heading.from === from);
  }
  /** The last compile's errors and warnings on lines of this file. */
  setDiagnostics(items: LineDiagnostic[]): void {
    this.view.dispatch({ effects: setLatexDiagnostics.of(items) });
  }
  /** Labels and citation keys the last compile found across the project. */
  setSymbols(symbols: LatexSymbols): void {
    const counted = this.symbols.current.included;
    this.symbols.current = symbols;
    this.view.dispatch({ effects: symbolsChanged.of(null) });
    if (counted?.length || symbols.included?.length) this.publishStatistics();
  }
  /** An image dropped from outside goes in as a figure: copied into figures/ beside the
   * main file, with a label of its own and the caret in its caption. */
  prepareImageDrop(x: number, y: number): boolean {
    return prepareFigureDrop(this.view, x, y);
  }
  cancelImageDrop(): void {
    cancelFigureDrop(this.view);
  }
  async commitImageDrop(paths: string[]): Promise<void> {
    await commitFigureDrop(this.view, paths, this.symbols.current.labels);
  }
  /** Writes a figure of a project image, named from the main file's folder, after the
   * cursor's line. */
  /** Names the engine in the `% !TEX program` line, as a step of its own to undo. */
  setProgram(engine: string): boolean {
    if (this.view.state.readOnly || this.composing() || !(LATEX_PROGRAMS as readonly string[]).includes(engine))
      return false;
    this.view.dispatch({ changes: programEdit(this.view.state.doc.toString(), engine), userEvent: 'input.engine' });
    return true;
  }
  insertFigure(path: string): boolean {
    if (this.view.state.readOnly || this.composing()) return false;
    insertFigures(this.view, this.view.state.selection.main.head, [path], this.symbols.current.labels);
    return true;
  }
  /** Writes a reference to a label or a citation of a key at the cursor. */
  insertReference(kind: 'ref' | 'cite', key: string): boolean {
    if (this.view.state.readOnly || this.composing()) return false;
    this.view.dispatch({ ...referenceInsertion(this.view.state, kind, key), scrollIntoView: true, userEvent: 'input' });
    this.view.focus();
    return true;
  }
  private outlineToken(): string {
    return `latex:${this.outlineSequence}:${this.outlineVersion}`;
  }
  // Headings and words are read again after a pause in typing; one scan covers a burst
  // of edits.
  private scheduleOutline(): void {
    clearTimeout(this.outlineTimer);
    this.outlineTimer = setTimeout(() => {
      if (this.disposed) return;
      const next = latexHeadings(this.view.state.doc);
      const same =
        next.length === this.headings.length &&
        next.every((heading, index) => {
          const previous = this.headings[index];
          return (
            heading.from === previous.from &&
            heading.to === previous.to &&
            heading.level === previous.level &&
            heading.title === previous.title
          );
        });
      this.headings = next;
      const counted = this.countSections();
      if (!same) this.outlineVersion++;
      this.publishOutline(!same || counted);
      this.publishStatistics();
    }, 150);
  }
  private publishedToken = '';
  private publishOutline(force = false): void {
    if (this.disposed || !this.outlineVisible) return;
    const token = this.outlineToken();
    const head = this.view.state.selection.main.head;
    const current = this.headings.filter(heading => heading.from <= head).at(-1)?.from ?? null;
    this.emit({
      kind: 'outline',
      token,
      entries:
        force || token !== this.publishedToken
          ? this.headings.map((heading, index) => ({ ...heading, id: `latex:${index}`, words: this.words[index] }))
          : undefined,
      current,
      complete: true,
      truncated: this.headings.length >= 1000,
      exhausted: true,
    });
    this.publishedToken = token;
  }
  command(command: EditorCommand): boolean {
    if (command === 'toggle-source' || command === 'source' || command === 'visual') {
      const documentView = command === 'toggle-source' ? !this.showingDocument : command === 'visual';
      if (documentView !== this.showingDocument) {
        this.showingDocument = documentView;
        // A cursor still at the very start would stand in the closed preamble; the page
        // starts at its text.
        const { main, ranges } = this.view.state.selection;
        const start = documentView && ranges.length === 1 && main.empty && main.head === 0;
        this.view.dispatch({
          ...(start ? { selection: { anchor: bodyStart(this.view.state.doc) } } : {}),
          effects: this.visual.reconfigure(
            documentView
              ? latexVisual(
                  () => this.symbols.current,
                  path => this.emit({ kind: 'open-project-file', path }),
                )
              : [],
          ),
        });
        this.publish();
      }
      return true;
    }
    const shared = this.sharedCommand(command);
    if (shared !== undefined) return shared;
    if (command === 'latex-toggle-star') return toggleStarredEnvironment(this.view);
    if (command === 'latex-select-environment') return selectEnvironment(this.view);
    if (latexMarkupCommands.includes(command)) {
      if (this.view.state.readOnly) return false;
      this.view.focus();
      return latexMarkup[command](this.view);
    }
    return ['toggle-outline', 'toggle-statistics', 'focus-mode', 'typewriter-mode'].includes(command);
  }
  destroy(): void {
    clearTimeout(this.outlineTimer);
    super.destroy();
  }
}

/** Each file's words, kept while its text stays the same: the project is read again
 * after every pause in typing, and most files have not changed. */
const wordsByText = new Map<string, number>();
function includedWords(text: string): number {
  let words = wordsByText.get(text);
  if (words === undefined) {
    if (wordsByText.size > 200) wordsByText.clear();
    words = latexCounts(text).words;
    wordsByText.set(text, words);
  }
  return words;
}
