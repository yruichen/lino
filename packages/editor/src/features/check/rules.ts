// The writing check's rules: plain-text tests on a paragraph's prose that point out a word
// written twice, extra spaces, a space before punctuation, a very long sentence and, in
// English, a wordy phrase with a shorter one to use instead. They suggest; they never
// change anything until the writer applies a fix.
import type { Locale } from '../../localization/index.ts';

export type IssueKind = 'repeated' | 'spaces' | 'punctuation' | 'long' | 'wordy';

export interface Issue {
  from: number;
  to: number;
  kind: IssueKind;
  /** What the range becomes when the fix is applied; none for a long sentence. */
  replacement?: string;
  /** The words in a long sentence, or the phrase a wordy one replaces. */
  detail?: string;
  words?: number;
}

/** Stands in for code, links and markup inside prose, so no rule reads across them. */
export const MASK = '';

/** Longest sentence, in words for spaced scripts and characters for Chinese and Japanese. */
export const LONG_WORDS = 40;
export const LONG_CHARACTERS = 100;

// Doubled words that are often right: "had had", "that that".
const doubledOnPurpose = new Set(['had', 'that', 'is', 'bye', 'very', 'so', 'no', 'ha', 'la', 'chop', 'knock', 'tut']);

const wordy: [RegExp, string][] = [
  [/\bin order to\b/i, 'to'],
  [/\bdue to the fact that\b/i, 'because'],
  [/\bin spite of the fact that\b/i, 'although'],
  [/\bdespite the fact that\b/i, 'although'],
  [/\bat this point in time\b/i, 'now'],
  [/\bat the present time\b/i, 'now'],
  [/\bin the event that\b/i, 'if'],
  [/\bfor the purpose of\b/i, 'for'],
  [/\ba large number of\b/i, 'many'],
  [/\bthe majority of\b/i, 'most'],
  [/\bis able to\b/i, 'can'],
  [/\bare able to\b/i, 'can'],
  [/\bhas the ability to\b/i, 'can'],
  [/\bwith regard to\b/i, 'about'],
  [/\bwith respect to\b/i, 'about'],
  [/\bin close proximity to\b/i, 'near'],
  [/\bprior to\b/i, 'before'],
  [/\bsubsequent to\b/i, 'after'],
  [/\bin the near future\b/i, 'soon'],
  [/\bmake a decision\b/i, 'decide'],
  [/\bcome to a conclusion\b/i, 'conclude'],
  [/\bgive consideration to\b/i, 'consider'],
  [/\bvery unique\b/i, 'unique'],
  [/\bfirst and foremost\b/i, 'first'],
  [/\beach and every\b/i, 'every'],
];

/** Keeps the first letter's case: "In order to" becomes "To". */
function matchCase(found: string, replacement: string): string {
  return found[0] === found[0].toUpperCase() && found[0] !== found[0].toLowerCase()
    ? replacement[0].toUpperCase() + replacement.slice(1)
    : replacement;
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** The issues in `text`, a paragraph's prose with markup masked, at `offset` in the document. */
export function checkProse(text: string, offset: number, locale: Locale): Issue[] {
  const issues: Issue[] = [];
  const add = (issue: Issue) => issues.push({ ...issue, from: issue.from + offset, to: issue.to + offset });

  for (const match of text.matchAll(/(?<![\p{L}\p{N}'’-])([\p{L}'’]+)(\s+)\1(?![\p{L}\p{N}'’-])/giu)) {
    const word = match[1];
    if (match[2].includes('\n\n') || doubledOnPurpose.has(word.toLowerCase())) continue;
    const second = match.index + word.length + match[2].length;
    add({
      from: match.index + word.length,
      to: second + word.length,
      kind: 'repeated',
      replacement: '',
      detail: text.slice(second, second + word.length),
    });
  }

  // Two or more spaces between words; spaces at a line's end are a Markdown line break.
  for (const match of text.matchAll(/(?<=\S) {2,}(?=\S)/g))
    add({ from: match.index, to: match.index + match[0].length, kind: 'spaces', replacement: ' ' });

  // French writes a space before ; : ! ? and inside guillemets, so the rule is left out there.
  if ((locale as string) !== 'fr')
    for (const match of text.matchAll(/(?<=[\p{L}\p{N}]) +(?=[,.;:!?](?:\s|$))/gu))
      add({ from: match.index, to: match.index + match[0].length, kind: 'punctuation', replacement: '' });

  for (const sentence of sentences(text)) {
    const body = text.slice(sentence.from, sentence.to);
    const characters = [...body].filter(char => cjk.test(char)).length;
    const words = body.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word) && !cjk.test(word)).length;
    if (words > LONG_WORDS || characters > LONG_CHARACTERS)
      add({ from: sentence.from, to: sentence.to, kind: 'long', words: words + Math.ceil(characters / 2.5) });
  }

  if (locale === 'en')
    for (const [pattern, replacement] of wordy) {
      const global = new RegExp(pattern.source, 'gi');
      for (const match of text.matchAll(global))
        add({
          from: match.index,
          to: match.index + match[0].length,
          kind: 'wordy',
          replacement: matchCase(match[0], replacement),
          detail: match[0],
        });
    }

  return issues.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** Sentences of a paragraph, split after . ! ? 。！？ and a space or the end. */
function sentences(text: string): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  const pattern = /[^.!?。！？]+(?:[.!?]+(?=\s|$)|[。！？]+|$)/gu;
  for (const match of text.matchAll(pattern)) {
    const lead = match[0].length - match[0].trimStart().length;
    const body = match[0].trim();
    if (body) found.push({ from: match.index + lead, to: match.index + lead + body.length });
  }
  return found;
}
