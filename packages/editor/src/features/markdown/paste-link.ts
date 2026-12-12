import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

// Pasting a web address over selected words links them: `[words](address)`, the way
// most writing apps do. The address is pasted as it is first, so one Undo gives back
// the plain address in place of the words. Code, maths, front matter, HTML and text that
// is already a link take the paste as usual, as does a selection across lines.

const ADDRESS = /^(?:https?:\/\/|mailto:)[^\s<>]+$/i;
const LITERAL = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'HTMLBlock',
  'HTMLTag',
  'FrontMatter',
  'InlineMath',
  'MathBlock',
  'Link',
  'Image',
  'URL',
  'Autolink',
  'LinkReference',
]);

function literalAt(state: EditorState, pos: number, side: -1 | 1): boolean {
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(
      pos,
      side,
    );
    node;
    node = node.parent
  )
    if (LITERAL.has(node.name)) return true;
  return false;
}

/** The Markdown link that pasting `text` over the selection makes, or null to paste as usual. */
export function pastedLink(state: EditorState, text: string): string | null {
  const address = text.trim();
  if (!ADDRESS.test(address) || state.selection.ranges.length > 1) return null;
  const { from, to } = state.selection.main;
  const words = state.sliceDoc(from, to);
  if (!words.trim() || words.length > 500 || words.includes('\n') || ADDRESS.test(words.trim())) return null;
  if (literalAt(state, from, 1) || literalAt(state, to, -1)) return null;
  // An address with unbalanced parentheses would end the link early; brackets keep it whole.
  let depth = 0;
  for (const char of address) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (depth < 0) break;
  }
  return `[${words}](${depth === 0 ? address : `<${address}>`})`;
}

/** Pastes `text`; over selected words it then links them as a second, separately undone step. */
export function pasteLink(view: EditorView, text: string): boolean {
  const link = pastedLink(view.state, text);
  if (!link) return false;
  const { from, to } = view.state.selection.main;
  const address = text.trim();
  view.dispatch({
    changes: { from, to, insert: address },
    selection: { anchor: from + address.length },
    userEvent: 'input.paste',
  });
  view.dispatch({
    changes: { from, to: from + address.length, insert: link },
    selection: { anchor: from + link.length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.paste',
    scrollIntoView: true,
  });
  return true;
}
