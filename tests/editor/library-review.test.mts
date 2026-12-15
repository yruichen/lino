import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { CardNotes } from '../../packages/protocol/src/generated/CardNotes.ts';
import type { Row } from '../../packages/shell/src/rows.ts';
import { noteFlashcards } from '../../packages/editor/src/features/flashcards/notes.ts';

// The shell's modules may reach PDF.js, which this test never calls: its worker,
// imported as a bundler URL, stands in as an empty one.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const dom = setupDOM();
after(() => dom.dom.window.close());

interface ReviewPage {
  reviewDrawn(again: () => void): void;
  cardNotes(notes: CardNotes | null): void;
  reviewCounted(flashcards: { total: number; due: number } | undefined): void;
  reviewRows(): { rows: Row[]; empty: string; notes: string[] };
  cardsDueCount(): number | null;
}

test('notes not open have their cards counted as a review would show them', () => {
  const [plain, cards, coded] = noteFlashcards(
    [
      'Nothing to learn here.',
      'Heart :: pumps blood <!--SR:!2026-01-01,3,250-->\n\nLung ::: breathes <!--SR:!2999-01-01,3,250!2026-01-01,3,250-->\n\nThe {{c1::liver}} filters',
      '```\nnot :: a card\n```',
    ],
    '2026-06-01',
  );
  assert.deepEqual(plain, { total: 0, due: 0 });
  // Heart is overdue; Lung's reverse side is, its front is not; the cloze is new.
  assert.deepEqual(cards, { total: 4, due: 3 });
  assert.deepEqual(coded, { total: 0, due: 0 });
});

test('the Review page lists notes by cards due, and opens one with its review started', async () => {
  const posted: { channel?: string; kind: string; path?: string }[] = [];
  const commands: string[] = [];
  const counted: string[][] = [];
  Object.assign(window, {
    ipc: { postMessage: (text: string) => posted.push(JSON.parse(text)) },
    lino: {
      flashcardCounts: (texts: string[]) => {
        counted.push(texts);
        return texts.map(text => ({ total: text.length, due: text.startsWith('due') ? 2 : 0 }));
      },
      command: (name: string) => commands.push(name),
    },
  });
  const { state } = await import('../../packages/shell/src/state.ts');
  // Named in a variable so the editor's type check stays out of the shell's bundler imports.
  const module = '../../packages/shell/src/review.ts';
  const page: ReviewPage = await import(module);
  state.root = '/notes';
  page.reviewDrawn(() => {});
  assert.equal(posted.at(-1)?.kind, 'card-notes');
  assert.equal(page.cardsDueCount(), null);
  assert.equal(page.reviewRows().empty, 'Counting flashcards…');

  const note = (relative: string, text: string) => ({
    path: `/notes/${relative}`,
    relative,
    name: relative.split('/').pop()!,
    text,
  });
  page.cardNotes({
    notes: [note('Biology/Cells.md', 'due cells'), note('German.md', 'later'), note('Empty.md', '')],
    truncated: false,
  });
  assert.deepEqual(counted.at(-1), ['due cells', 'later', '']);
  // A note the editor finds no card in is left out; notes with cards due lead.
  const { rows, notes } = page.reviewRows();
  assert.deepEqual(
    rows.map(row => row.key),
    ['/notes/Biology/Cells.md', '/notes/German.md'],
  );
  assert.deepEqual(notes, ['2 cards due today. Choose a note to review it.']);
  assert.equal(page.cardsDueCount(), 2);

  // Choosing a note with cards due opens it with its review started; the host starts it once the note is in.
  rows[0]?.activate?.(new window.MouseEvent('click'));
  assert.deepEqual(posted.at(-1), { channel: 'shell', kind: 'open-review', path: '/notes/Biology/Cells.md' });
  assert.deepEqual(commands, []);
  state.current = 'Biology/Cells.md';
  state.document = { documentKind: 'markdown', dirty: false, saving: false, hasFile: true, label: null };
  page.reviewCounted({ total: 9, due: 2 });
  assert.deepEqual(commands, []);
  // Choosing the note that is already open starts its review there.
  page.reviewRows().rows[0]?.activate?.(new window.MouseEvent('click'));
  assert.deepEqual(commands, ['review-flashcards']);

  // Rating the cards brings the note's count down, and the review is not started again.
  page.reviewCounted({ total: 9, due: 0 });
  assert.deepEqual(commands, ['review-flashcards']);
  assert.equal(page.cardsDueCount(), 0);
  assert.deepEqual(page.reviewRows().notes, ['Nothing is due today.']);
});
