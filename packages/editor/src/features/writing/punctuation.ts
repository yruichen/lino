// Smart punctuation: typed straight quotes become curly ones, two hyphens an en dash,
// three an em dash and three dots an ellipsis, the way word processors do it. Code, math,
// links, HTML, front matter and Markdown's own syntax (rules, tables, lists) keep what
// was typed. Backspace straight after a replacement brings back what was typed.
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

interface Replacement {
  from: number;
  insert: string;
  /** What Backspace puts back. */
  typed: string;
}

// Nodes whose text keeps straight punctuation.
const LITERAL =
  /^(?:InlineCode|CodeText|CodeMark|FencedCode|CodeBlock|CodeInfo|InlineMath|MathBlock|Math\w*|URL|Autolink|HTMLTag|HTMLBlock|Comment\w*|ProcessingInstruction\w*|FrontMatter\w*|LinkMark|LinkLabel|LinkTitle|Escape|Entity)$/;

function literal(state: EditorState, pos: number): boolean {
  for (const side of [-1, 1] as const)
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); node; node = node.parent)
      if (LITERAL.test(node.name)) return true;
  return false;
}

const OPENS = /[\s([{“‘—–/-]/;

/** What typing `char` at `pos` becomes, or null to keep it as typed. */
export function smartPunctuation(state: EditorState, pos: number, char: string): Replacement | null {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const previous = before.slice(-1);
  if (!'"\'-.'.includes(char) || literal(state, pos)) return null;
  // A line of only dashes, pipes, colons and spaces is a rule, a table row or a fence.
  if (char === '-' && /^\s*[-|:\s–]*$/.test(before)) return null;
  // An HTML comment being written, or an unclosed backtick, starts text that isn't parsed yet.
  if (before.lastIndexOf('<!--') > before.lastIndexOf('-->')) return null;
  if ((before.match(/`/g)?.length ?? 0) % 2 === 1) return null;
  if (char === '"') return { from: pos, insert: !previous || OPENS.test(previous) ? '“' : '”', typed: '"' };
  if (char === "'") {
    const opening = !previous || (OPENS.test(previous) && !/\p{L}|\p{N}/u.test(previous));
    return { from: pos, insert: opening ? '‘' : '’', typed: "'" };
  }
  if (char === '-') {
    if (before.endsWith('<!-')) return null;
    if (previous === '–') return { from: pos - 1, insert: '—', typed: '---' };
    if (previous === '-' && before.slice(-2, -1) !== '-') return { from: pos - 1, insert: '–', typed: '--' };
    return null;
  }
  if (char === '.' && before.endsWith('..') && !before.endsWith('...'))
    return { from: pos - 2, insert: '…', typed: '...' };
  return null;
}

const setLast = StateEffect.define<{ from: number; to: number; typed: string } | null>();
const last = StateField.define<{ from: number; to: number; typed: string } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setLast)) return effect.value;
    return tr.docChanged || tr.selection ? null : value;
  },
});

const input = EditorView.inputHandler.of((view, from, to, text) => {
  const state = view.state;
  if (from !== to || text.length !== 1 || state.selection.ranges.length > 1 || state.readOnly) return false;
  const replacement = smartPunctuation(state, from, text);
  if (!replacement) return false;
  const end = replacement.from + replacement.insert.length;
  view.dispatch({
    changes: { from: replacement.from, to, insert: replacement.insert },
    selection: EditorSelection.cursor(end),
    effects: setLast.of({ from: replacement.from, to: end, typed: replacement.typed }),
    userEvent: 'input.type',
  });
  return true;
});

const undoReplacement = keymap.of([
  {
    key: 'Backspace',
    run(view) {
      const value = view.state.field(last);
      const head = view.state.selection.main;
      if (!value || !head.empty || head.head !== value.to) return false;
      view.dispatch({
        changes: { from: value.from, to: value.to, insert: value.typed },
        selection: EditorSelection.cursor(value.from + value.typed.length),
        userEvent: 'delete.backward',
      });
      return true;
    },
  },
]);

/** Smart punctuation, ahead of auto-paired quotes so it decides what a quote becomes. */
export const smartPunctuationExtension: Extension = [last, Prec.high([input, undoReplacement])];
