import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import { noteFlashcards } from '../../packages/editor/src/features/flashcards/notes.ts';

const dom = setupDOM();
after(() => dom.dom.window.close());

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
