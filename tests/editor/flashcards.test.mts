import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { referenceSyntax } from '../../packages/editor/src/features/references/syntax.ts';
import {
  addDays,
  flashcards,
  formatMemo,
  parseMemo,
  rate,
  reviewQueue,
  scheduleChange,
  type Schedule,
} from '../../packages/editor/src/features/flashcards/model.ts';

const state = (doc: string) =>
  EditorState.create({
    doc,
    extensions: markdown({ base: markdownLanguage, extensions: [mathSyntax, referenceSyntax] }),
  });
const cards = (doc: string) => flashcards(state(doc)).map(card => [card.front, card.back]);

test('single-line cards need a separator with spaces on both sides', () => {
  assert.deepEqual(cards('Mitochondria :: the powerhouse of the cell'), [
    ['Mitochondria', 'the powerhouse of the cell'],
  ]);
  assert.deepEqual(cards('der Hund ::: the dog'), [
    ['der Hund', 'the dog'],
    ['the dog', 'der Hund'],
  ]);
  // Consecutive lines are one paragraph but each is its own card; list markers stay out.
  assert.deepEqual(
    cards('- Osmosis :: water moving across a membrane\n- Diffusion :: spreading out\n\nA :: 1\nB :: 2'),
    [
      ['Osmosis', 'water moving across a membrane'],
      ['Diffusion', 'spreading out'],
      ['A', '1'],
      ['B', '2'],
    ],
  );
  for (const text of [
    'Use std::vector here.',
    'key:: value',
    'Look at `a :: b` in Haskell.',
    'Math $x :: y$ here.',
    '```\nQ :: A\n```',
    '> Q :: A',
    '---\ntitle: Q :: A\n---\n\nBody',
    ':: no front',
    'no back ::',
    '| Q :: A | x |\n| --- | --- |\n| 1 | 2 |',
  ])
    assert.deepEqual(cards(text), [], text);
});

test('a paragraph split by a ? line asks above and answers below', () => {
  assert.deepEqual(cards('What does ATP stand for?\n?\nAdenosine\ntriphosphate\n\nNext paragraph'), [
    ['What does ATP stand for?', 'Adenosine\ntriphosphate'],
  ]);
  assert.deepEqual(cards('Front\n??\nBack'), [
    ['Front', 'Back'],
    ['Back', 'Front'],
  ]);
  assert.deepEqual(cards('?\nNo front'), []);
  assert.deepEqual(cards('No back\n?'), []);
});

test('the schedule comment is read, kept out of the card, and malformed entries read as new', () => {
  const [card] = flashcards(state('Q :: A <!--SR:!2026-12-20,4,270-->'));
  assert.equal(card.back, 'A');
  assert.deepEqual(card.schedule, { due: '2026-12-20', interval: 4, ease: 270 });
  const [forward, back] = flashcards(state('Q ::: A <!--SR:!2026-12-20,4,270!2026-02-30,1,250-->'));
  assert.equal(forward.schedule?.interval, 4);
  assert.equal(back.schedule, null);
  const [multi] = flashcards(state('Q\n?\nA\n<!--SR:!2027-01-01,10,250-->'));
  assert.equal(multi.back, 'A');
  assert.equal(multi.schedule?.due, '2027-01-01');
  assert.deepEqual(parseMemo('<!--SR:!x,1,250-->'), [null]);
  assert.equal(parseMemo('<!-- a note -->'), null);
  assert.equal(
    formatMemo([null, { due: '2026-12-30', interval: 3, ease: 250 }], '2026-12-12'),
    '<!--SR:!2026-12-12,0,250!2026-12-30,3,250-->',
  );
});

test('rating a card grows the interval and adjusts the ease', () => {
  const today = '2026-12-12';
  assert.deepEqual(rate(null, 'good', today), { due: '2026-12-13', interval: 1, ease: 250 });
  assert.deepEqual(rate(null, 'easy', today), { due: '2026-12-16', interval: 4, ease: 265 });
  assert.deepEqual(rate(null, 'again', today), { due: '2026-12-13', interval: 1, ease: 230 });
  const one: Schedule = { due: today, interval: 1, ease: 250 };
  assert.equal(rate(one, 'good', today).interval, 3);
  const ten: Schedule = { due: today, interval: 10, ease: 250 };
  assert.equal(rate(ten, 'good', today).interval, 25);
  assert.equal(rate(ten, 'hard', today).interval, 12);
  assert.equal(rate(ten, 'hard', today).ease, 235);
  assert.equal(rate(ten, 'easy', today).interval, 33);
  assert.equal(rate(ten, 'again', today).interval, 1);
  assert.equal(rate({ due: today, interval: 10, ease: 130 }, 'again', today).ease, 130);
  assert.equal(rate({ due: today, interval: 30_000, ease: 300 }, 'good', today).interval, 36_500);
  // Each Good review comes back later than the last.
  let schedule: Schedule | null = null,
    last = 0;
  for (let review = 0; review < 8; review++) {
    schedule = rate(schedule, 'good', today);
    assert(schedule.interval > last);
    last = schedule.interval;
  }
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
});

test('storing a rating writes or rewrites the comment, keeping the other direction', () => {
  const today = '2026-12-12';
  const apply = (doc: string, index: number, schedule: Schedule) => {
    const current = state(doc);
    return current
      .update({ changes: scheduleChange(flashcards(current)[index], schedule, today) })
      .state.doc.toString();
  };
  const next: Schedule = { due: '2026-12-15', interval: 3, ease: 250 };
  assert.equal(apply('Q :: A  \nNext', 0, next), 'Q :: A <!--SR:!2026-12-15,3,250-->  \nNext');
  assert.equal(apply('Q :: A <!--SR:!2026-12-12,1,250-->', 0, next), 'Q :: A <!--SR:!2026-12-15,3,250-->');
  assert.equal(apply('Q ::: A', 1, next), 'Q ::: A <!--SR:!2026-12-12,0,250!2026-12-15,3,250-->');
  assert.equal(apply('Q\n?\nA\n\nMore', 0, next), 'Q\n?\nA <!--SR:!2026-12-15,3,250-->\n\nMore');
  assert.equal(apply('Q\n?\nA <!--SR:!2026-12-12,1,250-->\n\nB', 0, next), 'Q\n?\nA <!--SR:!2026-12-15,3,250-->\n\nB');
  assert.equal(apply('Q\n?\nA\n<!--SR:!2026-12-12,1,250-->', 0, next), 'Q\n?\nA <!--SR:!2026-12-15,3,250-->');
  // Rewritten documents still read back the same card with its new schedule.
  const [card] = flashcards(state(apply('Q\n?\nA', 0, next)));
  assert.deepEqual([card.front, card.back, card.schedule], ['Q', 'A', next]);
});

test('the review queue puts the longest overdue first, then new cards in order', () => {
  const doc = [
    'New one :: a',
    'Later :: b <!--SR:!2026-12-30,5,250-->',
    'Overdue :: c <!--SR:!2026-12-01,5,250-->',
    'Today :: d <!--SR:!2026-12-12,5,250-->',
    'New two :: e',
  ].join('\n');
  assert.deepEqual(
    reviewQueue(flashcards(state(doc)), '2026-12-12').map(card => card.front),
    ['Overdue', 'Today', 'New one', 'New two'],
  );
});
