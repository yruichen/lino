import { Prec, StateField, Transaction, type EditorState } from '@codemirror/state';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { selectedSearchMatch } from '../search/state.ts';
import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { tFor, type Locale } from '../../localization/index.ts';
import { localeFacet } from '../../localization/editor.ts';
import { changeComposition, compositionState, modeState } from '../source-mode/state.ts';
import { displayWidth, editCell, tableFromNode, type MarkdownTable, type TableRow } from './model.ts';
import { runTableCommand, type TableCommand } from './commands.ts';
import { TableError, type TableErrorCode } from './errors.ts';
import { focusTableCell, restoreCellFocus, revealTableRow, tableCellFocus, tableWritable } from './state.ts';
import { componentMenu } from '../../controls/components.ts';
import { presentInline } from '../markdown/inline-reading.ts';

// Above either size a table renders only the rows scrolled into its bounded
// viewport, so opening and typing cost follows the visible rows, not the table.
const largeRows = 200,
  largeCells = 2000;
const overscan = 8,
  initialRows = 40,
  estimatedRowHeight = 37;
export const isLargeTable = (table: MarkdownTable): boolean =>
  table.rows.length > largeRows || (table.rows.length + 1) * table.header.cells.length > largeCells;

interface CellPresentation {
  preview: HTMLElement;
  editor: HTMLTextAreaElement;
  source: string | undefined;
  dark: boolean;
  cancel(): void;
}
interface RowPresentation {
  element: HTMLTableRowElement;
  cells: CellPresentation[];
}
interface Binding {
  table: MarkdownTable;
  view: EditorView;
  locale: Locale;
  readOnly: boolean;
  dark: boolean;
  preserveInput: boolean;
  large: boolean;
  rows: Map<number, RowPresentation>;
  status: HTMLOutputElement;
  summary: HTMLElement;
  errorCode?: TableErrorCode;
  composing: boolean;
  historyBoundary: boolean;
  rowHeight: number;
  render(want?: number): void;
  dispose(): void;
}
const bindings = new WeakMap<HTMLElement, Binding>();
const rowAt = (table: MarkdownTable, row: number): TableRow | undefined =>
  row === 0 ? table.header : table.rows[row - 1];
const alignment = (table: MarkdownTable, column: number): 'left' | 'center' | 'right' => {
  const delimiter = table.delimiter.cells[column]?.text ?? '';
  return delimiter.endsWith(':') ? (delimiter.startsWith(':') ? 'center' : 'right') : 'left';
};
const cellEditor = (target: EventTarget | null): HTMLTextAreaElement | null =>
  target instanceof HTMLElement && target.matches('textarea[data-row]') ? (target as HTMLTextAreaElement) : null;
const position = (editor: HTMLTextAreaElement) => ({
  row: Number(editor.dataset.row),
  column: Number(editor.dataset.column),
});

// Large tables use fixed widths estimated from source so columns stay stable while rows stream in.
function columnWidths(table: MarkdownTable): number[] {
  const widths = table.header.cells.map(cell => displayWidth(cell.text));
  for (const row of table.rows)
    for (let column = 0; column < widths.length; column++) {
      const text = row.cells[column]?.text;
      if (text && text.length > widths[column] / 2) widths[column] = Math.max(widths[column], displayWidth(text));
    }
  return widths.map(width => Math.min(40, Math.max(6, width)) + 3);
}

function fillRow(binding: Binding, index: number, row: RowPresentation, relabel: boolean): void {
  const source = rowAt(binding.table, index);
  row.cells.forEach((cell, column) => {
    const text = source?.cells[column]?.text ?? '',
      element = cell.editor.parentElement!;
    element.style.textAlign = alignment(binding.table, column);
    cell.editor.readOnly = binding.readOnly;
    if (relabel)
      cell.editor.setAttribute(
        'aria-label',
        tFor(binding.locale, 'table.cell', { row: index + 1, column: column + 1 }),
      );
    if (
      (cell.editor !== cell.editor.ownerDocument.activeElement || !binding.preserveInput) &&
      cell.editor.value !== text
    )
      cell.editor.value = text;
    if (binding.large) cell.preview.title = text;
    if (cell.source !== text || cell.dark !== binding.dark) {
      cell.cancel();
      cell.source = text;
      cell.dark = binding.dark;
      cell.cancel = presentInline(cell.preview, text, binding.dark, () => binding.view.requestMeasure());
    }
  });
}
function createRow(binding: Binding, index: number): RowPresentation {
  const element = document.createElement('tr'),
    cells: CellPresentation[] = [];
  for (let column = 0; column < binding.table.header.cells.length; column++) {
    const cell = element.appendChild(document.createElement(index === 0 ? 'th' : 'td'));
    const preview = cell.appendChild(document.createElement('div'));
    preview.className = 'table-cell-preview';
    preview.setAttribute('aria-hidden', 'true');
    const editor = cell.appendChild(document.createElement('textarea'));
    editor.rows = 1;
    editor.dataset.row = String(index);
    editor.dataset.column = String(column);
    cells.push({ preview, editor, source: undefined, dark: binding.dark, cancel() {} });
  }
  const row = { element, cells };
  fillRow(binding, index, row, true);
  return row;
}
const destroyRow = (row: RowPresentation): void => {
  for (const cell of row.cells) cell.cancel();
};
function summarize(binding: Binding): void {
  binding.summary.hidden = !binding.large;
  if (binding.large)
    binding.summary.textContent = tFor(binding.locale, 'table.summary', {
      rows: binding.table.rows.length.toLocaleString(binding.locale),
      columns: binding.table.header.cells.length.toLocaleString(binding.locale),
    });
}

class TableWidget extends WidgetType {
  readonly table: MarkdownTable;
  readonly readOnly: boolean;
  readonly locale: Locale;
  readonly preserveInput: boolean;
  readonly dark: boolean;
  constructor(table: MarkdownTable, readOnly: boolean, locale: Locale, preserveInput: boolean, dark: boolean) {
    super();
    this.table = table;
    this.readOnly = readOnly;
    this.locale = locale;
    this.preserveInput = preserveInput;
    this.dark = dark;
  }
  override eq(other: TableWidget): boolean {
    return (
      this.table.from === other.table.from &&
      this.table.source === other.table.source &&
      this.readOnly === other.readOnly &&
      this.locale === other.locale &&
      this.dark === other.dark
    );
  }
  override get estimatedHeight(): number {
    return (Math.min(this.table.rows.length, isLargeTable(this.table) ? 16 : Infinity) + 1) * estimatedRowHeight + 40;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-table';
    wrapper.dataset.tableFrom = String(this.table.from);
    wrapper.dataset.tableTo = String(this.table.to);
    const frame = wrapper.appendChild(document.createElement('div'));
    frame.className = 'markdown-table-frame';
    const scroller = frame.appendChild(document.createElement('div'));
    scroller.className = 'markdown-table-scroll';
    const element = scroller.appendChild(document.createElement('table'));
    const head = element.createTHead(),
      body = element.createTBody();
    const summary = wrapper.appendChild(document.createElement('div'));
    summary.className = 'markdown-table-summary';
    const status = wrapper.appendChild(document.createElement('output'));
    status.setAttribute('role', 'status');
    const large = isLargeTable(this.table);
    wrapper.classList.toggle('is-large', large);
    const spacer = (): HTMLTableCellElement => {
      const row = body.appendChild(document.createElement('tr'));
      row.className = 'table-spacer';
      row.setAttribute('aria-hidden', 'true');
      const cell = row.appendChild(document.createElement('td'));
      cell.colSpan = this.table.header.cells.length;
      return cell;
    };
    const top = large ? spacer() : undefined,
      bottom = large ? spacer() : undefined;
    let frameRequested = false,
      resize: ResizeObserver | undefined;
    const binding: Binding = {
      table: this.table,
      view,
      locale: this.locale,
      readOnly: this.readOnly,
      dark: this.dark,
      preserveInput: this.preserveInput,
      large,
      rows: new Map(),
      status,
      summary,
      composing: false,
      historyBoundary: true,
      rowHeight: estimatedRowHeight,
      render: (want?: number) => {
        if (!large) return;
        const total = binding.table.rows.length,
          height = binding.rowHeight,
          headHeight = head.offsetHeight;
        const visible = scroller.clientHeight ? Math.ceil(scroller.clientHeight / height) : initialRows;
        let first = Math.max(0, Math.floor(Math.max(0, scroller.scrollTop - headHeight) / height) - overscan);
        let last = Math.min(total, first + visible + 2 * overscan);
        if (want !== undefined && want > 0 && (want <= first || want > last)) {
          first = Math.max(0, want - 1 - overscan);
          last = Math.min(total, first + visible + 2 * overscan);
          const rowTop = headHeight + (want - 1) * height;
          if (rowTop < scroller.scrollTop + headHeight) scroller.scrollTop = rowTop - headHeight;
          else if (rowTop + height > scroller.scrollTop + scroller.clientHeight)
            scroller.scrollTop = rowTop + height - scroller.clientHeight;
        }
        for (const [index, row] of binding.rows)
          if (index > 0 && (index <= first || index > last)) {
            destroyRow(row);
            row.element.remove();
            binding.rows.delete(index);
          }
        let anchor: Element = bottom!.parentElement!;
        for (let index = last; index > first; index--) {
          const existing = binding.rows.get(index);
          if (existing) {
            anchor = existing.element;
            continue;
          }
          const row = createRow(binding, index);
          binding.rows.set(index, row);
          body.insertBefore(row.element, anchor);
          anchor = row.element;
        }
        top!.style.height = `${first * height}px`;
        bottom!.style.height = `${(total - last) * height}px`;
        view.requestMeasure({
          key: binding,
          read: () => binding.rows.get(first + 1)?.element.getBoundingClientRect().height ?? 0,
          write: measured => {
            if (measured > 0 && Math.abs(measured - binding.rowHeight) > 0.5 && bindings.get(wrapper) === binding) {
              binding.rowHeight = measured;
              binding.render();
            }
          },
        });
      },
      dispose: () => {
        resize?.disconnect();
        for (const row of binding.rows.values()) destroyRow(row);
        binding.rows.clear();
      },
    };
    bindings.set(wrapper, binding);
    if (large) {
      const columns = element.insertBefore(document.createElement('colgroup'), head);
      const widths = columnWidths(this.table);
      for (const width of widths) columns.appendChild(document.createElement('col')).style.width = `${width}ch`;
      element.style.width = `${widths.reduce((sum, width) => sum + width, 0)}ch`;
    }
    const header = createRow(binding, 0);
    binding.rows.set(0, header);
    head.appendChild(header.element);
    if (large) binding.render();
    else
      for (let index = 1; index <= this.table.rows.length; index++) {
        const row = createRow(binding, index);
        binding.rows.set(index, row);
        body.appendChild(row.element);
      }
    summarize(binding);

    // Horizontal overflow is shown with edge shadows instead of a clipped last column.
    const edges = () => {
      frame.classList.toggle('overflow-start', scroller.scrollLeft > 1);
      frame.classList.toggle('overflow-end', scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1);
    };
    scroller.addEventListener(
      'scroll',
      () => {
        if (frameRequested) return;
        frameRequested = true;
        requestAnimationFrame(() => {
          frameRequested = false;
          if (bindings.get(wrapper) !== binding) return;
          binding.render();
          edges();
        });
      },
      { passive: true },
    );
    if (typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(edges);
      resize.observe(scroller);
    }
    wrapper.addEventListener(revealTableRow, event => binding.render((event as CustomEvent<number>).detail));

    const report = (error: unknown) => {
      binding.errorCode = error instanceof TableError ? error.code : undefined;
      status.textContent =
        error instanceof TableError ? tFor(view.state.facet(localeFacet), `table.${error.code}`) : String(error);
    };
    const run = (command: TableCommand) => {
      if (!tableWritable(view.state, view.composing)) return;
      const current = view.state.field(tableCellFocus, false);
      if (current?.tableFrom !== binding.table.from) {
        view.dispatch({
          selection: { anchor: binding.table.header.cells[0].from },
          effects: focusTableCell.of({ tableFrom: binding.table.from, row: 0, column: 0 }),
        });
      }
      status.textContent = '';
      binding.errorCode = undefined;
      runTableCommand(view, command, (message, code) => {
        binding.errorCode = code;
        status.textContent = message;
      });
    };
    const focusCell = (row: number, column: number, caret: 'all' | 'start' | 'end') => {
      binding.render(row);
      const editor = binding.rows.get(row)?.cells[column]?.editor;
      if (!editor) return;
      editor.focus();
      if (caret === 'all') editor.select();
      else {
        const at = caret === 'start' ? 0 : editor.value.length;
        editor.setSelectionRange(at, at);
      }
    };
    // Leaving moves the caret to the text around the table. A table at either end
    // of the document gets an empty line so writing can continue there.
    const leave = (after: boolean) => {
      const table = binding.table,
        doc = view.state.doc,
        writable = tableWritable(view.state, view.composing);
      view.focus();
      if (after && table.to >= doc.length && writable)
        view.dispatch({
          changes: { from: doc.length, insert: '\n' },
          selection: { anchor: doc.length + 1 },
          scrollIntoView: true,
          userEvent: 'input',
        });
      else if (!after && table.from === 0 && writable)
        view.dispatch({
          changes: { from: 0, insert: '\n' },
          selection: { anchor: 0 },
          scrollIntoView: true,
          userEvent: 'input',
        });
      else
        view.dispatch({
          selection: { anchor: after ? Math.min(doc.length, table.to + 1) : Math.max(0, table.from - 1) },
          scrollIntoView: true,
        });
    };
    // The editor grows with its source: in place for ordinary tables, as an overlay for fixed-height rows.
    const fit = (editor: HTMLTextAreaElement) => {
      const preview = editor.previousElementSibling as HTMLElement;
      if (large) {
        editor.style.height = '';
        if (editor.scrollHeight > editor.clientHeight) editor.style.height = `${editor.scrollHeight}px`;
        return;
      }
      preview.style.minHeight = '';
      if (editor.scrollHeight > editor.clientHeight) {
        preview.style.minHeight = `${editor.scrollHeight}px`;
        view.requestMeasure();
      }
    };
    const commit = (editor: HTMLTextAreaElement) => {
      if (view.state.readOnly) return;
      const { row, column } = position(editor);
      try {
        const target = rowAt(binding.table, row);
        if (!target || view.state.doc.sliceString(target.from, target.to) !== target.source)
          throw new TableError('stale');
        // Cells are single Markdown lines; pasted line breaks become spaces, as in a text field.
        const value = editor.value.replace(/\r\n?|\n/g, ' ');
        if (value !== editor.value) {
          const at = editor.selectionStart;
          editor.value = value;
          editor.setSelectionRange(at, at);
        }
        if (value !== (target.cells[column]?.text ?? '')) {
          view.dispatch({
            changes: editCell(binding.table, row, column, value),
            annotations: [
              Transaction.userEvent.of('input.type'),
              ...(binding.historyBoundary ? [isolateHistory.of('before')] : []),
            ],
          });
          binding.historyBoundary = false;
        }
      } catch (error) {
        report(error);
      }
    };

    wrapper.addEventListener('contextmenu', event => {
      const editor = (event.target as Element).closest<HTMLTextAreaElement>('textarea[data-row]');
      if (editor) editor.focus();
      else
        view.dispatch({
          selection: { anchor: binding.table.header.cells[0].from },
          effects: focusTableCell.of({ tableFrom: binding.table.from, row: 0, column: 0 }),
        });
      componentMenu(view, 'table', event);
    });
    wrapper.addEventListener('focusin', event => {
      const editor = cellEditor(event.target);
      if (!editor) return;
      const { row, column } = position(editor),
        target = rowAt(binding.table, row);
      editor.parentElement!.classList.toggle('is-editing', !editor.readOnly);
      binding.historyBoundary = true;
      if (target)
        view.dispatch({
          selection: { anchor: target.cells[column]?.from ?? target.to },
          effects: focusTableCell.of({ tableFrom: binding.table.from, row, column }),
          annotations: Transaction.addToHistory.of(false),
        });
      fit(editor);
    });
    wrapper.addEventListener('focusout', event => {
      const editor = cellEditor(event.target);
      if (!editor) return;
      editor.parentElement!.classList.remove('is-editing');
      editor.style.height = '';
      (editor.previousElementSibling as HTMLElement).style.minHeight = '';
    });
    wrapper.addEventListener('input', event => {
      const editor = cellEditor(event.target);
      if (editor && !binding.composing) {
        commit(editor);
        fit(editor);
      }
    });
    wrapper.addEventListener('compositionstart', event => {
      if (!cellEditor(event.target)) return;
      binding.composing = true;
      view.dispatch({ effects: changeComposition.of(true) });
    });
    wrapper.addEventListener('compositionend', event => {
      const editor = cellEditor(event.target);
      if (!editor) return;
      binding.composing = false;
      commit(editor);
      fit(editor);
      view.dispatch({ effects: changeComposition.of(false) });
    });
    wrapper.addEventListener('keydown', event => {
      const editor = cellEditor(event.target);
      if (!editor || binding.composing || event.isComposing) return;
      const { row, column } = position(editor),
        width = binding.table.header.cells.length,
        last = binding.table.rows.length;
      const length = editor.value.length,
        collapsed = editor.selectionStart === editor.selectionEnd;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      const move = (index: number, caret: 'all' | 'start' | 'end') => {
        event.preventDefault();
        if (index < 0) leave(false);
        else if (index >= (last + 1) * width) leave(true);
        else focusCell(Math.floor(index / width), index % width, caret);
      };
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        if (view.state.readOnly) return;
        event.preventDefault();
        view.focus();
        (event.shiftKey ? redo : undo)(view);
        const focus = view.state.field(tableCellFocus, false);
        if (focus) restoreCellFocus(view, focus);
        return;
      }
      if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey) {
        const next = row * width + column + (event.shiftKey ? -1 : 1);
        if (next >= (last + 1) * width && tableWritable(view.state, view.composing)) {
          event.preventDefault();
          run('add-row');
        } else move(next, 'all');
        return;
      }
      if (!plain) return;
      switch (event.key) {
        case 'Enter':
          move((row + (event.shiftKey ? -1 : 1)) * width + column, 'all');
          return;
        case 'Escape':
          event.preventDefault();
          leave(true);
          return;
      }
      if (event.shiftKey) return;
      switch (event.key) {
        case 'ArrowUp':
          if (editor.selectionStart === 0) move((row - 1) * width + column, 'all');
          return;
        case 'ArrowDown':
          if (editor.selectionEnd === length) move((row + 1) * width + column, 'all');
          return;
        case 'ArrowLeft':
          if (collapsed && editor.selectionStart === 0) move(row * width + column - 1, 'end');
          return;
        case 'ArrowRight':
          if (collapsed && editor.selectionEnd === length) move(row * width + column + 1, 'start');
          return;
      }
    });
    return wrapper;
  }
  override updateDOM(dom: HTMLElement): boolean {
    const binding = bindings.get(dom);
    if (
      !binding ||
      this.table.header.cells.length !== binding.table.header.cells.length ||
      isLargeTable(this.table) !== binding.large
    )
      return false;
    const previous = binding.table;
    const relabel = binding.locale !== this.locale;
    const refresh =
      relabel ||
      binding.readOnly !== this.readOnly ||
      binding.dark !== this.dark ||
      previous.delimiter.source !== this.table.delimiter.source;
    Object.assign(binding, {
      table: this.table,
      locale: this.locale,
      readOnly: this.readOnly,
      dark: this.dark,
      preserveInput: this.preserveInput,
    });
    dom.dataset.tableFrom = String(this.table.from);
    dom.dataset.tableTo = String(this.table.to);
    if (binding.errorCode) binding.status.textContent = tFor(this.locale, `table.${binding.errorCode}`);
    // Only rows whose source changed are touched, so typing costs one row, not the table.
    for (const [index, row] of binding.rows) {
      const next = rowAt(this.table, index);
      if (!next) {
        destroyRow(row);
        row.element.remove();
        binding.rows.delete(index);
      } else if (refresh || rowAt(previous, index)?.source !== next.source) fillRow(binding, index, row, relabel);
    }
    if (binding.large) binding.render();
    else {
      const body = dom.querySelector('tbody')!;
      for (let index = previous.rows.length + 1; index <= this.table.rows.length; index++) {
        const row = createRow(binding, index);
        binding.rows.set(index, row);
        body.appendChild(row.element);
      }
    }
    summarize(binding);
    return true;
  }
  override ignoreEvent(): boolean {
    return true;
  }
  override destroy(dom: HTMLElement): void {
    bindings.get(dom)?.dispose();
    bindings.delete(dom);
  }
}
function buildTables(state: EditorState, preserveInput = true): DecorationSet {
  if (state.field(modeState) === 'source') return Decoration.none;
  const match = selectedSearchMatch(state);
  const ranges: ReturnType<Decoration['range']>[] = [];
  // Only tables starting a line can render; nested ones keep a container prefix,
  // so the document's top-level blocks are the only candidates.
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'Document') return true;
      if (node.name !== 'Table') return false;
      if (state.doc.lineAt(node.from).from !== node.from) return false;
      // Reveal only a navigated match's table so its source selection and replace
      // remain visible. Opening search must not dismantle every rendered widget.
      if (match && match.from < node.to && match.to >= node.from) return false;
      ranges.push(
        Decoration.replace({
          block: true,
          widget: new TableWidget(
            tableFromNode(node.node, (from, to) => state.doc.sliceString(from, to)),
            state.readOnly,
            state.facet(localeFacet),
            preserveInput,
            state.facet(EditorView.darkTheme),
          ),
        }).range(node.from, node.to),
      );
      return false;
    },
  });
  return Decoration.set(ranges, true);
}
export const tableView = StateField.define<DecorationSet>({
  create: buildTables,
  update(value, transaction) {
    if (transaction.state.field(compositionState)) return value.map(transaction.changes);
    if (
      transaction.startState.facet(EditorView.darkTheme) !== transaction.state.facet(EditorView.darkTheme) ||
      transaction.startState.facet(localeFacet) !== transaction.state.facet(localeFacet) ||
      selectedSearchMatch(transaction.startState) !== selectedSearchMatch(transaction.state) ||
      transaction.startState.readOnly !== transaction.state.readOnly ||
      transaction.docChanged ||
      transaction.startState.field(modeState) !== transaction.state.field(modeState) ||
      transaction.startState.field(compositionState) !== transaction.state.field(compositionState) ||
      syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
    )
      return buildTables(transaction.state, !transaction.docChanged || transaction.isUserEvent('input.type'));
    return value;
  },
  provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))],
});

// Arrow keys at the text next to a rendered table enter its nearest cell
// instead of skipping over the whole table.
function enterTable(view: EditorView, forward: boolean, horizontal: boolean): boolean {
  const { state } = view,
    selection = state.selection.main;
  if (!selection.empty || state.selection.ranges.length !== 1) return false;
  const line = state.doc.lineAt(selection.head);
  if (horizontal && selection.head !== (forward ? line.to : line.from)) return false;
  const boundary = forward ? line.to + 1 : line.from - 1;
  if (boundary < 0 || boundary > state.doc.length) return false;
  let table: MarkdownTable | undefined;
  state.field(tableView).between(boundary, boundary, (from, to, decoration) => {
    if (forward ? from === boundary : to === boundary) {
      table = (decoration.spec.widget as TableWidget).table;
      return false;
    }
  });
  if (!table) return false;
  // A wrapped line moves through its own visual lines before reaching the table.
  if (!horizontal) {
    const moved = view.moveVertically(selection, forward);
    if (
      forward
        ? moved.head <= line.to && moved.head !== selection.head
        : moved.head >= line.from && moved.head !== selection.head
    )
      return false;
  }
  const row = forward ? 0 : table.rows.length,
    column = horizontal && !forward ? table.header.cells.length - 1 : 0;
  const focus = { tableFrom: table.from, row, column };
  view.dispatch({
    selection: { anchor: rowAt(table, row)!.cells[column]?.from ?? table.from },
    effects: focusTableCell.of(focus),
    scrollIntoView: true,
  });
  restoreCellFocus(view, focus);
  return true;
}
export const tableNavigation = Prec.high(
  keymap.of([
    { key: 'ArrowDown', run: view => enterTable(view, true, false) },
    { key: 'ArrowUp', run: view => enterTable(view, false, false) },
    { key: 'ArrowRight', run: view => enterTable(view, true, true) },
    { key: 'ArrowLeft', run: view => enterTable(view, false, true) },
  ]),
);
