// What Read Aloud says in a PDF: a page's text as sentences, each tied to the characters it
// came from so the reader can frame it while it is spoken. Lines the PDF broke run on, a
// word hyphenated across two lines is read whole, and anything without a letter or digit
// (page numbers, rules, stray symbols) is not read.
import { boxesFor, findInPages, type FoundMatch, type PageText, type TextBox } from './pdf-find.ts';

export interface SpokenSentence extends FoundMatch {
  text: string;
  /** A BCP 47 language for the voice, when the script says which; otherwise the system's. */
  lang?: string;
}

/** A place in a PDF's text: a page (from 0) and a character of its text. */
export interface TextPlace {
  index: number;
  offset: number;
}

/** Voices stumble on very long utterances; longer sentences are read in parts. */
const LONGEST = 280;

function languageOf(text: string, latin: string): string | undefined {
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[가-힯]/.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  if (/\p{Script=Latin}/u.test(text)) return latin;
  return undefined;
}

/** The page's text as it reads, with the page position of each character. */
function readable(text: string): { text: string; positions: number[] } {
  let read = '';
  const positions: number[] = [];
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '­') continue;
    if (
      /[-‐‑]/.test(char) &&
      text[at + 1] === '\n' &&
      /\p{L}/u.test(text[at - 1] ?? '') &&
      /\p{Ll}/u.test(text[at + 2] ?? '')
    ) {
      at++;
      continue;
    }
    if (/\s/.test(char)) {
      if (read && !read.endsWith(' ')) {
        read += ' ';
        positions.push(at);
      }
      continue;
    }
    read += char;
    positions.push(at);
  }
  return { text: read, positions };
}

/** Splits a long sentence after a comma, a semicolon or at least a space, near `LONGEST`. */
function parts(text: string): { start: number; text: string }[] {
  const found: { start: number; text: string }[] = [];
  let start = 0;
  while (text.length - start > LONGEST) {
    const window = text.slice(start, start + LONGEST);
    const pause = Math.max(...[', ', '; ', '，', '；', '、'].map(mark => window.lastIndexOf(mark))) + 1;
    const space = window.lastIndexOf(' ');
    const cut = pause > LONGEST / 2 ? pause : space > LONGEST / 2 ? space : LONGEST;
    found.push({ start, text: text.slice(start, start + cut).trim() });
    start += cut;
    while (text[start] === ' ') start++;
  }
  if (start < text.length) found.push({ start, text: text.slice(start).trim() });
  return found;
}

/**
 * The sentences of page `index`, in order. `latin` is the language for text in Latin
 * script, which the script alone cannot tell apart (the interface's when it is one).
 */
export function pageSentences(page: PageText, index: number, latin = 'en'): SpokenSentence[] {
  const { text, positions } = readable(page.text);
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const found: SpokenSentence[] = [];
  for (const { segment, index: at } of segmenter.segment(text)) {
    const lead = segment.length - segment.trimStart().length;
    for (const part of parts(segment.trim())) {
      if (!/[\p{L}\p{N}]/u.test(part.text) || /^[\p{N}\s.]+$/u.test(part.text)) continue;
      const start = at + lead + part.start;
      const from = positions[start],
        to = positions[start + part.text.length - 1] + 1;
      found.push({
        index,
        from,
        to,
        text: part.text,
        lang: languageOf(part.text, latin),
        rects: boxesFor(page, from, to),
      });
    }
  }
  return found;
}

/**
 * The sentences from `start` on, up to `end` when given: a sentence the start falls inside
 * is read whole, and so is the one the end falls inside.
 */
export function* sentencesFrom(
  pages: readonly PageText[],
  start: TextPlace,
  end?: TextPlace,
  latin = 'en',
): Generator<SpokenSentence> {
  for (let index = start.index; index < pages.length; index++) {
    if (end && index > end.index) return;
    for (const sentence of pageSentences(pages[index], index, latin)) {
      if (index === start.index && sentence.to <= start.offset) continue;
      if (end && index === end.index && sentence.from >= end.offset) return;
      yield sentence;
    }
  }
}

/** Where a page's text starts below `fraction` of its height: the first line in view. */
export function offsetBelow(page: PageText, fraction: number): number {
  for (let at = 0; at < page.pieces.length; at++) {
    const box = page.pieces[at].box;
    if (box && box.y + box.height > fraction) return page.starts[at];
  }
  return 0;
}

/**
 * Where selected text starts and ends in its page's text, found by its words; of several
 * matches, the one nearest `near` (where the selection is drawn). Null when not found.
 */
export function selectionPlace(
  page: PageText,
  index: number,
  text: string,
  near?: TextBox,
): { from: number; to: number } | null {
  const words = text.trim().split(/\s+/);
  const head = words.slice(0, 8).join(' '),
    tail = words.slice(-8).join(' ');
  const nearest = (matches: FoundMatch[]) =>
    near
      ? matches.reduce<FoundMatch | undefined>((best, match) => {
          const distance = (m: FoundMatch) =>
            m.rects.length ? Math.hypot(m.rects[0].x - near.x, m.rects[0].y - near.y) : Infinity;
          return !best || distance(match) < distance(best) ? match : best;
        }, undefined)
      : matches[0];
  const start = nearest(findInPages([page], head));
  if (!start) return null;
  const ends = findInPages([page], tail).filter(match => match.from >= start.from);
  const end = ends[0];
  return { from: start.from, to: end ? end.to : start.to };
}

const COMMON: Record<string, string[]> = {
  en: ['the', 'and', 'of', 'to', 'is', 'that', 'with', 'for', 'this', 'are'],
  de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'mit', 'den', 'ein', 'auf'],
  fr: ['le', 'les', 'des', 'est', 'une', 'et', 'que', 'pour', 'dans', 'sur'],
  es: ['el', 'los', 'las', 'del', 'es', 'una', 'que', 'para', 'por', 'con'],
};

/**
 * The language a paper in Latin script is written in, from its commonest words: English,
 * German, French or Spanish, and English when the words don't say. A voice for the wrong
 * language reads a paper badly, and the interface's language says nothing about a paper's.
 */
export function latinLanguage(text: string): string {
  const counts = new Map<string, number>();
  for (const word of text
    .toLowerCase()
    .match(/\p{L}+/gu)
    ?.slice(0, 4000) ?? [])
    counts.set(word, (counts.get(word) ?? 0) + 1);
  let best = 'en',
    most = 0;
  for (const [language, words] of Object.entries(COMMON)) {
    const score = words.reduce((sum, word) => sum + (counts.get(word) ?? 0), 0);
    if (score > most) [best, most] = [language, score];
  }
  return best;
}
