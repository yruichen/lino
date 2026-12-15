import { EditorView, WidgetType } from '@codemirror/view';
import { previewRenderer } from '../../renderers/previews.ts';
import { t } from '../../localization/index.ts';
import { WORDS, siunitxMath, unitText } from './visual-text.ts';

// A tabular in the Document view: read into rows and cells and drawn as a table, with its
// rules and column alignment. Only what is read with certainty is drawn: a column type or
// a structure not known here leaves the whole table as source. A command inside a cell that
// isn't known keeps its source, drawn as code.

export type Align = 'left' | 'center' | 'right';
export interface TableColumn {
  align: Align;
  left: boolean;
  right: boolean;
}
export interface TableCell {
  text: string;
  span: number;
  align?: Align;
}
export interface TableRow {
  cells: TableCell[];
  /** A rule drawn above the row: thick for \toprule and \bottomrule, thin otherwise. */
  rule: 'none' | 'thin' | 'thick';
}
export interface Table {
  columns: TableColumn[];
  rows: TableRow[];
  bottom: 'none' | 'thin' | 'thick';
}

export const TABULARS = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary']);

/** The argument in braces at `index`, or null. */
function group(text: string, index: number): { inner: string; end: number } | null {
  if (text[index] !== '{') return null;
  let depth = 0;
  for (let at = index; at < text.length; at++) {
    if (text[at] === '\\') at++;
    else if (text[at] === '{') depth++;
    else if (text[at] === '}' && --depth === 0) return { inner: text.slice(index + 1, at), end: at + 1 };
  }
  return null;
}

/** A column specification such as `l|c|r`, `*{3}{c}` or `S[table-format=4.2] p{3cm}`, or null. */
export function columnSpec(spec: string): TableColumn[] | null {
  const columns: TableColumn[] = [];
  let left = false;
  let text = spec;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (/\s/.test(char)) index++;
    else if (char === '|') {
      if (columns.length) columns[columns.length - 1].right = true;
      else left = true;
      index++;
    } else if (char === '*') {
      const count = group(text, index + 1);
      const body = count && group(text, count.end);
      const times = Number(count?.inner.trim());
      if (!body || !Number.isInteger(times) || times < 1 || times > 64) return null;
      text = text.slice(0, index) + body.inner.repeat(times) + text.slice(body.end);
    } else if ('@!<>'.includes(char)) {
      const argument = group(text, index + 1);
      if (!argument) return null;
      index = argument.end;
    } else if ('lcrSXJLCR'.includes(char)) {
      const align: Align =
        'lL'.includes(char) || 'XJ'.includes(char) ? 'left' : 'cCS'.includes(char) ? 'center' : 'right';
      columns.push({ align, left, right: false });
      left = false;
      index++;
      if (text[index] === '[') {
        const close = text.indexOf(']', index);
        if (close === -1) return null;
        index = close + 1;
      }
    } else if ('pmb'.includes(char)) {
      const width = group(text, index + 1);
      if (!width) return null;
      columns.push({ align: 'left', left, right: false });
      left = false;
      index = width.end;
    } else return null;
  }
  return columns.length ? columns : null;
}

const RULE =
  /^\s*(?:\\(toprule|bottomrule|midrule|hline)\b(?:\[[^\]]*\])?|\\(cmidrule|cline)\b(?:\[[^\]]*\])?(?:\([^)]*\))?\{[^}]*\})/;

/** Removes comments, keeping an escaped `\%`. */
function uncomment(body: string): string {
  return body.replace(/(^|[^\\])%[^\n]*/g, '$1');
}

/** Splits at a separator that stands outside braces and math. */
function split(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let math = false;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '\\') {
      if (!depth && !math) {
        const found = separator.exec(text.slice(index));
        if (found && found.index === 0) {
          parts.push(text.slice(start, index));
          index += found[0].length - 1;
          start = index + 1;
          continue;
        }
      }
      index++;
    } else if (char === '{') depth++;
    else if (char === '}') depth = Math.max(0, depth - 1);
    else if (char === '$') math = !math;
    else if (!depth && !math) {
      const found = separator.exec(text.slice(index));
      if (found && found.index === 0) {
        parts.push(text.slice(start, index));
        index += found[0].length - 1;
        start = index + 1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Reads a tabular's column specification and body into a table, or null when unsure. */
export function parseTabular(argument: string, body: string): Table | null {
  const columns = columnSpec(argument);
  if (!columns) return null;
  const rows: TableRow[] = [];
  // A rule on its own, between two rows, is drawn above the next one.
  let pending: TableRow['rule'] = 'none';
  for (const raw of split(uncomment(body), /^(?:\\\\(?:\s*\[[^\]]*\])?|\\tabularnewline\b)/)) {
    let rest = raw;
    let rule: TableRow['rule'] = pending;
    for (let found = RULE.exec(rest); found; found = RULE.exec(rest)) {
      const command = found[1] ?? found[2];
      if (command === 'toprule' || command === 'bottomrule') rule = 'thick';
      else if (rule === 'none') rule = 'thin';
      rest = rest.slice(found[0].length);
    }
    pending = rule;
    if (!rest.trim()) continue;
    if (/\\(?:begin|end|multirow)\b/.test(rest)) return null;
    const cells: TableCell[] = [];
    let width = 0;
    for (const part of split(rest, /^&/)) {
      const multi = /^\s*\\multicolumn\s*/.exec(part);
      if (multi) {
        const count = group(part, multi[0].length);
        const spec = count && group(part, count.end);
        const content = spec && group(part, spec.end);
        const span = Number(count?.inner.trim());
        const align = spec && columnSpec(spec.inner);
        if (!content || !Number.isInteger(span) || span < 1 || !align) return null;
        cells.push({ text: content.inner.trim(), span, align: align[0].align });
        width += span;
      } else {
        cells.push({ text: part.trim(), span: 1 });
        width++;
      }
    }
    if (width > columns.length) return null;
    rows.push({ cells, rule });
    pending = 'none';
  }
  return rows.length ? { columns, rows, bottom: pending } : null;
}

/** Typesets a formula into an element, showing its source until it is ready or if it fails. */
export function typeset(
  element: HTMLElement,
  input: { text: string; block: boolean; macros: Record<string, string>; dark: boolean },
  view: EditorView | null,
): void {
  const request = { kind: 'math' as const, ...input, text: siunitxMath(input.text) };
  let ready;
  try {
    ready = previewRenderer.cached(request) ?? previewRenderer.immediate(request);
  } catch (error) {
    // A formula the typesetter can't read keeps its source, marked, so the rest of the
    // document still draws: an exception here would leave the view half updated.
    element.textContent = input.text;
    element.classList.add('cm-tex-formula-pending', 'cm-tex-formula-error');
    element.title = t('latex.mathPreviewError', {
      message: error instanceof Error ? error.message.replace(/^KaTeX parse error:\s*/, '') : String(error),
    });
    return;
  }
  if (ready) {
    element.innerHTML = ready.html;
    return;
  }
  element.textContent = input.text;
  element.classList.add('cm-tex-formula-pending');
  previewRenderer
    .request(request, new AbortController().signal)
    .then(result => {
      if (!element.isConnected) return;
      element.innerHTML = result.html;
      element.classList.remove('cm-tex-formula-pending');
      view?.requestMeasure();
    })
    .catch(() => {});
}

const CELL_STYLES: Record<string, string> = {
  textbf: 'strong',
  emph: 'em',
  textit: 'em',
  texttt: 'code',
  underline: 'u',
};
const ESCAPES: Record<string, string> = {
  '%': '%',
  '&': '&',
  $: '$',
  '#': '#',
  _: '_',
  '{': '{',
  '}': '}',
  ',': ' ',
  ' ': ' ',
  ';': ' ',
};

interface CellContext {
  macros: Record<string, string>;
  dark: boolean;
  view: EditorView | null;
}

/** Draws a cell's text: formulas typeset, common styles applied, other commands as code. */
export function renderCell(text: string, parent: HTMLElement, context: CellContext): void {
  let plain = '';
  const flush = () => {
    if (plain) parent.append(plain.replace(/---/g, '—').replace(/--/g, '–').replace(/~/g, ' '));
    plain = '';
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '$' || text.startsWith('\\(', index)) {
      const closer = char === '$' ? '$' : '\\)';
      const start = index + (char === '$' ? 1 : 2);
      const end = text.indexOf(closer, start);
      if (end === -1) {
        plain += text.slice(index);
        break;
      }
      flush();
      const formula = document.createElement('span');
      formula.className = 'cm-tex-formula';
      typeset(
        formula,
        { text: text.slice(start, end), block: false, macros: context.macros, dark: context.dark },
        context.view,
      );
      parent.append(formula);
      index = end + closer.length;
    } else if (char === '{' || char === '}') index++;
    else if (char === '\\') {
      const escape = text[index + 1];
      if (escape !== undefined && escape in ESCAPES) {
        plain += ESCAPES[escape];
        index += 2;
        continue;
      }
      const name = /^\\([A-Za-z@]+)\*?/.exec(text.slice(index));
      if (!name) {
        plain += text.slice(index, index + 2);
        index += 2;
        continue;
      }
      const command = name[1];
      let after = index + name[0].length;
      const argument = group(text, after);
      flush();
      if (command in CELL_STYLES && argument) {
        const element = document.createElement(CELL_STYLES[command]);
        renderCell(argument.inner, element, context);
        parent.append(element);
        index = argument.end;
      } else if (command in WORDS) {
        plain += WORDS[command];
        index = text.startsWith('{}', after) ? after + 2 : after;
      } else if ((command === 'si' || command === 'unit') && argument && unitText(argument.inner) !== null) {
        plain += unitText(argument.inner);
        index = argument.end;
      } else if ((command === 'SI' || command === 'qty') && argument) {
        const unit = group(text, argument.end);
        const units = unit && unitText(unit.inner);
        if (unit && units !== null) {
          plain += `${argument.inner.trim()} ${units}`;
          index = unit.end;
        } else index = code(parent, text, index, after);
      } else if (command === 'num' && argument) {
        plain += argument.inner.trim();
        index = argument.end;
      } else {
        if (text[after] === '[') {
          const close = text.indexOf(']', after);
          if (close !== -1) after = close + 1;
        }
        index = code(parent, text, index, after);
      }
    } else {
      plain += char;
      index++;
    }
  }
  flush();
}

function code(parent: HTMLElement, text: string, from: number, to: number): number {
  const element = document.createElement('span');
  element.className = 'cm-tex-command';
  element.textContent = text.slice(from, to);
  parent.append(element);
  return to;
}

const BORDER = { thin: '1px solid currentColor', thick: '1.5px solid currentColor' } as const;

/** Whether two macro sets define the same names the same way: a chapter's formulas draw
 * again once the main file's macros arrive. */
export function sameMacros(a: Record<string, string>, b: Record<string, string>): boolean {
  if (a === b) return true;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every(name => a[name] === b[name]);
}

export class TableWidget extends WidgetType {
  readonly source: string;
  readonly table: Table;
  readonly macros: Record<string, string>;
  readonly dark: boolean;
  constructor(source: string, table: Table, macros: Record<string, string>, dark: boolean) {
    super();
    this.source = source;
    this.table = table;
    this.macros = macros;
    this.dark = dark;
  }
  override eq(other: TableWidget): boolean {
    return other.source === this.source && other.dark === this.dark && sameMacros(other.macros, this.macros);
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-tex-table';
    const table = document.createElement('table');
    const context = { macros: this.macros, dark: this.dark, view };
    const { columns, rows, bottom } = this.table;
    for (const [index, row] of rows.entries()) {
      const tr = document.createElement('tr');
      let column = 0;
      for (const cell of row.cells) {
        const td = document.createElement('td');
        if (cell.span > 1) td.colSpan = cell.span;
        const first = columns[column];
        const last = columns[column + cell.span - 1] ?? first;
        td.style.textAlign = cell.align ?? first?.align ?? 'left';
        if (first?.left) td.style.borderLeft = BORDER.thin;
        if (last?.right) td.style.borderRight = BORDER.thin;
        if (row.rule !== 'none') td.style.borderTop = BORDER[row.rule];
        if (index === rows.length - 1 && bottom !== 'none') td.style.borderBottom = BORDER[bottom];
        renderCell(cell.text, td, context);
        tr.append(td);
        column += cell.span;
      }
      table.append(tr);
    }
    wrap.append(table);
    return wrap;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
