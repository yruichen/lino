import {
  CharCategory,
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
  type Transaction,
} from '@codemirror/state';
import { EditorView, crosshairCursor, keymap, rectangularSelection } from '@codemirror/view';
import { addCursorAbove, addCursorBelow } from '@codemirror/commands';
import { SearchCursor, selectNextOccurrence } from '@codemirror/search';
import type { SelectionCommand } from '@lino/protocol/editor-host';

// Several cursors type, delete and format at every place at once: the next match of a
// word, every match of it, the line above or below, or a column dragged with Option.
// Escape goes back to one cursor (the default keymap's simplifySelection).

type Target = { state: EditorState; dispatch: (transaction: Transaction) => void };

/** Runs a CodeMirror command on a state alone and gives back the selection it chose. */
function chosen(state: EditorState, command: (target: Target) => boolean): EditorState | undefined {
  let next: EditorState | undefined;
  return command({ state, dispatch: transaction => (next = transaction.state) }) ? next : undefined;
}

/** More cursors than this would make every keystroke slow; the rest stay unselected. */
export const OCCURRENCE_LIMIT = 2000;

/** Every match of the selected text, or of the word at the cursor as a whole word (so a
 * cursor in "cat" leaves "catalog" alone). The match that holds the cursor stays the main
 * selection, so the view does not jump. */
export function selectAllOccurrences(state: EditorState): EditorSelection | undefined {
  const word = state.selection.main.empty;
  const start = word ? chosen(state, selectNextOccurrence)?.selection.main : state.selection.main;
  if (!start || start.empty) return undefined;
  const text = state.sliceDoc(start.from, start.to);
  const isWord = state.charCategorizer(start.from);
  const ranges: SelectionRange[] = [];
  let main = 0;
  for (const cursor = new SearchCursor(state.doc, text); !cursor.next().done && ranges.length < OCCURRENCE_LIMIT; ) {
    const { from, to } = cursor.value;
    const whole =
      (from === 0 || isWord(state.sliceDoc(from - 1, from)) !== CharCategory.Word) &&
      (to === state.doc.length || isWord(state.sliceDoc(to, to + 1)) !== CharCategory.Word);
    if (word && !whole) continue;
    if (from === start.from) main = ranges.length;
    ranges.push(EditorSelection.range(from, to));
  }
  return ranges.length ? EditorSelection.create(ranges, main) : undefined;
}

/** A selection over several lines becomes one selection per line, so each line can be
 * edited at once; lines it only touches at their start are left out. */
export function splitIntoLines(state: EditorState): EditorSelection | undefined {
  const ranges: SelectionRange[] = [];
  let split = false;
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from);
    const last = state.doc.lineAt(range.to);
    if (first.number === last.number) {
      ranges.push(range);
      continue;
    }
    split = true;
    for (let number = first.number; number <= last.number; number++) {
      const line = state.doc.line(number);
      if (number === last.number && range.to === line.from) break;
      ranges.push(EditorSelection.range(Math.max(line.from, range.from), Math.min(line.to, range.to)));
    }
  }
  return split ? EditorSelection.create(ranges, ranges.length - 1) : undefined;
}

export function runSelectionCommand(view: EditorView, command: SelectionCommand): boolean {
  view.focus();
  if (command === 'add-cursor-above') return addCursorAbove(view);
  if (command === 'add-cursor-below') return addCursorBelow(view);
  if (command === 'select-next-occurrence') return selectNextOccurrence(view);
  const selection =
    command === 'select-all-occurrences' ? selectAllOccurrences(view.state) : splitIntoLines(view.state);
  if (!selection) return false;
  view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' });
  return true;
}

/** Several selections, Option-drag for a column, and the keys for the commands above that
 * the menus also give (⌥⌘↑ and ⌥⌘↓ come with the default keymap). */
export const multipleSelections: Extension = [
  EditorState.allowMultipleSelections.of(true),
  rectangularSelection(),
  crosshairCursor(),
  keymap.of([
    { key: 'Mod-d', run: view => runSelectionCommand(view, 'select-next-occurrence'), preventDefault: true },
    { key: 'Mod-Shift-d', run: view => runSelectionCommand(view, 'select-all-occurrences'), preventDefault: true },
  ]),
];
