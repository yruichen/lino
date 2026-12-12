import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { forceParsing, foldedRanges } from '@codemirror/language';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

const raw = [
  '# Draft',
  '',
  'Opening line with five words.',
  '',
  '## Method',
  '',
  'We measured three things.',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '```js',
  'let x = 1;',
  '```',
  '',
  '### Detail',
  '',
  'Fine print here.',
  '',
  '## Results',
  '',
  'It worked.',
].join('\n');

function open(caret = 0) {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
  editor.select(caret);
  const folds = () => {
    const list: string[] = [];
    foldedRanges(editor.view.state).between(0, raw.length, (from, to) => {
      list.push(raw.slice(from, to).trim().split('\n')[0]);
    });
    return list;
  };
  return { mount, editor, folds };
}

test('a heading folds its section, up to the next heading of its level, with a word count in its place', async () => {
  const { mount, editor, folds } = open(raw.indexOf('three things'));
  try {
    assert(editor.command('toggle-fold'));
    assert.deepEqual(folds(), ['We measured three things.']);
    // The caret leaves the hidden text for the end of the heading.
    assert.equal(editor.view.state.selection.main.head, raw.indexOf('## Method') + '## Method'.length);
    await settleDOM();
    const pill = mount.querySelector<HTMLElement>('.ot-fold-placeholder');
    assert.equal(pill?.textContent, '16 words');
    assert.equal(mount.textContent?.includes('Fine print'), false);
    assert.equal(mount.textContent?.includes('It worked'), true);
    assert.equal(mount.querySelector('.ot-folded')?.getAttribute('aria-expanded'), 'false');
    pill!.click();
    assert.deepEqual(folds(), []);
    // The toggle beside the heading does the same.
    await settleDOM();
    const toggles = [...mount.querySelectorAll<HTMLElement>('.ot-fold-toggle')];
    assert.equal(toggles.length, 4);
    toggles[2].click();
    assert.deepEqual(folds(), ['Fine print here.']);
    // Moving the caret into a fold opens it.
    editor.select(raw.indexOf('Fine print'));
    assert.deepEqual(folds(), []);
  } finally {
    editor.destroy();
  }
});

test('fold all leaves only the headings, and unfold all brings everything back', async () => {
  const { mount, editor, folds } = open(raw.indexOf('It worked'));
  try {
    assert(editor.command('fold-all'));
    assert.deepEqual(folds(), [
      'Opening line with five words.',
      'We measured three things.',
      'Fine print here.',
      'It worked.',
    ]);
    assert.equal(editor.view.state.selection.main.head, raw.length - '\n\nIt worked.'.length);
    await settleDOM();
    // Every heading stays in view, each with what it holds folded under it.
    assert.equal(mount.querySelectorAll('.ot-fold-placeholder').length, 4);
    assert.equal(mount.querySelectorAll('.ot-fold-toggle.ot-folded').length, 4);
    assert.equal(mount.textContent?.includes('Detail'), true);
    assert.equal(editor.command('fold-all'), false);
    assert(editor.command('unfold-all'));
    assert.deepEqual(folds(), []);
    assert.equal(editor.command('unfold-all'), false);
    // A document without headings has nothing to fold.
    editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: 'Just text.' } });
    assert.equal(editor.command('toggle-fold'), false);
    assert.equal(editor.command('fold-all'), false);
  } finally {
    editor.destroy();
  }
});

const outline = (text: string) =>
  text
    .split('\n')
    .filter(line => /^#|^It|^We|^Fine|^Opening/.test(line))
    .join(' | ');

test('moving a section swaps it with its sibling, subsections and all, in one undo step', async () => {
  const { mount, editor } = open(raw.indexOf('three things'));
  const text = () => editor.view.state.doc.toString();
  try {
    assert(editor.command('move-section-down'));
    assert.equal(
      outline(text()),
      '# Draft | Opening line with five words. | ## Results | It worked. | ## Method | We measured three things. | ### Detail | Fine print here.',
    );
    // The last section had no final newline; the blank line between sections is kept.
    assert.match(text(), /It worked\.\n\n## Method/);
    assert.equal(text().endsWith('Fine print here.'), true);
    // The caret moved with its section.
    assert.equal(text().slice(editor.view.state.selection.main.head).startsWith('three things'), true);
    assert.equal(editor.command('move-section-down'), false);
    await settleDOM();
    assert.equal(
      mount.querySelector('.ot-section-notice')?.textContent,
      'This is already the last section at its level',
    );
    assert(editor.command('move-section-up'));
    assert.equal(text(), raw);
    assert(editor.command('move-section-down'));
    assert(editor.command('undo'));
    assert.equal(text(), raw);
    // A subsection only moves among its siblings, never past its parent.
    editor.select(raw.indexOf('Fine print'));
    assert.equal(editor.command('move-section-up'), false);
    // The first top-level section has nothing before it.
    editor.select(0);
    assert.equal(editor.command('move-section-up'), false);
  } finally {
    editor.destroy();
  }
});

test('promoting or demoting a section shifts every heading in it, within levels 1 to 6', () => {
  const { editor } = open(raw.indexOf('three things'));
  const text = () => editor.view.state.doc.toString();
  try {
    assert(editor.command('demote-section'));
    assert.equal(
      outline(text()).replace(/ \| [A-Z][a-z].*?\./g, ''),
      '# Draft | ### Method | #### Detail | ## Results',
    );
    assert(editor.command('promote-section'));
    assert.equal(text(), raw);
    // Promoting the whole document would push its title past level 1.
    editor.select(0);
    assert.equal(editor.command('promote-section'), false);
    assert.equal(text(), raw);
    // A Setext heading is rewritten as an ATX one at its new level.
    editor.view.dispatch({ changes: { from: 0, to: text().length, insert: 'Title\n=====\n\nText.\n' } });
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(0);
    assert(editor.command('demote-section'));
    assert.equal(text(), '## Title\n\nText.\n');
  } finally {
    editor.destroy();
  }
});
