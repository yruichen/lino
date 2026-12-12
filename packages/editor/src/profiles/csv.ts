import { isolateHistory } from '@codemirror/commands';
import type { ChangeSpec } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import type { EditorCommand, EditorHostEvent } from '@lino/protocol/editor-host';
import { CsvGrid, tableActions, type TableAction } from '../features/csv/grid.ts';
import { TextEditor } from './text.ts';

/** Files that open as a table: comma- and tab-separated values. The shell and the native
 * menus read the same names to offer the table's switch to source. */
export const isTableFile = (name: string | null | undefined): boolean => !!name && /\.(?:csv|tsv|tab)$/i.test(name);

/**
 * A CSV or TSV file shows as a table. The source stays the document: the grid edits it
 * with ordinary undoable changes, and the Source view, a switch away (⌘/), shows it as
 * written. Like the bibliography's library, the table is the default view.
 */
export class CsvEditor extends TextEditor {
  private readonly wrapper: HTMLElement;
  private readonly grid: CsvGrid;
  private showingSource = false;

  constructor(
    parent: HTMLElement,
    raw: string,
    label: string | null,
    emit: (event: EditorHostEvent) => void,
    onChange: (docChanged: boolean) => void = () => {},
    copy: (text: string) => void = text => void navigator.clipboard?.writeText(text),
  ) {
    const wrapper = document.createElement('div');
    wrapper.className = 'ot-csv-frame';
    parent.append(wrapper);
    super(wrapper, raw, label, emit, onChange);
    this.wrapper = wrapper;
    this.grid = new CsvGrid(wrapper, {
      text: () => this.view.state.doc.toString(),
      name: () => label ?? '',
      readOnly: () => this.view.state.readOnly,
      edit: changes => this.edit(changes),
      showSource: position => this.showSource(position),
      showMenu: (x, y) => this.emit({ kind: 'context-menu', context: 'csv', x, y }),
      copy,
    });
    this.setSource(false, false);
  }
  protected get frame(): HTMLElement {
    return this.wrapper ?? this.view.dom;
  }
  protected updated(update: ViewUpdate): void {
    super.updated(update);
    // The grid is made after the source; an update before then has nothing to redraw.
    if (!this.grid) return;
    if (update.docChanged) this.grid.changed();
    else if (update.startState.readOnly !== update.state.readOnly) this.grid.changed();
  }
  /** One change from the table, a step of its own to undo. */
  private edit(changes: ChangeSpec | readonly ChangeSpec[]): void {
    if (this.view.state.readOnly || this.disposed) return;
    this.view.dispatch({ changes, annotations: isolateHistory.of('full'), userEvent: 'input.table' });
  }
  private setSource(source: boolean, focus = true): void {
    if (source) this.grid.settle();
    else this.grid.selectPosition(this.view.state.selection.main.head);
    this.showingSource = source;
    this.wrapper.dataset.view = source ? 'source' : 'table';
    this.grid.setVisible(!source);
    if (source) {
      this.measureNow();
      this.view.dispatch({ effects: EditorView.scrollIntoView(this.view.state.selection.main.head, { y: 'center' }) });
    }
    if (focus) this.focus();
    this.publish();
  }
  private showSource(position: number): void {
    this.view.dispatch({ selection: { anchor: Math.min(position, this.view.state.doc.length) } });
    this.setSource(true);
  }
  /** Whether the table, rather than the source, is in view. */
  showingTable(): boolean {
    return !this.showingSource;
  }
  focus(): void {
    if (this.showingSource) this.view.focus();
    else this.grid.focus();
  }
  /** A cell being typed in is part of the text that is saved. */
  async settleResources(): Promise<void> {
    this.grid.settle();
  }
  protected zoomed(): void {
    this.grid.setScale(this.zoom);
  }
  protected mode(): 'visual' | 'source' {
    // Until the table is made, during the source's own construction, the source is all there is.
    return this.showingSource === false ? 'visual' : 'source';
  }
  command(command: EditorCommand): boolean {
    if (command === 'toggle-source' || command === 'source' || command === 'visual') {
      const source = command === 'toggle-source' ? !this.showingSource : command === 'source';
      if (source !== this.showingSource) this.setSource(source);
      return true;
    }
    if ((tableActions as readonly string[]).includes(command)) {
      // From the source, an action acts on the cell at the cursor, in the table.
      if (this.showingSource) this.setSource(false);
      return this.grid.run(command as TableAction);
    }
    if (!this.showingSource) {
      // Typing in a cell, undo and redo act on its text until it is committed.
      if ((command === 'undo' || command === 'redo') && this.grid.isEditing()) return document.execCommand(command);
      if (command === 'find' || command === 'toggle-find') {
        this.grid.focusFilter();
        return true;
      }
      if (command === 'replace' || command === 'goto-line') this.setSource(true, false);
    }
    return super.command(command);
  }
  destroy(): void {
    this.grid?.destroy();
    super.destroy();
  }
}
