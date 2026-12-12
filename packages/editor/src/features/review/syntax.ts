// Suggested edits and comments written in Markdown with CriticMarkup, the plain-text
// convention for review marks that other Markdown editors and pandoc filters read:
//
//   {++added++}  {--deleted--}  {~~old~>new~~}  {==highlighted==}  {>>comment<<}
//
// Each is one inline element of the paragraph that holds it, read before emphasis and
// strikethrough so the `~~` of a substitution is not taken for one. Its text stays plain.
import type { InlineContext, MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

/** The kinds of review mark, by their node names. */
export const reviewNodes = [
  'CriticAddition',
  'CriticDeletion',
  'CriticSubstitution',
  'CriticHighlight',
  'CriticComment',
] as const;
export type ReviewNode = (typeof reviewNodes)[number];

const kinds: Record<string, { name: ReviewNode; close: string }> = {
  '++': { name: 'CriticAddition', close: '++}' },
  '--': { name: 'CriticDeletion', close: '--}' },
  '~~': { name: 'CriticSubstitution', close: '~~}' },
  '==': { name: 'CriticHighlight', close: '==}' },
  '>>': { name: 'CriticComment', close: '<<}' },
};

function parseMark(cx: InlineContext, next: number, pos: number): number {
  if (next !== 123) return -1;
  const kind = kinds[cx.slice(pos + 1, pos + 3)];
  if (!kind) return -1;
  const text = cx.slice(pos + 3, cx.end);
  const close = text.indexOf(kind.close);
  // Marks do not nest: one that would close past the start of another stays text.
  if (close < 0 || /\{(?:\+\+|--|~~|==|>>)/.test(text.slice(0, close))) return -1;
  const end = pos + 3 + close;
  const children = [cx.elt('CriticMark', pos, pos + 3)];
  if (kind.name === 'CriticSubstitution') {
    const arrow = text.slice(0, close).indexOf('~>');
    if (arrow < 0) return -1;
    const at = pos + 3 + arrow;
    children.push(cx.elt('CriticOld', pos + 3, at), cx.elt('CriticMark', at, at + 2), cx.elt('CriticNew', at + 2, end));
  } else if (kind.name === 'CriticComment') children.push(cx.elt('CriticNote', pos + 3, end));
  children.push(cx.elt('CriticMark', end, end + 3));
  return cx.addElement(cx.elt(kind.name, pos, end + 3, children));
}

export const reviewSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'CriticAddition', style: tags.inserted },
    { name: 'CriticDeletion', style: tags.deleted },
    { name: 'CriticSubstitution' },
    { name: 'CriticOld', style: tags.deleted },
    { name: 'CriticNew', style: tags.inserted },
    { name: 'CriticHighlight', style: tags.special(tags.content) },
    { name: 'CriticComment', style: tags.comment },
    { name: 'CriticNote' },
    { name: 'CriticMark', style: tags.processingInstruction },
  ],
  parseInline: [{ name: 'CriticMarkup', before: 'Emphasis', parse: parseMark }],
};
