import { Facet, Text, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, type Tooltip } from '@codemirror/view';
import { t } from '../../localization/index.ts';
import { previewRenderer, type PreviewRenderer, type RenderInput } from '../../renderers/previews.ts';

// Hovering a formula in TeX source shows it typeset, the way the PDF will show it, without
// a compile. The document is scanned once per version for its formulas: $…$, $$…$$, \(…\),
// \[…\] and the display environments. Comments, \verb and verbatim-like environments are
// skipped, so a dollar sign inside them never starts a formula. Macros the document defines
// with \newcommand, \def or \DeclareMathOperator are handed to the typesetter.

export interface MathSpan {
  /** The whole formula, delimiters included. */
  from: number;
  to: number;
  /** What the typesetter is given. */
  text: string;
  block: boolean;
}

const VERBATIM = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment', 'Verbatim', 'alltt']);
// Display environments, and what KaTeX can set them as: numbered ones have no
// counterpart, so their aligned forms stand in, with labels and tags dropped.
const ENVIRONMENTS: Record<string, (inner: string, argument: string) => string> = {
  equation: inner => inner,
  displaymath: inner => inner,
  math: inner => inner,
  align: inner => `\\begin{aligned}${inner}\\end{aligned}`,
  flalign: inner => `\\begin{aligned}${inner}\\end{aligned}`,
  gather: inner => `\\begin{gathered}${inner}\\end{gathered}`,
  multline: inner => `\\begin{gathered}${inner}\\end{gathered}`,
  alignat: (inner, argument) => `\\begin{alignedat}{${argument}}${inner}\\end{alignedat}`,
  eqnarray: inner => `\\begin{array}{rcl}${inner}\\end{array}`,
};

const cache = new WeakMap<Text, MathSpan[]>();

/** Every formula in a document, in order. */
export function mathSpans(doc: Text): MathSpan[] {
  const known = cache.get(doc);
  if (known) return known;
  const spans = scan(doc.toString());
  cache.set(doc, spans);
  return spans;
}

/** The formula a position falls in, delimiters included. */
export function mathAt(doc: Text, position: number): MathSpan | undefined {
  const spans = mathSpans(doc);
  let low = 0,
    high = spans.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1,
      span = spans[middle];
    if (position < span.from) high = middle - 1;
    else if (position > span.to) low = middle + 1;
    else return span;
  }
  return undefined;
}

function scan(source: string): MathSpan[] {
  const spans: MathSpan[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '%') {
      index = lineEnd(source, index);
    } else if (char === '\\') {
      const rest = source.slice(index, index + 40);
      const verb = /^\\verb\*?([^A-Za-z\s*])/.exec(rest);
      const begin = /^\\begin\s*\{([A-Za-z]+\*?)\}/.exec(rest);
      if (verb) {
        const close = source.indexOf(verb[1], index + verb[0].length);
        const end = lineEnd(source, index);
        index = close === -1 || close > end ? end : close + 1;
      } else if (rest.startsWith('\\(') || rest.startsWith('\\[')) {
        const closer = rest[1] === '(' ? '\\)' : '\\]';
        const close = findClose(source, index + 2, closer, false);
        if (close === -1) index += 2;
        else {
          spans.push({
            from: index,
            to: close + 2,
            text: source.slice(index + 2, close),
            block: closer === '\\]',
          });
          index = close + 2;
        }
      } else if (begin && VERBATIM.has(begin[1])) {
        const end = source.indexOf(`\\end{${begin[1]}}`, index + begin[0].length);
        index = end === -1 ? source.length : end + begin[1].length + 6;
      } else if (begin && ENVIRONMENTS[begin[1].replace(/\*$/, '')]) {
        const name = begin[1],
          closer = `\\end{${name}}`;
        let start = index + begin[0].length,
          argument = '';
        const required = /^\s*\{([^{}\n]*)\}/.exec(source.slice(start, start + 40));
        if (name.startsWith('alignat') && required) {
          argument = required[1];
          start += required[0].length;
        }
        const close = findClose(source, start, closer, false);
        if (close === -1) index += begin[0].length;
        else {
          const inner = withoutNumbering(source.slice(start, close));
          spans.push({
            from: index,
            to: close + closer.length,
            text: ENVIRONMENTS[name.replace(/\*$/, '')](inner, argument),
            block: true,
          });
          index = close + closer.length;
        }
      } else index += 2;
    } else if (char === '$') {
      const display = source[index + 1] === '$';
      const opener = display ? 2 : 1;
      const close = findClose(source, index + opener, display ? '$$' : '$', !display);
      if (close === -1 || close === index + opener) index += opener;
      else {
        spans.push({
          from: index,
          to: close + opener,
          text: source.slice(index + opener, close),
          block: display,
        });
        index = close + opener;
      }
    } else index++;
  }
  return spans;
}

/** Where `closer` ends a formula that starts at `from`, skipping escapes and comments; an
 * inline formula never runs past a blank line, as TeX would stop it at the paragraph. */
function findClose(source: string, from: number, closer: string, inline: boolean): number {
  for (let index = from; index < source.length; index++) {
    const char = source[index];
    if (source.startsWith(closer, index)) {
      // `$` must not be the first of a `$$`, which closes nothing inline.
      if (closer === '$' && source[index + 1] === '$') return -1;
      return index;
    }
    if (char === '\\') index++;
    else if (char === '%') index = lineEnd(source, index) - 1;
    else if (char === '\n' && inline && /^\n[ \t]*\n/.test(source.slice(index, index + 80))) return -1;
  }
  return -1;
}

function lineEnd(source: string, from: number): number {
  const end = source.indexOf('\n', from);
  return end === -1 ? source.length : end;
}

function withoutNumbering(text: string): string {
  return text.replace(/\\label\s*\{[^{}]*\}/g, '').replace(/\\(?:nonumber|notag)\b/g, '');
}

const macroCache = new WeakMap<Text, Record<string, string>>();

/** The main file's preamble, for a chapter whose macros are defined there. */
export const projectPreamble = Facet.define<() => string | undefined, () => string | undefined>({
  combine: values => values[0] ?? (() => undefined),
});

const preambles = new Map<string, Text>();

/** The main file's preamble as a document, kept for the last few preambles seen. */
export function preambleText(state: EditorState): Text | undefined {
  const preamble = state.facet(projectPreamble)();
  if (!preamble) return undefined;
  let text = preambles.get(preamble);
  if (!text) {
    if (preambles.size >= 4) preambles.clear();
    text = Text.of(preamble.split('\n'));
    preambles.set(preamble, text);
  }
  return text;
}

/** The macros a formula in this document may use: the main file's, then its own. */
export function documentMacros(state: EditorState): Record<string, string> {
  const preamble = preambleText(state);
  const own = latexMacros(state.doc);
  return preamble ? { ...latexMacros(preamble), ...own } : own;
}

/** The macros a document defines for itself, as the typesetter takes them. Definitions
 * with an optional argument, or \def with parameters, are left out: they never match. */
export function latexMacros(doc: Text): Record<string, string> {
  const known = macroCache.get(doc);
  if (known) return known;
  const source = doc.toString(),
    macros: Record<string, string> = {};
  const definition =
    /\\(?:(?:re|provide)?newcommand\*?\s*\{?\s*(\\[A-Za-z]+)\s*\}?\s*(?:\[\s*\d\s*\])?\s*|def\s*(\\[A-Za-z]+)\s*|DeclareMathOperator(\*)?\s*\{?\s*(\\[A-Za-z]+)\s*\}?\s*)\{/g;
  for (const match of source.matchAll(definition)) {
    const at = match.index!;
    if (at > 0 && commentedOut(source, at)) continue;
    const body = braced(source, at + match[0].length - 1);
    if (body === undefined) continue;
    const name = match[1] ?? match[2];
    if (name) macros[name] = body;
    else if (match[4]) macros[match[4]] = `\\operatorname${match[3] ?? ''}{${body}}`;
  }
  macroCache.set(doc, macros);
  return macros;
}

function commentedOut(source: string, at: number): boolean {
  const start = source.lastIndexOf('\n', at - 1) + 1;
  for (let index = start; index < at; index++) {
    if (source[index] === '\\') index++;
    else if (source[index] === '%') return true;
  }
  return false;
}

/** The contents of the group that opens at `open`, if it closes. */
function braced(source: string, open: number): string | undefined {
  let depth = 0;
  for (let index = open; index < source.length && index < open + 4000; index++) {
    const char = source[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return source.slice(open + 1, index);
  }
  return undefined;
}

/** The hover card for the formula under the pointer, if there is one. */
export function mathTooltip(
  view: EditorView,
  position: number,
  renderer: PreviewRenderer = previewRenderer,
): Tooltip | null {
  const span = mathAt(view.state.doc, position);
  if (!span || !span.text.trim()) return null;
  const input: RenderInput = {
    kind: 'math',
    text: span.text,
    block: span.block,
    dark: view.state.facet(EditorView.darkTheme),
    macros: documentMacros(view.state),
  };
  return {
    pos: span.from,
    end: span.to,
    above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-latex-math';
      const abort = new AbortController();
      const show = (html: string) => {
        dom.innerHTML = html;
      };
      const fail = (error: unknown) => {
        if (abort.signal.aborted) return;
        dom.classList.add('cm-latex-math-error');
        dom.textContent = t('latex.mathPreviewError', {
          message: error instanceof Error ? error.message.replace(/^KaTeX parse error:\s*/, '') : String(error),
        });
      };
      let ready: string | undefined;
      try {
        ready = (renderer.cached(input) ?? renderer.immediate(input))?.html;
      } catch (error) {
        fail(error);
        return { dom };
      }
      if (ready !== undefined) show(ready);
      else {
        dom.classList.add('cm-latex-math-pending');
        dom.textContent = '…';
        renderer.request(input, abort.signal).then(result => {
          dom.classList.remove('cm-latex-math-pending');
          show(result.html);
        }, fail);
      }
      return { dom, destroy: () => abort.abort() };
    },
  };
}

const theme = EditorView.baseTheme({
  '.cm-tooltip.cm-tooltip-hover:has(.cm-latex-math)': {
    borderRadius: '8px',
    padding: '0',
  },
  '.cm-latex-math': {
    padding: '8px 12px',
    maxWidth: 'min(640px, 80vw)',
    maxHeight: '50vh',
    overflow: 'auto',
    fontSize: '1.1em',
  },
  '.cm-latex-math .katex-display': { margin: '0' },
  '.cm-latex-math-error, .cm-latex-math-pending': {
    fontSize: '12px',
    opacity: '0.75',
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
  },
});

export const latexMathPreview: Extension = [hoverTooltip((view, position) => mathTooltip(view, position)), theme];
