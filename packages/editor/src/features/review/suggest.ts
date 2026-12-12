// Suggest Edits: while it is on, typing and deleting in a Markdown document write review
// marks instead of changing the text, the way tracked changes work in a word processor.
//
//   typing          -> {++typed++}, and typing on extends the same insertion
//   deleting        -> {--deleted--}, and deleting on extends the same deletion
//   typing over a selection -> {~~old~>new~~}
//
// Editing inside one's own suggestion (an insertion, or a replacement's new text) edits
// it directly, and emptying it removes the mark. Line breaks are not tracked, because a
// review mark stays inside one paragraph; neither is formatting from the Format menu.
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { t } from '../../localization/index.ts';
import { compositionState } from '../source-mode/state.ts';
import { reviewNotice } from './notice.ts';

export const setSuggesting = StateEffect.define<boolean>();
export const suggesting = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((on, effect) => (effect.is(setSuggesting) ? effect.value : on), value),
  provide: field =>
    EditorView.editorAttributes.from(field, (on): Record<string, string> => (on ? { class: 'ot-suggesting' } : {})),
});

/** Turns Suggest Edits on or off, saying which. */
export function toggleSuggesting(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const on = !view.state.field(suggesting);
  view.dispatch({
    effects: [setSuggesting.of(on), reviewNotice.of(t(on ? 'review.suggestingOn' : 'review.suggestingOff'))],
  });
  return true;
}

/** The review mark of `name` that `pos` lies in or at the edge of. */
function markAt(state: EditorState, pos: number, name: string): SyntaxNode | null {
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); node; node = node.parent)
      if (node.name === name) return node;
  }
  return null;
}
/** The span of a suggestion's own text that `from`–`to` lies in: an insertion's, or a replacement's new text. */
function ownText(state: EditorState, from: number, to: number): { mark: SyntaxNode; from: number; to: number } | null {
  const addition = markAt(state, from, 'CriticAddition');
  if (addition && addition.from + 3 <= from && to <= addition.to - 3)
    return { mark: addition, from: addition.from + 3, to: addition.to - 3 };
  const replacement = markAt(state, from, 'CriticSubstitution');
  const added = replacement?.getChild('CriticNew');
  if (replacement && added && added.from <= from && to <= added.to)
    return { mark: replacement, from: added.from, to: added.to };
  return null;
}
const kinds = ['CriticAddition', 'CriticDeletion', 'CriticSubstitution', 'CriticHighlight', 'CriticComment'];
/** Whether `from`–`to` touches the inside or the markers of any review mark. */
function touchesMark(state: EditorState, from: number, to: number): boolean {
  let found = false;
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (found) return false;
      if (kinds.includes(node.name) && node.to > from && node.from < to) found = true;
      return !found;
    },
  });
  return found;
}

/** The deletion mark that ends at `pos`, or starts there. */
function deletionAt(state: EditorState, pos: number, edge: 'end' | 'start'): SyntaxNode | null {
  const node = markAt(state, pos, 'CriticDeletion');
  return node && (edge === 'end' ? node.to === pos : node.from === pos) ? node : null;
}
const inner = (state: EditorState, node: SyntaxNode) => state.sliceDoc(node.from + 3, node.to - 3);
/** One character before or after `pos` on its line, a surrogate pair kept whole; null at a line's edge. */
function characterBeside(state: EditorState, pos: number, forward: boolean): [number, number] | null {
  const line = state.doc.lineAt(pos);
  if (forward ? pos >= line.to : pos <= line.from) return null;
  const code = state.doc.sliceString(forward ? pos : pos - 1, forward ? pos + 1 : pos).charCodeAt(0);
  const pair = forward ? code >= 0xd800 && code <= 0xdbff : code >= 0xdc00 && code <= 0xdfff;
  const width = pair ? 2 : 1;
  return forward ? [pos, pos + width] : [pos - width, pos];
}

const blocked = (message: string): TransactionSpec => ({ effects: reviewNotice.of(message) });

/** Suggests the deletion of `from`–`to`, joining a deletion mark on either side. */
function suggestDeletion(
  state: EditorState,
  from: number,
  to: number,
  forward: boolean,
  userEvent: string,
): TransactionSpec {
  let start = from,
    end = to,
    text = state.sliceDoc(from, to);
  const before = deletionAt(state, from, 'end');
  if (before) {
    start = before.from;
    text = inner(state, before) + text;
  }
  const after = deletionAt(state, to, 'start');
  if (after) {
    end = after.to;
    text += inner(state, after);
  }
  const insert = `{--${text}--}`;
  return {
    changes: { from: start, to: end, insert },
    selection: EditorSelection.cursor(forward ? start + insert.length : start),
    scrollIntoView: true,
    userEvent,
  };
}

/** The review mark that `pos` lies strictly inside, not at its edges. */
function enclosing(state: EditorState, pos: number): SyntaxNode | null {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent)
    if (kinds.includes(node.name) && node.from < pos && pos < node.to) return node;
  return null;
}
/** Whether `from`–`to` lies in a comment's note, which is edited as it is. */
function inNote(state: EditorState, from: number, to: number): boolean {
  const comment = enclosing(state, from) ?? markAt(state, from, 'CriticComment');
  return comment?.name === 'CriticComment' && comment.from + 3 <= from && to <= comment.to - 3;
}

function suggest(tr: Transaction): TransactionSpec | readonly TransactionSpec[] | Transaction {
  const state = tr.startState;
  const tracked = (['input.type', 'input.paste', 'input.drop', 'input.complete', 'delete'] as const).some(event =>
    tr.isUserEvent(event),
  );
  if (!tracked || tr.isUserEvent('input.type.compose')) return tr;
  const edits: { from: number; to: number; insert: string }[] = [];
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => edits.push({ from, to, insert: inserted.toString() }));
  // Several cursors, or a command's edits in more than one place, go through as they are.
  if (edits.length !== 1) return tr;
  const { from, to, insert } = edits[0];
  const userEvent = tr.annotation(Transaction.userEvent)!;
  const removed = state.sliceDoc(from, to);
  // One's own suggestion and a comment's note are edited as they are.
  const own = ownText(state, from, to);
  if (own) {
    // Emptying one's own insertion takes the mark away with it.
    if (!insert && own.mark.name === 'CriticAddition' && from === own.from && to === own.to)
      return {
        changes: { from: own.mark.from, to: own.mark.to },
        selection: EditorSelection.cursor(own.mark.from),
        userEvent,
      };
    return tr;
  }
  if (inNote(state, from, to)) return tr;
  // Line breaks are not tracked: a new line goes in as it is, and a review mark cannot
  // hold a paragraph break.
  if (insert.includes('\n') || removed.includes('\n')) {
    if (from === to || (!insert && removed === '\n' && !touchesMark(state, from, to))) return tr;
    return blocked(t('review.acrossLines'));
  }
  const head = tr.newSelection.main.head;
  const caret = (start: number) => EditorSelection.cursor(start + Math.max(0, Math.min(insert.length, head - from)));
  if (from === to) {
    // Typing just after or before an insertion goes on with it.
    const addition = markAt(state, from, 'CriticAddition');
    if (addition && (addition.to === from || addition.from === from)) {
      const at = addition.to === from ? addition.to - 3 : addition.from + 3;
      return { changes: { from: at, insert }, selection: caret(at), scrollIntoView: true, userEvent };
    }
    if (enclosing(state, from)) return blocked(t('review.insideMark'));
    return {
      changes: { from, insert: `{++${insert}++}` },
      selection: caret(from + 3),
      scrollIntoView: true,
      userEvent,
    };
  }
  if (!insert) {
    const forward = tr.isUserEvent('delete.forward');
    if (!touchesMark(state, from, to)) return suggestDeletion(state, from, to, forward, userEvent);
    // Deleting into a deletion mark deletes the character on its far side instead.
    const mark = markAt(state, forward ? from : to, 'CriticDeletion');
    if (mark && (forward ? mark.from === from : mark.to === to)) {
      const edge = forward ? mark.to : mark.from;
      const beside = characterBeside(state, edge, forward);
      if (!beside || touchesMark(state, beside[0], beside[1]))
        return { selection: EditorSelection.cursor(edge), scrollIntoView: true };
      return suggestDeletion(state, beside[0], beside[1], forward, userEvent);
    }
    // Deleting into one's own insertion from outside takes from its text.
    const addition = markAt(state, forward ? from : to, 'CriticAddition');
    if (addition && (forward ? addition.from === from : addition.to === to)) {
      const text = inner(state, addition);
      if (text.length <= 1)
        return {
          changes: { from: addition.from, to: addition.to },
          selection: EditorSelection.cursor(addition.from),
          userEvent,
        };
      const at = forward ? addition.from + 3 : addition.to - 4;
      return {
        changes: { from: at, to: at + 1 },
        selection: EditorSelection.cursor(forward ? addition.from : addition.to - 1),
        userEvent,
      };
    }
    return blocked(t('review.insideMark'));
  }
  if (touchesMark(state, from, to)) return blocked(t('review.insideMark'));
  const replaced = `{~~${removed}~>${insert}~~}`;
  return {
    changes: { from, to, insert: replaced },
    selection: EditorSelection.cursor(from + replaced.length - 3),
    scrollIntoView: true,
    userEvent,
  };
}

/** Text an input method put in while Suggest Edits is on, to mark once the input method is done. */
const composed = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, tr) {
    if (!tr.state.field(compositionState, false) || !tr.state.field(suggesting)) return null;
    let next = value && { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) };
    tr.changes.iterChangedRanges((_fromA, _toA, from, to) => {
      next = next ? { from: Math.min(next.from, from), to: Math.max(next.to, to) } : { from, to };
    });
    return next;
  },
});

const filter = EditorState.transactionFilter.of(tr => {
  const state = tr.startState;
  if (!state.field(suggesting, false) || state.readOnly) return tr;
  // The input method has finished: its text becomes one insertion, unless it went into one already.
  const range = state.field(composed, false);
  if (range && !tr.state.field(compositionState, false) && range.to > range.from) {
    const text = state.sliceDoc(range.from, range.to);
    if (text.includes('\n') || ownText(state, range.from, range.to) || touchesMark(state, range.from, range.to))
      return tr;
    const head = tr.newSelection.main.head;
    return [
      tr,
      {
        changes: [
          { from: range.from, insert: '{++' },
          { from: range.to, insert: '++}' },
        ],
        selection: EditorSelection.cursor(head >= range.to ? range.to + 6 : head + 3),
        userEvent: 'input.review',
        sequential: true,
      },
    ];
  }
  if (!tr.docChanged) return tr;
  return suggest(tr);
});

export const suggestEdits = [suggesting, composed, filter];
