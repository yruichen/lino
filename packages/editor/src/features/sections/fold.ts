// Folding a Markdown document's sections: a heading's toggle hides what lies under it, up
// to the next heading of its level or above, and a small pill in its place says how many
// words it holds. Long drafts read as their outline, one section open at a time.
import { EditorSelection, RangeSetBuilder, type EditorState, type StateEffect } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { codeFolding, foldEffect, foldable, foldedRanges, syntaxTree, unfoldEffect } from '@codemirror/language';
import { countText } from '../analysis/model.ts';
import { localeFacet } from '../../localization/editor.ts';
import { formatNumber, tFor, type Locale } from '../../localization/index.ts';

const headingLevel = (name: string) => {
  const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
  return match ? Number(match[1]) : null;
};

/** The headings of the document from `from` to `to`, as their first lines. */
function headingLines(
  state: EditorState,
  from = 0,
  to = state.doc.length,
): { from: number; to: number; level: number }[] {
  const found: { from: number; to: number; level: number }[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      const level = headingLevel(node.name);
      if (level === null) return node.name === 'Document' || node.name === 'Blockquote' ? undefined : false;
      const line = state.doc.lineAt(node.from);
      // A Setext heading's text ends where its underline begins.
      found.push({ from: line.from, to: line.to, level });
      return false;
    },
  });
  return found;
}

/** What a heading's section folds to: the range under its first line, or null when it holds nothing. */
export function sectionRange(
  state: EditorState,
  heading: { from: number; to: number },
): { from: number; to: number } | null {
  return foldable(state, heading.from, heading.to);
}
/** The fold that starts at the end of a heading's first line, if any. */
function foldAt(state: EditorState, pos: number): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  foldedRanges(state).between(pos, pos, (from, to) => {
    if (from === pos) found = { from, to };
  });
  return found;
}
/** A heading's own text, up to its first subheading, without the blank lines after it. */
function bodyRange(state: EditorState, heading: { to: number }, next: { from: number } | undefined) {
  let to = next ? next.from : state.doc.length;
  while (to > heading.to && /\s/.test(state.sliceDoc(to - 1, to))) to--;
  return to > heading.to ? { from: heading.to, to } : null;
}

/** The heading of the section the caret is in, at any level. */
export function headingAt(state: EditorState, pos: number): { from: number; to: number; level: number } | null {
  return (
    headingLines(state, 0, pos)
      .filter(heading => heading.from <= pos)
      .at(-1) ?? null
  );
}

/** Folds or unfolds a heading's section; folding puts the caret at the end of its heading. */
export function toggleSection(view: EditorView, heading: { from: number; to: number }): boolean {
  const folded = foldAt(view.state, heading.to);
  if (folded) {
    view.dispatch({ effects: unfoldEffect.of(folded) });
    return true;
  }
  const range = sectionRange(view.state, heading);
  if (!range) return false;
  const head = view.state.selection.main.head;
  view.dispatch({
    effects: foldEffect.of(range),
    ...(head > range.from && head <= range.to ? { selection: EditorSelection.cursor(heading.to) } : {}),
  });
  return true;
}

/**
 * Folds the text under every heading, so the document reads as its outline with each
 * heading still in view; or unfolds everything.
 */
export function foldAllSections(view: EditorView, fold: boolean): boolean {
  const effects: StateEffect<unknown>[] = [];
  const state = view.state;
  if (fold) {
    const headings = headingLines(state);
    headings.forEach((heading, index) => {
      const range = bodyRange(state, heading, headings[index + 1]);
      const folded = foldAt(state, heading.to);
      if (folded && (folded.to !== range?.to || !range)) return;
      if (range && !folded) effects.push(foldEffect.of(range));
    });
  } else
    foldedRanges(state).between(0, state.doc.length, (from, to) => void effects.push(unfoldEffect.of({ from, to })));
  if (!effects.length) return false;
  const head = state.selection.main.head;
  const heading = fold ? headingAt(state, head) : null;
  view.dispatch({
    effects,
    ...(heading && head > heading.to ? { selection: EditorSelection.cursor(heading.to) } : {}),
  });
  return true;
}

export function runSectionCommand(view: EditorView, command: 'toggle-fold' | 'fold-all' | 'unfold-all'): boolean {
  if (command !== 'toggle-fold') return foldAllSections(view, command === 'fold-all');
  const heading = headingAt(view.state, view.state.selection.main.head);
  return heading ? toggleSection(view, heading) : false;
}

class FoldToggle extends WidgetType {
  readonly folded: boolean;
  readonly locale: Locale;
  readonly at: number;
  constructor(folded: boolean, locale: Locale, at: number) {
    super();
    this.folded = folded;
    this.locale = locale;
    this.at = at;
  }
  override eq(other: FoldToggle): boolean {
    return other.folded === this.folded && other.locale === this.locale && other.at === this.at;
  }
  override toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = this.folded ? 'ot-fold-toggle ot-folded' : 'ot-fold-toggle';
    button.tabIndex = -1;
    const label = tFor(this.locale, this.folded ? 'sections.unfold' : 'sections.fold');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-expanded', String(!this.folded));
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', event => {
      event.preventDefault();
      const line = view.state.doc.lineAt(Math.min(this.at, view.state.doc.length));
      toggleSection(view, line);
    });
    return button;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

function toggles(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const locale = view.state.facet(localeFacet);
  for (const { from, to } of view.visibleRanges)
    for (const heading of headingLines(view.state, from, to)) {
      const folded = !!foldAt(view.state, heading.to);
      if (!folded && !sectionRange(view.state, heading)) continue;
      builder.add(
        heading.from,
        heading.from,
        Decoration.widget({ widget: new FoldToggle(folded, locale, heading.from), side: -1 }),
      );
    }
  return builder.finish();
}
const foldToggles = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = toggles(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state) ||
        foldedRanges(update.startState) !== foldedRanges(update.state) ||
        update.startState.facet(localeFacet) !== update.state.facet(localeFacet)
      )
        this.decorations = toggles(update.view);
    }
  },
  { decorations: plugin => plugin.decorations },
);

export const sectionFolding = [
  codeFolding({
    preparePlaceholder: (state, range) => ({
      words: countText(state.sliceDoc(range.from, range.to)).words,
      locale: state.facet(localeFacet),
    }),
    placeholderDOM: (_view, onclick, prepared: { words: number; locale: Locale }) => {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'ot-fold-placeholder';
      const count = formatNumber(prepared.locale, prepared.words);
      pill.textContent = tFor(prepared.locale, 'sections.hidden', { count });
      pill.title = tFor(prepared.locale, 'sections.unfold');
      pill.setAttribute('aria-label', `${pill.textContent}. ${pill.title}`);
      pill.addEventListener('mousedown', event => event.preventDefault());
      pill.addEventListener('click', onclick);
      return pill;
    },
  }),
  foldToggles,
];
