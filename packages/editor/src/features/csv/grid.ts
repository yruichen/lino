// The table view of a CSV or TSV file: a toolbar, a sticky header row, and the rows in view
// drawn from the model. Every change goes to the source as an ordinary undoable edit, and
// the grid redraws from the source.
import type { ChangeSpec } from '@codemirror/state';
import { onLocaleChange, t, formatNumber, currentLocale } from '../../localization/index.ts';
import {
  clipboardCells,
  detectDelimiter,
  looksLikeHeader,
  parseCsv,
  pasteCells,
  setCell,
  insertRow,
  deleteRow,
  insertColumn,
  deleteColumn,
  sortRows,
  toMarkdown,
  type CsvTable,
} from './model.ts';

/** What the grid reads from and does to the document it shows. */
export interface GridHost {
  text(): string;
  /** The file's name, which decides a `.tsv` file's tab. */
  name(): string;
  readOnly(): boolean;
  /** One undoable edit of the source. */
  edit(changes: ChangeSpec | readonly ChangeSpec[]): void;
  /** Shows the source with the cursor at `position`. */
  showSource(position: number): void;
  /** Opens the table's actions at a point on the page. */
  showMenu(x: number, y: number): void;
  /** Puts text on the clipboard. */
  copy(text: string): void;
}

/** What the table's actions do, by the editor command that runs each. */
export type TableAction =
  | 'add-row-above'
  | 'add-row'
  | 'add-column-left'
  | 'add-column'
  | 'delete-row'
  | 'delete-column'
  | 'sort-ascending'
  | 'sort-descending'
  | 'copy-as-markdown';
export const tableActions: readonly TableAction[] = [
  'add-row-above',
  'add-row',
  'add-column-left',
  'add-column',
  'delete-row',
  'delete-column',
  'sort-ascending',
  'sort-descending',
  'copy-as-markdown',
];

/** A cell by its row in the file (the header is row 0 when there is one) and its column. */
export interface CellAddress {
  row: number;
  column: number;
}

const ROW_HEIGHT = 30;
const NUMBER_WIDTH = 52;
const MIN_WIDTH = 64;
const MAX_WIDTH = 360;
/** Rows drawn beyond the ones in view, so a scroll shows text instead of blank space. */
const OVERSCAN = 12;
/** How many rows are read to size the columns. */
const SAMPLE = 200;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A column's letter, as spreadsheets name columns: A to Z, then AA. */
export function columnLetter(index: number): string {
  let name = '';
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26))
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}

/** About how wide a value reads, in pixels at the grid's size: wide scripts count double. */
function textWidth(text: string): number {
  let width = 0;
  for (const char of text.slice(0, 80)) width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/.test(char) ? 14 : 7.4;
  return width;
}

/** Column widths sized to their header and their first rows, within bounds. */
export function columnWidths(table: CsvTable): number[] {
  const widths = Array.from({ length: Math.max(table.columns, 1) }, () => MIN_WIDTH);
  for (const row of table.rows.slice(0, SAMPLE))
    row.cells.forEach((cell, index) => {
      const width = Math.ceil(textWidth(cell.value.split('\n', 1)[0]) + 24);
      if (width > widths[index]) widths[index] = Math.min(MAX_WIDTH, width);
    });
  return widths;
}

export class CsvGrid {
  readonly element: HTMLElement;
  private readonly host: GridHost;
  private readonly summary: HTMLElement;
  private readonly filterInput: HTMLInputElement;
  private readonly headerToggle: HTMLButtonElement;
  private readonly sourceButton: HTMLButtonElement;
  private readonly actionsButton: HTMLButtonElement;
  private readonly notice: HTMLElement;
  private readonly body: HTMLElement;
  private readonly sheet: HTMLElement;
  private readonly head: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly empty: HTMLElement;
  private table: CsvTable;
  private delimiter: string;
  private widths: number[] = [];
  /** Whether row 0 is the header; the file's own look decides until the reader says. */
  private header: boolean;
  private headerChosen = false;
  /** Whether the header was guessed from a file with rows to tell by; once is enough, so
   * the grid does not reshape while the first rows are typed. */
  private headerGuessed = false;
  /** The rows shown, by their index in the file, in order; the filter narrows them. */
  private shown: number[] = [];
  private filter = '';
  private active: CellAddress = { row: 0, column: 0 };
  private editor: HTMLTextAreaElement | null = null;
  private editing: CellAddress | null = null;
  private frame = 0;
  private flashing = '';
  private flashTimer: ReturnType<typeof setTimeout> | undefined;
  private visible = true;
  private scale = 1;
  private reveal = false;
  private readonly stopLocale: () => void;
  private readonly resize: ResizeObserver | null;

  constructor(parent: HTMLElement, host: GridHost) {
    this.host = host;
    this.element = element('div', 'ot-csv');
    const bar = element('div', 'ot-csv-bar');
    this.summary = element('span', 'ot-csv-summary');
    this.filterInput = element('input', 'ot-csv-filter');
    this.filterInput.type = 'search';
    this.headerToggle = element('button', 'ot-csv-header-toggle');
    this.headerToggle.type = 'button';
    this.sourceButton = element('button', 'ot-csv-source');
    this.sourceButton.type = 'button';
    this.actionsButton = element('button', 'ot-csv-actions');
    this.actionsButton.type = 'button';
    this.actionsButton.setAttribute('aria-haspopup', 'menu');
    bar.append(this.summary, this.filterInput, this.headerToggle, this.actionsButton, this.sourceButton);
    this.notice = element('div', 'ot-csv-notice');
    this.notice.hidden = true;
    this.body = element('div', 'ot-csv-body');
    this.body.tabIndex = 0;
    this.body.setAttribute('role', 'grid');
    this.sheet = element('div', 'ot-csv-sheet');
    this.head = element('div', 'ot-csv-row ot-csv-head');
    this.head.setAttribute('role', 'row');
    this.rows = element('div', 'ot-csv-rows');
    this.empty = element('div', 'ot-csv-empty');
    this.empty.hidden = true;
    this.sheet.append(this.head, this.rows);
    this.body.append(this.sheet, this.empty);
    this.element.append(bar, this.notice, this.body);
    parent.append(this.element);

    this.table = parseCsv('');
    this.delimiter = detectDelimiter(host.text(), host.name());
    this.header = false;
    this.read();

    this.filterInput.addEventListener('input', () => this.setFilter(this.filterInput.value));
    this.filterInput.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (this.filterInput.value) {
          this.filterInput.value = '';
          this.setFilter('');
        } else this.focus();
      } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
        event.preventDefault();
        if (this.shown.length) this.select({ row: this.shown[0], column: this.active.column });
        this.focus();
      }
    });
    this.headerToggle.addEventListener('click', () => this.setHeader(!this.header));
    this.sourceButton.addEventListener('click', () => this.host.showSource(this.position(this.active)));
    this.actionsButton.addEventListener('click', () => {
      const box = this.actionsButton.getBoundingClientRect();
      this.host.showMenu(box.left, box.bottom + 4);
    });
    this.body.addEventListener('contextmenu', event => {
      const address = this.addressAt(event.target);
      if (!address) return;
      event.preventDefault();
      if (this.editing) this.settle();
      this.select(address);
      this.body.focus({ preventScroll: true });
      this.host.showMenu(event.clientX, event.clientY);
    });
    this.notice.addEventListener('click', event => {
      if ((event.target as HTMLElement).closest('button')) this.host.showSource(this.unclosedAt());
    });
    this.body.addEventListener('scroll', () => this.schedule());
    this.body.addEventListener('keydown', event => this.key(event));
    this.body.addEventListener('mousedown', event => this.press(event));
    this.body.addEventListener('dblclick', event => {
      const address = this.addressAt(event.target);
      if (address) this.startEdit(address);
    });
    this.body.addEventListener('copy', event => this.copy(event));
    this.body.addEventListener('paste', event => this.paste(event));
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.schedule());
    this.resize?.observe(this.body);
    this.stopLocale = onLocaleChange(() => {
      this.label();
      this.schedule();
    });
    this.label();
    this.render();
  }

  /** The source changed: read it again and redraw. */
  changed(): void {
    this.read();
    this.schedule();
  }
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.element.hidden = !visible;
    if (visible) {
      this.reveal = true;
      this.schedule();
    } else this.settle();
  }
  setScale(scale: number): void {
    this.scale = scale;
    this.element.style.setProperty('--ot-csv-scale', String(scale));
    this.schedule();
  }
  focus(): void {
    if (this.editor) this.editor.focus();
    else this.body.focus({ preventScroll: true });
  }
  focusFilter(): void {
    this.filterInput.focus();
    this.filterInput.select();
  }
  /** Whether a cell is being typed in, where undo and redo belong to its text. */
  isEditing(): boolean {
    return this.editor !== null;
  }
  /** Writes the cell being typed in to the source, as saving or switching views needs. */
  settle(): void {
    if (this.editing) this.commit(this.editing, this.editor?.value ?? '');
  }
  /** The chosen cell. */
  activeCell(): CellAddress {
    return { ...this.active };
  }
  /** The table as the grid reads it, with whether its first row is the header. */
  current(): { table: CsvTable; header: boolean } {
    return { table: this.table, header: this.header };
  }
  /** Chooses the cell at a position in the source, such as the cursor on a switch back. */
  selectPosition(position: number): void {
    const rows = this.table.rows;
    let low = 0,
      high = rows.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (rows[middle].from <= position) low = middle;
      else high = middle - 1;
    }
    const row = rows[low];
    if (!row) return;
    let column = 0;
    while (column + 1 < row.cells.length && row.cells[column + 1].from <= position) column++;
    if (!this.shown.includes(low) && !(this.header && low === 0)) this.setFilter('', false);
    this.select({ row: low, column });
  }
  select(address: CellAddress): void {
    const last = Math.max(this.lastRow(), 0);
    this.active = {
      row: Math.max(0, Math.min(last, address.row)),
      column: Math.max(0, Math.min(this.columnCount() - 1, address.column)),
    };
    this.reveal = true;
    this.schedule();
  }
  /** Starts typing in a cell, with its value or `initial` in place of it. */
  startEdit(address: CellAddress = this.active, initial?: string): boolean {
    if (this.host.readOnly()) return false;
    this.settle();
    this.select(address);
    this.editing = { ...this.active };
    const editor = element('textarea', 'ot-csv-input');
    editor.rows = 1;
    editor.spellcheck = false;
    editor.value = initial ?? this.value(this.active);
    editor.setAttribute('aria-label', t('csv.editCell', { cell: this.cellName(this.active) }));
    editor.addEventListener('keydown', event => this.editorKey(event));
    editor.addEventListener('input', () => this.fitEditor());
    editor.addEventListener('blur', () => {
      if (this.editor === editor) this.settle();
    });
    this.editor = editor;
    this.render();
    editor.focus();
    const end = editor.value.length;
    editor.setSelectionRange(end, end);
    return true;
  }
  destroy(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.flashTimer);
    this.resize?.disconnect();
    this.stopLocale();
    this.element.remove();
  }

  private read(): void {
    const text = this.host.text();
    this.table = parseCsv(text, this.delimiter);
    if (!this.headerChosen && !this.headerGuessed) {
      this.header = looksLikeHeader(this.table);
      this.headerGuessed = this.table.rows.length > 1;
    }
    this.widths = columnWidths(this.table);
    this.applyFilter();
    // A row or column removed under the chosen cell leaves the nearest one chosen.
    const last = Math.max(this.lastRow(), 0);
    if (this.active.row > last) this.active = { ...this.active, row: last };
    if (this.active.column >= this.columnCount()) this.active = { ...this.active, column: this.columnCount() - 1 };
  }
  private label(): void {
    this.filterInput.placeholder = t('csv.filter');
    this.filterInput.setAttribute('aria-label', t('csv.filter'));
    this.headerToggle.textContent = t('csv.headerRow');
    this.headerToggle.title = t('csv.headerRowHint');
    this.sourceButton.textContent = t('csv.showSource');
    this.sourceButton.title = t('csv.showSourceHint');
    this.actionsButton.textContent = t('csv.actions');
    this.actionsButton.title = t('csv.actionsHint');
  }
  private setHeader(header: boolean): void {
    this.headerChosen = true;
    this.header = header;
    this.applyFilter();
    this.schedule();
  }
  private setFilter(text: string, redraw = true): void {
    this.filter = text;
    if (this.filterInput.value !== text) this.filterInput.value = text;
    this.applyFilter();
    this.body.scrollTop = 0;
    if (redraw) this.schedule();
  }
  private applyFilter(): void {
    const needle = this.filter.trim().toLocaleLowerCase();
    const start = this.header ? 1 : 0;
    this.shown = [];
    for (let index = start; index < this.table.rows.length; index++) {
      if (!needle || this.table.rows[index].cells.some(cell => cell.value.toLocaleLowerCase().includes(needle)))
        this.shown.push(index);
    }
  }
  /** The empty row after the last, where typing adds a row; none while filtering. */
  private hasBlankRow(): boolean {
    return !this.filter && !this.host.readOnly();
  }
  private lastRow(): number {
    return this.hasBlankRow() ? this.table.rows.length : this.table.rows.length - 1;
  }
  private columnCount(): number {
    return Math.max(this.table.columns, 1);
  }
  private value(address: CellAddress): string {
    return this.table.rows[address.row]?.cells[address.column]?.value ?? '';
  }
  private cellName(address: CellAddress): string {
    const index = this.shownIndex(address.row);
    return `${columnLetter(address.column)}${index < 0 ? '' : formatNumber(currentLocale(), index + 1)}`;
  }
  /** Where a cell is in the source; past a short row's end, that row's end. */
  private position(address: CellAddress): number {
    const row = this.table.rows[address.row];
    if (!row) return this.table.length;
    return row.cells[address.column]?.from ?? row.to;
  }
  private unclosedAt(): number {
    for (const row of this.table.rows)
      for (const cell of row.cells) if (cell.quoted && cell.to === this.table.length) return cell.from;
    return this.table.length;
  }
  /** The rows in display order below the header: the shown rows, then the blank row. */
  private displayRows(): number[] {
    return this.hasBlankRow() ? [...this.shown, this.table.rows.length] : this.shown;
  }
  private shownIndex(row: number): number {
    if (this.header && row === 0) return -1;
    return this.displayRows().indexOf(row);
  }

  private schedule(): void {
    if (!this.frame && this.visible)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
  }
  private render(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.visible) return;
    const height = Math.round(ROW_HEIGHT * this.scale);
    const columns = [NUMBER_WIDTH, ...this.widths].map(width => `${Math.round(width * this.scale)}px`).join(' ');
    this.sheet.style.setProperty('--ot-csv-columns', columns);
    this.sheet.style.setProperty('--ot-csv-row', `${height}px`);
    const display = this.displayRows();
    this.renderSummary();
    this.renderNotice();
    this.renderHead();
    this.rows.style.height = `${display.length * height}px`;
    const empty = !display.length;
    this.empty.hidden = !empty;
    if (empty) this.empty.textContent = this.filter ? t('csv.noMatches', { text: this.filter.trim() }) : t('csv.empty');

    const position = display.indexOf(this.active.row);
    if (this.reveal && position >= 0) {
      const top = position * height;
      const room = this.body.clientHeight - 2 * height;
      if (top < this.body.scrollTop) this.body.scrollTop = top;
      else if (room > 0 && top > this.body.scrollTop + room) this.body.scrollTop = top - room;
      const left = this.widths.slice(0, this.active.column).reduce((sum, width) => sum + width * this.scale, 0);
      const right = left + (this.widths[this.active.column] ?? MIN_WIDTH) * this.scale;
      const across = this.body.clientWidth - NUMBER_WIDTH * this.scale;
      if (left < this.body.scrollLeft) this.body.scrollLeft = left;
      else if (across > 0 && right > this.body.scrollLeft + across) this.body.scrollLeft = right - across;
    }
    this.reveal = false;
    const viewport = this.body.clientHeight || 800;
    const first = Math.max(0, Math.floor(this.body.scrollTop / height) - OVERSCAN);
    const last = Math.min(display.length, Math.ceil((this.body.scrollTop + viewport) / height) + OVERSCAN);
    const fragment = document.createDocumentFragment();
    for (let index = first; index < last; index++) fragment.append(this.renderRow(display[index], index, height));
    this.rows.replaceChildren(fragment);
    if (this.editing) this.placeEditor();
  }
  private renderSummary(): void {
    const rows = this.table.rows.length - (this.header ? 1 : 0);
    const locale = currentLocale();
    const count = t('csv.size', {
      rows: formatNumber(locale, Math.max(0, rows)),
      columns: formatNumber(locale, this.table.columns),
    });
    this.summary.textContent =
      this.flashing ||
      (this.filter ? t('csv.filtered', { shown: formatNumber(locale, this.shown.length), count }) : count);
    this.summary.setAttribute('aria-live', 'polite');
    this.actionsButton.disabled = this.host.readOnly() && !this.table.rows.length;
    this.headerToggle.setAttribute('aria-pressed', String(this.header));
    this.headerToggle.disabled = this.table.rows.length < 1;
  }
  private renderNotice(): void {
    this.notice.hidden = !this.table.unclosed;
    if (!this.table.unclosed || this.notice.childElementCount) return;
    const fix = element('button', '', t('csv.showSource'));
    fix.type = 'button';
    this.notice.append(element('span', '', t('csv.unclosed')), fix);
  }
  private renderHead(): void {
    const cells: HTMLElement[] = [element('div', 'ot-csv-number')];
    const header = this.header ? this.table.rows[0] : undefined;
    for (let column = 0; column < this.columnCount(); column++) {
      const name = header ? (header.cells[column]?.value ?? '') : columnLetter(column);
      const cell = element('div', 'ot-csv-cell ot-csv-heading', name.split('\n', 1)[0]);
      cell.setAttribute('role', 'columnheader');
      cell.dataset.column = String(column);
      if (header) {
        cell.dataset.row = '0';
        cell.title = name;
        if (this.active.row === 0 && this.active.column === column) cell.classList.add('ot-csv-active');
      }
      cells.push(cell);
    }
    this.head.replaceChildren(...cells);
    this.head.classList.toggle('ot-csv-letters', !header);
  }
  private renderRow(row: number, index: number, height: number): HTMLElement {
    const line = element('div', 'ot-csv-row');
    line.setAttribute('role', 'row');
    line.style.transform = `translateY(${index * height}px)`;
    const source = this.table.rows[row];
    const number = element('div', 'ot-csv-number', source ? formatNumber(currentLocale(), index + 1) : '+');
    number.dataset.row = String(row);
    if (!source) {
      line.classList.add('ot-csv-blank');
      number.title = t('csv.addRowHint');
    }
    line.append(number);
    for (let column = 0; column < this.columnCount(); column++) {
      const value = source?.cells[column]?.value ?? '';
      const cell = element('div', 'ot-csv-cell', value.split('\n', 1)[0]);
      cell.setAttribute('role', 'gridcell');
      cell.dataset.row = String(row);
      cell.dataset.column = String(column);
      if (value.includes('\n') || value.length > 40) cell.title = value;
      if (this.active.row === row && this.active.column === column) {
        cell.classList.add('ot-csv-active');
        line.classList.add('ot-csv-current');
      }
      if (source && column >= source.cells.length) cell.classList.add('ot-csv-missing');
      line.append(cell);
    }
    return line;
  }
  private placeEditor(): void {
    const editor = this.editor;
    if (!editor || !this.editing) return;
    const target = this.element.querySelector<HTMLElement>(
      `.ot-csv-cell[data-row="${this.editing.row}"][data-column="${this.editing.column}"]`,
    );
    if (!target) {
      editor.remove();
      return;
    }
    if (editor.parentElement !== target) {
      const focused = document.activeElement === editor;
      target.replaceChildren(editor);
      target.classList.add('ot-csv-editing');
      if (focused) editor.focus();
    }
    this.fitEditor();
  }
  private fitEditor(): void {
    const editor = this.editor;
    if (!editor) return;
    editor.style.height = 'auto';
    editor.style.height = `${Math.max(editor.scrollHeight, 0)}px`;
  }

  private addressAt(target: EventTarget | null): CellAddress | null {
    const cell = (target as HTMLElement | null)?.closest?.<HTMLElement>('[data-row]');
    if (!cell || !this.element.contains(cell)) return null;
    return { row: Number(cell.dataset.row), column: Number(cell.dataset.column ?? 0) };
  }
  private press(event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('.ot-csv-input')) return;
    const address = this.addressAt(event.target);
    if (!address) return;
    event.preventDefault();
    if (this.editing && (this.editing.row !== address.row || this.editing.column !== address.column)) this.settle();
    this.select(address);
    this.body.focus({ preventScroll: true });
  }
  private move(rows: number, columns: number): void {
    const display = this.header ? [0, ...this.displayRows()] : this.displayRows();
    const at = Math.max(0, display.indexOf(this.active.row));
    const row = display[Math.max(0, Math.min(display.length - 1, at + rows))] ?? 0;
    this.select({ row, column: this.active.column + columns });
  }
  private key(event: KeyboardEvent): void {
    if (event.target !== this.body || event.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    const page = Math.max(1, Math.floor(this.body.clientHeight / Math.round(ROW_HEIGHT * this.scale)) - 1);
    const moves: Record<string, [number, number]> = {
      ArrowUp: [mod ? -Infinity : -1, 0],
      ArrowDown: [mod ? Infinity : 1, 0],
      ArrowLeft: [0, mod ? -Infinity : -1],
      ArrowRight: [0, mod ? Infinity : 1],
      PageUp: [-page, 0],
      PageDown: [page, 0],
    };
    let handled = true;
    if (event.key in moves && !event.altKey) {
      const [rows, columns] = moves[event.key];
      if (Math.abs(columns) === Infinity)
        this.select({ row: this.active.row, column: columns > 0 ? this.columnCount() - 1 : 0 });
      else this.move(Math.abs(rows) === Infinity ? Math.sign(rows) * 1e9 : rows, columns);
    } else if (event.key === 'Home' || event.key === 'End') {
      const end = event.key === 'End';
      if (mod) this.move(end ? 1e9 : -1e9, 0);
      this.select({ row: this.active.row, column: end ? this.columnCount() - 1 : 0 });
    } else if (event.key === 'Tab' && !mod && !event.altKey) {
      this.step(event.shiftKey ? -1 : 1);
    } else if ((event.key === 'Enter' || event.key === 'F2') && !mod && !event.altKey) {
      if (!this.startEdit()) handled = false;
    } else if ((event.key === 'Backspace' || event.key === 'Delete') && !mod && !event.altKey) {
      if (this.host.readOnly()) handled = false;
      else this.commit(this.active, '');
    } else if (event.key.length === 1 && !mod && !event.altKey && event.key !== ' ') {
      if (!this.startEdit(this.active, event.key)) handled = false;
    } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const cell = this.element.querySelector<HTMLElement>('.ot-csv-active');
      const box = (cell ?? this.body).getBoundingClientRect();
      this.host.showMenu(box.left, box.bottom);
    } else if (event.key === ' ' && !mod && !this.host.readOnly()) {
      this.startEdit(this.active, ' ');
    } else if (mod && event.key.toLowerCase() === 'a' && !event.altKey && !event.shiftKey) {
      // The table has one active cell, not a range: Select All would otherwise select the
      // whole window's text, the outline and the buttons with it.
    } else handled = false;
    if (handled) event.preventDefault();
  }
  /** Tab moves right, and from the last column to the next row's first. */
  private step(direction: 1 | -1): void {
    const column = this.active.column + direction;
    if (column >= 0 && column < this.columnCount()) this.select({ row: this.active.row, column });
    else {
      const before = this.active.row;
      this.move(direction, 0);
      if (this.active.row !== before)
        this.select({ row: this.active.row, column: direction > 0 ? 0 : this.columnCount() - 1 });
    }
  }
  private editorKey(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    const editing = this.editing;
    if (!editing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeEditor();
      this.focus();
    } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.commit(editing, this.editor?.value ?? '');
      this.move(1, 0);
      this.focus();
    } else if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      this.commit(editing, this.editor?.value ?? '');
      this.step(event.shiftKey ? -1 : 1);
      this.focus();
    }
    // Shift- or Option-Return types a line break, kept in the cell.
  }
  /** Drops the cell editor. Cleared before it leaves the page, whose blur would commit. */
  private closeEditor(): void {
    const editor = this.editor;
    this.editor = null;
    this.editing = null;
    editor?.remove();
    this.schedule();
  }
  /** Writes a value to a cell, adding a row when it is the blank row after the last. */
  private commit(address: CellAddress, value: string): void {
    this.closeEditor();
    if (this.host.readOnly()) return;
    const change =
      address.row >= this.table.rows.length
        ? value
          ? insertRow(this.table, this.table.rows.length, [...Array.from({ length: address.column }, () => ''), value])
          : null
        : setCell(this.table, address.row, address.column, value);
    if (change) this.host.edit(change);
  }
  /** Runs one of the table's actions on the chosen cell's row or column. */
  run(action: TableAction): boolean {
    this.settle();
    if (action === 'copy-as-markdown') return this.copyMarkdown();
    if (this.host.readOnly()) return false;
    const { row, column } = this.active;
    const table = this.table;
    const real = row < table.rows.length;
    // The header stays first: a row added above it goes below it instead.
    const first = this.header ? 1 : 0;
    switch (action) {
      case 'add-row-above':
      case 'add-row': {
        const at = Math.max(first, Math.min(table.rows.length, action === 'add-row' && real ? row + 1 : row));
        this.host.edit(insertRow(table, at));
        this.select({ row: at, column });
        return true;
      }
      case 'delete-row': {
        const change = real ? deleteRow(table, row) : null;
        if (change) this.host.edit(change);
        return change !== null;
      }
      case 'add-column-left':
      case 'add-column': {
        const at = action === 'add-column' ? column + 1 : column;
        const changes = insertColumn(table, at);
        if (!changes.length) return false;
        this.host.edit(changes);
        // A new column wants a name first: its header cell opens for typing.
        if (this.header) this.startEdit({ row: 0, column: at }, '');
        else this.select({ row, column: at });
        return true;
      }
      case 'delete-column': {
        const changes = deleteColumn(table, column);
        if (changes.length) this.host.edit(changes);
        return changes.length > 0;
      }
      case 'sort-ascending':
      case 'sort-descending': {
        const change = sortRows(table, column, action === 'sort-descending', this.header, currentLocale());
        if (change) this.host.edit(change);
        else this.flash(t('csv.alreadySorted'));
        return true;
      }
    }
    return false;
  }
  /** Copies the rows shown, under the header, as a Markdown table. */
  private copyMarkdown(): boolean {
    const rows = [
      ...(this.header && this.table.rows[0] ? [this.table.rows[0]] : []),
      ...this.shown.map(index => this.table.rows[index]),
    ];
    if (!rows.length) return false;
    const view = { ...this.table, rows };
    const names = this.header
      ? undefined
      : Array.from({ length: this.columnCount() }, (_, index) => columnLetter(index));
    this.host.copy(toMarkdown(view, names));
    this.flash(t('csv.copied', { rows: formatNumber(currentLocale(), this.shown.length) }));
    return true;
  }
  /** Says what just happened in the summary's place for a moment. */
  private flash(text: string): void {
    clearTimeout(this.flashTimer);
    this.flashing = text;
    this.renderSummary();
    this.flashTimer = setTimeout(() => {
      this.flashing = '';
      this.renderSummary();
    }, 2000);
  }
  private copy(event: ClipboardEvent): void {
    if (event.target !== this.body || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', this.value(this.active));
  }
  private paste(event: ClipboardEvent): void {
    if (event.target !== this.body || !event.clipboardData || this.host.readOnly()) return;
    event.preventDefault();
    const values = clipboardCells(event.clipboardData.getData('text/plain'));
    const changes = pasteCells(this.table, this.active.row, this.active.column, values);
    if (changes.length) this.host.edit(changes);
  }
}
