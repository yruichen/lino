import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { decodeHTMLStrict } from 'entities';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { compositionState, modeState } from '../source-mode/state.ts';
import { revealsSource } from '../../controls/pointer.ts';
import { codeBlockFromNode } from '../code/model.ts';
import { HTMLWidget, inlineHTMLRange, type Alignment } from './html.ts';
import { CalloutLabelWidget, calloutFromNode } from './callouts.ts';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';

const hiddenMarks = new Set([
  'HeaderMark',
  'QuoteMark',
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
  'HighlightMark',
  'ScriptMark',
  'CriticMark',
]);
const inlineStyles: Readonly<Record<string, string>> = {
  Highlight: 'ot-highlight',
  CriticAddition: 'ot-critic-addition',
  CriticDeletion: 'ot-critic-deletion',
  CriticNew: 'ot-critic-addition',
  CriticOld: 'ot-critic-deletion',
  CriticHighlight: 'ot-critic-highlight',
  CriticComment: 'ot-critic-comment',
  InlineCode: 'ot-inline-code',
  Superscript: 'ot-superscript',
  Subscript: 'ot-subscript',
  FrontMatter: 'ot-frontmatter',
  FootnoteDefinition: 'ot-footnote-definition',
};
const refreshHTMLBlocks = StateEffect.define<null>();

class RuleWidget extends WidgetType {
  override toDOM(): HTMLElement {
    const rule = document.createElement('hr');
    rule.className = 'ot-horizontal-rule';
    return rule;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
/** What a backslash escape or a character reference such as `&copy;` stands for, as plain
 * text: source mode colours these as syntax, rendered Markdown does not. */
class LiteralWidget extends WidgetType {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  override eq(other: LiteralWidget): boolean {
    return this.text === other.text;
  }
  override toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'ot-literal';
    span.textContent = this.text;
    return span;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
/** A review comment out of the cursor's way: a small marker whose title is the note. */
class CommentWidget extends WidgetType {
  readonly note: string;
  constructor(note: string) {
    super();
    this.note = note;
  }
  override eq(other: CommentWidget): boolean {
    return this.note === other.note;
  }
  override toDOM(): HTMLElement {
    const marker = document.createElement('span');
    marker.className = 'ot-critic-note';
    marker.title = this.note;
    marker.setAttribute('aria-label', this.note);
    marker.setAttribute('role', 'note');
    return marker;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
// Nested lists alternate glyphs so depth stays legible without the source indentation cues.
const bulletGlyphs = ['•', '◦', '▪'];
class BulletWidget extends WidgetType {
  readonly depth: number;
  constructor(depth: number) {
    super();
    this.depth = depth;
  }
  override eq(other: BulletWidget): boolean {
    return this.depth === other.depth;
  }
  override toDOM(): HTMLElement {
    const bullet = document.createElement('span');
    bullet.className = 'ot-list-bullet';
    bullet.textContent = bulletGlyphs[this.depth % bulletGlyphs.length];
    bullet.setAttribute('aria-hidden', 'true');
    return bullet;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
interface HTMLBlockRange {
  from: number;
  to: number;
  /** The HTML as written, without the `>` of an enclosing quote on its later lines. */
  source: string;
  /** Where its widget starts: the line's start when only indentation or a quote's `>`
   * precede the block, which would otherwise stay behind as an empty line. */
  start: number;
  quoted: boolean;
}
function blockSource(state: EditorState, node: SyntaxNode): string {
  let source = '',
    at = node.from;
  for (const mark of node.getChildren('QuoteMark')) {
    source += state.sliceDoc(at, mark.from);
    at = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? mark.to + 1 : mark.to;
  }
  return source + state.sliceDoc(at, node.to);
}
/**
 * The blocks from a `<div align="…">` left open to the `</div>` that closes it. Blank
 * lines split such a wrapper into separate HTML blocks, so the Markdown between them is
 * aligned here rather than by the browser.
 */
interface AlignedRegion {
  from: number;
  to: number;
  align: Alignment;
}
interface HTMLBlockLayout {
  ranges: readonly HTMLBlockRange[];
  aligned: readonly AlignedRegion[];
}
interface HTMLBlockProjection extends HTMLBlockLayout {
  decorations: DecorationSet;
}
const divAlignment = (source: string): Alignment | undefined =>
  /<div\b[^>]*?\salign\s*=\s*["']?(left|center|right)\b/i.exec(source)?.[1]?.toLowerCase() as Alignment | undefined;
function collectHTMLBlocks(state: EditorState): HTMLBlockLayout {
  const ranges: HTMLBlockRange[] = [],
    aligned: AlignedRegion[] = [],
    open: { from: number; align: Alignment | undefined }[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'HTMLBlock' && node.name !== 'CommentBlock') return;
      const line = state.doc.lineAt(node.from);
      let quoted = false;
      for (let parent = node.node.parent; parent; parent = parent.parent)
        if (parent.name === 'Blockquote') quoted = true;
      ranges.push({
        from: node.from,
        to: node.to,
        source: blockSource(state, node.node),
        start: /^[ \t>]*$/.test(state.sliceDoc(line.from, node.from)) ? line.from : node.from,
        quoted,
      });
      if (node.name === 'HTMLBlock') {
        const source = state.sliceDoc(node.from, node.to);
        const opens = source.match(/<div\b/gi)?.length ?? 0,
          closes = source.match(/<\/div\s*>/gi)?.length ?? 0;
        for (let left = opens - closes; left > 0; left--)
          open.push({ from: node.from, align: left === opens - closes ? divAlignment(source) : undefined });
        for (let left = closes - opens; left > 0; left--) {
          const start = open.pop();
          if (start?.align) aligned.push({ from: start.from, to: node.to, align: start.align });
        }
      }
      return false;
    },
  });
  // Outer regions first, so an inner region's alignment is applied after and wins.
  aligned.sort((a, b) => a.from - b.from || b.to - a.to);
  return { ranges, aligned };
}
function alignmentAt(aligned: readonly AlignedRegion[], from: number, to: number): Alignment | undefined {
  let align: Alignment | undefined;
  for (const region of aligned) {
    if (region.from > from) break;
    if (region.to >= to) align = region.align;
  }
  return align;
}
function htmlBlockProjection(state: EditorState, layout: HTMLBlockLayout): HTMLBlockProjection {
  if (state.field(modeState) === 'source') return { ...layout, decorations: Decoration.none };
  const decorations: ReturnType<Decoration['range']>[] = [];
  for (const range of layout.ranges) {
    if (!revealsSource(state, range.start, range.to))
      decorations.push(
        Decoration.replace({
          block: true,
          widget: new HTMLWidget(range.source, true, range.from, range.to, {
            align: alignmentAt(layout.aligned, range.from, range.to),
            quoted: range.quoted,
          }),
        }).range(range.start, range.to),
      );
  }
  return { ...layout, decorations: Decoration.set(decorations, true) };
}

export const htmlBlockPresentation = StateField.define<HTMLBlockProjection>({
  create: state => htmlBlockProjection(state, collectHTMLBlocks(state)),
  update(value, transaction) {
    const syntaxChanged = syntaxTree(transaction.startState) !== syntaxTree(transaction.state);
    if (transaction.docChanged || transaction.effects.some(effect => effect.is(refreshHTMLBlocks)) || syntaxChanged)
      return htmlBlockProjection(transaction.state, collectHTMLBlocks(transaction.state));
    if (
      transaction.selection !== undefined ||
      transaction.startState.field(modeState) !== transaction.state.field(modeState) ||
      transaction.startState.field(compositionState) !== transaction.state.field(compositionState)
    )
      return htmlBlockProjection(transaction.state, value);
    return value;
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations),
});

function decorations(view: EditorView): DecorationSet {
  if (view.state.field(modeState) === 'source') return Decoration.none;
  const ranges: ReturnType<Decoration['range']>[] = [];
  const htmlRanges: { from: number; to: number }[] = [];
  const source = view.state.doc.toString();
  // Only nodes inside a rendered tag pair are skipped: its ancestors (the paragraph, the
  // document) overlap it too, and are entered again for each later visible range.
  const coveredByHTML = (from: number, to: number) => htmlRanges.some(range => range.from <= from && range.to >= to);
  const tree = syntaxTree(view.state),
    lines = new Map<number, Set<string>>();
  const active = (from: number, to: number) => revealsSource(view.state, from, to);
  const styleLine = (from: number, name: string) => {
    const at = view.state.doc.lineAt(from).from,
      classes = lines.get(at) ?? new Set<string>();
    classes.add(name);
    lines.set(at, classes);
  };
  for (const visible of view.visibleRanges)
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter(node) {
        if (node.name === 'HTMLBlock') return false;
        if (node.name === 'HTMLTag') {
          const range = inlineHTMLRange(source, node.from, node.to);
          if (range && !coveredByHTML(range.from, range.to)) {
            htmlRanges.push(range);
            if (!active(range.from, range.to))
              ranges.push(
                Decoration.replace({
                  widget: new HTMLWidget(source.slice(range.from, range.to), false, range.from, range.to),
                }).range(range.from, range.to),
              );
          }
          return false;
        }
        if (coveredByHTML(node.from, node.to)) return false;
        // A backslash escape shows the character it escapes, and a backslash hard break
        // shows only the break, as rendered Markdown does.
        if (node.name === 'HardBreak' && view.state.sliceDoc(node.from, node.from + 1) === '\\') {
          if (!active(node.from, node.to)) ranges.push(Decoration.replace({}).range(node.from, node.from + 1));
          return false;
        }
        if (node.name === 'Escape' || node.name === 'Entity') {
          // A reference counts only as CommonMark has it: a known name, or at most seven
          // decimal or six hex digits. Anything else shows as the text it is.
          const source = view.state.sliceDoc(node.from, node.to);
          const text =
            node.name === 'Escape'
              ? source.slice(1)
              : /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]*);$/.test(source)
                ? decodeHTMLStrict(source)
                : source;
          if (!active(node.from, node.to))
            ranges.push(Decoration.replace({ widget: new LiteralWidget(text) }).range(node.from, node.to));
          return false;
        }
        // An HTML comment is a note to editors: hidden, as a browser hides it, until the
        // cursor reaches it. One that spans lines stays visible: a view plugin cannot hide
        // a line break.
        if (node.name === 'Comment') {
          if (!active(node.from, node.to) && !view.state.sliceDoc(node.from, node.to).includes('\n'))
            ranges.push(Decoration.replace({}).range(node.from, node.to));
          return false;
        }
        // A review comment shows as a marker that reads its note on hover, and as its
        // source once the cursor reaches it. One that spans lines stays as written.
        if (node.name === 'CriticComment') {
          const text = view.state.sliceDoc(node.from, node.to);
          if (!active(node.from, node.to) && !text.includes('\n')) {
            ranges.push(
              Decoration.replace({ widget: new CommentWidget(text.slice(3, -3).trim()) }).range(node.from, node.to),
            );
            return false;
          }
        }
        if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
          // Code inside a quote keeps its `>` markers in the source; like the quote's own
          // lines, they hide unless the quote holds the cursor. The fences hide with the
          // code block's own decorations.
          const quote = node.node.parent;
          if (quote?.name === 'Blockquote' && !active(quote.from, quote.to)) {
            const block = codeBlockFromNode(view.state, node.node);
            for (const mark of node.node.getChildren('QuoteMark')) {
              if (mark.from < Math.max(block.bodyFrom, visible.from) || mark.from >= Math.min(block.bodyTo, visible.to))
                continue;
              const to = view.state.sliceDoc(mark.to, mark.to + 1) === ' ' ? mark.to + 1 : mark.to;
              ranges.push(Decoration.replace({}).range(mark.from, to));
            }
          }
          return false;
        }
        if (['Table', 'MathBlock', 'InlineMath', 'Image'].includes(node.name)) return false;
        const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
        if (heading) styleLine(node.from, `ot-heading ot-heading-${heading[1]}`);
        if (node.name === 'Blockquote') {
          const first = view.state.doc.lineAt(Math.max(node.from, visible.from)).number;
          const last = view.state.doc.lineAt(Math.min(node.to, visible.to)).number;
          // A callout keeps its quote's lines and adds its kind, so the box and its colour
          // stay while the cursor reveals the marker inside it.
          const callout = calloutFromNode(view.state, node.node),
            opening = view.state.doc.lineAt(node.from).number,
            closing = view.state.doc.lineAt(node.to).number;
          for (let line = first; line <= last; line++) {
            const from = view.state.doc.line(line).from;
            styleLine(from, 'ot-quote-line');
            if (!callout) continue;
            styleLine(from, `ot-callout ot-callout-${callout.kind}`);
            if (line === opening) styleLine(from, 'ot-callout-title');
            if (line === closing) styleLine(from, 'ot-callout-last');
          }
          // The marker sits in one visible range only, so it is replaced once.
          if (
            callout &&
            !active(node.from, node.to) &&
            callout.markerFrom >= visible.from &&
            callout.markerFrom < visible.to
          ) {
            const label = callout.title ? '' : tFor(view.state.facet(localeFacet), `callout.${callout.kind}`);
            ranges.push(
              Decoration.replace({ widget: new CalloutLabelWidget(callout.kind, label) }).range(
                callout.markerFrom,
                callout.markerFrom + callout.length,
              ),
            );
          }
        }
        if (node.name === 'TaskMarker' && /^\[[xX]\]$/.test(view.state.sliceDoc(node.from, node.to)))
          styleLine(node.from, 'ot-task-done');
        if (node.name === 'FrontMatter') {
          const first = view.state.doc.lineAt(node.from).number;
          const last = view.state.doc.lineAt(node.to).number;
          for (
            let line = view.state.doc.lineAt(Math.max(node.from, visible.from)).number;
            line <= view.state.doc.lineAt(Math.min(node.to, visible.to)).number;
            line++
          ) {
            const from = view.state.doc.line(line).from;
            styleLine(from, 'ot-frontmatter-line');
            if (line === first) styleLine(from, 'ot-frontmatter-first');
            if (line === last) styleLine(from, 'ot-frontmatter-last');
          }
        }
        if (node.name === 'HorizontalRule' && !active(node.from, node.to)) {
          ranges.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
          return false;
        }
        if (
          node.name === 'ListMark' &&
          !active(node.node.parent!.from, node.node.parent!.to) &&
          /^[-+*]$/.test(view.state.sliceDoc(node.from, node.to))
        ) {
          // A task's checkbox is its marker; a bullet beside it would be noise.
          if (node.node.nextSibling?.name === 'Task') {
            const to = view.state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
            ranges.push(Decoration.replace({}).range(node.from, to));
            return;
          }
          let depth = -1;
          for (let parent = node.node.parent; parent; parent = parent.parent)
            if (parent.name === 'BulletList' || parent.name === 'OrderedList') depth++;
          ranges.push(Decoration.replace({ widget: new BulletWidget(Math.max(depth, 0)) }).range(node.from, node.to));
          return;
        }
        const style = inlineStyles[node.name];
        if (style) ranges.push(Decoration.mark({ class: style }).range(node.from, node.to));
        if (!hiddenMarks.has(node.name)) return;
        const parent = node.node.parent!;
        if (active(parent.from, parent.to)) return;
        let from = node.from,
          to = node.to;
        if (node.name === 'HeaderMark' || node.name === 'QuoteMark') {
          const line = view.state.doc.lineAt(node.from);
          const space = (at: number) => /[ \t]/.test(view.state.sliceDoc(at, at + 1));
          if (node.name === 'HeaderMark' && parent.name.startsWith('Setext'))
            styleLine(node.from, 'ot-heading-underline');
          else if (node.name === 'HeaderMark' && node.from > parent.from) {
            // A closing `###` takes the spaces around it, as the heading's text does not.
            while (from > line.from && space(from - 1)) from--;
            while (to < line.to && space(to)) to++;
          } else if (node.name === 'HeaderMark') {
            // So does an opening `#`, and indentation before it (not a quote's `>`, which
            // hides by itself).
            if (/^[ \t]*$/.test(view.state.sliceDoc(line.from, node.from))) from = line.from;
            while (to < line.to && space(to)) to++;
          } else if (view.state.sliceDoc(to, to + 1) === ' ' && to < line.to) to++;
        }
        ranges.push(Decoration.replace({}).range(from, to));
      },
    });
  const aligned = view.state.field(htmlBlockPresentation, false)?.aligned ?? [];
  for (const visible of view.visibleRanges) {
    const alignments = new Map<number, Alignment>();
    for (const region of aligned) {
      if (region.from > visible.to) break;
      if (region.to < visible.from) continue;
      const first = view.state.doc.lineAt(Math.max(region.from, visible.from)).number,
        last = view.state.doc.lineAt(Math.min(region.to, visible.to)).number;
      for (let line = first; line <= last; line++) alignments.set(view.state.doc.line(line).from, region.align);
    }
    for (const [from, align] of alignments) styleLine(from, `ot-align-${align}`);
  }
  for (const [from, classes] of lines) ranges.push(Decoration.line({ class: [...classes].join(' ') }).range(from));
  return Decoration.set(ranges, true);
}

export const markdownPresentation = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private refreshQueued = false;
    private hasHTML: boolean;
    constructor(view: EditorView) {
      this.decorations = decorations(view);
      this.hasHTML = view.state.doc.toString().includes('<');
      this.scheduleHTMLRefresh(view);
    }
    private scheduleHTMLRefresh(view: EditorView): void {
      if (this.refreshQueued || !this.hasHTML) return;
      this.refreshQueued = true;
      queueMicrotask(() => {
        this.refreshQueued = false;
        if (view.dom.isConnected && view.state.field(modeState) === 'visual')
          view.dispatch({ effects: refreshHTMLBlocks.of(null) });
      });
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.hasHTML = update.state.doc.toString().includes('<');
      if (
        (update.docChanged || update.selectionSet || update.viewportChanged) &&
        !update.transactions.some(transaction => transaction.effects.some(effect => effect.is(refreshHTMLBlocks)))
      )
        this.scheduleHTMLRefresh(update.view);
      // Keep layout and the IME's editable DOM stable until its final input flush.
      // Mapping preserves display offsets without rebuilding provisional markup.
      if (update.state.field(compositionState) && update.state.field(modeState) === 'visual') {
        this.decorations = this.decorations.map(update.changes);
        return;
      }
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.transactions.some(t => t.effects.length) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = decorations(update.view);
      }
    }
  },
  { decorations: value => value.decorations },
);
