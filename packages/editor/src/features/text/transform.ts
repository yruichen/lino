import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { TextCommand } from '@lino/protocol/editor-host';
import { compositionState } from '../source-mode/state.ts';

// Everyday text tools for any document: sort, reverse, deduplicate, join and tidy lines,
// and change the case of words. Line tools act on the lines a selection touches, or on the
// whole document when nothing is selected; joining with nothing selected joins the cursor's
// line with the next. Case tools act on the selection, or on the word at the cursor. Each
// run is one undo step and leaves the changed text selected.

export interface TextOptions {
  /** BCP 47 language for sorting and case, so that é sorts with e and i capitalises as İ
   * in Turkish. */
  locale?: string;
  /** Markdown ends a line with two spaces for a hard break; tidying keeps those. */
  markdown?: boolean;
}

const lineCommands = new Set<TextCommand>([
  'sort-lines',
  'sort-lines-descending',
  'reverse-lines',
  'unique-lines',
  'join-lines',
  'trim-whitespace',
]);

export function runTextCommand(view: EditorView, command: TextCommand, options: TextOptions = {}): boolean {
  // Rewriting text under an input method's composition would tear the composed text.
  if (view.state.readOnly || view.composing || view.state.field(compositionState, false)) return false;
  const spec = lineCommands.has(command)
    ? lineEdit(view.state, command, options)
    : caseEdit(view.state, command, options);
  if (!spec) return false;
  view.dispatch({ ...spec, userEvent: 'input.transform', scrollIntoView: true });
  return true;
}

interface Edit {
  changes: ChangeSpec[];
  selection: EditorSelection;
}

/** The line blocks the selection covers, merged where they touch. */
function blocks(state: EditorState, command: TextCommand): { from: number; to: number }[] {
  const ranges = state.selection.ranges;
  if (ranges.every(range => range.empty)) {
    if (command !== 'join-lines') return [{ from: 0, to: state.doc.length }];
    return ranges.map(range => {
      const line = state.doc.lineAt(range.head);
      return { from: line.from, to: line.number < state.doc.lines ? state.doc.line(line.number + 1).to : line.to };
    });
  }
  const covered = ranges
    .filter(range => !range.empty)
    .map(range => {
      // A selection that ends at the start of a line does not take that line.
      const end = range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
      return { from: state.doc.lineAt(range.from).from, to: state.doc.lineAt(end).to };
    })
    .sort((a, b) => a.from - b.from);
  const merged: { from: number; to: number }[] = [];
  for (const block of covered) {
    const last = merged.at(-1);
    if (last && block.from <= last.to + 1) last.to = Math.max(last.to, block.to);
    else merged.push({ ...block });
  }
  return merged;
}

function lineEdit(state: EditorState, command: TextCommand, options: TextOptions): Edit | undefined {
  const collator = new Intl.Collator(options.locale, { numeric: true, sensitivity: 'base' });
  const changes: ChangeSpec[] = [],
    selected: SelectionRange[] = [];
  let shift = 0;
  for (const { from, to } of blocks(state, command)) {
    const original = state.sliceDoc(from, to),
      lines = original.split('\n');
    // A document's final newline stays last, rather than sorting to the top as a blank line.
    const ending = lines.length > 1 && lines.at(-1) === '' ? lines.pop() : undefined;
    let result: string[];
    switch (command) {
      case 'sort-lines':
      case 'sort-lines-descending': {
        const direction = command === 'sort-lines' ? 1 : -1;
        result = lines
          .map((line, index) => ({ line, index }))
          .sort((a, b) => direction * collator.compare(a.line, b.line) || a.index - b.index)
          .map(entry => entry.line);
        break;
      }
      case 'reverse-lines':
        result = [...lines].reverse();
        break;
      case 'unique-lines': {
        // Blank lines separate paragraphs; only repeated text goes.
        const seen = new Set<string>();
        result = lines.filter(line => {
          if (!line.trim()) return true;
          if (seen.has(line)) return false;
          seen.add(line);
          return true;
        });
        break;
      }
      case 'join-lines':
        result = [
          lines
            .map((line, index) => (index ? line.trim() : line.trimEnd()))
            .filter((line, index) => !index || line)
            .join(' '),
        ];
        break;
      case 'trim-whitespace':
        result = lines.map((line, index) => {
          const hardBreak = options.markdown && / {2,}$/.test(line) && line.trim() && lines[index + 1]?.trim();
          return hardBreak ? line.replace(/[ \t]+$/, '  ') : line.replace(/[ \t]+$/, '');
        });
        break;
      default:
        return undefined;
    }
    if (ending !== undefined) result.push(ending);
    const replacement = result.join('\n');
    if (replacement !== original) changes.push({ from, to, insert: replacement });
    selected.push(EditorSelection.range(from + shift, from + shift + replacement.length));
    shift += replacement.length - original.length;
  }
  if (!changes.length) return undefined;
  return { changes, selection: EditorSelection.create(selected) };
}

function caseEdit(state: EditorState, command: TextCommand, options: TextOptions): Edit | undefined {
  const changes: ChangeSpec[] = [],
    selected: SelectionRange[] = [];
  let shift = 0;
  const ranges = [...state.selection.ranges]
    .map(range => (range.empty ? state.wordAt(range.head) : range))
    .filter((range): range is SelectionRange => !!range && !range.empty)
    .sort((a, b) => a.from - b.from)
    .filter((range, index, all) => !index || range.from >= all[index - 1].to);
  for (const range of ranges) {
    const original = state.sliceDoc(range.from, range.to);
    const replacement =
      command === 'uppercase'
        ? original.toLocaleUpperCase(options.locale)
        : command === 'lowercase'
          ? original.toLocaleLowerCase(options.locale)
          : command === 'title-case'
            ? titleCase(original, options.locale)
            : undefined;
    if (replacement === undefined) return undefined;
    if (replacement !== original) changes.push({ from: range.from, to: range.to, insert: replacement });
    selected.push(EditorSelection.range(range.from + shift, range.to + shift + replacement.length - original.length));
    shift += replacement.length - original.length;
  }
  if (!changes.length) return undefined;
  return { changes, selection: EditorSelection.create(selected) };
}

/** Capitalises each word's first letter and leaves the rest of the word as written, so
 * acronyms keep their capitals. */
function titleCase(text: string, locale?: string): string {
  return text.replace(
    /(^|[\s\p{Pd}"'“‘(\[/])(\p{Ll})/gu,
    (_, before: string, letter: string) => before + letter.toLocaleUpperCase(locale),
  );
}
