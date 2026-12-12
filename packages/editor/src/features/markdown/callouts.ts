import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { WidgetType } from '@codemirror/view';

/**
 * Callouts are the quotes GitHub calls alerts: a quote whose first line is a marker such
 * as `[!NOTE]`. Obsidian writes them the same way and may follow the marker with a title
 * and a `+` or `-` fold sign, so both forms are read. The marker stays in the source; only
 * its presentation changes, so the file reads the same in every other Markdown tool.
 */
export const calloutKinds = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutKind = (typeof calloutKinds)[number];
export interface CalloutLine {
  kind: CalloutKind;
  /** The text after the marker, which replaces the default label, or '' for none. */
  title: string;
  /** The length of the marker with its fold sign and the spaces after them. */
  length: number;
}
const marker = /^\[!(note|tip|important|warning|caution)\]([+-]?)(?:([ \t]+)(.*?))?[ \t]*$/i;
/** Reads the first line of a quote, with its `>` and the space after it removed. */
export function readCalloutLine(text: string): CalloutLine | undefined {
  const match = marker.exec(text);
  if (!match) return;
  return {
    kind: match[1].toLowerCase() as CalloutKind,
    title: match[4] ?? '',
    length: 2 + match[1].length + 1 + match[2].length + (match[3]?.length ?? 0),
  };
}
export interface Callout extends CalloutLine {
  /** The quote's first and last lines, which the box opens and closes on. */
  from: number;
  to: number;
  /** Where the marker starts in the source. */
  markerFrom: number;
}
/**
 * The callout a quote node forms, if any. Only a quote outside other quotes counts, as on
 * GitHub, and the marker must open the quote's first paragraph.
 */
export function calloutFromNode(state: EditorState, node: SyntaxNode): Callout | undefined {
  if (node.name !== 'Blockquote') return;
  for (let parent = node.parent; parent; parent = parent.parent) if (parent.name === 'Blockquote') return;
  const paragraph = node.firstChild?.nextSibling;
  if (paragraph?.name !== 'Paragraph') return;
  const line = state.doc.lineAt(paragraph.from);
  if (line.number !== state.doc.lineAt(node.from).number) return;
  const callout = readCalloutLine(state.sliceDoc(paragraph.from, line.to));
  if (!callout) return;
  return { ...callout, from: node.from, to: node.to, markerFrom: paragraph.from };
}

const svg = 'http://www.w3.org/2000/svg';
// 16-unit outline glyphs drawn in the callout's colour: an i, a bulb, a speech bubble,
// a triangle and an octagon, each with its mark.
const glyphs: Readonly<Record<CalloutKind, readonly string[]>> = {
  note: ['M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5z', 'M8 7.25v4'],
  tip: [
    'M6 12.25h4M6.6 14.25h2.8',
    'M8 1.75a4.25 4.25 0 0 0-2.6 7.6c.55.43.85 1 .85 1.65v.25h3.5V11c0-.65.3-1.22.85-1.65A4.25 4.25 0 0 0 8 1.75z',
  ],
  important: ['M2.25 2.75h11.5v8.5h-6.5l-3.25 2.75v-2.75h-1.75z', 'M8 5v3'],
  warning: ['M8 1.9l6.6 11.85H1.4z', 'M8 6.25v3.25'],
  caution: ['M5.4 1.75h5.2l3.65 3.65v5.2l-3.65 3.65H5.4l-3.65-3.65V5.4z', 'M8 4.75v3.75'],
};
const dots: Readonly<Record<CalloutKind, [number, number] | undefined>> = {
  note: [8, 4.9],
  tip: undefined,
  important: [8, 9.6],
  warning: [8, 11.6],
  caution: [8, 10.85],
};
export function calloutIcon(kind: CalloutKind): SVGSVGElement {
  const icon = document.createElementNS(svg, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('class', 'ot-callout-icon');
  for (const d of glyphs[kind]) {
    const path = icon.appendChild(document.createElementNS(svg, 'path'));
    path.setAttribute('d', d);
  }
  const dot = dots[kind];
  if (dot) {
    const circle = icon.appendChild(document.createElementNS(svg, 'circle'));
    circle.setAttribute('cx', String(dot[0]));
    circle.setAttribute('cy', String(dot[1]));
    circle.setAttribute('r', '0.9');
  }
  return icon;
}
/** Stands in for the marker while the cursor is outside the quote. With a title of its own,
 * only the icon shows and the title follows as written. */
export class CalloutLabelWidget extends WidgetType {
  readonly kind: CalloutKind;
  readonly label: string;
  constructor(kind: CalloutKind, label: string) {
    super();
    this.kind = kind;
    this.label = label;
  }
  override eq(other: CalloutLabelWidget): boolean {
    return this.kind === other.kind && this.label === other.label;
  }
  override toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'ot-callout-label';
    span.append(calloutIcon(this.kind));
    if (this.label) span.append(this.label);
    return span;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
