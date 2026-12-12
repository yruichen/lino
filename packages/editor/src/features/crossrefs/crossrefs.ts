// Cross-references in Markdown, as pandoc-crossref writes them: figures, tables,
// equations and sections labelled `{#fig:id}`, numbered in document order, and cited as
// `@fig:id` or `[@fig:id]`. Labels show their number; references show what they point
// to, and one that points nowhere is underlined. Typing `@fig:` suggests the labels.
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorState, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, hoverTooltip, type DecorationSet } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type Locale } from '../../localization/index.ts';
import { compositionState, modeState } from '../source-mode/state.ts';
import { presentationSelectionChanged, revealsSource } from '../../controls/pointer.ts';
import { navigateSourcePosition } from '../navigation/line.ts';
import { crossKind, type CrossKind } from './syntax.ts';

type Node = ReturnType<typeof syntaxTree>['topNode'];

export interface CrossTarget {
  /** `fig:id` */
  name: string;
  kind: CrossKind;
  /** 1, 2, 3… within its kind, in document order. */
  number: number;
  /** The label's range. */
  from: number;
  to: number;
  /** What it labels, briefly: the figure's alt text, the table's caption, the heading. */
  caption: string;
}
export interface CrossUse {
  name: string;
  from: number;
  to: number;
}
export interface CrossIndex {
  targets: Map<string, CrossTarget>;
  uses: CrossUse[];
}

const CAPTION_LENGTH = 120;
const short = (text: string) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > CAPTION_LENGTH ? `${clean.slice(0, CAPTION_LENGTH - 1)}…` : clean;
};

/** What a label labels, from the node around it. */
function captionOf(state: EditorState, label: Node, kind: CrossKind): string {
  const parent = label.parent;
  if (!parent) return '';
  if (kind === 'eq' && parent.name === 'MathBlock') {
    const marks = parent.getChildren('MathMark');
    if (marks.length === 2) return short(state.sliceDoc(marks[0].to, marks[1].from));
  }
  if (kind === 'fig') {
    let image: Node | null = null;
    for (let child = parent.firstChild; child && child.from < label.from; child = child.nextSibling)
      if (child.name === 'Image') image = child;
    if (image) {
      const close = image.getChildren('LinkMark').find(mark => state.sliceDoc(mark.from, mark.to) === ']');
      if (close) return short(state.sliceDoc(image.from + 2, close.from));
    }
  }
  const line = state.doc.lineAt(label.from);
  let text = state.sliceDoc(line.from, line.to).replace(/\{#[^}]*\}/g, '');
  if (/Heading/.test(parent.name)) text = text.replace(/^\s{0,3}#{1,6}\s+|\s+#+\s*$/g, '');
  if (kind === 'tbl') text = text.replace(/^\s*(?:Table)?:\s*/, '');
  return short(text);
}

export function crossReferences(state: EditorState, tree = syntaxTree(state)): CrossIndex {
  const targets = new Map<string, CrossTarget>();
  const uses: CrossUse[] = [];
  const counts: Record<CrossKind, number> = { fig: 0, tbl: 0, eq: 0, sec: 0 };
  tree.iterate({
    enter(node) {
      if (node.name === 'CrossLabel') {
        const name = state.sliceDoc(node.from + 2, node.to - 1);
        const kind = crossKind(name);
        // The first label of a name counts; a repeated one is not numbered again.
        if (!kind || targets.has(name)) return;
        targets.set(name, {
          name,
          kind,
          number: ++counts[kind],
          from: node.from,
          to: node.to,
          caption: captionOf(state, node.node, kind),
        });
      } else if (node.name === 'CrossReference')
        uses.push({ name: state.sliceDoc(node.from + 1, node.to), from: node.from, to: node.to });
      else if (node.name === 'CitationKey') {
        const name = state.sliceDoc(node.from + 1, node.to);
        if (crossKind(name)) uses.push({ name, from: node.from, to: node.to });
      }
    },
  });
  return { targets, uses };
}

export const crossIndex = StateField.define<CrossIndex>({
  create: crossReferences,
  update(value, tr) {
    return tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? crossReferences(tr.state) : value;
  },
});

/** "Figure 2", "Table 1", "Equation 3", or a section's heading. */
export function crossName(locale: Locale, target: CrossTarget): string {
  if (target.kind === 'sec') return target.caption || tFor(locale, 'crossrefs.section');
  return tFor(locale, `crossrefs.${target.kind}`, { number: target.number });
}

class CrossWidget extends WidgetType {
  readonly text: string;
  readonly className: string;
  readonly target: number | undefined;
  constructor(text: string, className: string, target?: number) {
    super();
    this.text = text;
    this.className = className;
    this.target = target;
  }
  override eq(other: CrossWidget): boolean {
    return other.text === this.text && other.className === this.className && other.target === this.target;
  }
  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('span');
    dom.className = this.className;
    dom.textContent = this.text;
    if (this.target !== undefined) {
      const target = this.target;
      dom.addEventListener('mousedown', event => {
        if (!(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        navigateSourcePosition(view, target);
      });
    }
    return dom;
  }
  override ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' && ((event as MouseEvent).metaKey || (event as MouseEvent).ctrlKey);
  }
}

const labelMark = Decoration.mark({ class: 'ot-cross-label' });
const useMark = Decoration.mark({ class: 'ot-cross-ref' });
const missingMark = Decoration.mark({ class: 'ot-cross-ref ot-citation-missing' });

function build(state: EditorState): DecorationSet {
  const index = state.field(crossIndex),
    locale = state.facet(localeFacet),
    visual = state.field(modeState) === 'visual',
    ranges: ReturnType<Decoration['range']>[] = [];
  for (const target of index.targets.values()) {
    if (visual && !revealsSource(state, target.from, target.to))
      ranges.push(
        Decoration.replace({
          widget: new CrossWidget(crossName(locale, { ...target, caption: '' }), 'ot-cross-label-chip'),
        }).range(target.from, target.to),
      );
    else ranges.push(labelMark.range(target.from, target.to));
  }
  for (const use of index.uses) {
    const target = index.targets.get(use.name);
    if (visual && target && !revealsSource(state, use.from, use.to))
      ranges.push(
        Decoration.replace({
          widget: new CrossWidget(crossName(locale, target), 'ot-cross-ref', target.from),
        }).range(use.from, use.to),
      );
    else ranges.push((target ? useMark : missingMark).range(use.from, use.to));
  }
  return Decoration.set(ranges, true);
}

export const crossPresentation = StateField.define<DecorationSet>({
  create: build,
  update(value, tr) {
    if (tr.state.field(compositionState) && tr.state.field(modeState) === 'visual') return value.map(tr.changes);
    return tr.docChanged ||
      presentationSelectionChanged(tr.startState, tr.state) ||
      tr.startState.field(crossIndex) !== tr.state.field(crossIndex) ||
      tr.startState.field(modeState) !== tr.state.field(modeState) ||
      tr.startState.field(compositionState) !== tr.state.field(compositionState) ||
      tr.startState.facet(localeFacet) !== tr.state.facet(localeFacet)
      ? build(tr.state)
      : value;
  },
  provide: field => EditorView.decorations.from(field),
});

/** The reference at `pos`. */
export function crossUseAt(state: EditorState, pos: number): CrossUse | undefined {
  return state.field(crossIndex).uses.find(use => use.from <= pos && pos <= use.to);
}

export function crossCard(state: EditorState, name: string): HTMLElement {
  const locale = state.facet(localeFacet);
  const target = state.field(crossIndex).targets.get(name);
  const dom = document.createElement('div');
  dom.className = 'ot-citation-card';
  if (!target) {
    dom.textContent = tFor(locale, 'crossrefs.missing', { name });
    return dom;
  }
  dom.appendChild(document.createElement('strong')).textContent = crossName(locale, target);
  if (target.caption && target.kind !== 'sec')
    dom.appendChild(document.createElement('p')).textContent = target.caption;
  const hint = dom.appendChild(document.createElement('p'));
  hint.className = 'ot-citation-source';
  hint.textContent = tFor(locale, 'crossrefs.openHint');
  return dom;
}

const hover = hoverTooltip((view, pos) => {
  const use = crossUseAt(view.state, pos);
  if (!use) return null;
  return { pos: use.from, end: use.to, above: true, create: () => ({ dom: crossCard(view.state, use.name) }) };
});

/** ⌘-click on a reference goes to its label. */
const click = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!(event.metaKey || event.ctrlKey) || event.button !== 0 || view.composing) return false;
    const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
    const use = position === null ? undefined : crossUseAt(view.state, position);
    const target = use && view.state.field(crossIndex).targets.get(use.name);
    if (!target) return false;
    event.preventDefault();
    return navigateSourcePosition(view, target.from);
  },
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

/** One suggestion per label: its name, its number beside it, what it labels below. */
export function crossOptions(locale: Locale, targets: Iterable<CrossTarget>): Completion[] {
  return [...targets].map(target => ({
    label: target.name,
    detail: target.kind === 'sec' ? undefined : crossName(locale, target),
    info: target.caption || undefined,
    type: 'text',
    boost: 1,
  }));
}

/** After `@fig:`, `@tbl:`, `@eq:` or `@sec:`, the document's labels. */
export function crossCompletionSource(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/@[\p{L}\p{N}_:.\-]*$/u);
  if (!typed) return null;
  // Only once the kind is typed, so a citation's `[@` stays with citations.
  if (!/^(fig|tbl|eq|sec):/.test(typed.text.slice(1))) return null;
  const before = context.state.sliceDoc(Math.max(0, typed.from - 1), typed.from);
  if (before && /[\p{L}\p{N}_@.]/u.test(before)) return null;
  for (let node: Node | null = syntaxTree(context.state).resolveInner(context.pos, -1); node; node = node.parent)
    if (LITERAL.has(node.name)) return null;
  const targets = [...context.state.field(crossIndex).targets.values()];
  if (!targets.length) return null;
  return {
    from: typed.from + 1,
    options: crossOptions(context.state.facet(localeFacet), targets),
    validFor: /^[\p{L}\p{N}_:.\-]*$/u,
  };
}

export const crossrefExtension: Extension = [
  crossIndex,
  crossPresentation,
  hover,
  click,
  EditorState.languageData.of(() => [{ autocomplete: crossCompletionSource }]),
  autocompletion({ icons: false }),
];
