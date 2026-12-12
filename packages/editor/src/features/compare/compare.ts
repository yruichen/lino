// Show Changes: compares the document with the version last saved to disk and marks what
// is different. Added text is tinted, removed text is shown struck through where it was,
// and hovering either offers to put the saved text back. It reads only; nothing in the
// document changes until a change is reverted.
import { EditorSelection, StateEffect, StateField, Text, type EditorState, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  hoverTooltip,
  showTooltip,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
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

/** An earlier saved version chosen in Version History, compared instead of the last save. */
export interface ComparedVersion {
  saved: number;
  text: Text;
}
export const setCompared = StateEffect.define<ComparedVersion | null>();
export const compared = StateField.define<ComparedVersion | null>({
  create: () => null,
  update: (value, tr) => tr.effects.reduce((next, effect) => (effect.is(setCompared) ? effect.value : next), value),
});

/** What the document is compared with: the chosen earlier version, else the last save. */
export function compareBase(state: EditorState): Text | null {
  return state.field(compared, false)?.text ?? state.field(baseline);
}

export const setShowChanges = StateEffect.define<boolean>();
export const showChanges = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((next, effect) => (effect.is(setShowChanges) ? effect.value : next), value),
});

let cache: { saved: Text; doc: Text; changes: Change[] } | undefined;

/** The changes from the saved version to the document, or [] when there is no saved version. */
export function savedChanges(state: EditorState): Change[] {
  const saved = compareBase(state);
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
  const saved = compareBase(state);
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
      compareBase(tr.startState) !== compareBase(tr.state) ||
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
  const saved = compareBase(view.state);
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
  const saved = compareBase(view.state);
  const before = saved?.sliceString(change.fromA, change.toA) ?? '';
  const dom = document.createElement('div');
  dom.className = 'ot-change-card';
  const title = document.createElement('p');
  const kind = change.fromA === change.toA ? 'added' : change.fromB === change.toB ? 'removed' : 'changed';
  title.textContent = tFor(locale, view.state.field(compared, false) ? `history.${kind}` : `compare.${kind}`);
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
  if (on && !compareBase(view.state)) {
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

// How many changes there are, counted a moment after typing stops so a long document
// stays responsive; null while Show Changes is off or before the first count.
const setCount = StateEffect.define<number | null>();
export const changeCount = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setCount)) value = effect.value;
    return tr.state.field(showChanges) && compareBase(tr.state) ? value : null;
  },
});

const counter = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
      this.schedule(0);
    }
    update(update: ViewUpdate) {
      const before = update.startState,
        after = update.state;
      if (before.field(showChanges) !== after.field(showChanges) || compareBase(before) !== compareBase(after))
        this.schedule(0);
      else if (update.docChanged) this.schedule(300);
    }
    schedule(delay: number) {
      clearTimeout(this.timer);
      if (!this.view.state.field(showChanges)) return;
      this.timer = setTimeout(() => {
        const state = this.view.state;
        if (!this.view.dom.isConnected || !state.field(showChanges) || !compareBase(state)) return;
        const count = savedChanges(state).length;
        if (count !== state.field(changeCount)) this.view.dispatch({ effects: setCount.of(count) });
      }, delay);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

// Stepping to a change opens its card, until the caret leaves it or the text changes.
const showChange = StateEffect.define<Change | null>();
const shownChange = StateField.define<Change | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(showChange)) return effect.value;
    if (!value || tr.docChanged || !tr.state.field(showChanges)) return null;
    const head = tr.state.selection.main.head;
    return head >= value.fromB && head <= value.toB ? value : null;
  },
  provide: field =>
    showTooltip.compute([field], state => {
      const change = state.field(field);
      return change
        ? { pos: change.fromB, end: change.toB, above: false, create: view => ({ dom: changeCard(view, change) }) }
        : null;
    }),
});

/** Moves to the next change after the caret, or the previous one, wrapping round. */
export function stepChange(view: EditorView, forward: boolean): boolean {
  if (!view.state.field(showChanges) && !toggleShowChanges(view, true)) return false;
  const changes = savedChanges(view.state);
  if (!changes.length) return false;
  const shown = view.state.field(shownChange);
  const index = shown ? changes.findIndex(change => change.fromB === shown.fromB && change.toB === shown.toB) : -1;
  const head = view.state.selection.main.head;
  const target =
    index >= 0
      ? changes[(index + (forward ? 1 : changes.length - 1)) % changes.length]
      : forward
        ? (changes.find(change => change.fromB > head) ?? changes[0])
        : ([...changes].reverse().find(change => change.fromB < head) ?? changes[changes.length - 1]);
  view.dispatch({
    selection: EditorSelection.range(target.fromB, target.toB),
    effects: [showChange.of(target), EditorView.scrollIntoView(target.fromB, { y: 'center' })],
  });
  return true;
}

export const compareExtension: Extension = [
  baseline,
  compared,
  showChanges,
  changeDecorations,
  hover,
  changeCount,
  counter,
  shownChange,
];
