// Making a cloze card while writing: wrap the selected words as `{{c1::…}}`, numbered after
// the paragraph's other clozes, so each new one becomes a card of its own.
import { EditorSelection } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';

/** The lines of the paragraph around a position: up to the blank lines on either side. */
function paragraphAround(view: EditorView, position: number): { from: number; to: number } {
  const doc = view.state.doc;
  let first = doc.lineAt(position),
    last = first;
  while (first.number > 1 && doc.line(first.number - 1).text.trim()) first = doc.line(first.number - 1);
  while (last.number < doc.lines && doc.line(last.number + 1).text.trim()) last = doc.line(last.number + 1);
  return { from: first.from, to: last.to };
}

/**
 * Wraps the selection as a cloze deletion, or puts an empty one at the cursor. A new cloze
 * takes the next number in its paragraph; `same` reuses the latest number, so that both
 * blanks belong to one card.
 */
export function insertCloze(view: EditorView, same = false): boolean {
  if (view.state.readOnly) return false;
  const range = view.state.selection.main;
  const paragraph = paragraphAround(view, range.from);
  const numbers = [...view.state.sliceDoc(paragraph.from, paragraph.to).matchAll(/\{\{c(\d{1,3})::/g)].map(match =>
    Number(match[1]),
  );
  const highest = numbers.length ? Math.max(...numbers) : 0;
  const number = same && highest ? highest : highest + 1;
  const selected = view.state.sliceDoc(range.from, range.to);
  // Spaces around the selection stay outside the cloze, where they read as spaces.
  const lead = selected.length - selected.trimStart().length,
    trail = selected.length - selected.trimEnd().length;
  const from = range.empty ? range.from : range.from + lead,
    to = range.empty ? range.to : Math.max(from, range.to - trail);
  const open = `{{c${number}::`;
  view.dispatch({
    changes: [
      { from, insert: open },
      { from: to, insert: '}}' },
    ],
    selection: range.empty
      ? EditorSelection.cursor(from + open.length)
      : EditorSelection.range(from + open.length, to + open.length),
    scrollIntoView: true,
    userEvent: 'input.cloze',
  });
  return true;
}

export const clozeKeymap = keymap.of([
  { key: 'Mod-Shift-c', run: view => insertCloze(view), preventDefault: true },
  { key: 'Mod-Shift-Alt-c', run: view => insertCloze(view, true), preventDefault: true },
]);
