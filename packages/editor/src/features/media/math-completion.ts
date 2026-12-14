import {
  autocompletion,
  snippet,
  snippetCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { getIndentUnit, indentString, syntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  DISPLAY_ENVIRONMENTS,
  MATH_ENVIRONMENTS,
  MATH_STRUCTURES,
  MATH_SYMBOLS,
  templateName,
  templateSample,
} from '../latex/math-commands.ts';
import { previewRenderer, type RenderInput } from '../../renderers/previews.ts';

// Suggestions for maths in Markdown: after `\` inside `$…$` or `$$…$$` (also while the
// closing `$` is not typed yet), the commands KaTeX draws, each with the character it
// draws beside it and the rendered formula in the side panel; inside `\begin{`, the
// environments, written with their `\end` and a cell layout to Tab through; inside
// `\end{`, the one still open. Outside maths a backslash stays plain text.

interface MathSpan {
  /** Where the formula's text starts and ends, inside its dollar marks. */
  from: number;
  to: number;
  display: boolean;
}

const LITERAL = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'HTMLBlock', 'FrontMatter', 'URL', 'Autolink']);
/** An opening `$` (or `$$`) not yet closed on this line, up to the cursor. */
const UNCLOSED = /(?:^|[^\\$])(\$\$?)(?=\S)[^$\n]*$/;

/** The formula the position is inside, if any. */
export function mathAt(state: EditorState, pos: number): MathSpan | null {
  const tree = syntaxTree(state);
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, -1); node; node = node.parent) {
    if (LITERAL.has(node.name)) return null;
    if (node.name === 'InlineMath' || node.name === 'MathBlock') {
      const marks = node.getChildren('MathMark');
      const from = marks[0]?.to ?? node.from;
      const to = marks.length > 1 ? marks[marks.length - 1].from : node.to;
      if (pos < from || pos > to) return null;
      const display = node.name === 'MathBlock' || state.sliceDoc(node.from, node.from + 2) === '$$';
      return { from, to, display };
    }
  }
  const line = state.doc.lineAt(pos);
  const open = UNCLOSED.exec(line.text.slice(0, pos - line.from));
  if (!open) return null;
  const mark = line.from + open.index + open[0].indexOf('$');
  // A closing mark of a formula that is already complete opens nothing.
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(mark, 1); node; node = node.parent)
    if (node.name === 'InlineMath' || LITERAL.has(node.name)) return null;
  return { from: mark + open[1].length, to: line.to, display: open[1] === '$$' };
}

const unit = (state: EditorState) => indentString(state, getIndentUnit(state));
/** A snippet template for maths: there `\{` is a literal brace, so LaTeX's `\{` is doubled. */
const snippetText = (template: string) => template.replace(/\\([{}])/g, '\\\\$1');

/** The rendered formula for a suggestion's side panel; nothing while KaTeX is not ready. */
function preview(text: string, block: boolean) {
  return (): Promise<Node | null> | Node | null => {
    if (typeof document === 'undefined') return null;
    const input: RenderInput = { kind: 'math', text, block, dark: false };
    const show = (html: string) => {
      const node = document.createElement('div');
      node.className = 'ot-math-completion';
      node.innerHTML = html;
      return node;
    };
    let ready;
    try {
      ready = previewRenderer.immediate(input);
    } catch {
      return null;
    }
    if (ready) return show(ready.html);
    return previewRenderer.request(input, new AbortController().signal).then(
      result => show(result.html),
      () => null,
    );
  };
}

const commandOptions: Completion[] = [
  ...MATH_SYMBOLS.map(([name, glyph]) => ({
    label: `\\${name}`,
    detail: glyph,
    type: 'constant',
    info: preview(`\\${name}`, false),
  })),
  ...MATH_STRUCTURES.map(([template, picture]) =>
    snippetCompletion(snippetText(`\\${template}`), {
      label: `\\${templateName(template)}`,
      detail: picture,
      type: 'function',
      info: preview(`\\${templateSample(template)}`, false),
    }),
  ),
  {
    label: '\\begin',
    detail: '\\begin{…}',
    type: 'keyword',
    apply(view, _completion, from, to) {
      view.dispatch({
        changes: { from, to, insert: '\\begin{' },
        selection: { anchor: from + 7 },
        userEvent: 'input.complete',
      });
      startCompletion(view);
    },
  },
];
// A name that appears twice (`\sqrt`, `\left`) is told apart by the picture beside it.

/** Writes an environment from its name onwards: `pmatrix}` … `\end{pmatrix}`. */
function environmentApply(template: string, rows: string[], span: MathSpan) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const state = view.state;
    const close = state.sliceDoc(to, to + 1) === '}' ? 1 : 0;
    const name = environmentName(template);
    const line = state.doc.lineAt(from);
    const multiline = span.display && state.doc.lineAt(span.from).number !== state.doc.lineAt(span.to).number;
    const indent = /^\s*/.exec(line.text)![0];
    const body = multiline
      ? `\n${rows.map(row => `${indent}${unit(state)}${row}`).join('\n')}\n${indent}`
      : ` ${rows.join(' ')} `;
    const text = `${name}}${template.slice(name.length)}${body}\\end{${name}}`;
    snippet(snippetText(text))(view, { label: name }, from, to + close);
  };
}

/** An environment's name: `align*` for `align*`, `array` for `array{${cc}}`. */
function environmentName(template: string): string {
  return /^[a-zA-Z]+\*?/.exec(template)![0];
}

/** The environment opened before `pos` in this formula and not closed yet. */
function openEnvironment(text: string): string | null {
  const stack: string[] = [];
  for (const match of text.matchAll(/\\(begin|end)\{([^}]*)\}/g)) {
    if (match[1] === 'begin') stack.push(match[2]);
    else if (stack.at(-1) === match[2]) stack.pop();
  }
  return stack.at(-1) ?? null;
}

export function mathCompletionSource(context: CompletionContext): CompletionResult | null {
  const span = mathAt(context.state, context.pos);
  if (!span) return null;
  const environment = context.matchBefore(/\\(begin|end)\{[^}\s]*$/);
  if (environment) {
    const from = environment.from + environment.text.indexOf('{') + 1;
    if (environment.text.startsWith('\\end')) {
      const open = openEnvironment(context.state.sliceDoc(span.from, environment.from));
      if (!open) return null;
      const close = context.state.sliceDoc(context.pos, context.pos + 1) === '}' ? '' : '}';
      return { from, options: [{ label: open, apply: `${open}${close}`, type: 'keyword' }] };
    }
    const available = span.display ? [...MATH_ENVIRONMENTS, ...DISPLAY_ENVIRONMENTS] : MATH_ENVIRONMENTS;
    return {
      from,
      options: available.map(([name, rows]) => ({
        label: environmentName(name),
        type: 'keyword',
        apply: environmentApply(name, rows, span),
        info: preview(
          `\\begin{${environmentName(name)}}${templateSample(name.slice(environmentName(name).length))} ${templateSample(rows.join(' '))} \\end{${environmentName(name)}}`,
          span.display,
        ),
      })),
      validFor: /^[\w*]*$/,
    };
  }
  const command = context.matchBefore(/\\[a-zA-Z]*$/);
  // `\\` ends a row; a list there would take the Enter meant for a new line.
  if (!command || context.state.sliceDoc(command.from - 1, command.from) === '\\') return null;
  return { from: command.from, options: commandOptions, validFor: /^\\[a-zA-Z]*$/ };
}

// A language-data source rather than an `override`, which would turn off every other
// Markdown source (such as citation keys after `[@`).
export const mathCompletion: Extension = [
  EditorState.languageData.of(() => [{ autocomplete: mathCompletionSource }]),
  autocompletion({ icons: false }),
];
