import type { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import type { SyntaxNodeRef } from '@lezer/common';

// What Read Aloud says: the prose of a Markdown document, one sentence at a time, each
// tied to the text it came from so the editor can mark it while it is spoken. Markup is
// not spoken (heading marks, emphasis, link addresses, list bullets), nor are code, maths,
// HTML, front matter and footnote definitions.

export interface Sentence {
  from: number;
  to: number;
  text: string;
  /** A BCP 47 language for the voice, when the script says which; otherwise the system's. */
  lang?: string;
}

/** Blocks that hold no prose to read. */
const SKIPPED = new Set([
  'FencedCode',
  'CodeBlock',
  'HTMLBlock',
  'CommentBlock',
  'MathBlock',
  'LinkReference',
  'FrontMatter',
  'DocumentTOC',
  'FootnoteDefinition',
  'ProcessingInstructionBlock',
]);
/** Blocks read as a unit: a sentence never runs from one into the next. */
const TEXT_BLOCKS = new Set([
  'Paragraph',
  'ATXHeading1',
  'ATXHeading2',
  'ATXHeading3',
  'ATXHeading4',
  'ATXHeading5',
  'ATXHeading6',
  'SetextHeading1',
  'SetextHeading2',
  'TableCell',
]);
/** Inline pieces that are markup rather than words. */
const SILENT = new Set([
  'HeaderMark',
  'EmphasisMark',
  'CodeMark',
  'LinkMark',
  'URL',
  'LinkTitle',
  'LinkLabel',
  'QuoteMark',
  'ListMark',
  'TaskMarker',
  'HTMLTag',
  'Comment',
  'ProcessingInstruction',
  'StrikethroughMark',
  'TableDelimiter',
  'HighlightMark',
  'ReferenceMark',
  'FootnoteReference',
  'InlineMath',
  'MathMark',
]);

interface Unit {
  text: string;
  /** The document position of each character of `text`, and one past the last. */
  positions: number[];
}

function unitOf(state: EditorState, block: SyntaxNodeRef): Unit {
  const silent: [number, number][] = [];
  block.node.cursor().iterate(node => {
    if (node.from === block.from && node.to === block.to) return;
    if (SILENT.has(node.name)) {
      silent.push([node.from, node.to]);
      return false;
    }
    // A backslash escape is read as the character it escapes.
    if (node.name === 'Escape') silent.push([node.from, node.from + 1]);
    return;
  });
  let text = '';
  const positions: number[] = [];
  let next = 0;
  const source = state.sliceDoc(block.from, block.to);
  for (let index = 0; index < source.length; index++) {
    const position = block.from + index;
    while (next < silent.length && silent[next][1] <= position) next++;
    if (next < silent.length && silent[next][0] <= position) continue;
    const character = source[index];
    // Lines inside a paragraph run on; their breaks and indents read as one space.
    const spaced = /\s/.test(character) ? ' ' : character;
    if (spaced === ' ' && (text.endsWith(' ') || !text)) continue;
    text += spaced;
    positions.push(position);
  }
  positions.push(positions.length ? positions[positions.length - 1] + 1 : block.from);
  return { text, positions };
}

function languageOf(text: string, latin: string): string | undefined {
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[가-힯]/.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  if (/\p{Script=Latin}/u.test(text)) return latin;
  return undefined;
}

/**
 * The sentences between `from` and `to`, in order. A sentence the range starts inside is
 * read whole, from its beginning. `latin` is the language for text in Latin script, which
 * the script alone cannot tell apart (the interface's when it is one, else English).
 */
export function sentences(state: EditorState, from: number, to: number, latin = 'en'): Sentence[] {
  const tree = ensureSyntaxTree(state, to, 500);
  if (!tree) return [];
  const units: Unit[] = [];
  tree.iterate({
    from,
    to,
    enter(node) {
      if (SKIPPED.has(node.name)) return false;
      if (TEXT_BLOCKS.has(node.name)) {
        units.push(unitOf(state, node));
        return false;
      }
      return;
    },
  });
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const found: Sentence[] = [];
  for (const unit of units) {
    for (const { segment, index } of segmenter.segment(unit.text)) {
      const text = segment.trim();
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      const start = index + segment.length - segment.trimStart().length;
      const sentenceFrom = unit.positions[start];
      const sentenceTo = unit.positions[start + text.length - 1] + 1;
      if (sentenceTo <= from || sentenceFrom >= to) continue;
      found.push({ from: sentenceFrom, to: sentenceTo, text, lang: languageOf(text, latin) });
    }
  }
  return found;
}
