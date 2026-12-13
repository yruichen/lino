import { StateField, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { previewRenderer } from '../../renderers/previews.ts';
import { latexMacros, mathSpans } from './math.ts';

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
  | { kind: 'comment'; from: number; to: number }
  | { kind: 'command'; from: number; to: number };

type TextStyle = 'italic' | 'bold' | 'mono' | 'underline' | 'smallcaps';

const LEVELS: Record<string, number> = {
  part: 1,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};
const STYLES: Record<string, TextStyle> = {
  emph: 'italic',
  textit: 'italic',
  textsl: 'italic',
  textbf: 'bold',
  texttt: 'mono',
  underline: 'underline',
  textsc: 'smallcaps',
};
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
    if (command === 'begin') {
      const environment = /^\s*\{([^{}\n]+)\}/.exec(source.slice(after, after + 60));
      if (environment && VERBATIM.has(environment[1])) {
        const closer = `\\end{${environment[1]}}`;
        const end = source.indexOf(closer, after);
        const stop = end === -1 ? source.length : end + closer.length;
        items.push({ kind: 'command', from: index, to: stop });
        index = stop;
        continue;
      }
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
    // Any other command keeps its source, drawn as code: \begin{figure}[t] as one piece.
    let end = after;
    if (command === 'begin' || command === 'end') {
      const environment = /^\s*\{[^{}\n]*\}(?:\[[^\]\n]*\])?/.exec(source.slice(after, after + 80));
      if (environment) end += environment[0].length;
    }
    items.push({ kind: 'command', from: index, to: end });
    index = end;
  }
  return items;
}

/** Whether the selection touches a structure, so its source shows for editing. */
function touched(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

class LabelWidget extends WidgetType {
  readonly kind: 'cite' | 'ref';
  readonly keys: string[];
  constructor(kind: 'cite' | 'ref', keys: string[]) {
    super();
    this.kind = kind;
    this.keys = keys;
  }
  override eq(other: LabelWidget): boolean {
    return other.kind === this.kind && other.keys.join(',') === this.keys.join(',');
  }
  toDOM(): HTMLElement {
    const label = document.createElement('span');
    label.className = `cm-tex-label cm-tex-${this.kind}`;
    label.textContent = this.kind === 'cite' ? this.keys.join('; ') : this.keys.join(', ');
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
    return other.text === this.text && other.block === this.block && other.dark === this.dark;
  }
  toDOM(view: EditorView): HTMLElement {
    const element = document.createElement(this.block ? 'div' : 'span');
    element.className = this.block ? 'cm-tex-formula cm-tex-formula-block' : 'cm-tex-formula';
    const input = { kind: 'math' as const, text: this.text, block: this.block, dark: this.dark, macros: this.macros };
    const ready = previewRenderer.cached(input) ?? previewRenderer.immediate(input);
    if (ready) element.innerHTML = ready.html;
    else {
      // Until it is typeset, or if it cannot be, the formula shows as written.
      element.textContent = this.text;
      element.classList.add('cm-tex-formula-pending');
      const abort = new AbortController();
      previewRenderer
        .request(input, abort.signal)
        .then(result => {
          if (!element.isConnected) return;
          element.innerHTML = result.html;
          element.classList.remove('cm-tex-formula-pending');
          view.requestMeasure();
        })
        .catch(() => {});
    }
    return element;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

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
};

/** The decorations that draw the Document view for the current selection. */
export function visualDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const found: Range<Decoration>[] = [];
  const dark = state.facet(EditorView.darkTheme);
  let macros: Record<string, string> | undefined;
  for (const item of visualItems(doc)) {
    const open = touched(state, item.from, item.to);
    switch (item.kind) {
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
      case 'ref':
        if (open) found.push(marks.command.range(item.from, item.to));
        else
          found.push(Decoration.replace({ widget: new LabelWidget(item.kind, item.keys) }).range(item.from, item.to));
        break;
      case 'math': {
        if (open || !item.text.trim()) break;
        macros ??= latexMacros(doc);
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
    return transaction.docChanged || transaction.selection ? visualDecorations(transaction.state) : value;
  },
  provide: own => EditorView.decorations.from(own),
});

const theme = EditorView.baseTheme({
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
  '.cm-tex-ref::before': { content: '"→ "' },
  '.cm-tex-formula-block': { display: 'block', textAlign: 'center', padding: '0.4em 0' },
  '.cm-tex-formula-pending': { fontFamily: 'var(--code-font, ui-monospace, monospace)', opacity: '0.7' },
});

/** The Document view of a TeX source, for a compartment the editor switches. */
export const latexVisual: Extension = [field, theme];
