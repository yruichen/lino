// Citations in Markdown: `[@key]` keys are suggested while typing, marked in the text,
// explained on hover, and underlined when no bibliography of the document has them. The
// entries come from the host: the `.bib` files the front matter's `bibliography:` names,
// else those beside the document, then My Library's entries those lack.
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import {
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  hoverTooltip,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';
import { mediaHost } from '../media/state.ts';
import { crossKind } from '../crossrefs/syntax.ts';

export interface CitationEntry {
  key: string;
  title: string | null;
  author: string | null;
  year: string | null;
  /** Everyone who wrote it, for a reference list. */
  names?: string | null;
  /** The journal, book or publisher. */
  source?: string | null;
  /** The `.bib` it is in; empty for My Library. */
  file: string;
  line: number;
  library: boolean;
}
export interface CitationList {
  entries: CitationEntry[];
  /** Every entry of the document's bibliographies is listed, so a missing key is undefined. */
  complete: boolean;
}

export const setCitations = StateEffect.define<CitationList | null>();
export const citations = StateField.define<{ list: CitationList; byKey: Map<string, CitationEntry> } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(setCitations))
        value = effect.value
          ? { list: effect.value, byKey: new Map(effect.value.entries.map(entry => [entry.key, entry])) }
          : null;
    return value;
  },
});

/** A front matter field's values: one scalar, a `[a, b]` list or a block of `- a` items. */
export function frontMatterValues(text: string, name: string): string[] {
  const head = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(text);
  if (!head) return [];
  const lines = head[1].split(/\r?\n/);
  const unquote = (value: string) =>
    value
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
      .trim();
  const field = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}\\s*:\\s*(.*)$`);
  for (let index = 0; index < lines.length; index++) {
    const match = field.exec(lines[index]);
    if (!match) continue;
    const value = match[1].trim();
    if (value.startsWith('['))
      return value
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map(unquote)
        .filter(Boolean);
    if (value) return [unquote(value)].filter(Boolean);
    const items: string[] = [];
    for (let next = index + 1; next < lines.length; next++) {
      const item = /^\s+-\s+(.*)$/.exec(lines[next]);
      if (!item) break;
      items.push(unquote(item[1]));
    }
    return items.filter(Boolean);
  }
  return [];
}

/** The bibliographies the front matter names in `bibliography:`, as one value or a list. */
export function frontMatterBibliographies(text: string): string[] {
  return frontMatterValues(text, 'bibliography');
}

/** Lists are asked for again after this long, when suggestions open, so new entries show. */
const FRESH_FOR = 20_000;
const loads = new WeakMap<EditorView, { at: number; named: string; request?: Promise<void> }>();

/** Asks the host for the entries, unless a fresh answer for the same bibliographies is in. */
export function loadCitations(view: EditorView, force = false): Promise<void> {
  const host = mediaHost(view);
  if (!host) return Promise.resolve();
  const named = frontMatterBibliographies(view.state.sliceDoc(0, Math.min(view.state.doc.length, 8192)));
  const key = JSON.stringify(named);
  const last = loads.get(view);
  if (last?.request) return last.request;
  if (!force && last && last.named === key && Date.now() - last.at < FRESH_FOR) return Promise.resolve();
  const request = host.assets.request('list-citations', key).then(
    answer => {
      loads.set(view, { at: Date.now(), named: key });
      if (!view.dom.isConnected) return;
      const value = JSON.parse(answer ?? 'null') as CitationList | null;
      if (value && Array.isArray(value.entries)) view.dispatch({ effects: setCitations.of(value) });
    },
    () => {
      loads.set(view, { at: Date.now(), named: key });
    },
  );
  loads.set(view, { at: last?.at ?? 0, named: last?.named ?? '', request });
  return request;
}

/** Whether the document cites anything, so a document that doesn't asks the host for nothing. */
export function cites(state: EditorState): boolean {
  let found = false;
  syntaxTree(state).iterate({
    enter(node) {
      if (found) return false;
      if (node.name === 'CitationKey' && !crossKind(state.sliceDoc(node.from + 1, node.to))) found = true;
    },
  });
  return found;
}

const loader = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private named: string;
    private readonly view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
      this.named = JSON.stringify(frontMatterBibliographies(view.state.sliceDoc(0, 8192)));
      this.timer = setTimeout(() => {
        if (cites(view.state)) void loadCitations(view);
      }, 300);
    }
    update(update: ViewUpdate) {
      if (!update.docChanged) return;
      const named = JSON.stringify(frontMatterBibliographies(update.state.sliceDoc(0, 8192)));
      // A citation typed into a document that had none, or a new `bibliography:`, loads the list.
      const wanted = named !== this.named || (!update.state.field(citations) && cites(update.state));
      this.named = named;
      if (!wanted) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void loadCitations(this.view, true), 500);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

const keyMark = Decoration.mark({ class: 'ot-citation-key' });
const missingMark = Decoration.mark({ class: 'ot-citation-key ot-citation-missing' });

function decorate(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const known = view.state.field(citations);
  for (const { from, to } of view.visibleRanges)
    syntaxTree(view.state).iterate({
      from,
      to,
      enter(node) {
        if (node.name !== 'CitationKey') return;
        const key = view.state.sliceDoc(node.from + 1, node.to);
        // `[@fig:id]` is a cross-reference, marked as one.
        if (crossKind(key)) return;
        const missing = known?.list.complete && !known.byKey.has(key);
        builder.add(node.from, node.to, missing ? missingMark : keyMark);
      },
    });
  return builder.finish();
}

const marks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorate(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.startState.field(citations) !== update.state.field(citations) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.decorations = decorate(update.view);
    }
  },
  { decorations: plugin => plugin.decorations },
);

/** The citation key at `pos`, without its `@`. */
export function citationKeyAt(state: EditorState, pos: number, side: -1 | 1 = 1) {
  for (
    let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(pos, side);
    node;
    node = node.parent
  )
    if (node.name === 'CitationKey')
      return { from: node.from, to: node.to, key: state.sliceDoc(node.from + 1, node.to) };
  return null;
}

/** "Lamport · 1994", or what there is of it. */
function byline(entry: CitationEntry): string {
  return [entry.author, entry.year].filter(Boolean).join(' · ');
}

/** The hover card of a key: the entry's title, author and year, and where it is. */
export function citationCard(state: EditorState, key: string): HTMLElement {
  const locale = state.facet(localeFacet);
  const known = state.field(citations, false);
  const entry = known?.byKey.get(key);
  const dom = document.createElement('div');
  dom.className = 'ot-citation-card';
  if (!entry) {
    dom.textContent = tFor(locale, known?.list.complete ? 'citations.missing' : 'citations.unknown', { key });
    return dom;
  }
  const title = dom.appendChild(document.createElement('strong'));
  title.textContent = entry.title ?? entry.key;
  const who = byline(entry);
  if (who) dom.appendChild(document.createElement('p')).textContent = who;
  const where = dom.appendChild(document.createElement('p'));
  where.className = 'ot-citation-source';
  where.textContent = entry.library
    ? tFor(locale, 'citations.library')
    : tFor(locale, 'citations.inFile', { file: entry.file, line: entry.line });
  return dom;
}

const hover = hoverTooltip((view, pos, side) => {
  const found = citationKeyAt(view.state, pos, side);
  if (!found || crossKind(found.key)) return null;
  return { pos: found.from, end: found.to, above: true, create: () => ({ dom: citationCard(view.state, found.key) }) };
});

const LITERAL = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'InlineMath',
  'MathBlock',
  'HTMLBlock',
  'FrontMatter',
]);

/** One suggestion per entry: the key, who and when beside it, the title below. */
export function citationOptions(entries: readonly CitationEntry[]): Completion[] {
  return entries.map(entry => ({
    label: entry.key,
    detail: byline(entry) || undefined,
    info: entry.title ?? undefined,
    type: 'text',
    // The document's own bibliographies come before My Library.
    boost: entry.library ? -1 : 0,
  }));
}

export async function citationCompletionSource(context: CompletionContext): Promise<CompletionResult | null> {
  const typed = context.matchBefore(/@[\p{L}\p{N}_:.#$%&\-+?<>~/]*$/u);
  if (!typed || !context.view) return null;
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, typed.from - line.from);
  // Only inside an open bracket, after its start, a space, `;` or `-`.
  if (!/(?:^|[\s;[-])$/.test(before) || before.lastIndexOf('[') <= before.lastIndexOf(']')) return null;
  for (
    let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(context.state).resolveInner(context.pos, -1);
    node;
    node = node.parent
  )
    if (LITERAL.has(node.name)) return null;
  await loadCitations(context.view);
  const known = context.state.field(citations, false) ?? context.view.state.field(citations, false);
  if (context.aborted) return null;
  // With nothing to cite yet, a bare `[@` says where references come from, so the
  // writer isn't left wondering why nothing is suggested.
  if (!known?.list.entries.length) {
    if (typed.text !== '@') return null;
    const locale = context.state.facet(localeFacet);
    return {
      from: typed.to,
      filter: false,
      options: [
        {
          label: tFor(locale, 'citations.none'),
          info: tFor(locale, 'citations.noneHint'),
          type: 'text',
          apply: () => {},
        },
      ],
    };
  }
  return {
    from: typed.from + 1,
    options: citationOptions(known.list.entries),
    validFor: /^[\p{L}\p{N}_:.#$%&\-+?<>~/]*$/u,
  };
}

export const citationExtension: Extension = [
  citations,
  loader,
  marks,
  hover,
  EditorState.languageData.of(() => [{ autocomplete: citationCompletionSource }]),
  autocompletion({ icons: false }),
];

/** Cite from a bibliography: `[@key]` at the cursor, a space before it when it would touch
 * a word or stop, or the key added to the citation the cursor is already in (`[@a` takes
 * `; @key`, a bare `[@` takes `key`). */
export function citationInsertion(state: EditorState, key: string): TransactionSpec {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const before = line.text.slice(0, range.from - line.from);
  const open = /\[([^[\]\n]*)$/.exec(before);
  const insert = open?.[1].includes('@')
    ? before.endsWith('@')
      ? key
      : `; @${key}`
    : `${/[^\s([{]$/.test(before) ? ' ' : ''}[@${key}]`;
  return {
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: range.from + insert.length },
  };
}
