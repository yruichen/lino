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

test('a review shows each due card, reveals its answer and writes the rating into the note', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const { reviewFlashcards, reviewing, flashcardSummary } = await import(
    '../../packages/editor/src/features/flashcards/review.ts'
  );
  const mount = fixture.mount(),
    editor = new MarkdownEditor(
      mount,
      '# Biology\n\nOsmosis :: water through a membrane\n\nDNA\n?\nDeoxyribonucleic acid\n',
      () => {},
    );
  const key = (key: string) =>
    mount
      .querySelector('.ot-review')!
      .dispatchEvent(new fixture.dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  try {
    assert.deepEqual(flashcardSummary(editor.view.state, '2026-12-12'), { total: 2, due: 2, today: '2026-12-12' });
    assert(reviewFlashcards(editor.view, '2026-12-12'));
    const overlay = () => mount.querySelector<HTMLElement>('.ot-review')!;
    assert.equal(overlay().querySelector('.ot-review-progress')!.textContent, '1 of 2');
    assert.equal(overlay().querySelector('.ot-review-front')!.textContent, 'Osmosis');
    assert.equal(overlay().querySelector('.ot-review-back'), null);
    key('3'); // Rating before the answer shows does nothing.
    assert.equal(editor.view.state.doc.toString().includes('SR:'), false);
    key(' ');
    assert.equal(overlay().querySelector('.ot-review-back')!.textContent, 'water through a membrane');
    assert.deepEqual(
      [...overlay().querySelectorAll('.ot-review-rate')].map(
        node => node.querySelector('.ot-review-when')!.textContent,
      ),
      ['tomorrow', 'tomorrow', 'tomorrow', 'in 4 days'],
    );
    key('4');
    assert.match(editor.view.state.doc.toString(), /Osmosis :: water through a membrane <!--SR:!2026-12-16,4,265-->/);
    assert.equal(overlay().querySelector('.ot-review-front')!.textContent, 'DNA');
    key('Enter');
    overlay().querySelector<HTMLButtonElement>('.ot-review-rate.again')!.click();
    assert.match(editor.view.state.doc.toString(), /Deoxyribonucleic acid <!--SR:!2026-12-13,1,230-->/);
    assert.equal(overlay().querySelector('.ot-review-title')!.textContent, 'All caught up');
    assert.equal(overlay().querySelector('.ot-review-note')!.textContent, 'Cards reviewed: 2');
    key('Escape');
    assert.equal(reviewing(editor.view.state), false);
    assert.equal(mount.querySelector('.ot-review'), null);
    // Nothing due now: the review says so rather than opening empty.
    reviewFlashcards(editor.view, '2026-12-12');
    assert.equal(overlay().querySelector('.ot-review-title')!.textContent, 'No cards are due');
    assert.equal(overlay().querySelectorAll('.ot-review-note')[0].textContent, 'Next review tomorrow.');
    overlay().querySelector<HTMLButtonElement>('.ot-review-close')!.click();
    // Edit Card closes the review on the card's source: the longest overdue comes first.
    reviewFlashcards(editor.view, '2026-12-20');
    overlay().querySelector<HTMLButtonElement>('.ot-review-edit')!.click();
    assert.equal(reviewing(editor.view.state), false);
    assert.equal(editor.view.state.selection.main.head, editor.view.state.doc.toString().indexOf('DNA'));
  } finally {
    editor.destroy();
    mount.remove();
    fixture.dom.window.close();
  }
});

test('a note without cards explains how to write one', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const { reviewFlashcards } = await import('../../packages/editor/src/features/flashcards/review.ts');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'Just prose.', () => {});
  try {
    reviewFlashcards(editor.view);
    assert.equal(mount.querySelector('.ot-review-title')!.textContent, 'No flashcards yet');
    assert.match(mount.querySelector('.ot-review-note')!.textContent!, /Term :: definition/);
  } finally {
    editor.destroy();
    mount.remove();
    fixture.dom.window.close();
  }
});

test('a read-only note says why its due cards cannot be reviewed', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const { reviewFlashcards } = await import('../../packages/editor/src/features/flashcards/review.ts');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'Q :: A', () => {});
  try {
    editor.setReadOnly(true);
    reviewFlashcards(editor.view);
    assert.equal(mount.querySelector('.ot-review-title')!.textContent, 'This note can’t be changed');
    assert.equal(mount.querySelector('.ot-review-front'), null);
  } finally {
    editor.destroy();
    mount.remove();
    fixture.dom.window.close();
  }
});

const clozes = (doc: string) =>
  flashcards(state(doc)).map(card => ({
    front: card.front,
    back: card.back,
    side: card.side,
    sides: card.sides,
    blank: card.cloze!.front.map(([from, to]) => card.front.slice(from, to)),
    answer: card.cloze!.back.map(([from, to]) => card.back.slice(from, to)),
  }));

test('a cloze paragraph makes one card per number, blanking only that number', () => {
  assert.deepEqual(clozes('The {{c1::mitochondria}} is the {{c2::powerhouse::what?}} of the cell.'), [
    {
      front: 'The […] is the powerhouse of the cell.',
      back: 'The mitochondria is the powerhouse of the cell.',
      side: 0,
      sides: 2,
      blank: ['[…]'],
      answer: ['mitochondria'],
    },
    {
      front: 'The mitochondria is the [what?] of the cell.',
      back: 'The mitochondria is the powerhouse of the cell.',
      side: 1,
      sides: 2,
      blank: ['[what?]'],
      answer: ['powerhouse'],
    },
  ]);
  // One number across lines blanks every place it appears; cards follow the numbers' order.
  assert.deepEqual(
    clozes('- {{c2::Paris}} is the capital of\n  {{c2::France}}, and {{c1::Rome}} of Italy.').map(card => [
      card.front,
      card.blank,
    ]),
    [
      ['Paris is the capital of\nFrance, and […] of Italy.', ['[…]']],
      ['[…] is the capital of\n[…], and Rome of Italy.', ['[…]', '[…]']],
    ],
  );
  // Clozes in code or math, and empty ones, stay as written.
  for (const text of ['Use `{{c1::x}}` in a template.', 'Math $\\{{c1::y}}$ here.', 'Empty {{c1::}} one.'])
    assert.deepEqual(cards(text), [], text);
  assert.deepEqual(cards('Keep `{{c1::code}}` but blank {{c1::this}}.'), [
    ['Keep `{{c1::code}}` but blank […].', 'Keep `{{c1::code}}` but blank this.'],
  ]);
  // An unclosed cloze doesn't swallow the next one.
  assert.deepEqual(cards('A {{c1::open and {{c2::b}} end'), [['A {{c1::open and […] end', 'A {{c1::open and b end']]);
});

test('a cloze card keeps one schedule per number at the end of its paragraph', () => {
  const doc = 'Water boils at {{c1::100}} °C and freezes at {{c2::0}} °C. <!--SR:!2026-12-20,3,250-->';
  const [first, second] = flashcards(state(doc));
  assert.deepEqual(first.schedule, { due: '2026-12-20', interval: 3, ease: 250 });
  assert.equal(second.schedule, null);
  assert.equal(first.back.includes('SR:'), false);
  const change = scheduleChange(second, { due: '2026-12-13', interval: 1, ease: 250 }, '2026-12-12') as {
    from: number;
    to: number;
    insert: string;
  };
  assert.equal(
    doc.slice(0, change.from) + change.insert + doc.slice(change.to),
    'Water boils at {{c1::100}} °C and freezes at {{c2::0}} °C. <!--SR:!2026-12-20,3,250!2026-12-13,1,250-->',
  );
});

test('a cloze review shows the blank, then the sentence filled in with the answer marked', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const { reviewFlashcards } = await import('../../packages/editor/src/features/flashcards/review.ts');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'Light travels at {{c1::300,000 km/s}}.\n', () => {});
  const overlay = () => mount.querySelector<HTMLElement>('.ot-review')!;
  try {
    reviewFlashcards(editor.view, '2026-12-12');
    assert.equal(overlay().querySelector('.ot-review-front')!.textContent, 'Light travels at […].');
    assert.equal(overlay().querySelector('.ot-review-cloze')!.textContent, '[…]');
    overlay().dispatchEvent(new fixture.dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    assert.equal(overlay().querySelector('.ot-review-front')!.textContent, 'Light travels at 300,000 km/s.');
    assert.equal(overlay().querySelector('.ot-review-cloze')!.textContent, '300,000 km/s');
    // The filled sentence is the answer: no second copy below a rule.
    assert.equal(overlay().querySelector('.ot-review-back'), null);
    assert.equal(overlay().querySelector('.ot-review-rule'), null);
  } finally {
    editor.destroy();
    mount.remove();
    fixture.dom.window.close();
  }
});

test('the cloze command wraps the selection with the paragraph’s next number', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { EditorView } = await import('@codemirror/view');
  const { EditorSelection } = await import('@codemirror/state');
  const { insertCloze } = await import('../../packages/editor/src/features/flashcards/cloze.ts');
  const view = new EditorView({
    parent: fixture.mount(),
    state: EditorState.create({ doc: 'The {{c1::heart}} pumps blood \n\nNext {{c4::x}}' }),
  });
  try {
    const at = (text: string) => view.state.doc.toString().indexOf(text);
    // Spaces around the selection stay outside; the other paragraph's numbers don't count.
    view.dispatch({ selection: EditorSelection.range(at(' pumps'), at(' blood') + 7) });
    assert(insertCloze(view));
    assert.equal(view.state.doc.line(1).text, 'The {{c1::heart}} {{c2::pumps blood}} ');
    assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), 'pumps blood');
    // The same number, so both blanks belong to one card; an empty cloze puts the cursor inside.
    view.dispatch({ selection: EditorSelection.cursor(at('The ') + 4) });
    assert(insertCloze(view, true));
    assert.equal(view.state.doc.line(1).text, 'The {{c2::}}{{c1::heart}} {{c2::pumps blood}} ');
    assert.equal(view.state.selection.main.head, at('{{c2::}}') + 6);
    view.dispatch({ selection: EditorSelection.cursor(view.state.doc.length) });
    assert(insertCloze(view));
    assert.match(view.state.doc.toString(), /\{\{c4::x\}\}\{\{c5::\}\}$/);
  } finally {
    view.destroy();
    fixture.dom.window.close();
  }
});
