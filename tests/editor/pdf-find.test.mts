import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxesFor, findInPages, fold, pageText } from '../../packages/shell/src/pdf-find.ts';

const box = (x: number, y = 0.1) => ({ x, y, width: 0.4, height: 0.02 });

test('folding ignores case, accents, spacing and words hyphenated across lines', () => {
  assert.equal(fold('  Café   au\tLAIT \n').folded, 'cafe au lait');
  assert.equal(fold('electro-\nmagnetic').folded, 'electromagnetic');
  assert.equal(fold('well-\n2 known').folded, 'well- 2 known', 'a hyphen before a digit is kept');
  assert.equal(fold('co­operate').folded, 'cooperate');
  // Each folded character points back at the one it came from.
  const { folded, positions } = fold('Ré  sumé');
  assert.equal(folded, 're sume');
  assert.deepEqual(positions, [0, 1, 2, 4, 5, 6, 7]);
});

test('matches are found across runs and lines, and framed run by run', () => {
  const pages = [
    pageText([
      { text: 'The electro-', eol: true, box: box(0.1) },
      { text: 'magnetic field', eol: false, box: box(0.1, 0.2) },
    ]),
    pageText([]),
    pageText([{ text: 'A FIELD guide to fields', eol: false, box: { x: 0, y: 0.5, width: 0.23, height: 0.02 } }]),
  ];
  const found = findInPages(pages, 'Electromagnetic');
  assert.equal(found.length, 1);
  assert.equal(found[0].index, 0);
  assert.equal(pages[0].text.slice(found[0].from, found[0].to), 'electro-\nmagnetic');
  // One box on each line it covers: the end of the first run, the start of the second.
  assert.deepEqual(
    found[0].rects.map(rect => [+rect.x.toFixed(3), rect.y]),
    [
      [+(0.1 + (0.4 / 12) * 4).toFixed(3), 0.1],
      [0.1, 0.2],
    ],
  );
  assert.deepEqual(
    findInPages(pages, ' field ').map(match => [match.index, match.from, match.to]),
    [
      [0, 22, 27],
      [2, 2, 7],
      [2, 17, 22],
    ],
  );
  // Each character of a run takes an even share of its width.
  const [rect] = boxesFor(pages[2], 2, 7);
  assert.deepEqual([+rect.x.toFixed(2), +rect.width.toFixed(2)], [0.02, 0.05]);
  assert.deepEqual(findInPages(pages, '   '), []);
  assert.equal(findInPages(pages, 'field', 2).length, 2);
});

test('text without a known box is still found, only not framed', () => {
  const [match] = findInPages([pageText([{ text: 'sideways', eol: false, box: null }])], 'way');
  assert.deepEqual([match.from, match.to, match.rects], [4, 7, []]);
});

test('the find bar searches every page, counts, steps around and closes', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { readingFind } = await import('../../packages/shell/src/reading-find.ts');
  const pages = [
    pageText([{ text: 'Results on page one', eol: false, box: box(0.1) }]),
    pageText([{ text: 'More results, and results again', eol: false, box: box(0.1) }]),
  ];
  const drawn: { found: number; current: number }[] = [];
  const revealed: number[] = [];
  const view = {
    pageTexts: async () => pages,
    setFound: (found: unknown[], current = -1) => drawn.push({ found: found.length, current }),
    revealFound: (match: { index: number }) => revealed.push(match.index),
  };
  let closed = 0;
  const find = readingFind(
    () => view,
    () => 1,
    () => closed++,
  );
  document.body.append(find.element);
  const input = find.element.querySelector('input')!;
  const count = () => find.element.querySelector('output')!.textContent;
  const key = (key: string, shiftKey = false) =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    assert.equal(find.shown, false);
    find.open();
    assert.equal(find.shown, true);
    assert.equal(document.activeElement, input);
    // Enter searches words not yet searched, starting at the page in view.
    input.value = 'RESULTS';
    input.dispatchEvent(new Event('input'));
    key('Enter');
    await settle();
    assert.equal(count(), '2 of 3');
    assert.deepEqual(drawn.at(-1), { found: 3, current: 1 });
    assert.deepEqual(revealed, [1]);
    key('Enter');
    assert.equal(count(), '3 of 3');
    key('Enter');
    assert.equal(count(), '1 of 3');
    assert.equal(revealed.at(-1), 0);
    key('Enter', true);
    assert.equal(count(), '3 of 3');
    assert.equal(find.step(false), true);
    assert.equal(count(), '1 of 3');
    // Nothing found says so and marks the words.
    input.value = 'absent';
    input.dispatchEvent(new Event('input'));
    key('Enter');
    await settle();
    assert.equal(count(), 'No matches');
    assert.equal(input.hasAttribute('aria-invalid'), true);
    assert.equal(find.step(false), false);
    // Opening from a selection searches it at once.
    find.open('again');
    await settle();
    assert.equal(input.value, 'again');
    assert.equal(count(), '1 of 1');
    key('Escape');
    assert.equal(find.shown, false);
    assert.equal(closed, 1);
    assert.deepEqual(drawn.at(-1), { found: 0, current: -1 });
  } finally {
    find.element.remove();
    fixture.dom.window.close();
  }
});

test('a PDF without text says it has none to search', async () => {
  const { setupDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { readingFind } = await import('../../packages/shell/src/reading-find.ts');
  const view = { pageTexts: async () => [pageText([]), pageText([])], setFound() {}, revealFound() {} };
  const find = readingFind(
    () => view,
    () => 0,
    () => {},
  );
  try {
    find.open('scanned');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(find.element.querySelector('output')!.textContent, 'This PDF has no text to search');
  } finally {
    fixture.dom.window.close();
  }
});
