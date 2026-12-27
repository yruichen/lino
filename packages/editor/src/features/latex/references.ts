import { StateEffect, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  hoverTooltip,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { t } from '../../localization/index.ts';
import type { LatexSymbols } from './completion.ts';

// Citation keys and label references checked against the project while typing: a key no
// `.bib` defines and a label no source defines are underlined before any compile. Hovering
// a key shows its entry or where the label is; ⌘-click goes there, or brings in an entry
// that only My Library has. Only the visible lines are scanned, so the work follows the
// window, not the document; the key being typed is left alone until the cursor leaves it.

/** natbib's, biblatex's and the standard citation commands; the Rust project scan knows
 * the same names. */
const CITATION = String.raw`\\(?:no)?(?:[cC]ite[pt]?|citealp|citealt|citeauthor|citeyear|citeyearpar|citenum|[pP]arencite|[tT]extcite|[aA]utocite|footcite|footcitetext|fullcite|[sS]martcite|supercite)\*?(?:\[[^\]\n]*\]){0,2}\{([^}\n]*)\}`;
const REFERENCE = String.raw`\\(?:ref|eqref|pageref|autoref|nameref|vref|cref|Cref|cpageref|Cpageref|labelcref)\*?\{([^}\n]*)\}`;
const KEYS = new RegExp(`${CITATION}|${REFERENCE}`, 'g');

export interface KeyUse {
  kind: 'cite' | 'ref';
  key: string;
  from: number;
  to: number;
}

/** The citation keys and label references on a line, skipping its comment. */
export function lineKeys(text: string, offset: number): KeyUse[] {
  const code = text.slice(0, commentStart(text));
  const uses: KeyUse[] = [];
  for (const match of code.matchAll(KEYS)) {
    const kind = match[1] !== undefined ? 'cite' : 'ref';
    const list = match[1] ?? match[2];
    // The list sits just before the closing brace.
    let at = offset + match.index! + match[0].length - 1 - list.length;
    for (const part of list.split(',')) {
      const key = part.trim();
      const from = at + part.indexOf(key);
      if (key && key !== '*') uses.push({ kind, key, from, to: from + key.length });
      at += part.length + 1;
    }
  }
  return uses;
}

/** Where an unescaped `%` starts a comment, or the line's length. */
function commentStart(text: string): number {
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '%') return index;
  }
  return text.length;
}

/** The key at a position, if any. */
export function keyAt(state: EditorState, position: number): KeyUse | undefined {
  const line = state.doc.lineAt(position);
  return lineKeys(line.text, line.from).find(use => use.from <= position && position <= use.to);
}

/** Labels and `\bibitem` keys the document defines itself, so a label written a moment ago
 * is not marked before the project is read again. One scan per version of the text. */
const ownKeys = new WeakMap<Text, { labels: Set<string>; items: Set<string> }>();
function documentKeys(doc: Text): { labels: Set<string>; items: Set<string> } {
  let keys = ownKeys.get(doc);
  if (!keys) {
    const text = doc.toString();
    keys = {
      labels: new Set([...text.matchAll(/\\label\{([^}\n]+)\}/g)].map(match => match[1].trim())),
      items: new Set(
        [...text.matchAll(/\\bibitem(?:\[[^\]\n]*\])?\{([^}\n]+)\}/g)].map(match => match[1].trim().toLowerCase()),
      ),
    };
    ownKeys.set(doc, keys);
  }
  return keys;
}

/** What the project knows about a key: its entry or label, and whether it is defined. */
interface Known {
  defined: boolean;
  /** Only checked keys are marked when undefined. */
  checked: boolean;
  entry?: NonNullable<LatexSymbols['entries']>[number];
  site?: NonNullable<LatexSymbols['sites']>[number];
  inLibrary?: boolean;
}

class Lookup {
  private readonly citations: Set<string>;
  private readonly labels: Set<string>;
  private readonly entries = new Map<string, NonNullable<LatexSymbols['entries']>[number]>();
  private readonly sites = new Map<string, NonNullable<LatexSymbols['sites']>[number]>();
  private readonly library: Set<string>;
  readonly symbols: LatexSymbols;
  constructor(symbols: LatexSymbols) {
    this.symbols = symbols;
    this.citations = new Set(symbols.citations.map(key => key.toLowerCase()));
    this.labels = new Set(symbols.labels);
    for (const entry of symbols.entries ?? []) this.entries.set(entry.key.toLowerCase(), entry);
    for (const site of symbols.sites ?? []) if (!this.sites.has(site.name)) this.sites.set(site.name, site);
    this.library = new Set((symbols.library ?? []).map(item => item.key.toLowerCase()));
  }
  find(doc: Text, use: KeyUse): Known {
    if (use.kind === 'cite') {
      const key = use.key.toLowerCase();
      const entry = this.entries.get(key);
      return {
        defined: !!entry || this.citations.has(key) || documentKeys(doc).items.has(key),
        checked: !!this.symbols.complete?.citations,
        entry,
        inLibrary: this.library.has(key),
      };
    }
    const site = this.sites.get(use.key);
    return {
      defined: !!site || this.labels.has(use.key) || documentKeys(doc).labels.has(use.key),
      checked: !!this.symbols.complete?.labels,
      site,
    };
  }
}

const lookups = new WeakMap<LatexSymbols, Lookup>();

/** Whether the project was read whole and has no such citation or label. */
export function undefinedKey(doc: Text, symbols: LatexSymbols | undefined, kind: 'cite' | 'ref', key: string): boolean {
  if (!symbols) return false;
  let lookup = lookups.get(symbols);
  if (!lookup) lookups.set(symbols, (lookup = new Lookup(symbols)));
  const known = lookup.find(doc, { kind, key, from: 0, to: 0 });
  return known.checked && !known.defined;
}

/** Sent when the project's symbols change, so marks are drawn again. */
export const symbolsChanged = StateEffect.define<null>();

const undefinedMark = Decoration.mark({ class: 'cm-latex-undefined' });

function marks(view: EditorView, lookup: Lookup): DecorationSet {
  const { state } = view;
  const head = state.selection.main.head;
  const ranges: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let position = from; position <= to; ) {
      const line = state.doc.lineAt(position);
      for (const use of lineKeys(line.text, line.from)) {
        // The key being typed is not finished yet.
        if (use.from <= head && head <= use.to) continue;
        const known = lookup.find(state.doc, use);
        if (known.checked && !known.defined) ranges.push(undefinedMark.range(use.from, use.to));
      }
      position = line.to + 1;
    }
  }
  return Decoration.set(ranges, true);
}

export interface ReferenceHost {
  symbols(): LatexSymbols;
  /** Shows a line of a project file; this document when it is `current`. */
  open(file: string, line: number): void;
  /** Brings My Library's entry into the project. */
  bring(key: string): void;
}

export function latexReferences(host: ReferenceHost): Extension {
  let lookup = new Lookup(host.symbols());
  const current = () => {
    const symbols = host.symbols();
    if (symbols !== lookup.symbols) lookup = new Lookup(symbols);
    return lookup;
  };
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = marks(view, current());
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some(transaction => transaction.effects.some(effect => effect.is(symbolsChanged)))
        )
          this.decorations = marks(update.view, current());
      }
    },
    { decorations: value => value.decorations },
  );

  const card = hoverTooltip((view, position) => {
    const use = keyAt(view.state, position);
    if (!use) return null;
    const known = current().find(view.state.doc, use);
    if (known.defined && !known.entry && !known.site) return null;
    return {
      pos: use.from,
      end: use.to,
      above: true,
      create: () => ({ dom: cardFor(use, known) }),
    };
  });

  const click = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!(event.metaKey || event.ctrlKey) || event.button !== 0 || view.composing) return false;
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const use = position === null ? undefined : keyAt(view.state, position);
      if (!use) return false;
      const known = current().find(view.state.doc, use);
      if (known.entry) host.open(known.entry.file, known.entry.line);
      else if (known.site) host.open(known.site.file, known.site.line);
      else if (use.kind === 'cite' && !known.defined && known.inLibrary) host.bring(use.key);
      else return false;
      // Not a second cursor: the key went somewhere.
      event.preventDefault();
      return true;
    },
  });

  return [plugin, card, click, theme];
}

function cardFor(use: KeyUse, known: Known): HTMLElement {
  const dom = document.createElement('div');
  dom.className = 'cm-latex-card';
  const add = (className: string, text: string) => {
    const part = document.createElement('div');
    part.className = className;
    part.textContent = text;
    dom.append(part);
  };
  if (known.entry) {
    const { title, author, year, file } = known.entry;
    add('cm-latex-card-title', title || use.key);
    const byline = [author, year].filter(Boolean).join(' · ');
    if (byline) add('cm-latex-card-line', byline);
    add('cm-latex-card-note', `${file} — ${t('latex.openHint')}`);
  } else if (known.site) {
    add('cm-latex-card-line', t('latex.labelAt', { file: known.site.file, line: known.site.line }));
    add('cm-latex-card-note', t('latex.openHint'));
  } else if (use.kind === 'cite') {
    add('cm-latex-card-line', t('latex.undefinedCitation', { key: use.key }));
    if (known.inLibrary) add('cm-latex-card-note', t('latex.inMyLibrary'));
  } else add('cm-latex-card-line', t('latex.undefinedLabel', { key: use.key }));
  return dom;
}

const theme = EditorView.baseTheme({
  '.cm-latex-undefined': {
    textDecoration: 'underline wavy #c8553d',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '3px',
  },
  '.cm-tooltip.cm-tooltip-hover:has(.cm-latex-card)': {
    border: '1px solid color-mix(in srgb, currentColor 14%, transparent)',
    borderRadius: '8px',
    boxShadow: '0 8px 24px rgb(0 0 0 / 0.12)',
  },
  '.cm-latex-card': {
    maxWidth: '420px',
    padding: '8px 12px',
    fontFamily: 'var(--ui-font, -apple-system, BlinkMacSystemFont, system-ui, sans-serif)',
    fontSize: '13px',
    lineHeight: '1.45',
  },
  '.cm-latex-card-title': { fontWeight: '600' },
  '.cm-latex-card-note': { marginTop: '3px', fontSize: '12px', opacity: '0.65' },
});
