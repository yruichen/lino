// Counting the flashcards of notes that are not open, for the Library's Review page: each
// note's text is read with the same Markdown syntax the editor uses, so the counts agree
// with what a review of the note then shows.
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { citationSyntax } from '../citations/syntax.ts';
import { crossrefSyntax } from '../crossrefs/syntax.ts';
import { mathSyntax } from '../media/syntax.ts';
import { referenceSyntax } from '../references/syntax.ts';
import { reviewSyntax } from '../review/syntax.ts';
import { flashcards, isDue, localDate } from './model.ts';

let language: ReturnType<typeof markdown> | undefined;

/** How many cards each Markdown text holds and how many are due on `today`. */
export function noteFlashcards(texts: readonly string[], today = localDate()): { total: number; due: number }[] {
  language ??= markdown({
    base: markdownLanguage,
    extensions: [mathSyntax, referenceSyntax, reviewSyntax, citationSyntax, crossrefSyntax],
  });
  return texts.map(doc => {
    const cards = flashcards(EditorState.create({ doc, extensions: language! }));
    return { total: cards.length, due: cards.filter(card => isDue(card, today)).length };
  });
}
