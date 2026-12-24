import {
  Facet,
  StateField,
  Transaction,
  type EditorState,
  type Extension,
  type Range,
  type Text,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type Locale } from '../../localization/index.ts';
import type { LatexSymbols } from './completion.ts';
import { documentMacros, mathSpans, preambleText } from './math.ts';
import { WORDS, numberText, unitText } from './visual-text.ts';
import { GraphicWidget, graphicCandidates, graphicWidth, graphicsPaths, mainFolder } from './visual-graphic.ts';
import { TABULARS, TableWidget, parseTabular, sameMacros, typeset, type Table } from './visual-table.ts';
import { symbolsChanged, undefinedKey } from './references.ts';
import { braceAfter, closing, lineEnd } from './arguments.ts';
import { FileWidget, PreambleWidget, TitleWidget, fileTitle, titleBlock } from './visual-page.ts';

// The Document view of a TeX file: the source stays exactly as it is on disk, and the view
// draws it the way a reader of the PDF sees it. The preamble closes to one row, \maketitle
// prints the title, section titles read as headings, formulas are typeset, and citations and
// cross-references read as text. Commands that only place things are out of sight. Every
// other command keeps its source, drawn quietly as code, so nothing is guessed at. Putting
// the cursor on a structure shows its source again for editing. Nothing here changes the
// text: it only decorates it.

export type VisualItem =
  | { kind: 'heading'; level: number; from: number; to: number; titleFrom: number; titleTo: number }
  | { kind: 'style'; style: TextStyle; from: number; to: number; innerFrom: number; innerTo: number }
  | { kind: 'cite' | 'ref'; command: string; keys: string[]; from: number; to: number }
  | { kind: 'math'; block: boolean; text: string; from: number; to: number }
  | { kind: 'item'; list: ListKind; depth: number; number: number; term: string; from: number; to: number }
  | { kind: 'env'; edge: 'begin' | 'end'; name: string; title: string; from: number; to: number }
  | { kind: 'table'; table: Table; from: number; to: number }
  | { kind: 'tag'; tag: 'label' | 'graphic'; text: string; options: string; from: number; to: number }
  | { kind: 'file'; path: string; from: number; to: number }
  | { kind: 'rule'; from: number; to: number }
  | { kind: 'text'; text: string; from: number; to: number }
  | { kind: 'color'; color: string; from: number; to: number; innerFrom: number; innerTo: number }
  | { kind: 'layout'; layout: Layout; text: string; from: number; to: number }
  | { kind: 'comment'; from: number; to: number }
  | { kind: 'command'; from: number; to: number };

type TextStyle = 'italic' | 'bold' | 'mono' | 'underline' | 'smallcaps' | 'caption' | 'note' | 'link';

const LEVELS: Record<string, number> = {
  part: 1,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
  // A Beamer slide's title.
  frametitle: 3,
};
const STYLES: Record<string, TextStyle> = {
  emph: 'italic',
  textit: 'italic',
  textsl: 'italic',
  textbf: 'bold',
  texttt: 'mono',
  underline: 'underline',
  textsc: 'smallcaps',
  caption: 'caption',
  footnote: 'note',
  url: 'link',
};
type Layout = keyof typeof LAYOUTS | 'silent';

// Commands that put something on the page the source doesn't hold: each draws as its name.
const LAYOUTS = {
  maketitle: 'latex.layoutTitle',
  tableofcontents: 'latex.layoutContents',
  listoffigures: 'latex.layoutFigures',
  listoftables: 'latex.layoutTables',
  newpage: 'latex.layoutPageBreak',
  clearpage: 'latex.layoutPageBreak',
  cleardoublepage: 'latex.layoutPageBreak',
  pagebreak: 'latex.layoutPageBreak',
  printbibliography: 'latex.layoutReferences',
  bibliography: 'latex.layoutReferences',
  appendix: 'latex.layoutAppendix',
} as const;
// Commands that place what is there and print nothing: out of sight away from the cursor.
const SILENT = new Set([
  'frontmatter',
  'mainmatter',
  'backmatter',
  'centering',
  'raggedright',
  'noindent',
  'indent',
  'phantomsection',
  'smallskip',
  'medskip',
  'bigskip',
]);
const SILENT_WITH_ARGUMENT = new Set(['vspace', 'hspace', 'bibliographystyle', 'nocite', 'pagestyle', 'thispagestyle']);
// A table's horizontal rules draw as a line across it.
const RULES = new Set(['hline', 'toprule', 'midrule', 'bottomrule']);
const UNIT_COMMANDS = new Set(['si', 'unit', 'SI', 'qty', 'num']);

// Commands whose argument is another file of the project.
const FILES = new Set(['input', 'include', 'subfile', 'import']);

const CITES = new Set([
  'cite',
  'citep',
  'citet',
  'citealp',
  'citealt',
  'citeauthor',
  'citeyear',
  'parencite',
  'textcite',
  'autocite',
  'footcite',
]);
// Citations that read as part of the sentence: Lee (2021) shows, not [Lee 2021].
const TEXTUAL = new Set(['citet', 'textcite', 'citealt', 'citealp', 'citeauthor', 'citeyear']);
const REFS = new Set(['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref', 'vref']);
type ListKind = 'bullet' | 'number' | 'term' | 'reference';
const LISTS: Record<string, ListKind> = {
  itemize: 'bullet',
  enumerate: 'number',
  description: 'term',
  thebibliography: 'reference',
};
// xcolor's base colours, which every document has; other names may be defined anywhere.
const COLORS: Record<string, string> = {
  black: '#000000',
  blue: '#0000ff',
  brown: '#bf8040',
  cyan: '#00ffff',
  darkgray: '#404040',
  gray: '#808080',
  green: '#00ff00',
  lightgray: '#bfbfbf',
  lime: '#bfff00',
  magenta: '#ff00ff',
  olive: '#808000',
  orange: '#ff8000',
  pink: '#ffbfbf',
  purple: '#bf0040',
  red: '#ff0000',
  teal: '#008080',
  violet: '#800080',
  white: '#ffffff',
  yellow: '#ffff00',
};
const VERBATIM = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment', 'Verbatim', 'alltt']);
// What prose types for a sign the keyboard lacks, longest first.
const TYPED: [string, string][] = [
  ['---', '—'],
  ['--', '–'],
  ['``', '“'],
  ["''", '”'],
  ['~', '\u00a0'],
];

const cache = new WeakMap<Text, VisualItem[]>();

/** The structures of a TeX source the Document view draws, in order. */
export function visualItems(doc: Text): VisualItem[] {
  const known = cache.get(doc);
  if (known) return known;
  const items = scan(doc.toString(), mathSpans(doc));
  cache.set(doc, items);
  return items;
}

function scan(source: string, math: { from: number; to: number; text: string; block: boolean }[]): VisualItem[] {
  const items: VisualItem[] = [];
  // The lists the scan is inside, innermost last, with the items counted so far.
  const lists: { list: ListKind; count: number }[] = [];
  let next = 0;
  let index = 0;
  while (index < source.length) {
    // Formulas were found by the same scan the hover preview uses.
    while (next < math.length && math[next].to <= index) next++;
    const formula = math[next];
    if (formula && formula.from === index) {
      items.push({ kind: 'math', block: formula.block, text: formula.text, from: formula.from, to: formula.to });
      index = formula.to;
      continue;
    }
    const char = source[index];
    if (char === '%') {
      const end = lineEnd(source, index);
      items.push({ kind: 'comment', from: index, to: end });
      index = end;
      continue;
    }
    if (char !== '\\') {
      const typed = "-`'~".includes(char) ? TYPED.find(([text]) => source.startsWith(text, index)) : undefined;
      if (typed) items.push({ kind: 'text', text: typed[1], from: index, to: index + typed[0].length });
      index += typed ? typed[0].length : 1;
      continue;
    }
    const name = /^\\([A-Za-z@]+)(\*?)/.exec(source.slice(index, index + 40));
    if (!name) {
      // An escaped sign reads as the sign.
      const sign = source[index + 1];
      if (sign && '%&_#$'.includes(sign)) items.push({ kind: 'text', text: sign, from: index, to: index + 2 });
      index += 2;
      continue;
    }
    const command = name[1];
    const after = index + name[0].length;
    if (command === 'verb') {
      const delimiter = source[after];
      const close = delimiter ? source.indexOf(delimiter, after + 1) : -1;
      const end = close === -1 || close > lineEnd(source, index) ? lineEnd(source, index) : close + 1;
      items.push({ kind: 'command', from: index, to: end });
      index = end;
      continue;
    }
    if (command === 'begin' || command === 'end') {
      const environment = /^\s*\{([^{}\n]+)\}/.exec(source.slice(after, after + 60));
      const list = environment && LISTS[environment[1]];
      if (list && command === 'begin') lists.push({ list, count: 0 });
      else if (list && lists.at(-1)?.list === list) lists.pop();
      if (command === 'begin' && environment && VERBATIM.has(environment[1])) {
        const closer = `\\end{${environment[1]}}`;
        const end = source.indexOf(closer, after);
        const stop = end === -1 ? source.length : end + closer.length;
        items.push({ kind: 'command', from: index, to: stop });
        index = stop;
        continue;
      }
    }
    const reference = command === 'bibitem' && lists.at(-1)?.list === 'reference';
    if ((command === 'item' && lists.length) || reference) {
      const list = lists[lists.length - 1];
      let end = after;
      let term = '';
      // Beamer's overlay specification, \item<2->, only says on which slide the item
      // appears; it may stand before or after the label, and the item reads the same.
      const overlay = () => {
        const spec = /^\s*<[^<>\n]*>/.exec(source.slice(end, end + 100));
        if (spec) end += spec[0].length;
      };
      overlay();
      const label = /^\s*\[([^\]\n]*)\]/.exec(source.slice(end, end + 200));
      if (label) {
        term = label[1].trim();
        end += label[0].length;
        overlay();
      }
      // A reference's key is part of its marker: \bibitem{knuth} reads as [1].
      const key = reference ? /^\s*\{[^{}\n]*\}/.exec(source.slice(end, end + 200)) : null;
      if (key) end += key[0].length;
      if (source[end] === ' ') end++;
      const number = ++list.count;
      items.push({ kind: 'item', list: list.list, depth: lists.length, number, term, from: index, to: end });
      index = end;
      continue;
    }
    const brace = braceAfter(source, after);
    const close = brace === -1 ? -1 : closing(source, brace);
    if (close !== -1 && command in LEVELS) {
      items.push({
        kind: 'heading',
        level: LEVELS[command],
        from: index,
        to: close + 1,
        titleFrom: brace + 1,
        titleTo: close,
      });
      // The title's own markup is read too.
      index = brace + 1;
      continue;
    }
    if (close !== -1 && command in STYLES && !name[2]) {
      items.push({
        kind: 'style',
        style: STYLES[command],
        from: index,
        to: close + 1,
        innerFrom: brace + 1,
        innerTo: close,
      });
      // An address is no prose: its -- and ~ stay as they are.
      index = command === 'url' ? close + 1 : brace + 1;
      continue;
    }
    if (close !== -1 && command === 'href' && source[close + 1] === '{') {
      const end = closing(source, close + 1);
      if (end !== -1) {
        items.push({ kind: 'style', style: 'link', from: index, to: end + 1, innerFrom: close + 2, innerTo: end });
        index = close + 2;
        continue;
      }
    }
    if (close !== -1 && (command === 'label' || command === 'includegraphics')) {
      const text = source.slice(brace + 1, close).trim();
      if (text) {
        const tag = command === 'label' ? 'label' : 'graphic';
        items.push({ kind: 'tag', tag, text, options: source.slice(after, brace).trim(), from: index, to: close + 1 });
        index = close + 1;
        continue;
      }
    }
    if (RULES.has(command)) {
      items.push({ kind: 'rule', from: index, to: after });
      index = after;
      continue;
    }
    if (command in WORDS && !name[2]) {
      const empty = /^\{\}/.exec(source.slice(after, after + 2));
      const end = after + (empty ? 2 : 0);
      items.push({ kind: 'text', text: WORDS[command], from: index, to: end });
      index = end;
      continue;
    }
    if (close !== -1 && UNIT_COMMANDS.has(command)) {
      const first = source.slice(brace + 1, close).trim();
      const pair = command === 'SI' || command === 'qty';
      const second = pair ? braceAfter(source, close + 1) : -1;
      const secondClose = second === -1 ? -1 : closing(source, second);
      const unit =
        command === 'num' ? '' : unitText(pair ? source.slice(second + 1, Math.max(secondClose, second)) : first);
      const number = pair || command === 'num' ? numberText(first) : '';
      const valid = number !== null && (command === 'num' || (unit !== null && (!pair || secondClose !== -1)));
      if (valid) {
        const text = [number, unit].filter(Boolean).join('\u2009');
        const end = pair ? secondClose + 1 : close + 1;
        items.push({ kind: 'text', text, from: index, to: end });
        index = end;
        continue;
      }
    }
    if (close !== -1 && command === 'textcolor') {
      const color = COLORS[source.slice(brace + 1, close).trim()];
      const inner = color ? braceAfter(source, close + 1) : -1;
      const innerClose = inner === -1 ? -1 : closing(source, inner);
      if (innerClose !== -1) {
        items.push({
          kind: 'color',
          color,
          from: index,
          to: innerClose + 1,
          innerFrom: inner + 1,
          innerTo: innerClose,
        });
        index = inner + 1;
        continue;
      }
    }
    if (close !== -1 && FILES.has(command)) {
      const path = source.slice(brace + 1, close).trim();
      if (path) {
        items.push({ kind: 'file', path, from: index, to: close + 1 });
        index = close + 1;
        continue;
      }
    }
    if (close !== -1 && command === 'bibliography') {
      const text = source.slice(brace + 1, close).trim();
      items.push({ kind: 'layout', layout: 'bibliography', text, from: index, to: close + 1 });
      index = close + 1;
      continue;
    }
    if (SILENT.has(command) || (close !== -1 && SILENT_WITH_ARGUMENT.has(command))) {
      const end = SILENT.has(command) ? after : close + 1;
      items.push({ kind: 'layout', layout: 'silent', text: '', from: index, to: end });
      index = end;
      continue;
    }
    if (command in LAYOUTS && command !== 'bibliography') {
      items.push({ kind: 'layout', layout: command as Layout, text: '', from: index, to: after });
      index = after;
      continue;
    }
    if (close !== -1 && (CITES.has(command) || REFS.has(command))) {
      const keys = source
        .slice(brace + 1, close)
        .split(',')
        .map(key => key.trim())
        .filter(Boolean);
      if (keys.length) {
        items.push({ kind: CITES.has(command) ? 'cite' : 'ref', command, keys, from: index, to: close + 1 });
        index = close + 1;
        continue;
      }
    }
    // An environment's edges draw as its name: \begin{figure}[t] as one piece.
    if (command === 'begin' || command === 'end') {
      const environment = /^\s*\{([^{}\n]*)\}(?:\[([^\]\n]*)\])?/.exec(source.slice(after, after + 120));
      if (environment) {
        let end = after + environment[0].length;
        const name = environment[1].trim();
        const title = environment[2]?.trim() ?? '';
        // A width or a placement belongs to the edge: \begin{minipage}{0.4\textwidth}.
        if (command === 'begin' && SIZED.has(name))
          while (source[end] === '{') {
            const close = closing(source, end);
            if (close === -1) break;
            end = close + 1;
          }
        if (command === 'begin' && TABULARS.has(name)) tabular(source, name, end, index, items);
        items.push({ kind: 'env', edge: command, name, title, from: index, to: end });
        index = end;
        // A Beamer slide's title, \begin{frame}{Title}, reads as its title, in bold.
        const slide =
          command === 'begin' && name === 'frame' ? /^\{([^{}\n]*)\}/.exec(source.slice(end, end + 200)) : null;
        if (slide) {
          const close = end + slide[0].length;
          items.push({ kind: 'style', style: 'bold', from: end, to: close, innerFrom: end + 1, innerTo: close - 1 });
          index = close;
        }
        continue;
      }
    }
    // Any other command keeps its source, drawn as code.
    items.push({ kind: 'command', from: index, to: after });
    index = after;
  }
  return items;
}

/** Adds a table item when the tabular that starts at `from` can be read with certainty. */
function tabular(source: string, name: string, after: number, from: number, items: VisualItem[]): void {
  let index = after;
  // tabular* and tabularx take a width first, then the column specification.
  if (name !== 'tabular') index = skipGroup(source, index);
  const spec = braceAfter(source, index);
  const specClose = spec === -1 ? -1 : closing(source, spec);
  if (specClose === -1) return;
  const closer = `\\end{${name}}`;
  const end = source.indexOf(closer, specClose);
  if (end === -1) return;
  const table = parseTabular(source.slice(spec + 1, specClose), source.slice(specClose + 1, end));
  if (table) items.push({ kind: 'table', table, from, to: end + closer.length });
}

function skipGroup(source: string, index: number): number {
  const open = braceAfter(source, index);
  const close = open === -1 ? -1 : closing(source, open);
  return close === -1 ? index : close + 1;
}

// Environments that print a name of their own, besides the theorems the preamble defines.
const NAMED: Record<string, string> = { proof: 'Proof', abstract: 'Abstract' };
// Environments that float with a caption: the cursor anywhere in one shows its commands.
const FIGURES = /^(?:figure|wrapfigure|subfigure|sidewaysfigure|SCfigure|marginfigure)\*?$/;
const TABLES = /^(?:table|wraptable|subtable|sidewaystable|longtable|margintable)\*?$/;
// Environments that only place what they hold, so their edges print nothing. Any other
// environment keeps its name in view: what it prints isn't known here.
const PLACING = new Set([
  'document',
  'itemize',
  'enumerate',
  'description',
  'thebibliography',
  'center',
  'flushleft',
  'flushright',
  'quote',
  'quotation',
  'verse',
  'minipage',
  'subequations',
  'appendices',
]);
// Environments that take a width or a placement in braces.
const SIZED = new Set(['minipage', 'wrapfigure', 'wraptable', 'subfigure', 'subtable', 'thebibliography']);
// Environments whose lines are set in from the margins, and how each line is drawn.
const INSET: Record<string, string> = {
  abstract: 'cm-tex-abstract',
  quote: 'cm-tex-quote',
  quotation: 'cm-tex-quote',
  verse: 'cm-tex-quote',
  center: 'cm-tex-center',
};
const theoremCache = new WeakMap<Text, Map<string, string>>();

/** The theorem environments a document defines with \newtheorem, and the names they print. */
export function theoremNames(doc: Text): Map<string, string> {
  const known = theoremCache.get(doc);
  if (known) return known;
  const names = new Map<string, string>();
  for (const found of doc.toString().matchAll(/\\newtheorem\*?\s*\{([^{}]+)\}\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g))
    names.set(found[1].trim(), found[2].trim());
  theoremCache.set(doc, names);
  return names;
}

/** Whether the writer has put the cursor anywhere yet. A file opens with the cursor at its
 * start, or where a main file's text starts, where nobody placed it, so the opening heading
 * or title reads as typeset until the writer clicks, moves or types; a cursor put anywhere
 * else counts as placed. */
const engaged = StateField.define<boolean>({
  create: ({ doc, selection: { main, ranges } }) =>
    ranges.length > 1 || (main.head > 0 && (!main.empty || main.head !== bodyStart(doc))),
  update: (value, transaction) =>
    value || transaction.docChanged || (!!transaction.selection && !!transaction.annotation(Transaction.userEvent)),
});

/** Whether the selection touches a structure, so its source shows for editing. */
function touched(state: EditorState, from: number, to: number): boolean {
  if (state.field(engaged, false) === false) return false;
  return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

/** The preamble of a main file, up to the end of its `\begin{document}` line; null when
 * something else shares that line, or there is none. */
function preambleEnd(doc: Text): number | null {
  const begin = visualItems(doc).find(item => item.kind === 'env' && item.edge === 'begin' && item.name === 'document');
  if (!begin) return null;
  const line = doc.lineAt(begin.from);
  return line.text.trim() === doc.sliceString(begin.from, begin.to) ? line.to : null;
}

/** Where the text of a main file starts, for a cursor that stood at its very beginning. */
export function bodyStart(doc: Text): number {
  const end = preambleEnd(doc);
  return end === null ? 0 : Math.min(end + 1, doc.length);
}

class LabelWidget extends WidgetType {
  readonly kind: string;
  readonly text: string;
  readonly title: string;
  constructor(kind: string, text: string, title = '') {
    super();
    this.kind = kind;
    this.text = text;
    this.title = title;
  }
  override eq(other: LabelWidget): boolean {
    return other.kind === this.kind && other.text === this.text && other.title === this.title;
  }
  toDOM(): HTMLElement {
    const label = document.createElement('span');
    label.className = `cm-tex-label cm-tex-${this.kind}`;
    label.textContent = this.text;
    if (this.title) label.title = this.title;
    return label;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class FormulaWidget extends WidgetType {
  readonly text: string;
  readonly block: boolean;
  readonly macros: Record<string, string>;
  readonly dark: boolean;
  /** The number the last compile gave it, printed at the margin. */
  readonly number: string;
  constructor(text: string, block: boolean, macros: Record<string, string>, dark: boolean, number = '') {
    super();
    this.text = text;
    this.block = block;
    this.macros = macros;
    this.dark = dark;
    this.number = number;
  }
  override eq(other: FormulaWidget): boolean {
    return (
      other.text === this.text &&
      other.number === this.number &&
      other.block === this.block &&
      other.dark === this.dark &&
      sameMacros(other.macros, this.macros)
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const element = document.createElement(this.block ? 'div' : 'span');
    element.className = this.block ? 'cm-tex-formula cm-tex-formula-block' : 'cm-tex-formula';
    // Typesetting may finish later and replaces what its element holds, so the number
    // stands beside it.
    const formula = this.number ? document.createElement('div') : element;
    typeset(formula, { text: this.text, block: this.block, dark: this.dark, macros: this.macros }, view);
    if (this.number) {
      const number = document.createElement('span');
      number.className = 'cm-tex-equation-number';
      number.textContent = `(${this.number})`;
      element.append(formula, number);
    }
    return element;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** A BibTeX author's surname, from `Lee, Ann` or `Ann Lee`. */
function surname(author: string): string {
  // A braced name is an organisation, kept whole: {World Health Organization}.
  const whole = /^\s*\{([^{}]*)\}\s*$/.exec(author);
  if (whole) return whole[1].trim();
  const first = author.replace(/[{}]/g, '').trim();
  return first.includes(',') ? first.split(',')[0].trim() : (first.split(/\s+/).at(-1) ?? first);
}

/** A citation as a reader of the paper sees it: `Smith et al. 2020`, or the key when the
 * project's .bib does not have it. */
export function citationLabel(keys: string[], symbols: LatexSymbols | undefined, locale: Locale): string {
  return keys
    .map(key => {
      const entry = symbols?.entries?.find(candidate => candidate.key === key);
      if (!entry?.author) return key;
      // The project's entries arrive already short (`Child et al.`, `Knuth & Lamport`);
      // only a BibTeX name list is shortened here.
      const short = /^(.+?)\s+et al\.$/.exec(entry.author.trim());
      if (short || (!/\s+and\s+/.test(entry.author) && entry.author.includes(' & '))) {
        const who = short
          ? tFor(locale, 'latex.citeEtAl', { name: short[1].replace(/[{}]/g, '') })
          : entry.author.replace(/[{}]/g, '').trim();
        return entry.year ? `${who} ${entry.year}` : who;
      }
      const authors = entry.author.split(/\s+and\s+/);
      const name = surname(authors[0]);
      const who =
        authors.length > 2
          ? tFor(locale, 'latex.citeEtAl', { name })
          : authors.length === 2
            ? `${name} & ${surname(authors[1])}`
            : name;
      return entry.year ? `${who} ${entry.year}` : who;
    })
    .join('; ');
}

/** A cross-reference as the PDF prints it, from the last compile's numbers: \ref reads 3.1
 * and \eqref (3.1), and \autoref and \cref add the kind, Table 3.1. A label the compile
 * hasn't numbered reads by what it names: `fig:arch` as Figure arch. */
export function referenceLabel(
  keys: string[],
  locale: Locale,
  numbers: Record<string, string> = {},
  command = 'ref',
): string {
  const kinds = {
    fig: 'latex.refFigure',
    tab: 'latex.refTable',
    eq: 'latex.refEquation',
    sec: 'latex.refSection',
  } as const;
  return keys
    .map(key => {
      const [prefix, ...rest] = key.split(':');
      const kind = kinds[prefix as keyof typeof kinds];
      const number = Object.hasOwn(numbers, key) ? numbers[key] : undefined;
      if (number !== undefined) {
        if (command === 'eqref') return `(${number})`;
        if (/^(?:autoref|cref|Cref)$/.test(command) && kind) return tFor(locale, kind, { name: number });
        if (command !== 'pageref') return number;
      }
      return kind && rest.length ? tFor(locale, kind, { name: rest.join(':') }) : key;
    })
    .join(', ');
}

/** Opens a project file by its path from the project's folder. */
const visualOpen = Facet.define<(path: string) => void, (path: string) => void>({
  combine: values => values[0] ?? (() => {}),
});

/** The file `\input{path}` reads: TeX adds `.tex` to a name without an extension. */
export function inputFile(path: string): string {
  const file = path.trim().replace(/^\.\//, '');
  return /\.[A-Za-z0-9]+$/.test(file.split('/').at(-1) ?? '') ? file : `${file}.tex`;
}

/** The project's labels and citations, as the last compile and the .bib files give them. */
export const visualSymbols = Facet.define<() => LatexSymbols | undefined, () => LatexSymbols | undefined>({
  combine: values => values[0] ?? (() => undefined),
});

/** Which item ends the environment each `\begin` item starts, by their places in the list. */
function environmentEnds(items: VisualItem[]): Map<number, number> {
  const ends = new Map<number, number>();
  const open: { name: string; index: number }[] = [];
  for (const [index, item] of items.entries()) {
    if (item.kind !== 'env') continue;
    if (item.edge === 'begin') open.push({ name: item.name, index });
    else {
      const at = open.map(entry => entry.name).lastIndexOf(item.name);
      if (at !== -1) ends.set(open.splice(at)[0].index, index);
    }
  }
  return ends;
}

const hidden = Decoration.replace({});
const hiddenLine = Decoration.replace({ block: true });
const codeLine = Decoration.line({ class: 'cm-tex-code' });
const marks: Record<string, Decoration> = {
  italic: Decoration.mark({ class: 'cm-tex-italic' }),
  bold: Decoration.mark({ class: 'cm-tex-bold' }),
  mono: Decoration.mark({ class: 'cm-tex-mono' }),
  underline: Decoration.mark({ class: 'cm-tex-underline' }),
  smallcaps: Decoration.mark({ class: 'cm-tex-smallcaps' }),
  comment: Decoration.mark({ class: 'cm-tex-comment' }),
  command: Decoration.mark({ class: 'cm-tex-command' }),
  title: Decoration.mark({ class: 'cm-tex-title' }),
  caption: Decoration.mark({ class: 'cm-tex-caption' }),
  note: Decoration.mark({ class: 'cm-tex-note' }),
  link: Decoration.mark({ class: 'cm-tex-link' }),
};

/** The decorations that draw the Document view for the current selection. */
export function visualDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const found: Range<Decoration>[] = [];
  const dark = state.facet(EditorView.darkTheme);
  let macros: Record<string, string> | undefined;
  const locale = state.facet(localeFacet);
  const symbols = state.facet(visualSymbols)();
  const preamble = preambleText(state);
  const theorems = preamble ? new Map([...theoremNames(preamble), ...theoremNames(doc)]) : theoremNames(doc);
  const numbers = symbols?.numbers ?? {};
  const numberOf = (label: string) => (Object.hasOwn(numbers, label) ? numbers[label] : '');
  const items = visualItems(doc);
  // The environments around the item being drawn, innermost last.
  const around: { name: string; item: number; line: number; open: boolean; label: string }[] = [];
  const ends = environmentEnds(items);
  // A block drawn whole covers the structures inside it.
  let covered = -1;
  // The heading the cursor is on shows the \label written under it too.
  let headingLine = -1;

  /** Draws a command that prints nothing: gone with its line, or back at the cursor. */
  const scaffold = (from: number, to: number, open: boolean) => {
    if (open) {
      found.push(marks.command.range(from, to));
      return;
    }
    const line = doc.lineAt(from);
    if (to <= line.to && !(line.text.slice(0, from - line.from) + line.text.slice(to - line.from)).trim())
      found.push(hiddenLine.range(line.from, line.to));
    else found.push(hidden.range(from, to));
  };

  const setup = preambleEnd(doc);
  if (setup !== null) {
    covered = setup + 1;
    if (touched(state, 0, setup)) {
      // Setup is code, so it reads as code while it is open.
      for (let at = 0; at <= setup; at = doc.lineAt(at).to + 1) found.push(codeLine.range(at));
    } else {
      const widget = new PreambleWidget(tFor(locale, 'latex.preamble'));
      found.push(Decoration.replace({ widget, block: true }).range(0, setup));
    }
  }

  for (const [index, item] of items.entries()) {
    if (item.from < covered) continue;
    const open = touched(state, item.from, item.to);
    switch (item.kind) {
      case 'table': {
        const start = doc.lineAt(item.from);
        const end = doc.lineAt(item.to);
        const alone = !start.text.slice(0, item.from - start.from).trim() && !end.text.slice(item.to - end.from).trim();
        if (open || !alone) break;
        macros ??= documentMacros(state);
        const widget = new TableWidget(doc.sliceString(item.from, item.to), item.table, macros, dark);
        found.push(Decoration.replace({ widget, block: true }).range(start.from, end.to));
        covered = end.to;
        break;
      }
      case 'heading': {
        const line = doc.lineAt(item.from);
        found.push(Decoration.line({ class: `cm-tex-heading cm-tex-h${item.level}` }).range(line.from));
        if (item.titleTo > item.titleFrom) found.push(marks.title.range(item.titleFrom, item.titleTo));
        if (!open) {
          found.push(hidden.range(item.from, item.titleFrom));
          found.push(hidden.range(item.titleTo, item.to));
        } else headingLine = line.number;
        break;
      }
      case 'style':
        if (item.style === 'caption') {
          const float = around.filter(entry => FIGURES.test(entry.name) || TABLES.test(entry.name)).at(-1);
          const line = doc.lineAt(item.from);
          if (float) found.push(Decoration.line({ class: 'cm-tex-caption-line' }).range(line.from));
          if (float && !open && item.innerFrom > item.from) {
            // A caption prints what it captions: Table 2. The number is the last compile's.
            const kind = TABLES.test(float.name) ? 'latex.refTable' : 'latex.refFigure';
            const name = tFor(locale, kind, { name: numberOf(float.label) }).trim();
            found.push(
              Decoration.replace({ widget: new LabelWidget('caption-kind', `${name}.`) }).range(
                item.from,
                item.innerFrom,
              ),
            );
            found.push(hidden.range(item.innerTo, item.to));
            if (item.innerTo > item.innerFrom) found.push(marks.caption.range(item.innerFrom, item.innerTo));
            break;
          }
        }
        if (item.style === 'note' && !open) {
          // A footnote stands where its mark prints, set apart from the sentence.
          found.push(
            Decoration.replace({ widget: new LabelWidget('note-mark', '[') }).range(item.from, item.innerFrom),
          );
          found.push(Decoration.replace({ widget: new LabelWidget('note-mark', ']') }).range(item.innerTo, item.to));
          if (item.innerTo > item.innerFrom) found.push(marks.note.range(item.innerFrom, item.innerTo));
          break;
        }
        if (item.innerTo > item.innerFrom) found.push(marks[item.style].range(item.innerFrom, item.innerTo));
        if (!open) {
          found.push(hidden.range(item.from, item.innerFrom));
          found.push(hidden.range(item.innerTo, item.to));
        }
        break;
      case 'cite':
      case 'ref': {
        if (open) {
          found.push(marks.command.range(item.from, item.to));
          break;
        }
        const text =
          item.kind === 'cite'
            ? citationLabel(item.keys, symbols, locale)
            : referenceLabel(item.keys, locale, symbols?.numbers, item.command);
        const kinds: string[] = [item.kind];
        if (item.kind === 'cite' && !TEXTUAL.has(item.command)) kinds.push('cm-tex-bracketed');
        const { kind } = item;
        if (item.keys.some(key => undefinedKey(doc, symbols, kind, key))) kinds.push('cm-tex-undefined');
        const widget = new LabelWidget(kinds.join(' '), text, item.keys.join(', '));
        found.push(Decoration.replace({ widget }).range(item.from, item.to));
        break;
      }
      case 'item': {
        const line = doc.lineAt(item.from);
        const style = `padding-left: ${1.6 * item.depth}em`;
        found.push(Decoration.line({ class: 'cm-tex-item', attributes: { style } }).range(line.from));
        if (open) {
          found.push(marks.command.range(item.from, item.to));
          break;
        }
        const text =
          item.list === 'bullet'
            ? '•'
            : item.list === 'number'
              ? `${item.number}.`
              : item.list === 'reference'
                ? `[${item.term || item.number}]`
                : item.term;
        // The source's own indentation goes too: the list's depth sets the item in.
        const from = line.text.slice(0, item.from - line.from).trim() ? item.from : line.from;
        found.push(Decoration.replace({ widget: new LabelWidget(`item-${item.list}`, text) }).range(from, item.to));
        break;
      }
      case 'math': {
        if (open || !item.text.trim()) break;
        macros ??= documentMacros(state);
        const start = doc.lineAt(item.from);
        const end = doc.lineAt(item.to);
        // A display formula on lines of its own is drawn as a block in their place.
        const ownLines =
          item.block &&
          !start.text.slice(0, item.from - start.from).trim() &&
          !end.text.slice(item.to - end.from).trim();
        const labels = item.block ? [...doc.sliceString(item.from, item.to).matchAll(/\\label\s*\{([^{}]+)\}/g)] : [];
        const number = labels.length === 1 ? numberOf(labels[0][1].trim()) : '';
        const widget = new FormulaWidget(item.text, item.block, macros, dark, number);
        found.push(
          ownLines
            ? Decoration.replace({ widget, block: true }).range(start.from, end.to)
            : Decoration.replace({ widget }).range(item.from, item.to),
        );
        break;
      }
      case 'env': {
        const line = doc.lineAt(item.from);
        const floats = FIGURES.test(item.name) || TABLES.test(item.name);
        let shown = open;
        if (item.edge === 'begin') {
          const end = ends.get(index);
          if (floats && end !== undefined) shown = touched(state, item.from, items[end].to);
          // The last label is the float's own: its subfigures' come before it.
          const label = floats
            ? items
                .slice(index, end)
                .filter(inner => inner.kind === 'tag' && inner.tag === 'label')
                .at(-1)
            : null;
          around.push({
            name: item.name,
            item: index,
            line: line.number,
            open: floats && shown,
            label: label?.kind === 'tag' ? label.text : '',
          });
        } else {
          const at = around.findIndex(entry => ends.get(entry.item) === index);
          if (at !== -1) {
            const begun = around[at];
            shown ||= begun.open;
            const inset = INSET[item.name];
            if (inset)
              for (let number = begun.line + 1; number < line.number; number++)
                found.push(Decoration.line({ class: inset }).range(doc.line(number).from));
            around.splice(at);
          }
        }
        const named = theorems.get(item.name) ?? NAMED[item.name];
        // A table reached here isn't drawn, so all of its source shows.
        if (TABULARS.has(item.name)) found.push(marks.command.range(item.from, item.to));
        else if (item.edge === 'end') {
          if (item.name === 'proof' && !shown)
            found.push(Decoration.replace({ widget: new LabelWidget('qed', '∎') }).range(item.from, item.to));
          else scaffold(item.from, item.to, shown);
        } else if (named !== undefined && !shown) {
          const text = item.name === 'abstract' ? named : `${named}${item.title ? ` (${item.title})` : ''}.`;
          if (item.name === 'abstract') found.push(Decoration.line({ class: 'cm-tex-center' }).range(line.from));
          found.push(Decoration.replace({ widget: new LabelWidget('named', text) }).range(item.from, item.to));
        } else if (floats || PLACING.has(item.name) || shown) scaffold(item.from, item.to, shown);
        else found.push(Decoration.replace({ widget: new LabelWidget('env', item.name) }).range(item.from, item.to));
        break;
      }
      case 'tag': {
        const line = doc.lineAt(item.from);
        const alone = !(line.text.slice(0, item.from - line.from) + line.text.slice(item.to - line.from)).trim();
        if (item.tag === 'label')
          scaffold(
            item.from,
            item.to,
            open || around.some(entry => entry.open) || line.number === headingLine || line.number === headingLine + 1,
          );
        else if (open) found.push(marks.command.range(item.from, item.to));
        else if (alone) {
          // A figure's image alone on its line draws in its place.
          const folders = preamble ? [...graphicsPaths(preamble), ...graphicsPaths(doc)] : graphicsPaths(doc);
          const candidates = graphicCandidates(item.text, folders, mainFolder(symbols?.current));
          const widget = new GraphicWidget(item.text, candidates, graphicWidth(item.options));
          found.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
        } else
          found.push(
            Decoration.replace({ widget: new LabelWidget('graphic', item.text, item.text) }).range(item.from, item.to),
          );
        break;
      }
      case 'rule': {
        if (open) {
          found.push(marks.command.range(item.from, item.to));
          break;
        }
        const line = doc.lineAt(item.from);
        if (!(line.text.slice(0, item.from - line.from) + line.text.slice(item.to - line.from)).trim())
          found.push(Decoration.line({ class: 'cm-tex-rule' }).range(line.from));
        found.push(hidden.range(item.from, item.to));
        break;
      }
      case 'text':
        if (open) found.push(marks.command.range(item.from, item.to));
        else
          found.push(
            Decoration.replace({
              widget: new LabelWidget('plain', item.text, doc.sliceString(item.from, item.to)),
            }).range(item.from, item.to),
          );
        break;
      case 'color':
        if (item.innerTo > item.innerFrom)
          found.push(
            Decoration.mark({ attributes: { style: `color: ${item.color}` } }).range(item.innerFrom, item.innerTo),
          );
        if (!open) {
          found.push(hidden.range(item.from, item.innerFrom));
          found.push(hidden.range(item.innerTo, item.to));
        }
        break;
      case 'file':
        if (open) found.push(marks.command.range(item.from, item.to));
        else {
          const file = inputFile(item.path);
          const read = symbols?.included?.find(candidate => candidate.path === file);
          const hint = tFor(locale, 'latex.openFile', { file: item.path });
          const widget = new FileWidget(item.path, read ? fileTitle(read) : null, hint);
          found.push(Decoration.replace({ widget }).range(item.from, item.to));
        }
        break;
      case 'layout': {
        if (item.layout === 'silent') {
          scaffold(item.from, item.to, open || around.some(entry => entry.open));
          break;
        }
        if (open) {
          found.push(marks.command.range(item.from, item.to));
          break;
        }
        const line = doc.lineAt(item.from);
        if (item.layout === 'maketitle' && line.text.trim() === '\\maketitle') {
          // The title may be set in the main file while a chapter prints it.
          const own = titleBlock(doc.sliceString(0, item.from), true);
          const block = own.title || !preamble ? own : titleBlock(preamble.toString(), false);
          if (block.title || block.authors.length) {
            const widget = new TitleWidget(block);
            found.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
            break;
          }
        }
        const text = tFor(locale, LAYOUTS[item.layout]);
        const references = item.layout === 'bibliography' || item.layout === 'printbibliography';
        if (references) found.push(Decoration.line({ class: 'cm-tex-heading cm-tex-h2' }).range(line.from));
        const title = item.layout === 'bibliography' ? item.text : doc.sliceString(item.from, item.to);
        const widget = new LabelWidget(references ? 'plain' : 'layout', text, title);
        found.push(Decoration.replace({ widget }).range(item.from, item.to));
        break;
      }
      case 'comment':
        found.push(marks.comment.range(item.from, item.to));
        break;
      case 'command':
        if (item.to > item.from) found.push(marks.command.range(item.from, item.to));
        break;
    }
  }
  return Decoration.set(found, true);
}

const field = StateField.define<DecorationSet>({
  create: visualDecorations,
  update(value, transaction) {
    const relabel = transaction.effects.some(effect => effect.is(symbolsChanged));
    return transaction.docChanged || transaction.selection || relabel ? visualDecorations(transaction.state) : value;
  },
  provide: own => EditorView.decorations.from(own),
});

const theme = EditorView.baseTheme({
  // The page: prose at Markdown's size in a text face, in a column, without line numbers.
  // Commands left as source stay code (below).
  '& > .cm-scroller > .cm-content.cm-tex-document': {
    fontFamily: 'var(--lino-prose-font, -apple-system, BlinkMacSystemFont, system-ui, sans-serif)',
    fontSize: 'var(--lino-prose-size, inherit)',
    maxWidth: '42em',
    margin: '0 auto',
    padding: '40px 32px max(120px, 35vh)',
  },
  '&.cm-tex-page > .cm-scroller > .cm-gutters': { display: 'none' },
  // A page has no current line; the cursor shows the place.
  '&.cm-tex-page > .cm-scroller > .cm-content .cm-activeLine': { background: 'transparent' },
  '.cm-tex-code': {
    fontFamily: 'var(--code-font, ui-monospace, monospace)',
    fontSize: '0.84em',
  },
  '.cm-tex-preamble': { fontSize: '0.78em', color: 'var(--ot-muted)', paddingBottom: '0.6em' },
  '.cm-tex-preamble span': { cursor: 'pointer' },
  '.cm-tex-preamble span::before': { content: '"›"', display: 'inline-block', width: '0.9em' },
  '.cm-tex-preamble span:hover': { color: 'var(--ot-text)' },
  '.cm-tex-titleblock': { textAlign: 'center', padding: '1.2em 0 1.4em', lineHeight: '1.4' },
  '.cm-tex-titleblock [data-at]': { cursor: 'text' },
  '.cm-tex-maintitle': { fontSize: '1.7em', lineHeight: '1.25', color: 'var(--ot-heading)', textWrap: 'balance' },
  '.cm-tex-authors': {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: '0.5em 2.4em',
    marginTop: '0.9em',
  },
  '.cm-tex-affiliation, .cm-tex-date': { fontSize: '0.88em', color: 'var(--ot-muted)' },
  '.cm-tex-date': { marginTop: '0.8em' },
  '.cm-tex-heading': { fontWeight: '650', lineHeight: '1.35', color: 'var(--ot-heading)' },
  // Spacing names .cm-line too: the editor theme sets a line's own padding to nothing.
  '.cm-line.cm-tex-h1': { fontSize: '1.6em', paddingTop: '0.7em' },
  '.cm-line.cm-tex-h2': { fontSize: '1.32em', paddingTop: '0.7em' },
  '.cm-line.cm-tex-h3': { fontSize: '1.12em', paddingTop: '0.5em' },
  '.cm-tex-h4, .cm-tex-h5, .cm-tex-h6': { fontSize: '1.05em' },
  '.cm-tex-italic': { fontStyle: 'italic' },
  '.cm-tex-bold': { fontWeight: '650' },
  '.cm-tex-mono': { fontFamily: 'var(--code-font, ui-monospace, monospace)', fontSize: '0.92em' },
  '.cm-tex-underline': { textDecoration: 'underline' },
  '.cm-tex-smallcaps': { fontVariant: 'small-caps' },
  '.cm-tex-comment': { opacity: '0.55', fontStyle: 'italic' },
  '.cm-tex-command': {
    fontFamily: 'var(--code-font, ui-monospace, monospace)',
    fontSize: '0.86em',
    opacity: '0.62',
  },
  // What a structure prints is text, so it carries no box; only what can be followed has colour.
  '.cm-tex-label': { cursor: 'text' },
  '.cm-tex-cite, .cm-tex-ref, .cm-tex-link': { color: 'var(--ot-link)' },
  '.cm-tex-bracketed::before': { content: '"["' },
  '.cm-tex-bracketed::after': { content: '"]"' },
  // One the project doesn't have prints as [?], so it stands out before it does.
  '.cm-tex-undefined': { color: 'var(--ot-error)', textDecoration: 'underline wavy 1px', textUnderlineOffset: '3px' },
  '.cm-line.cm-tex-caption-line': { textAlign: 'center', fontSize: '0.92em', paddingTop: '0.3em' },
  '.cm-tex-caption-kind': { fontWeight: '650', marginRight: '0.4em' },
  '.cm-tex-note': { fontSize: '0.88em', color: 'var(--ot-muted)' },
  '.cm-tex-note-mark, .cm-tex-env, .cm-tex-graphic, .cm-tex-layout': {
    fontSize: '0.84em',
    color: 'var(--ot-muted)',
  },
  '.cm-tex-named': { fontWeight: '650' },
  '.cm-tex-center': { textAlign: 'center' },
  '.cm-line.cm-tex-abstract': { fontSize: '0.94em', padding: '0 2.4em' },
  '.cm-line.cm-tex-quote': { padding: '0 1.8em' },
  '.cm-tex-rule': { fontSize: '0.4em', lineHeight: '1', boxShadow: 'inset 0 -1px currentColor', opacity: '0.5' },
  '.cm-tex-file': { display: 'inline-block', cursor: 'pointer' },
  '.cm-tex-file-h1, .cm-tex-file-h2, .cm-tex-file-h3': { paddingTop: '0.7em' },
  '.cm-tex-file-title': { color: 'var(--ot-heading)', fontWeight: '650', fontSize: '1.12em', marginRight: '0.6em' },
  '.cm-tex-file-h1 .cm-tex-file-title': { fontSize: '1.6em' },
  '.cm-tex-file-h2 .cm-tex-file-title': { fontSize: '1.32em' },
  '.cm-tex-file-name': { fontSize: '0.84em', color: 'var(--ot-muted)' },
  '.cm-tex-file:hover .cm-tex-file-name': { color: 'var(--ot-link)', textDecoration: 'underline' },
  '.cm-tex-item': { textIndent: '-1.3em' },
  '.cm-tex-item-bullet, .cm-tex-item-number, .cm-tex-item-reference': {
    display: 'inline-block',
    minWidth: '1.3em',
    textIndent: '0',
  },
  '.cm-tex-item-term': { marginRight: '0.4em', fontWeight: '650' },
  '.cm-tex-graphic-block': { textAlign: 'center', padding: '0.4em 0' },
  '.cm-tex-graphic-block img': { maxWidth: '100%', maxHeight: '420px', objectFit: 'contain' },
  '.cm-tex-table': { padding: '0.5em 0', overflowX: 'auto' },
  '.cm-tex-table table': { borderCollapse: 'collapse', margin: '0 auto', fontSize: '0.94em' },
  '.cm-tex-table td': { padding: '2px 10px', verticalAlign: 'baseline' },
  '.cm-tex-qed': { float: 'right' },
  '.cm-tex-formula-block': { display: 'block', position: 'relative', textAlign: 'center', padding: '0.4em 0' },
  '.cm-tex-equation-number': { position: 'absolute', right: '0', top: '50%', transform: 'translateY(-50%)' },
  '.cm-tex-formula-pending': {
    fontFamily: 'var(--code-font, ui-monospace, monospace)',
    fontSize: '0.84em',
    color: 'var(--ot-muted)',
  },
  '.cm-tex-formula-block.cm-tex-formula-pending, .cm-tex-formula-block .cm-tex-formula-pending': {
    whiteSpace: 'pre-wrap',
    textAlign: 'left',
  },
  '.cm-tex-formula-error': { color: 'var(--ot-error)' },
});

/** The Document view of a TeX source, for a compartment the editor switches; `symbols`
 * names citations by their authors and years. */
export function latexVisual(
  symbols: () => LatexSymbols | undefined = () => undefined,
  open: (path: string) => void = () => {},
): Extension {
  return [
    visualSymbols.of(symbols),
    visualOpen.of(open),
    engaged,
    field,
    theme,
    EditorView.editorAttributes.of({ class: 'cm-tex-page' }),
    EditorView.contentAttributes.of({ class: 'cm-tex-document' }),
    // An included file's label reads as a link, so a click opens the file; its source
    // is a click beside it, or the arrow keys, away.
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || event.shiftKey || event.altKey) return false;
        const target = event.target instanceof Element ? event.target : null;
        // A line of the title, or the closed preamble, goes to where it is written.
        const at = target?.closest<HTMLElement>('.cm-content [data-at]')?.dataset.at;
        if (at !== undefined) {
          event.preventDefault();
          view.dispatch({
            selection: { anchor: Math.min(Number(at), view.state.doc.length) },
            scrollIntoView: true,
            userEvent: 'select.pointer',
          });
          view.focus();
          return true;
        }
        const path = target?.closest<HTMLElement>('.cm-tex-file')?.dataset.path;
        if (!path) return false;
        event.preventDefault();
        view.state.facet(visualOpen)(inputFile(path));
        return true;
      },
    }),
  ];
}
