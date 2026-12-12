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
