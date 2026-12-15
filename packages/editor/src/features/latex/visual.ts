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
import { symbolsChanged } from './references.ts';

// The Document view of a TeX file: the source stays exactly as it is on disk, and the view
// draws its common structures the way a reader of the PDF sees them. Section titles read as
// headings, \emph and \textbf as italic and bold, formulas typeset, and citations and
// cross-references as small labels. Every other command keeps its source, drawn quietly as
// code, so nothing is guessed at. Putting the cursor on a structure shows its source again
// for editing. Nothing here changes the text: it only decorates it.

export type VisualItem =
  | { kind: 'heading'; level: number; from: number; to: number; titleFrom: number; titleTo: number }
  | { kind: 'style'; style: TextStyle; from: number; to: number; innerFrom: number; innerTo: number }
  | { kind: 'cite' | 'ref'; command: string; keys: string[]; from: number; to: number }
  | { kind: 'math'; block: boolean; text: string; from: number; to: number }
  | { kind: 'item'; list: ListKind; number: number; term: string; from: number; to: number }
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
type Layout = keyof typeof LAYOUTS | 'space';

// Layout commands with a plain name: each draws as a quiet label, so the page's shape stays in view.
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
  frontmatter: 'latex.layoutFrontMatter',
  mainmatter: 'latex.layoutMainMatter',
  backmatter: 'latex.layoutBackMatter',
  centering: 'latex.layoutCentered',
  noindent: 'latex.layoutNoIndent',
} as const;
// A table's horizontal rules draw as a line across it.
const RULES = new Set(['hline', 'toprule', 'midrule', 'bottomrule']);
const UNIT_COMMANDS = new Set(['si', 'unit', 'SI', 'qty', 'num']);

// Commands whose argument is another file of the project.
const FILES = new Set(['input', 'include', 'subfile', 'import']);
const SPACES = new Set(['vspace', 'hspace', 'smallskip', 'medskip', 'bigskip']);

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
  'nocite',
]);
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
// The longest argument drawn as a structure; a longer one is most likely an unclosed brace.
const MAX_ARGUMENT = 2000;

/** Where the brace group opened at `open` closes, or -1 when it runs past a paragraph or
 * too far to be one argument. */
function closing(source: string, open: number): number {
  let depth = 0;
  const limit = Math.min(source.length, open + MAX_ARGUMENT);
  for (let index = open; index < limit; index++) {
    const char = source[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index;
    else if (char === '%') index = lineEnd(source, index) - 1;
    else if (char === '\n' && /^[ \t]*\n/.test(source.slice(index + 1, index + 80))) return -1;
  }
  return -1;
}

function lineEnd(source: string, from: number): number {
  const end = source.indexOf('\n', from);
  return end === -1 ? source.length : end;
}

/** Skips optional arguments and spaces after a command; returns where its `{` is, or -1. */
function braceAfter(source: string, from: number): number {
  let index = from;
  for (let optional = 0; optional < 3; optional++) {
    while (source[index] === ' ' || source[index] === '\t') index++;
    if (source[index] !== '[') break;
    const close = source.indexOf(']', index);
    if (close === -1 || close - index > 200 || source.slice(index, close).includes('\n')) return -1;
    index = close + 1;
  }
  while (source[index] === ' ' || source[index] === '\t') index++;
  return source[index] === '{' ? index : -1;
}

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
      index++;
      continue;
    }
    const name = /^\\([A-Za-z@]+)(\*?)/.exec(source.slice(index, index + 40));
    if (!name) {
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
      items.push({ kind: 'item', list: list.list, number: ++list.count, term, from: index, to: end });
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
      index = brace + 1;
      continue;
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
    if (SPACES.has(command)) {
      // \vspace{1em} reads as ↕ 1em; the skips have no argument.
      const sized = command.endsWith('space');
      if (sized && close === -1) {
        items.push({ kind: 'command', from: index, to: after });
        index = after;
        continue;
      }
      const end = sized ? close + 1 : after;
      const text = sized ? source.slice(brace + 1, close).trim() : command.replace('skip', '');
      const arrow = command === 'hspace' ? '↔' : '↕';
      items.push({ kind: 'layout', layout: 'space', text: `${arrow} ${text}`, from: index, to: end });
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
        const end = after + environment[0].length;
        const name = environment[1].trim();
        const title = environment[2]?.trim() ?? '';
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

// Environments drawn as a box: amsthm's theorems as the preamble names them, proofs and abstracts.
const BOXES = new Set(['proof', 'abstract']);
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
 * start, where nobody placed it, so the opening heading reads as typeset until the writer
 * clicks, moves or types; a cursor put anywhere else counts as placed. */
const engaged = StateField.define<boolean>({
  create: state => state.selection.ranges.length > 1 || state.selection.main.head > 0,
  update: (value, transaction) =>
    value || transaction.docChanged || (!!transaction.selection && !!transaction.annotation(Transaction.userEvent)),
});

/** Whether the selection touches a structure, so its source shows for editing. */
function touched(state: EditorState, from: number, to: number): boolean {
  if (state.field(engaged, false) === false) return false;
  return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

class LabelWidget extends WidgetType {
  readonly kind: string;
  readonly text: string;
  readonly title: string;
  /** A file the label opens when clicked: `\input`'s, as TeX reads it from the main file. */
  readonly path: string;
  constructor(kind: string, text: string, title = '', path = '') {
    super();
    this.kind = kind;
    this.text = text;
    this.title = title;
    this.path = path;
  }
  override eq(other: LabelWidget): boolean {
    return (
      other.kind === this.kind && other.text === this.text && other.title === this.title && other.path === this.path
    );
  }
  toDOM(): HTMLElement {
    const label = document.createElement('span');
    label.className = `cm-tex-label cm-tex-${this.kind}`;
    label.textContent = this.text;
    if (this.title) label.title = this.title;
    if (this.path) label.dataset.path = this.path;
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
  constructor(text: string, block: boolean, macros: Record<string, string>, dark: boolean) {
    super();
    this.text = text;
    this.block = block;
    this.macros = macros;
    this.dark = dark;
  }
  override eq(other: FormulaWidget): boolean {
    return (
      other.text === this.text &&
      other.block === this.block &&
      other.dark === this.dark &&
      sameMacros(other.macros, this.macros)
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const element = document.createElement(this.block ? 'div' : 'span');
    element.className = this.block ? 'cm-tex-formula cm-tex-formula-block' : 'cm-tex-formula';
    typeset(element, { text: this.text, block: this.block, dark: this.dark, macros: this.macros }, view);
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

const hidden = Decoration.replace({});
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
  const boxes: { name: string; line: number }[] = [];
  // A table drawn whole covers the structures inside it.
  let covered = -1;
  for (const item of visualItems(doc)) {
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
        }
        break;
      }
      case 'style':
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
        const widget = new LabelWidget(item.kind, text, item.keys.join(', '));
        found.push(Decoration.replace({ widget }).range(item.from, item.to));
        break;
      }
      case 'item': {
        const line = doc.lineAt(item.from);
        found.push(Decoration.line({ class: 'cm-tex-item' }).range(line.from));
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
        found.push(
          Decoration.replace({ widget: new LabelWidget(`item-${item.list}`, text) }).range(item.from, item.to),
        );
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
        const widget = new FormulaWidget(item.text, item.block, macros, dark);
        found.push(
          ownLines
            ? Decoration.replace({ widget, block: true }).range(start.from, end.to)
            : Decoration.replace({ widget }).range(item.from, item.to),
        );
        break;
      }
      case 'env': {
        const box = theorems.has(item.name) || BOXES.has(item.name);
        if (box && item.edge === 'begin') boxes.push({ name: item.name, line: doc.lineAt(item.from).number });
        const opened = box && item.edge === 'end' ? boxes.map(entry => entry.name).lastIndexOf(item.name) : -1;
        if (opened !== -1) {
          for (let number = boxes[opened].line; number <= doc.lineAt(item.from).number; number++)
            found.push(Decoration.line({ class: 'cm-tex-box' }).range(doc.line(number).from));
          boxes.splice(opened);
        }
        if (open) {
          found.push(marks.command.range(item.from, item.to));
          break;
        }
        // An edge alone on its line keeps the line, drawn small; its source returns at the cursor.
        const line = doc.lineAt(item.from);
        if (!(line.text.slice(0, item.from - line.from) + line.text.slice(item.to - line.from)).trim())
          found.push(Decoration.line({ class: `cm-tex-edge cm-tex-edge-${item.edge}` }).range(line.from));
        const name = theorems.get(item.name) ?? item.name;
        const text = box && item.title ? `${name} (${item.title})` : name;
        found.push(
          item.edge === 'begin'
            ? Decoration.replace({ widget: new LabelWidget(box ? 'env cm-tex-box-title' : 'env', text) }).range(
                item.from,
                item.to,
              )
            : item.name === 'proof'
              ? Decoration.replace({ widget: new LabelWidget('qed', '∎') }).range(item.from, item.to)
              : hidden.range(item.from, item.to),
        );
        break;
      }
      case 'tag': {
        const line = doc.lineAt(item.from);
        const alone = !(line.text.slice(0, item.from - line.from) + line.text.slice(item.to - line.from)).trim();
        if (open) found.push(marks.command.range(item.from, item.to));
        else if (item.tag === 'graphic' && alone) {
          // A figure's image alone on its line draws in its place.
          const folders = preamble ? [...graphicsPaths(preamble), ...graphicsPaths(doc)] : graphicsPaths(doc);
          const candidates = graphicCandidates(item.text, folders, mainFolder(symbols?.current));
          const widget = new GraphicWidget(item.text, candidates, graphicWidth(item.options));
          found.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
        } else
          found.push(
            Decoration.replace({
              widget: new LabelWidget(item.tag === 'label' ? 'key' : 'graphic', item.text, item.text),
            }).range(item.from, item.to),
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
        else
          found.push(
            Decoration.replace({
              widget: new LabelWidget(
                'file',
                item.path,
                tFor(locale, 'latex.openFile', { file: item.path }),
                item.path,
              ),
            }).range(item.from, item.to),
          );
        break;
      case 'layout': {
        if (open) {
          found.push(marks.command.range(item.from, item.to));
          break;
        }
        const text = item.layout === 'space' ? item.text : tFor(locale, LAYOUTS[item.layout]);
        const title = item.layout === 'bibliography' ? item.text : doc.sliceString(item.from, item.to);
        found.push(Decoration.replace({ widget: new LabelWidget('layout', text, title) }).range(item.from, item.to));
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
  // Prose reads in a text face, as in the PDF; commands left as source stay code (below).
  '& > .cm-scroller > .cm-content.cm-tex-document': {
    fontFamily: 'var(--lino-prose-font, -apple-system, BlinkMacSystemFont, system-ui, sans-serif)',
  },
  '.cm-tex-heading': { fontWeight: '650', lineHeight: '1.35' },
  '.cm-tex-h1': { fontSize: '1.6em', paddingTop: '0.6em' },
  '.cm-tex-h2': { fontSize: '1.35em', paddingTop: '0.5em' },
  '.cm-tex-h3': { fontSize: '1.18em', paddingTop: '0.35em' },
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
  '.cm-tex-label': {
    padding: '0 5px',
    margin: '0 1px',
    borderRadius: '4px',
    fontSize: '0.88em',
    cursor: 'text',
  },
  '&light .cm-tex-label': { background: 'rgba(60, 110, 200, 0.10)', color: '#2f5db5' },
  '&dark .cm-tex-label': { background: 'rgba(120, 160, 240, 0.16)', color: '#9db8f0' },
  '.cm-tex-caption': { fontStyle: 'italic', opacity: '0.85' },
  '.cm-tex-note': { fontSize: '0.88em', opacity: '0.75' },
  '.cm-tex-link': { textDecoration: 'underline', opacity: '0.85' },
  '.cm-tex-edge': { fontSize: '0.8em' },
  '.cm-tex-label.cm-tex-env': { fontVariant: 'small-caps', letterSpacing: '0.03em', opacity: '0.8' },
  '.cm-tex-label.cm-tex-key, .cm-tex-label.cm-tex-graphic': { opacity: '0.7', fontSize: '0.8em' },
  '.cm-tex-label.cm-tex-key::before': { content: '"#"' },
  '.cm-tex-label.cm-tex-graphic::before': { content: '"▣ "' },
  '.cm-tex-label.cm-tex-plain': {
    padding: '0',
    margin: '0',
    background: 'none',
    color: 'inherit',
    fontSize: 'inherit',
  },
  '.cm-tex-rule': { fontSize: '0.4em', lineHeight: '1', boxShadow: 'inset 0 -1px currentColor', opacity: '0.5' },
  '.cm-tex-label.cm-tex-file::before': { content: '"↳ "' },
  '.cm-tex-label.cm-tex-file': { cursor: 'pointer' },
  '.cm-tex-label.cm-tex-layout': { opacity: '0.62', fontSize: '0.78em', letterSpacing: '0.02em' },
  '&light .cm-tex-label.cm-tex-layout': { background: 'rgba(0, 0, 0, 0.05)', color: 'inherit' },
  '&dark .cm-tex-label.cm-tex-layout': { background: 'rgba(255, 255, 255, 0.07)', color: 'inherit' },
  '.cm-tex-item': { paddingLeft: '1.4em', textIndent: '-1.1em' },
  '.cm-tex-label.cm-tex-item-bullet, .cm-tex-label.cm-tex-item-number, .cm-tex-label.cm-tex-item-reference': {
    display: 'inline-block',
    minWidth: '1.1em',
    padding: '0',
    margin: '0',
    background: 'none',
    color: 'inherit',
    textIndent: '0',
  },
  '.cm-tex-label.cm-tex-item-term': {
    padding: '0',
    margin: '0 0.4em 0 0',
    background: 'none',
    color: 'inherit',
    fontWeight: '650',
  },
  '.cm-tex-graphic-block': { textAlign: 'center', padding: '0.4em 0' },
  '.cm-tex-graphic-block img': { maxWidth: '100%', maxHeight: '420px', objectFit: 'contain' },
  '.cm-tex-table': { padding: '0.5em 0', overflowX: 'auto' },
  '.cm-tex-table table': { borderCollapse: 'collapse', margin: '0 auto', fontSize: '0.94em' },
  '.cm-tex-table td': { padding: '2px 10px', verticalAlign: 'baseline' },
  '.cm-tex-box': { borderLeft: '2px solid rgba(127, 127, 127, 0.35)', paddingLeft: '0.8em' },
  '.cm-tex-label.cm-tex-box-title': { fontWeight: '650', fontVariant: 'normal', letterSpacing: '0', opacity: '1' },
  '.cm-tex-label.cm-tex-qed': { background: 'none', color: 'inherit', float: 'right' },
  '.cm-tex-formula-block': { display: 'block', textAlign: 'center', padding: '0.4em 0' },
  '.cm-tex-formula-pending': { fontFamily: 'var(--code-font, ui-monospace, monospace)', opacity: '0.7' },
  '.cm-tex-formula-error': { textDecoration: 'underline wavy rgba(200, 60, 40, 0.6)' },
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
    EditorView.contentAttributes.of({ class: 'cm-tex-document' }),
    // An included file's label reads as a link, so a click opens the file; its source
    // is a click beside it, or the arrow keys, away.
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || event.shiftKey || event.altKey) return false;
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.cm-tex-file') : null;
        const path = target?.dataset.path;
        if (!path) return false;
        event.preventDefault();
        view.state.facet(visualOpen)(inputFile(path));
        return true;
      },
    }),
  ];
}
