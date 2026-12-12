import { isolateHistory } from '@codemirror/commands';
import {
  ChangeSet,
  EditorSelection,
  Transaction,
  type EditorState,
  type SelectionRange,
  type TransactionSpec,
} from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { compositionState } from '../source-mode/state.ts';
import { blockFormat, type BlockFormat } from './blocks.ts';
import { inlineFormat, type InlineFormat } from './inline.ts';
import { selectionTree } from './selection.ts';
import { clearInlineFormatting } from './clear.ts';

export const formatCommands = [
  'paragraph',
  'bold',
  'italic',
  'strikethrough',
  'inline-code',
  'link',
  'highlight',
  'superscript',
  'subscript',
  'clear-formatting',
  'heading-1',
  'heading-2',
  'heading-3',
  'heading-4',
  'heading-5',
  'heading-6',
  'bullet-list',
  'ordered-list',
  'task-list',
  'blockquote',
  'code-block',
] as const;
export type FormatCommand = InlineFormat | BlockFormat | 'clear-formatting';
const inlineCommands: readonly string[] = [
  'bold',
  'italic',
  'strikethrough',
  'inline-code',
  'link',
  'highlight',
  'superscript',
  'subscript',
];
function singleFormat(state: EditorState, command: FormatCommand): TransactionSpec {
  selectionTree(state);
  return command === 'clear-formatting'
    ? clearInlineFormatting(state)
    : inlineCommands.includes(command)
      ? inlineFormat(state, command as InlineFormat)
      : blockFormat(state, command as BlockFormat);
}
/** Block formats act on whole lines, so cursors on the same lines count once: a second
 * cursor in a heading must not turn the heading back into a paragraph. */
function lineGroups(state: EditorState, ranges: readonly SelectionRange[]): SelectionRange[] {
  const groups: SelectionRange[] = [];
  let last = -1;
  for (const range of ranges) {
    const first = state.doc.lineAt(range.from).number;
    if (first <= last) {
      const previous = groups.pop()!;
      groups.push(EditorSelection.range(previous.from, Math.max(previous.to, range.to)));
    } else groups.push(range);
    last = Math.max(last, state.doc.lineAt(range.to).number);
  }
  return groups;
}
/** Several cursors format at each of them, as one change that undoes in one step. Each
 * place is formatted on the text as the places before it left it. */
function formatEach(state: EditorState, command: FormatCommand): TransactionSpec {
  const block = command !== 'clear-formatting' && !inlineCommands.includes(command);
  const places = block ? lineGroups(state, state.selection.ranges) : state.selection.ranges;
  let current = state;
  let changes = ChangeSet.empty(state.doc.length);
  const selected: SelectionRange[] = [];
  for (const place of places) {
    const scoped = current.update({ selection: EditorSelection.create([place.map(changes)]) }).state;
    const step = scoped.update(singleFormat(scoped, command));
    for (let index = 0; index < selected.length; index++) selected[index] = selected[index].map(step.changes);
    selected.push(step.newSelection.main);
    changes = changes.compose(step.changes);
    current = step.state;
  }
  return {
    changes,
    selection: block ? state.selection.map(changes) : EditorSelection.create(selected, selected.length - 1),
  };
}
export function formattingTransaction(state: EditorState, command: FormatCommand): TransactionSpec | undefined {
  if (state.readOnly || state.field(compositionState, false)) return undefined;
  const transaction = state.selection.ranges.length > 1 ? formatEach(state, command) : singleFormat(state, command);
  return {
    ...transaction,
    scrollIntoView: true,
    annotations: [Transaction.userEvent.of('input.format'), isolateHistory.of('full')],
  };
}
export function applyFormat(view: EditorView, command: FormatCommand): boolean {
  if (view.composing) return false;
  const transaction = formattingTransaction(view.state, command);
  if (!transaction) return false;
  view.dispatch(transaction);
  return true;
}
