// CSV and TSV files read as tables: the cells with their place in the source, and the
// edits that change a cell, a row or a column while leaving every other byte as written.
import type { ChangeSpec } from '@codemirror/state';

export interface Cell {
  /** The cell's source, quotes included. */
  from: number;
  to: number;
  /** The text it holds, with quotes removed and doubled quotes made single. */
  value: string;
  quoted: boolean;
}
export interface Row {
  /** The row's source, without the line break after it. */
  from: number;
  to: number;
  cells: Cell[];
}
export interface CsvTable {
  delimiter: string;
  rows: Row[];
  /** The widest row's cell count. */
  columns: number;
  /** The source's length, for edits at its end. */
  length: number;
  /** Whether the source ends with a line break, which a new last row keeps. */
  finalNewline: boolean;
  /** A quote left open: the rest of the file was read as one cell. */
  unclosed: boolean;
  /** The source the table was read from. */
  text: string;
}

const CANDIDATES = [',', '\t', ';', '|'];

/**
 * The delimiter a file uses: a tab for `.tsv`/`.tab`, otherwise the candidate that splits
 * its first lines into the same number of fields most consistently, comma on a tie.
 */
export function detectDelimiter(text: string, name = ''): string {
  if (/\.(?:tsv|tab)$/i.test(name)) return '\t';
  const sample = parseLines(text.slice(0, 20_000)).slice(0, 20);
  let best = ',',
    bestScore = 0;
  for (const delimiter of CANDIDATES) {
    const counts = sample.map(line => splitCount(line, delimiter)).filter(count => count > 1);
    if (!counts.length) continue;
    const mode = mostCommon(counts);
    const score = counts.filter(count => count === mode).length * Math.min(mode, 10);
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

function parseLines(text: string): string[] {
  return text.split('\n').filter(line => line.trim());
}
function splitCount(line: string, delimiter: string): number {
  let count = 1,
    quoted = false;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) count++;
  }
  return count;
}
function mostCommon(values: number[]): number {
  const tally = new Map<number, number>();
  for (const value of values) tally.set(value, (tally.get(value) ?? 0) + 1);
  return [...tally].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
}

/** Reads RFC 4180 CSV, with any one-character delimiter. Line breaks are `\n`. */
export function parseCsv(text: string, delimiter = ','): CsvTable {
  const rows: Row[] = [];
  let position = 0,
    unclosed = false;
  const length = text.length;
  while (position < length) {
    const row: Row = { from: position, to: position, cells: [] };
    for (;;) {
      const start = position;
      let value = '',
        quoted = false;
      if (text[position] === '"') {
        quoted = true;
        position++;
        for (;;) {
          const close = text.indexOf('"', position);
          if (close < 0) {
            value += text.slice(position);
            position = length;
            unclosed = true;
            break;
          }
          value += text.slice(position, close);
          if (text[close + 1] === '"') {
            value += '"';
            position = close + 2;
          } else {
            position = close + 1;
            break;
          }
        }
        // Text after the closing quote belongs to the cell, as spreadsheets read it.
        while (position < length && text[position] !== delimiter && text[position] !== '\n') value += text[position++];
      } else {
        while (position < length && text[position] !== delimiter && text[position] !== '\n') position++;
        value = text.slice(start, position);
      }
      // A line ending written as \r\n before normalising would leave a \r on the last cell.
      const end = position;
      row.cells.push({
        from: start,
        to: end,
        value: value.endsWith('\r') && !quoted ? value.slice(0, -1) : value,
        quoted,
      });
      if (position < length && text[position] === delimiter) {
        position++;
        if (position === length) {
          row.cells.push({ from: position, to: position, value: '', quoted: false });
          break;
        }
        continue;
      }
      break;
    }
    row.to = position;
    rows.push(row);
    if (position < length && text[position] === '\n') position++;
  }
  return {
    delimiter,
    rows,
    columns: rows.reduce((widest, row) => Math.max(widest, row.cells.length), 0),
    length,
    finalNewline: text.endsWith('\n'),
    unclosed,
    text,
  };
}

/** A value as a cell: quoted only when it holds the delimiter, a quote or a line break,
 * or begins or ends with a space that a reader could trim. */
export function formatCell(value: string, delimiter: string): string {
  return value.includes(delimiter) || /["\n\r]/.test(value) || /^\s|\s$/.test(value)
    ? `"${value.replace(/"/g, '""')}"`
    : value;
}

function rowText(values: readonly string[], delimiter: string): string {
  return values.map(value => formatCell(value, delimiter)).join(delimiter);
}

/** The edit that sets one cell, padding a short row with empty cells to reach it. */
export function setCell(table: CsvTable, row: number, column: number, value: string): ChangeSpec | null {
  const target = table.rows[row];
  if (!target) return null;
  const cell = target.cells[column];
  if (cell) {
    if (cell.value === value) return null;
    return { from: cell.from, to: cell.to, insert: formatCell(value, table.delimiter) };
  }
  if (!value) return null;
  const missing = column - target.cells.length + 1;
  return { from: target.to, insert: table.delimiter.repeat(missing) + formatCell(value, table.delimiter) };
}

/** The edit that inserts an empty row before `at` (or at the end), as wide as the table. */
export function insertRow(table: CsvTable, at: number, values: readonly string[] = []): ChangeSpec {
  const text = rowText(
    Array.from({ length: Math.max(table.columns, values.length, 1) }, (_, index) => values[index] ?? ''),
    table.delimiter,
  );
  const before = table.rows[at];
  if (before) return { from: before.from, insert: `${text}\n` };
  if (!table.rows.length) return { from: 0, insert: `${text}\n` };
  // At the end: after the last row's own line break, keeping the file's final newline.
  return table.finalNewline ? { from: table.length, insert: `${text}\n` } : { from: table.length, insert: `\n${text}` };
}

/** The edit that removes a row and its line break. */
export function deleteRow(table: CsvTable, at: number): ChangeSpec | null {
  const row = table.rows[at];
  if (!row) return null;
  if (row.to < table.length) return { from: row.from, to: row.to + 1 };
  // The last row without a newline after it takes the break before it instead.
  return { from: at > 0 ? table.rows[at - 1].to : row.from, to: row.to };
}

/** The edits that insert an empty column before `at` (or at the end) in every row. */
export function insertColumn(table: CsvTable, at: number, header?: string): ChangeSpec[] {
  return table.rows.map((row, index) => {
    const value = index === 0 && header ? formatCell(header, table.delimiter) : '';
    const cell = row.cells[at];
    if (cell) return { from: cell.from, insert: value + table.delimiter };
    // Short rows grow to the new column so it lines up.
    const pad = table.delimiter.repeat(Math.max(1, at - row.cells.length + 1));
    return { from: row.to, insert: row.cells.length ? pad + value : value };
  });
}

/** The edits that remove a column from every row that reaches it. */
export function deleteColumn(table: CsvTable, at: number): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  for (const row of table.rows) {
    const cell = row.cells[at];
    if (!cell) continue;
    if (row.cells.length === 1) changes.push({ from: cell.from, to: cell.to });
    else if (at < row.cells.length - 1) changes.push({ from: cell.from, to: row.cells[at + 1].from });
    else changes.push({ from: row.cells[at - 1].to, to: cell.to });
  }
  return changes;
}

/**
 * The edit that orders the rows by one column, keeping a header row first. Numbers sort
 * as numbers, text as the reader's language does, and empty cells last either way.
 */
export function sortRows(
  table: CsvTable,
  column: number,
  descending: boolean,
  header: boolean,
  locale?: string,
): ChangeSpec | null {
  const body = table.rows.slice(header ? 1 : 0);
  if (body.length < 2) return null;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const value = (row: Row) => row.cells[column]?.value.trim() ?? '';
  const number = (text: string) => (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text) ? Number(text) : null);
  const sorted = body
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const left = value(a.row),
        right = value(b.row);
      if (!left || !right) return !left && !right ? a.index - b.index : left ? -1 : 1;
      const x = number(left),
        y = number(right);
      const order = x !== null && y !== null ? x - y : collator.compare(left, right);
      return (descending ? -order : order) || a.index - b.index;
    });
  if (sorted.every((entry, index) => entry.index === index)) return null;
  const from = body[0].from,
    to = body[body.length - 1].to;
  // Each row keeps its own source; only their order changes.
  return { from, to, insert: sorted.map(entry => table.text.slice(entry.row.from, entry.row.to)).join('\n') };
}

/** Whether the first row reads as a header: text over at least one column of numbers. */
export function looksLikeHeader(table: CsvTable): boolean {
  const [first, ...rest] = table.rows;
  if (!first || !rest.length) return false;
  const numeric = (text: string) => /^[-+]?(?:\d[\d,]*\.?\d*|\.\d+)(?:e[-+]?\d+)?%?$/i.test(text.trim());
  if (first.cells.some(cell => numeric(cell.value))) return false;
  if (new Set(first.cells.map(cell => cell.value.trim())).size !== first.cells.length) return false;
  for (let column = 0; column < first.cells.length; column++) {
    const values = rest.slice(0, 50).map(row => row.cells[column]?.value ?? '');
    if (values.some(Boolean) && values.every(text => !text || numeric(text))) return true;
  }
  // No numbers to tell by: a first row of short, distinct labels still reads as one.
  return first.cells.every(cell => cell.value.trim() && cell.value.length <= 40);
}

/** The table as a Markdown table, for pasting into notes: its first row heads it, or
 * `names` do and every row is a body row. */
export function toMarkdown(table: CsvTable, names?: readonly string[]): string {
  if (!table.rows.length && !names) return '';
  const width = Math.max(table.columns, names?.length ?? 0, 1);
  const line = (values: readonly string[]) =>
    `| ${Array.from({ length: width }, (_, index) => (values[index] ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`;
  const values = table.rows.map(row => row.cells.map(cell => cell.value));
  const [head, ...body] = names ? [names, ...values] : values;
  return [line(head), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n');
}

/** Reads text copied from a spreadsheet or table: rows on lines, cells split by tabs. A
 * value without a tab or a line break is one cell. */
export function clipboardCells(text: string): string[][] {
  const trimmed = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!/[\t\n]/.test(trimmed)) return [[trimmed]];
  return parseCsv(trimmed, '\t').rows.map(row => row.cells.map(cell => cell.value));
}

/**
 * The edits that write a block of values with its top-left at `row`, `column`: cells that
 * exist change in place, short rows grow, and rows past the end are added after it.
 */
export function pasteCells(table: CsvTable, row: number, column: number, values: readonly string[][]): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const added: string[] = [];
  values.forEach((line, offset) => {
    const target = table.rows[row + offset];
    if (!target) {
      added.push(
        rowText(
          Array.from({ length: Math.max(table.columns, column + line.length) }, (_, index) =>
            index >= column ? (line[index - column] ?? '') : '',
          ),
          table.delimiter,
        ),
      );
      return;
    }
    // Cells past a short row's end: the gap before them stays empty.
    const extra: string[] = [];
    line.forEach((value, index) => {
      const at = column + index;
      const cell = target.cells[at];
      if (cell) {
        if (cell.value !== value)
          changes.push({ from: cell.from, to: cell.to, insert: formatCell(value, table.delimiter) });
      } else extra[at - target.cells.length] = value;
    });
    if (extra.length) {
      const text = Array.from(extra, value => formatCell(value ?? '', table.delimiter)).join(table.delimiter);
      changes.push({ from: target.to, insert: (target.cells.length ? table.delimiter : '') + text });
    }
  });
  if (added.length) {
    const text = added.join('\n');
    if (!table.rows.length) changes.push({ from: 0, insert: `${text}\n` });
    else
      changes.push(
        table.finalNewline ? { from: table.length, insert: `${text}\n` } : { from: table.length, insert: `\n${text}` },
      );
  }
  return changes;
}
