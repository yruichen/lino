import { syntaxTree } from '@codemirror/language';
import { Facet, type EditorState, type Line } from '@codemirror/state';
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { compositionState, modeState } from '../source-mode/state.ts';
import { revealsSource } from '../../controls/pointer.ts';
import { rendersNothing } from './html.ts';

/**
 * Edit mode spaces blocks the way rendered Markdown does: one gap between two blocks,
 * however many blank lines separate them in the source, and the same gap where the
 * source has none (a heading straight above a code fence). The preference to keep
 * blank lines as typed turns this off. Source mode always shows the source as it is.
 */
export const keepBlankLines = Facet.define<boolean, boolean>({ combine: values => values.some(Boolean) });

/** Blocks whose blank lines are content, not separators. */
const verbatim = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'MathBlock', 'FrontMatter', 'Table']);
/** Blocks drawn as a framed body (code), where padding would grow the frame. */
const framed = new Set(['FencedCode', 'CodeBlock']);
/** Blocks drawn as widgets with their own margins, or left as they are. */
const spacedAlready = new Set(['HTMLBlock', 'CommentBlock', 'MathBlock', 'FrontMatter', 'Table']);

/** A blank line, or one holding only a quote's `>`, between blocks. */
function separatorLine(state: EditorState, number: number): Line | undefined {
  if (number < 1 || number > state.doc.lines) return undefined;
  const line = state.doc.line(number);
  if (!/^[\s>]*$/.test(line.text)) return undefined;
  // A `>` line only separates blocks inside a quote; on its own it is an empty quote.
  let inside = !line.text.includes('>');
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1); node; node = node.parent) {
    if (verbatim.has(node.name)) return undefined;
    if (node.name === 'Blockquote' && node.from < line.from && node.to > line.to) inside = true;
  }
  return inside ? line : undefined;
}

/** Whether the block starting on `line` is HTML that shows nothing (a comment, a lone `</div>`). */
function showsNothing(state: EditorState, line: Line): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.to, -1); node; node = node.parent) {
    if (node.name === 'CommentBlock') return node.from >= line.from;
    if (node.name === 'HTMLBlock') return node.from >= line.from && rendersNothing(state.sliceDoc(node.from, node.to));
  }
  return false;
}

function decorations(view: EditorView): DecorationSet {
  const state = view.state;
  if (state.field(modeState) === 'source' || state.facet(keepBlankLines)) return Decoration.none;
  const classes = new Map<number, Set<string>>();
  const style = (from: number, name: string) => classes.set(from, (classes.get(from) ?? new Set()).add(name));
  for (const visible of view.visibleRanges) {
    // Runs of blank lines: the first is one gap, the rest fold away, unless the cursor
    // is among them, when they show as typed so it has somewhere to stand.
    const last = state.doc.lineAt(visible.to).number;
    for (let number = state.doc.lineAt(visible.from).number; number <= last; number++) {
      if (!separatorLine(state, number)) continue;
      let first = number,
        end = number;
      while (separatorLine(state, first - 1)) first--;
      while (separatorLine(state, end + 1)) end++;
      if (!revealsSource(state, state.doc.line(first).from, state.doc.line(end).to)) {
        // Before HTML that shows nothing, the gap would be the only trace of it.
        const folded = end < state.doc.lines && showsNothing(state, state.doc.line(end + 1));
        for (let line = Math.max(number, first); line <= Math.min(end, last); line++)
          style(state.doc.line(line).from, line === first && !folded ? 'ot-block-gap' : 'ot-block-gap-folded');
      }
      number = end;
    }
    // Neighbouring blocks with no blank line between them get the same gap.
    syntaxTree(state).iterate({
      from: visible.from,
      to: visible.to,
      enter(node) {
        if (node.name === 'Document') return;
        const previous = node.node.prevSibling;
        if (previous && state.doc.lineAt(previous.to).number + 1 === state.doc.lineAt(node.from).number) {
          if (!framed.has(node.name) && !spacedAlready.has(node.name))
            style(state.doc.lineAt(node.from).from, 'ot-block-gap-before');
          else if (framed.has(node.name) && !framed.has(previous.name) && !spacedAlready.has(previous.name))
            style(state.doc.lineAt(previous.to).from, 'ot-block-gap-after');
        }
        return false;
      },
    });
  }
  const ranges = [...classes].map(([from, names]) => Decoration.line({ class: [...names].join(' ') }).range(from));
  return Decoration.set(ranges, true);
}

export const blockSpacing = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorations(view);
    }
    update(update: ViewUpdate) {
      // As with the other Edit mode decorations, the IME's line keeps its layout until
      // the composition ends.
      if (update.state.field(compositionState)) {
        this.decorations = this.decorations.map(update.changes);
        return;
      }
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.transactions.some(transaction => transaction.effects.length) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.decorations = decorations(update.view);
    }
  },
  { decorations: plugin => plugin.decorations },
);
