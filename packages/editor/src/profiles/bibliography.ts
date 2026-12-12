import { isolateHistory } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { selectionCommands, textCommands, type EditorCommand, type EditorHostEvent } from '@lino/protocol/editor-host';
import { bibtex, bibtexHighlighting } from '../features/bibliography/language.ts';
import { Library } from '../features/bibliography/library.ts';
import { fieldOf, parseBibliography, plainValue, type BibEntry } from '../features/bibliography/parse.ts';
import type { Change } from '../features/bibliography/edits.ts';
import { SourceEditor } from './source.ts';
import type { EntryLookup } from '@lino/protocol/generated/EntryLookup';

/** The outline lists entries by key and title, up to this many. */
const OUTLINE_LIMIT = 1000;
/** Look-up requests across this page's libraries, for their ids. */
let lookups = 0;

/**
 * A BibTeX file shows as a library: its entries in a table and the chosen one's fields
 * in a form. The source stays the document. The form edits it with ordinary undoable
 * changes, and the Source view, a switch away, shows it as written. Cite writes
 * `\cite{key}` in the LaTeX document the window last edited, through the host.
 */
export class BibliographyEditor extends SourceEditor {
  private readonly wrapper: HTMLElement;
  private readonly library: Library;
  private showingSource = false;
  private outlineVisible = false;
  private outlineSequence = '0';
  private outlineVersion = 0;
  private outlineTimer: ReturnType<typeof setTimeout> | undefined;
  private publishedToken = '';
  private entries: BibEntry[] = [];
  /** Look-ups sent to the host, by request, until their answer comes back. */
  private readonly lookups = new Map<string, (found: EntryLookup) => void>();

  constructor(
    parent: HTMLElement,
    raw: string,
    emit: (event: EditorHostEvent) => void,
    onChange: (docChanged: boolean) => void = () => {},
  ) {
    const wrapper = document.createElement('div');
    wrapper.className = 'ot-bibliography';
    parent.append(wrapper);
    super(wrapper, raw, emit, onChange, {
      brackets: ['{', '"'],
      extensions: [bibtex, bibtexHighlighting],
      afterNumbers: [bracketMatching()],
    });
    this.wrapper = wrapper;
    this.library = new Library(wrapper, {
      text: () => this.view.state.doc.toString(),
      readOnly: () => this.view.state.readOnly,
      head: () => this.view.state.selection.main.head,
      select: position => this.view.dispatch({ selection: { anchor: position } }),
      edit: (change, select) => this.edit(change, select),
      cite: key => this.emit({ kind: 'cite', key }),
      showSource: position => this.showSource(position),
      lookUp: input =>
        new Promise<EntryLookup>(resolve => {
          const requestId = `lookup-${++lookups}`;
          this.lookups.set(requestId, resolve);
          this.emit({ kind: 'look-up', requestId, input });
        }),
    });
    this.entries = parseBibliography(this.view.state.doc.toString()).entries;
    this.setSource(false, false);
  }
  /** The host's answer to a DOI or arXiv look-up this library asked for. */
  receiveLookup(requestId: string, found: EntryLookup): void {
    const resolve = this.lookups.get(requestId);
    this.lookups.delete(requestId);
    resolve?.(found);
  }
  protected get frame(): HTMLElement {
    return this.wrapper;
  }
  protected updated(update: ViewUpdate): void {
    if (update.docChanged) {
      this.library.changed();
      this.scheduleOutline();
    }
    if (update.selectionSet) {
      this.library.schedule(true);
      this.publishOutline();
    } else if (update.startState.readOnly !== update.state.readOnly) this.library.schedule();
  }
  /** One change from the library, a step of its own to undo. */
  private edit(change: Change, select?: number): void {
    if (this.view.state.readOnly || this.disposed) return;
    this.view.dispatch({
      changes: change,
      selection: select === undefined ? undefined : { anchor: select },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.library',
    });
  }
  /** Adds text at the end, such as an entry a paper's citation brings from My Library,
   * as a step of its own to undo. */
  appendText(text: string): boolean {
    if (this.view.state.readOnly || this.composing() || this.disposed) return false;
    const end = this.view.state.doc.length;
    this.edit({ from: end, to: end, insert: text });
    return true;
  }
  private setSource(source: boolean, focus = true): void {
    if (source) this.library.settle();
    this.showingSource = source;
    this.wrapper.dataset.view = source ? 'source' : 'library';
    this.library.setVisible(!source);
    if (source) {
      this.measureNow();
      this.view.dispatch({ effects: EditorView.scrollIntoView(this.view.state.selection.main.head, { y: 'center' }) });
    }
    if (focus) this.focus();
    this.publish();
  }
  private showSource(position: number): void {
    this.view.dispatch({ selection: { anchor: position } });
    this.setSource(true);
  }
  focus(): void {
    if (this.showingSource) this.view.focus();
    else this.library.focus();
  }
  /** A field being typed in is part of the text that is saved or compiled. */
  async settleResources(): Promise<void> {
    this.library.settle();
  }
  protected zoomed(): void {
    this.library.setScale(this.zoom);
  }
  protected mode(): 'visual' | 'source' {
    return this.showingSource ? 'source' : 'visual';
  }

  setOutlineVisible(visible: boolean, sequence: string): void {
    this.outlineVisible = visible;
    this.outlineSequence = sequence;
    this.outlineVersion++;
    this.publishOutline();
  }
  continueOutline(): void {}
  acceptsHeading(from: number, token: string): boolean {
    return token === this.outlineToken() && this.entries.some(entry => entry.from === from);
  }
  private outlineToken(): string {
    return `bibliography:${this.outlineSequence}:${this.outlineVersion}`;
  }
  private scheduleOutline(): void {
    clearTimeout(this.outlineTimer);
    this.outlineTimer = setTimeout(() => {
      if (this.disposed) return;
      this.entries = parseBibliography(this.view.state.doc.toString()).entries;
      this.outlineVersion++;
      this.publishOutline();
    }, 150);
  }
  /** Quick Open and the outline list entries, so a key is a jump away. */
  private publishOutline(): void {
    if (this.disposed || !this.outlineVisible) return;
    const token = this.outlineToken();
    const head = this.view.state.selection.main.head;
    const current = this.entries.find(entry => entry.to > head)?.from ?? null;
    const listed = this.entries.slice(0, OUTLINE_LIMIT);
    this.emit({
      kind: 'outline',
      token,
      entries:
        token === this.publishedToken
          ? undefined
          : listed.map((entry, index) => {
              const title = plainValue(fieldOf(entry, 'title'));
              return {
                id: `bibliography:${index}`,
                from: entry.from,
                to: entry.to,
                level: 1,
                title: title ? `${entry.key} — ${title}` : entry.key,
              };
            }),
      current,
      complete: true,
      truncated: this.entries.length > OUTLINE_LIMIT,
      exhausted: true,
    });
    this.publishedToken = token;
  }

  /** The library has no text to paste into; its fields take the text themselves. */
  pastePlain(text: string): boolean {
    return this.showingSource && super.pastePlain(text);
  }

  command(command: EditorCommand): boolean {
    if (command === 'add-by-doi') {
      if (this.showingSource) this.setSource(false);
      return this.library.openLookup();
    }
    if (command === 'toggle-source' || command === 'source' || command === 'visual') {
      const source = command === 'toggle-source' ? !this.showingSource : command === 'source';
      if (source !== this.showingSource) this.setSource(source);
      return true;
    }
    if (!this.showingSource) {
      // Typing in a field, undo and redo act on that field until it is committed.
      if ((command === 'undo' || command === 'redo') && this.library.editingField()) {
        return document.execCommand(command);
      }
      if (command === 'find' || command === 'toggle-find') {
        this.library.focusSearch();
        return true;
      }
      if (command === 'replace' || command === 'goto-line') this.setSource(true, false);
      // The library view's entries are not lines to sort; the source is.
      if ((textCommands as readonly string[]).includes(command)) return false;
      // The library lists entries; there is no text to put cursors in.
      if ((selectionCommands as readonly string[]).includes(command)) return false;
    }
    const shared = this.sharedCommand(command);
    if (shared !== undefined) return shared;
    return ['toggle-outline', 'toggle-statistics', 'focus-mode', 'typewriter-mode'].includes(command);
  }
  destroy(): void {
    clearTimeout(this.outlineTimer);
    this.library.destroy();
    super.destroy();
  }
}
