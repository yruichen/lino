// Reviewing the suggestions and comments that review marks hold: finding them, and
// accepting or rejecting one, those in the selection, or every suggestion at once.
import { EditorSelection, type ChangeSpec, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { ReviewNode } from './syntax.ts';

/** One thing to review: a suggested edit, a highlight, or a comment with the highlight it is on. */
export interface ReviewChange {
  kind: ReviewNode;
  from: number;
  to: number;
  /** Where a comment's highlighted text starts, when the comment is on a highlight. */
  highlight?: number;
}

const kinds = new Set<string>([
  'CriticAddition',
  'CriticDeletion',
  'CriticSubstitution',
  'CriticHighlight',
  'CriticComment',
]);
/** Suggested edits, which Accept All and Reject All settle; comments and highlights stay. */
export const isEdit = (change: ReviewChange) =>
  change.kind === 'CriticAddition' || change.kind === 'CriticDeletion' || change.kind === 'CriticSubstitution';

const opener = /\{(?:\+\+|--|~~|==|>>)/;
/** Whether the text has anything that opens a review mark: a quick test before a full count. */
export function mayHaveReviewMarks(state: EditorState): boolean {
  for (const text of state.doc.iter()) if (opener.test(text)) return true;
  return false;
}
// Blocks whose text is never Markdown inline content, so never holds a review mark.
const literal = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'FrontMatter', 'MathBlock']);

/** The review marks between `from` and `to`, in order; a highlight with a comment right after it is one. */
export function reviewChanges(state: EditorState, from = 0, to = state.doc.length, whole = false): ReviewChange[] {
  const tree = whole ? (ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)) : syntaxTree(state);
  const found: ReviewChange[] = [];
  tree.iterate({
    from,
    to,
    enter: node => {
      if (literal.has(node.name)) return false;
      if (!kinds.has(node.name)) return;
      const previous = found.at(-1);
      if (node.name === 'CriticComment' && previous?.kind === 'CriticHighlight' && previous.to === node.from)
        found[found.length - 1] = { kind: 'CriticComment', from: previous.from, to: node.to, highlight: previous.from };
      else found.push({ kind: node.name as ReviewNode, from: node.from, to: node.to });
      return false;
    },
  });
  // A highlight and its comment are one mark even when the range takes in only one of them.
  if (found.length) {
    found[0] = paired(state, tree, found[0]);
    found[found.length - 1] = paired(state, tree, found.at(-1)!);
  }
  return found;
}

function paired(state: EditorState, tree: ReturnType<typeof syntaxTree>, change: ReviewChange): ReviewChange {
  if (change.kind === 'CriticHighlight') {
    const comment = tree.resolveInner(change.to, 1);
    if (comment.name === 'CriticMark' && comment.parent?.name === 'CriticComment' && comment.parent.from === change.to)
      return { kind: 'CriticComment', from: change.from, to: comment.parent.to, highlight: change.from };
  } else if (change.kind === 'CriticComment' && change.highlight === undefined) {
    const highlight = tree.resolveInner(change.from, -1);
    if (
      highlight.name === 'CriticMark' &&
      highlight.parent?.name === 'CriticHighlight' &&
      highlight.parent.to === change.from
    )
      return { ...change, from: highlight.parent.from, highlight: highlight.parent.from };
  }
  return change;
}

/** The review mark holding `pos`, its edges included. */
export function changeAt(state: EditorState, pos: number): ReviewChange | null {
  return (
    reviewChanges(state, Math.max(0, pos - 1), Math.min(state.doc.length, pos + 1)).find(
      change => change.from <= pos && pos <= change.to,
    ) ?? null
  );
}

/** A comment's note, and the text a mark suggests or holds. */
export function noteOf(state: EditorState, change: ReviewChange): string {
  if (change.kind !== 'CriticComment') return '';
  const start =
    change.highlight === undefined ? change.from : state.sliceDoc(change.from, change.to).indexOf('{>>') + change.from;
  return state.sliceDoc(start + 3, change.to - 3).trim();
}

/** The text a mark is about, on one line and at most `limit` characters: what it inserts,
 * deletes or highlights, `old → new` for a replacement, and a comment's highlighted text. */
export function excerptOf(state: EditorState, change: ReviewChange, limit = 120): string {
  const text = state.sliceDoc(change.from, change.to);
  let inner: string;
  if (change.kind === 'CriticSubstitution') {
    const [before = '', after = ''] = text.slice(3, -3).split('~>');
    inner = `${before} → ${after}`;
  } else if (change.kind === 'CriticComment')
    inner =
      change.highlight === undefined ? '' : state.sliceDoc(change.highlight + 3, change.from + text.indexOf('{>>') - 3);
  else inner = text.slice(3, -3);
  const line = inner.split(/\s+/).join(' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** What the text reads once the change is accepted, or rejected. */
export function resolved(state: EditorState, change: ReviewChange, accept: boolean): string {
  const text = state.sliceDoc(change.from, change.to);
  switch (change.kind) {
    case 'CriticAddition':
      return accept ? text.slice(3, -3) : '';
    case 'CriticDeletion':
      return accept ? '' : text.slice(3, -3);
    case 'CriticSubstitution': {
      const arrow = text.indexOf('~>', 3);
      return accept ? text.slice(arrow + 2, -3) : text.slice(3, arrow);
    }
    case 'CriticHighlight':
      return text.slice(3, -3);
    case 'CriticComment':
      // Settling a comment removes it and leaves the text it was on.
      return change.highlight === undefined ? '' : text.slice(3, text.indexOf('==}{>>'));
  }
}

/**
 * Widens a removal by one space so that taking out a mark doesn't leave two spaces, or a
 * space before punctuation, behind: "a {--b--} c" becomes "a c" and "a {--b--}." becomes
 * "a.". It never reaches into the neighbouring changes, between `floor` and `ceiling`.
 */
function tidySpace(state: EditorState, spec: { from: number; to: number }, floor: number, ceiling: number): void {
  const before = spec.from > 0 ? state.sliceDoc(spec.from - 1, spec.from) : '\n';
  const after = state.sliceDoc(spec.to, spec.to + 1);
  if (after === ' ' && (before === ' ' || before === '\n') && spec.to + 1 < ceiling) spec.to++;
  else if (before === ' ' && /^(?:[.,;:!?)\]]|\n|)$/.test(after) && spec.from - 1 > floor) spec.from--;
}

/** Accepts or rejects `changes` in one step that undo takes back whole. Returns how many it settled. */
export function settle(view: EditorView, changes: readonly ReviewChange[], accept: boolean, follow = true): number {
  if (!changes.length || view.state.readOnly) return 0;
  const specs = changes.map(change => ({
    from: change.from,
    to: change.to,
    insert: resolved(view.state, change, accept),
  }));
  specs.forEach((spec, index) => {
    if (!spec.insert) tidySpace(view.state, spec, specs[index - 1]?.to ?? -1, specs[index + 1]?.from ?? Infinity);
  });
  const set = view.state.changes(specs satisfies ChangeSpec[]);
  const last = changes.at(-1)!;
  view.dispatch({
    changes: set,
    ...(follow
      ? {
          selection: EditorSelection.cursor(set.mapPos(last.to, 1)),
          effects: EditorView.scrollIntoView(set.mapPos(last.from, -1), { y: 'nearest' }),
        }
      : {}),
    userEvent: accept ? 'review.accept' : 'review.reject',
  });
  return changes.length;
}

/** The marks the selection touches, or the one at the cursor. */
export function selectedChanges(state: EditorState): ReviewChange[] {
  const found: ReviewChange[] = [];
  for (const range of state.selection.ranges) {
    const list = range.empty
      ? [changeAt(state, range.head)].filter(change => !!change)
      : reviewChanges(state, range.from, range.to).filter(change => change.to > range.from && change.from < range.to);
    for (const change of list) if (!found.some(other => other.from === change.from)) found.push(change);
  }
  return found.sort((a, b) => a.from - b.from);
}

/** The next mark after the cursor, or the one before it; wrapping round the document. */
export function adjacentChange(state: EditorState, forward: boolean): ReviewChange | null {
  const all = reviewChanges(state, 0, state.doc.length, true);
  const head = state.selection.main.head;
  const current = all.find(change => change.from <= head && head <= change.to);
  if (forward) {
    const after = current ? current.to : head;
    return all.find(change => change !== current && change.from >= after) ?? all[0] ?? null;
  }
  const before = current ? current.from : head;
  return [...all].reverse().find(change => change !== current && change.to <= before) ?? all.at(-1) ?? null;
}

/** Moves to a mark, with the caret just inside it so its card opens. */
export function goToChange(view: EditorView, change: ReviewChange): void {
  const inside = Math.min(change.to, change.from + 3);
  view.dispatch({
    selection: EditorSelection.cursor(inside),
    effects: EditorView.scrollIntoView(inside, { y: 'center' }),
    userEvent: 'select.review',
  });
}

/**
 * Wraps the selection as highlighted text with an empty comment after it, or puts an
 * empty comment at the caret, and leaves the caret in the comment to type the note.
 * Marks stay inside one paragraph, so a selection across paragraphs gets its comment at its end.
 */
export function addComment(view: EditorView): boolean {
  const state = view.state;
  if (state.readOnly) return false;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  // Only words are marked as what the comment is about; a selected space is just a place.
  const highlight = /\S/.test(text) && !/\n\s*\n/.test(text) && !/[{}]/.test(text);
  const insert = highlight ? `{==${text}==}{>><<}` : '{>><<}';
  const from = highlight ? range.from : range.to;
  const caret = from + insert.length - 3;
  view.dispatch({
    changes: { from, to: range.to, insert },
    selection: EditorSelection.cursor(caret),
    scrollIntoView: true,
    userEvent: 'input.review',
  });
  return true;
}
