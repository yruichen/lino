// Show Changes: compares the document with the version last saved to disk and marks what
// is different. Added text is tinted, removed text is shown struck through where it was,
// and hovering either offers to put the saved text back. It reads only; nothing in the
// document changes until a change is reverted.
import { EditorSelection, StateEffect, StateField, Text, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, hoverTooltip, type DecorationSet } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';
import { showNotice } from '../notice/notice.ts';
import { diffText, type Change } from './diff.ts';

/** The saved version, set by the document session; null for a document never saved. */
export const setBaseline = StateEffect.define<Text | null>();
export const baseline = StateField.define<Text | null>({
  create: () => null,
  update: (value, tr) => tr.effects.reduce((next, effect) => (effect.is(setBaseline) ? effect.value : next), value),
});

export const setShowChanges = StateEffect.define<boolean>();
export const showChanges = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((next, effect) => (effect.is(setShowChanges) ? effect.value : next), value),
});

let cache: { saved: Text; doc: Text; changes: Change[] } | undefined;

/** The changes from the saved version to the document, or [] when there is no saved version. */
export function savedChanges(state: EditorState): Change[] {
  const saved = state.field(baseline);
  if (!saved) return [];
  if (cache && cache.saved === saved && cache.doc === state.doc) return cache.changes;
  const changes = saved.eq(state.doc) ? [] : diffText(saved.toString(), state.doc.toString());
  cache = { saved, doc: state.doc, changes };
  return changes;
}

/** Up to this many characters of removed text are shown inline; longer removals show a count. */
const INLINE = 160;

class Removed extends WidgetType {
  readonly text: string;
  readonly label: string;
  readonly block: boolean;
  constructor(text: string, label: string, block: boolean) {
    super();
    this.text = text;
    this.label = label;
    this.block = block;
  }
  eq(other: Removed) {
    return other.text === this.text && other.block === this.block && other.label === this.label;
  }
  toDOM() {
    const dom = document.createElement(this.block ? 'div' : 'span');
    dom.className = `ot-change-removed${this.block ? ' ot-change-removed-block' : ''}`;
    dom.setAttribute('aria-label', this.label);
    const shown = this.block ? this.text.replace(/\n$/, '') : this.text;
    dom.textContent = shown.length > INLINE ? `${shown.slice(0, INLINE)}…` : shown;
    return dom;
  }
  ignoreEvent() {
    return false;
  }
}

const added = Decoration.mark({ class: 'ot-change-added' });

function decorate(state: EditorState): DecorationSet {
  if (!state.field(showChanges)) return Decoration.none;
  const saved = state.field(baseline);
  if (!saved) return Decoration.none;
  const locale = state.facet(localeFacet);
  const ranges = [];
  for (const change of savedChanges(state)) {
    if (change.toA > change.fromA) {
      const text = saved.sliceString(change.fromA, change.toA);
      // Whole lines removed show as a struck block where they were.
      const block =
        text.endsWith('\n') &&
        (change.fromA === 0 || saved.sliceString(change.fromA - 1, change.fromA) === '\n') &&
        state.doc.lineAt(change.fromB).from === change.fromB &&
        change.toB === change.fromB;
      ranges.push(
        Decoration.widget({
          widget: new Removed(text, tFor(locale, 'compare.removedLabel', { text: text.slice(0, 80) }), block),
          side: -1,
          block,
        }).range(change.fromB),
      );
    }
    if (change.toB > change.fromB) ranges.push(added.range(change.fromB, change.toB));
  }
  return Decoration.set(ranges, true);
}

const changeDecorations = StateField.define<DecorationSet>({
  create: decorate,
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.startState.field(baseline) !== tr.state.field(baseline) ||
      tr.startState.field(showChanges) !== tr.state.field(showChanges)
    )
      return decorate(tr.state);
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

/** The change at `pos`: one whose added text holds it, or whose removed text stood there. */
export function changeAt(state: EditorState, pos: number, side: -1 | 1 = 1): Change | null {
  if (!state.field(showChanges)) return null;
  return (
    savedChanges(state).find(change =>
      change.toB > change.fromB
        ? side < 0
          ? change.fromB < pos && pos <= change.toB
          : change.fromB <= pos && pos < change.toB
        : change.fromB === pos,
    ) ?? null
  );
}

/** Puts the saved text of one change back, as one undo step. */
export function revertChange(view: EditorView, change: Change): boolean {
  const saved = view.state.field(baseline);
  if (!saved || view.state.readOnly) return false;
  const insert = saved.sliceString(change.fromA, change.toA);
  view.dispatch({
    changes: { from: change.fromB, to: change.toB, insert },
    selection: EditorSelection.cursor(change.fromB + insert.length),
    userEvent: 'input.revert',
  });
  view.focus();
  return true;
}

/** The hover card of a change: what it was, and Revert. */
export function changeCard(view: EditorView, change: Change): HTMLElement {
  const locale = view.state.facet(localeFacet);
  const saved = view.state.field(baseline);
  const before = saved?.sliceString(change.fromA, change.toA) ?? '';
  const dom = document.createElement('div');
  dom.className = 'ot-change-card';
  const title = document.createElement('p');
  title.textContent = tFor(
    locale,
    change.fromA === change.toA ? 'compare.added' : change.fromB === change.toB ? 'compare.removed' : 'compare.changed',
  );
  dom.append(title);
  if (before && change.fromB !== change.toB) {
    const was = document.createElement('p');
    was.className = 'ot-change-was';
    was.textContent = tFor(locale, 'compare.was', {
      text: before.length > INLINE ? `${before.slice(0, INLINE)}…` : before.trim(),
    });
    dom.append(was);
  }
  const revert = document.createElement('button');
  revert.type = 'button';
  revert.className = 'ot-change-revert';
  revert.textContent = tFor(locale, 'compare.revert');
  revert.addEventListener('mousedown', event => event.preventDefault());
  revert.addEventListener('click', () => revertChange(view, change));
  dom.append(revert);
  return dom;
}

const hover = hoverTooltip((view, pos, side) => {
  const change = changeAt(view.state, pos, side);
  if (!change) return null;
  return {
    pos: change.fromB,
    end: Math.max(change.toB, change.fromB),
    above: true,
    create: () => ({ dom: changeCard(view, change) }),
  };
});

/** Turns Show Changes on or off, and says what there is to see. */
export function toggleShowChanges(view: EditorView, on = !view.state.field(showChanges)): boolean {
  const locale = view.state.facet(localeFacet);
  if (on && !view.state.field(baseline)) {
    showNotice(view, tFor(locale, 'compare.unsaved'));
    return false;
  }
  view.dispatch({ effects: setShowChanges.of(on) });
  const count = on ? savedChanges(view.state).length : 0;
  showNotice(
    view,
    !on
      ? tFor(locale, 'compare.hidden')
      : count
        ? tFor(locale, 'compare.count', { count })
        : tFor(locale, 'compare.none'),
  );
  return true;
}

export const compareExtension: Extension = [baseline, showChanges, changeDecorations, hover];
