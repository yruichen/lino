import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyChanges, diffText } from '../../packages/editor/src/features/compare/diff.ts';

const shown = (before: string, after: string) =>
  diffText(before, after).map(c => `${before.slice(c.fromA, c.toA)}→${after.slice(c.fromB, c.toB)}`);

test('the diff finds the smallest changed words, across lines', () => {
  assert.deepEqual(shown('same', 'same'), []);
  assert.deepEqual(shown('The cat sat.\n', 'The dog sat.\n'), ['cat→dog']);
  assert.deepEqual(shown('One.\nTwo.\nThree.\n', 'One.\nThree.\n'), ['Two.\n→']);
  assert.deepEqual(shown('One.\nThree.', 'One.\nTwo.\nThree.'), ['→Two.\n']);
  assert.deepEqual(shown('Hello world', 'Hello, brave world!'), ['→,', '→brave ', '→!']);
  assert.deepEqual(shown('\nA', 'B\nA'), ['→B']);
  assert.deepEqual(shown('', 'new'), ['→new']);
  assert.deepEqual(shown('old', ''), ['old→']);
  // A removed paragraph is the paragraph and the gap after it, not the gap before it.
  assert.deepEqual(shown('A\n\nB\n\nC', 'A\n\nC'), ['B\n\n→']);
  assert.deepEqual(shown('A\n\nC', 'A\n\nB\n\nC'), ['→B\n\n']);
});

test('applying the diff to the old text always gives the new text', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pieces = ['the ', 'cat ', 'sat', '.', '\n', 'on ', 'mat', ', ', '中文', '\n\n', '# ', 'x'];
  const make = (length: number) => Array.from({ length }, () => pieces[Math.floor(random() * pieces.length)]).join('');
  for (let round = 0; round < 300; round++) {
    const before = make(Math.floor(random() * 40));
    let after = before;
    for (let edit = 0; edit < 1 + Math.floor(random() * 4); edit++) {
      const at = Math.floor(random() * (after.length + 1));
      const cut = Math.floor(random() * 6);
      after = after.slice(0, at) + (random() < 0.6 ? make(Math.floor(random() * 3)) : '') + after.slice(at + cut);
    }
    const changes = diffText(before, after);
    assert.equal(applyChanges(before, after, changes), after, JSON.stringify({ before, after }));
    for (let i = 1; i < changes.length; i++) assert(changes[i].fromA >= changes[i - 1].toA);
  }
});

test('a long document with one edit diffs quickly', () => {
  const before = Array.from({ length: 20000 }, (_, i) => `Line ${i} of the document.`).join('\n');
  const after = before.replace('Line 10000 of', 'Line ten thousand of');
  const started = performance.now();
  assert.deepEqual(shown(before, after), ['10000 →ten thousand ']);
  assert(performance.now() - started < 200);
});

test('Show Changes marks what changed since the saved version and reverts one change', async () => {
  const { setupDOM, settleDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const { changeAt, changeCard, savedChanges } = await import('../../packages/editor/src/features/compare/compare.ts');
  const saved = 'The cat sat.\n\nA second paragraph.\n\nThe end.';
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, saved, () => {});
  const text = () => editor.view.state.doc.toString();
  try {
    // With nothing saved there is nothing to compare with, and it says so.
    assert.equal(editor.command('show-changes'), false);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-notice')?.textContent, 'There is no saved version to compare with yet');
    editor.setBaseline(saved);
    await settleDOM();
    assert(editor.command('show-changes'));
    await settleDOM();
    assert.equal(mount.querySelector('.ot-notice')?.textContent, 'No changes since you last saved');
    // Edit two places: a word changed and a paragraph removed.
    editor.view.dispatch({ changes: { from: 4, to: 7, insert: 'dog' } });
    const paragraph = text().indexOf('A second');
    editor.view.dispatch({ changes: { from: paragraph, to: paragraph + 'A second paragraph.\n\n'.length } });
    await settleDOM();
    assert.equal(text(), 'The dog sat.\n\nThe end.');
    assert.equal(savedChanges(editor.view.state).length, 2);
    assert.equal(mount.querySelector('.ot-change-added')?.textContent, 'dog');
    assert.deepEqual(
      [...mount.querySelectorAll('.ot-change-removed')].map(node => node.textContent),
      ['cat', 'A second paragraph.\n'],
    );
    // The card says what it was, and Revert puts it back as one undo step.
    const change = changeAt(editor.view.state, 5)!;
    const card = changeCard(editor.view, change);
    assert.equal(card.querySelector('p')?.textContent, 'Changed since you last saved');
    assert.equal(card.querySelector('.ot-change-was')?.textContent, 'Was: cat');
    card.querySelector<HTMLButtonElement>('.ot-change-revert')!.click();
    assert.equal(text(), 'The cat sat.\n\nThe end.');
    assert(editor.command('undo'));
    assert.equal(text(), 'The dog sat.\n\nThe end.');
    // Saving moves the baseline, so the marks go.
    editor.setBaseline(text());
    await settleDOM();
    assert.equal(mount.querySelectorAll('.ot-change-added, .ot-change-removed').length, 0);
    assert(editor.command('show-changes'));
    await settleDOM();
    assert.equal(mount.querySelector('.ot-notice')?.textContent, 'Changes hidden');
  } finally {
    editor.destroy();
    fixture.dom.window.close();
  }
});

test('Next and Previous Change step through the changes, and the status counts them', async () => {
  const { setupDOM, settleDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const saved = 'One fish.\n\nTwo fish.\n\nRed fish.';
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, saved, () => {});
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const selected = () => {
    const { from, to } = editor.view.state.selection.main;
    return editor.view.state.sliceDoc(from, to);
  };
  try {
    editor.setBaseline(saved);
    await settleDOM();
    editor.view.dispatch({
      changes: [
        { from: 0, to: 3, insert: 'Uno' },
        { from: saved.indexOf('Red'), to: saved.indexOf('Red') + 3, insert: 'Blue' },
      ],
    });
    // Off, the status has no count; stepping turns Show Changes on and goes to the first change.
    assert.equal(editor.status().showChanges, false);
    assert.equal(editor.status().changes, null);
    editor.view.dispatch({ selection: { anchor: 0 } });
    assert(editor.command('next-unsaved-change'));
    assert.equal(selected(), 'Blue');
    assert.equal(editor.status().showChanges, true);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-change-card .ot-change-was')?.textContent, 'Was: Red');
    // From the change on show, the next wraps round to the first, and Previous goes back.
    assert(editor.command('next-unsaved-change'));
    assert.equal(selected(), 'Uno');
    assert(editor.command('previous-unsaved-change'));
    assert.equal(selected(), 'Blue');
    await wait(20);
    assert.equal(editor.status().changes, 2);
    // Once everything is reverted, there is nothing to step to.
    editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: saved } });
    await wait(350);
    assert.equal(editor.status().changes, 0);
    assert.equal(editor.command('next-unsaved-change'), false);
  } finally {
    editor.destroy();
    fixture.dom.window.close();
  }
});
