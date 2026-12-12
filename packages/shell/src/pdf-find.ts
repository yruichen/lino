// Finding words in a PDF's text. Each page's text comes as runs of characters with the box
// each is drawn in; a search folds case, accents, spacing and words broken across lines, so
// a phrase is found however the PDF happens to set it, and each match is placed back on the
// page as boxes around the characters it covers.

/** A piece of a page as fractions of its width and height from its top-left corner. */
export interface TextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** A run of text as PDF.js gives it, with where it is drawn; null where that is unknown. */
export interface TextPiece {
  text: string;
  /** Whether a line ends after it. */
  eol: boolean;
  box: TextBox | null;
}
/** A page's text: its runs joined, a line break or space between them as they are set. */
export interface PageText {
  text: string;
  pieces: readonly TextPiece[];
  /** Where each piece starts in `text`. */
  starts: readonly number[];
}
/** A match on a page (from 0): where it is in the page's text, and the boxes it covers. */
export interface FoundMatch {
  index: number;
  from: number;
  to: number;
  rects: TextBox[];
}

/** Joins a page's runs into its text, keeping where each starts. */
export function pageText(pieces: readonly TextPiece[]): PageText {
  let text = '';
  const starts: number[] = [];
  for (const piece of pieces) {
    starts.push(text.length);
    text += piece.text;
    if (piece.eol) text += '\n';
  }
  return { text, pieces, starts };
}

const MARK = /\p{M}/u;
const SPACE = /\s/;
const DASH = /[-‐‑]/;

/**
 * Text as a search compares it: lower case, without accents, every run of spaces as one,
 * and with words hyphenated across a line break joined. `positions` gives, for each folded
 * character, where it came from in `text`.
 */
export function fold(text: string): { folded: string; positions: number[] } {
  let folded = '';
  const positions: number[] = [];
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '­') continue;
    // A hyphen ending a line between two letters joins one word set across both lines.
    if (
      DASH.test(char) &&
      text[at + 1] === '\n' &&
      /\p{L}/u.test(text[at - 1] ?? '') &&
      /\p{L}/u.test(text[at + 2] ?? '')
    ) {
      at++;
      continue;
    }
    if (SPACE.test(char)) {
      if (folded && !folded.endsWith(' ')) {
        folded += ' ';
        positions.push(at);
      }
      continue;
    }
    for (const part of char.normalize('NFD').toLowerCase()) {
      if (MARK.test(part)) continue;
      folded += part;
      positions.push(at);
    }
  }
  if (folded.endsWith(' ')) {
    folded = folded.slice(0, -1);
    positions.pop();
  }
  return { folded, positions };
}

/** The boxes around characters `from`–`to` of a page's text, one per run they touch. */
export function boxesFor(page: PageText, from: number, to: number): TextBox[] {
  const rects: TextBox[] = [];
  page.pieces.forEach((piece, index) => {
    const start = page.starts[index],
      end = start + piece.text.length;
    if (!piece.box || !piece.text.length || end <= from || start >= to) return;
    // Characters share a run's width evenly: close enough to frame a word.
    const a = Math.max(from, start) - start,
      b = Math.min(to, end) - start;
    const unit = piece.box.width / piece.text.length;
    rects.push({ x: piece.box.x + unit * a, y: piece.box.y, width: unit * (b - a), height: piece.box.height });
  });
  return rects;
}

/** Every match of `query` in these pages, in reading order, up to `limit`. */
export function findInPages(pages: readonly PageText[], query: string, limit = 2000): FoundMatch[] {
  const needle = fold(query).folded;
  if (!needle) return [];
  const found: FoundMatch[] = [];
  pages.forEach((page, index) => {
    if (found.length >= limit) return;
    const { folded, positions } = fold(page.text);
    for (
      let at = folded.indexOf(needle);
      at >= 0 && found.length < limit;
      at = folded.indexOf(needle, at + needle.length)
    ) {
      const from = positions[at],
        to = positions[at + needle.length - 1] + 1;
      found.push({ index, from, to, rects: boxesFor(page, from, to) });
    }
  });
  return found;
}
