import { getIndentUnit, indentString } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import { tFor } from '../../localization/index.ts';
import { localeFacet } from '../../localization/editor.ts';
import { openEnvironment } from './structure.ts';

// Cells copied from a spreadsheet (Excel, Numbers, Google Sheets, LibreOffice) or a web
// page's table reach the clipboard as tab-separated text. Pasted into LaTeX source, they
// become a table: a `table` float with a `tabular`, its header row ruled off, numbers
// aligned right and the caption ready to type; inside a `tabular` already, just the rows.
// The cells are pasted as they are first, so one Undo gives back the tab-separated text.

const TABULAR = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'array']);
const NUMBER = /^[-+−]?(?:\d[\d,.  ]*)(?:%|\s*[a-zA-Z%°]{0,3})?$/;

/** Rows of cells from tab-separated text, or null when it isn't a grid of at least two
 * rows and two columns. A quoted cell may hold tabs, line breaks and `""` for a quote. */
export function parseGrid(text: string): string[][] | null {
  const source = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!source.includes('\t')) return null;
  const rows: string[][] = [[]];
  let cell = '';
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '"' && cell === '') {
      const end = /^"((?:[^"]|"")*)"(?=\t|\n|$)/.exec(source.slice(index));
      if (end) {
        cell = end[1].replace(/""/g, '"');
        index += end[0].length - 1;
        continue;
      }
    }
    if (char === '\t') {
      rows.at(-1)!.push(cell);
      cell = '';
    } else if (char === '\n') {
      rows.at(-1)!.push(cell);
      cell = '';
      rows.push([]);
    } else cell += char;
  }
  rows.at(-1)!.push(cell);
  const width = rows[0].length;
  if (rows.length < 2 || width < 2 || rows.some(row => row.length !== width)) return null;
  return rows.map(row => row.map(value => value.trim()));
}

/** Text as LaTeX prints it: its special characters written as commands. */
export function escapeCell(text: string): string {
  return text
    .replace(/\s*\n\s*/g, ' ')
    .replace(/[\\{}$&#^_%~]/g, char =>
      char === '\\'
        ? '\\textbackslash{}'
        : char === '^'
          ? '\\textasciicircum{}'
          : char === '~'
            ? '\\textasciitilde{}'
            : `\\${char}`,
    );
}

/** `l` for text columns, `r` for columns of numbers (the first row is their header). */
export function columnSpec(grid: string[][]): string {
  return grid[0]
    .map((_, column) => {
      const values = grid.slice(1).map(row => row[column]);
      return values.some(value => value) && values.every(value => !value || NUMBER.test(value)) ? 'r' : 'l';
    })
    .join('');
}

export interface TableText {
  text: string;
  /** Where the cursor goes, from the start of `text`: inside the caption, if there is one. */
  cursor: number;
}

/** The LaTeX for a grid pasted at `from`: rows alone inside a tabular, else a whole table. */
export function tableText(state: EditorState, grid: string[][], from: number): TableText {
  const line = state.doc.lineAt(from);
  const indent = /^\s*/.exec(line.text)![0];
  const unit = indentString(state, getIndentUnit(state));
  const booktabs = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbooktabs\b/.test(state.doc.toString());
  const rule = (name: 'top' | 'mid' | 'bottom') => (booktabs ? `\\${name}rule` : '\\hline');
  const row = (cells: string[]) => `${cells.map(escapeCell).join(' & ')} \\\\`;
  const open = openEnvironment(state, from);
  if (open && TABULAR.has(open)) {
    // The first row goes where the cursor is; the rest line up under it.
    const text = grid.map(row).join(`\n${indent}`);
    return { text, cursor: text.length };
  }
  const inner = indent + unit,
    body = inner + unit;
  const lines = [
    '\\begin{table}[htbp]',
    `${inner}\\centering`,
    `${inner}\\begin{tabular}{${columnSpec(grid)}}`,
    `${body}${rule('top')}`,
    `${body}${row(grid[0])}`,
    `${body}${rule('mid')}`,
    ...grid.slice(1).map(cells => `${body}${row(cells)}`),
    `${body}${rule('bottom')}`,
    `${inner}\\end{tabular}`,
    `${inner}\\caption{`,
  ];
  const head = lines.join('\n');
  const text = `${head}}\n${inner}\\label{tab:}\n${indent}\\end{table}`;
  return { text, cursor: head.length };
}

const pastedHint = StateEffect.define<number | null>();
const hint = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(pastedHint))
        value =
          effect.value === null
            ? null
            : {
                pos: effect.value,
                above: true,
                create: view => {
                  const dom = document.createElement('div');
                  dom.className = 'ot-latex-paste-hint';
                  dom.textContent = tFor(view.state.facet(localeFacet), 'latex.pastedTable');
                  return { dom };
                },
              };
    if (value && tr.docChanged) return null;
    return value;
  },
  provide: field => showTooltip.from(field),
});

/** Pastes `text` at the selection; when it is a grid of cells, turns it into a table as a
 * second step that Undo takes back on its own. Returns whether it handled the paste. */
export function pasteTable(view: EditorView, text: string): boolean {
  const grid = parseGrid(text);
  const selection = view.state.selection;
  if (!grid || selection.ranges.length > 1) return false;
  const { from, to } = selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    userEvent: 'input.paste',
    scrollIntoView: true,
  });
  const table = tableText(view.state, grid, from);
  view.dispatch({
    changes: { from, to: from + text.length, insert: table.text },
    selection: EditorSelection.cursor(from + table.cursor),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.paste',
    scrollIntoView: true,
  });
  view.dispatch({ effects: pastedHint.of(from) });
  const shown = view.state.field(hint);
  setTimeout(() => {
    if (shown && view.dom.isConnected && view.state.field(hint, false) === shown)
      view.dispatch({ effects: pastedHint.of(null) });
  }, 4000);
  return true;
}

export const latexTablePaste: Extension = [
  hint,
  EditorView.domEventHandlers({
    paste(event, view) {
      if (view.state.readOnly) return false;
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (!pasteTable(view, text)) return false;
      event.preventDefault();
      return true;
    },
  }),
  EditorView.baseTheme({
    '.cm-tooltip.ot-latex-paste-hint, .ot-latex-paste-hint': {
      padding: '4px 9px',
      fontSize: '12px',
    },
  }),
];
