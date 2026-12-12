// Restructuring a Markdown document by its sections: a section is a heading with everything
// under it, up to the next heading of its level or above. Moving one swaps it with the
// sibling before or after it, subsections and all; promoting or demoting one shifts every
// heading in it by a level. Each is one step that undo takes back whole.
import { EditorSelection, StateEffect, StateField, type EditorState } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';

type NoticeKey =
  | 'sections.noSection'
  | 'sections.firstSection'
  | 'sections.lastSection'
  | 'sections.topLevel'
  | 'sections.bottomLevel';

export type StructureCommand = 'move-section-up' | 'move-section-down' | 'promote-section' | 'demote-section';

interface Heading {
  /** The heading block: an ATX line, or a Setext heading's text and underline. */
  from: number;
  to: number;
  level: number;
  setext: boolean;
}

const headingLevel = (name: string) => {
  const match = /^(ATX|Setext)Heading([1-6])$/.exec(name);
  return match ? { level: Number(match[2]), setext: match[1] === 'Setext' } : null;
};

/** The document's top-level headings, in order: those in quotes or lists aren't sections. */
function headings(state: EditorState): Heading[] {
  const found: Heading[] = [];
  const top = syntaxTree(state).topNode.firstChild;
  for (let node = top; node; node = node.nextSibling) {
    const kind = headingLevel(node.name);
    if (kind) found.push({ from: node.from, to: node.to, ...kind });
  }
  return found;
}

/** Where the section of `headings[index]` ends: at the next heading of its level or above. */
function sectionEnd(state: EditorState, list: Heading[], index: number): number {
  const level = list[index].level;
  const next = list.slice(index + 1).find(heading => heading.level <= level);
  return next ? next.from : state.doc.length;
}

/** The index of the heading whose section holds `pos`, the closest one above it. */
function sectionIndex(list: Heading[], pos: number): number {
  let index = -1;
  list.forEach((heading, i) => {
    if (heading.from <= pos) index = i;
  });
  return index;
}

/** Splits a section's text into its content and the blank lines after it. */
function split(text: string): [string, string] {
  const body = text.replace(/\s+$/, '');
  return [body, text.slice(body.length)];
}

/**
 * Swaps two adjacent ranges, keeping the blank lines between and after them where they were,
 * so the last section of the document can move up even without a final newline.
 */
function swap(
  view: EditorView,
  first: { from: number; to: number },
  second: { from: number; to: number },
  caret: number,
  movingSecond: boolean,
) {
  const state = view.state;
  const [a, aSpace] = split(state.sliceDoc(first.from, first.to));
  const [b, bSpace] = split(state.sliceDoc(second.from, second.to));
  const insert = b + (aSpace || '\n\n') + a + bSpace;
  // The caret stays at the same place in the section it was in.
  const offset = movingSecond ? caret - second.from : caret - first.from;
  const anchor = movingSecond
    ? first.from + Math.min(offset, b.length)
    : first.from + b.length + (aSpace || '\n\n').length + Math.min(offset, a.length);
  view.dispatch({
    changes: { from: first.from, to: second.to, insert },
    selection: EditorSelection.cursor(anchor),
    effects: EditorView.scrollIntoView(anchor, { y: 'nearest' }),
    userEvent: 'move.section',
  });
}

/** Moves the section the caret is in before its previous sibling or after its next one. */
export function moveSection(view: EditorView, forward: boolean): boolean {
  const state = view.state;
  const caret = state.selection.main.head;
  const list = headings(state);
  const index = sectionIndex(list, caret);
  if (index < 0) return notify(view, caret, 'sections.noSection');
  const heading = list[index];
  const end = sectionEnd(state, list, index);
  if (forward) {
    const next = list.findIndex(other => other.from === end);
    if (next < 0 || list[next].level !== heading.level) return notify(view, heading.from, 'sections.lastSection');
    swap(view, { from: heading.from, to: end }, { from: end, to: sectionEnd(state, list, next) }, caret, false);
    return true;
  }
  // The sibling before is the closest heading above of the same level, with no parent between.
  let previous = -1;
  for (let i = index - 1; i >= 0 && list[i].level >= heading.level; i--)
    if (list[i].level === heading.level) {
      previous = i;
      break;
    }
  if (previous < 0) return notify(view, heading.from, 'sections.firstSection');
  swap(view, { from: list[previous].from, to: heading.from }, { from: heading.from, to: end }, caret, true);
  return true;
}

/** Writes a heading at `level` as ATX, keeping its text; a Setext heading becomes ATX. */
function rewrite(state: EditorState, heading: Heading, level: number): { from: number; to: number; insert: string } {
  if (!heading.setext) {
    const line = state.doc.lineAt(heading.from);
    const marks = /^ {0,3}(#+)/.exec(line.text)!;
    const from = line.from + marks[0].length - marks[1].length;
    return { from, to: from + marks[1].length, insert: '#'.repeat(level) };
  }
  const lines = state.sliceDoc(heading.from, heading.to).split('\n').slice(0, -1);
  const text = lines.map(line => line.trim()).join(' ');
  return { from: heading.from, to: heading.to, insert: `${'#'.repeat(level)} ${text}` };
}

/** Raises (`delta` -1) or lowers (+1) every heading in the caret's section by one level. */
export function shiftSection(view: EditorView, delta: -1 | 1): boolean {
  const state = view.state;
  const caret = state.selection.main.head;
  const list = headings(state);
  const index = sectionIndex(list, caret);
  if (index < 0) return notify(view, caret, 'sections.noSection');
  const end = sectionEnd(state, list, index);
  const inside = list.filter(heading => heading.from >= list[index].from && heading.from < end);
  if (inside.some(heading => heading.level + delta < 1 || heading.level + delta > 6))
    return notify(view, list[index].from, delta < 0 ? 'sections.topLevel' : 'sections.bottomLevel');
  const changes = state.changes(inside.map(heading => rewrite(state, heading, heading.level + delta)));
  view.dispatch({
    changes,
    selection: state.selection.map(changes),
    userEvent: delta < 0 ? 'promote.section' : 'demote.section',
  });
  return true;
}

export function runStructureCommand(view: EditorView, command: StructureCommand): boolean {
  if (view.state.readOnly) return false;
  switch (command) {
    case 'move-section-up':
      return moveSection(view, false);
    case 'move-section-down':
      return moveSection(view, true);
    case 'promote-section':
      return shiftSection(view, -1);
    case 'demote-section':
      return shiftSection(view, 1);
  }
}

// When a section can't move or change level, a short note by its heading says why, then fades.
const sectionNotice = StateEffect.define<{ pos: number; text: string } | null>();
const noticeField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(sectionNotice)) value = effect.value && noticeTooltip(effect.value);
    if (value && tr.docChanged) return null;
    return value;
  },
  provide: field => showTooltip.from(field),
});

function noticeTooltip(notice: { pos: number; text: string }): Tooltip {
  return {
    pos: notice.pos,
    above: true,
    create() {
      const dom = document.createElement('div');
      dom.className = 'ot-section-notice';
      dom.setAttribute('role', 'status');
      dom.textContent = notice.text;
      return { dom };
    },
  };
}

const timers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

function notify(view: EditorView, pos: number, key: NoticeKey): false {
  const text = tFor(view.state.facet(localeFacet), key);
  view.dispatch({ effects: sectionNotice.of({ pos, text }) });
  clearTimeout(timers.get(view));
  timers.set(
    view,
    setTimeout(() => {
      if (view.dom.isConnected) view.dispatch({ effects: sectionNotice.of(null) });
    }, 2500),
  );
  return false;
}

export const sectionStructure = [noticeField];
