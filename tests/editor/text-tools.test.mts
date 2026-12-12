import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach(close => close()));
function markdown(text: string) {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, text, () => {});
  cleanups.push(() => {
    editor.destroy();
    mount.remove();
  });
  return editor;
}
const selected = (editor: { view: import('@codemirror/view').EditorView }) =>
  editor.view.state.selection.ranges.map(range => editor.view.state.sliceDoc(range.from, range.to));

test('sorting with nothing selected sorts the whole document in natural order and keeps its final newline last', () => {
  const editor = markdown('item 10\nItem 2\nétude\nitem 1\nzeta\n');
  assert(editor.command('sort-lines'));
  assert.equal(editor.read(), 'étude\nitem 1\nItem 2\nitem 10\nzeta\n');
  assert(editor.command('sort-lines-descending'));
  assert.equal(editor.read(), 'zeta\nitem 10\nItem 2\nitem 1\nétude\n');
  assert(editor.command('undo'));
  assert.equal(editor.read(), 'étude\nitem 1\nItem 2\nitem 10\nzeta\n');
});

test('line tools act on the lines a selection touches, and leave them selected', () => {
  const raw = '# Title\n\nc\nb\na\nb\n\nKeep',
    editor = markdown(raw);
  const from = raw.indexOf('c\n'),
    to = raw.indexOf('\n\nKeep');
  editor.select(from + 1, to);
  assert(editor.command('reverse-lines'));
  assert.equal(editor.read(), '# Title\n\nb\na\nb\nc\n\nKeep');
  assert.deepEqual(selected(editor), ['b\na\nb\nc']);
  assert(editor.command('unique-lines'));
  assert.equal(editor.read(), '# Title\n\nb\na\nc\n\nKeep');
  // A selection that ends at the start of a line leaves that line alone.
  editor.select(editor.read().indexOf('b'), editor.read().indexOf('c'));
  assert(editor.command('join-lines'));
  assert.equal(editor.read(), '# Title\n\nb a\nc\n\nKeep');
});

test('joining with nothing selected joins the line with the next; nothing to change reports no change', () => {
  const editor = markdown('one\n    two\nthree');
  editor.select(1);
  assert(editor.command('join-lines'));
  assert.equal(editor.read(), 'one two\nthree');
  editor.select(0, 7);
  assert(!editor.command('sort-lines'));
});

test('trimming keeps Markdown hard breaks but not stray spaces', () => {
  const editor = markdown('line one  \nline two \t\nlast  \n\nend   ');
  assert(editor.command('trim-whitespace'));
  assert.equal(editor.read(), 'line one  \nline two\nlast\n\nend');
});

test('case tools change the selection, or the word at the cursor', () => {
  const editor = markdown('the quick NASA fox and the lazy dog');
  editor.select(0, 18);
  assert(editor.command('title-case'));
  assert.equal(editor.read(), 'The Quick NASA Fox and the lazy dog');
  assert.deepEqual(selected(editor), ['The Quick NASA Fox']);
  editor.select(33);
  assert(editor.command('title-case'));
  assert.equal(editor.read(), 'The Quick NASA Fox and the lazy Dog');
  editor.select(0, 18);
  assert(editor.command('uppercase'));
  assert.equal(editor.read(), 'THE QUICK NASA FOX and the lazy Dog');
  assert(editor.command('lowercase'));
  assert.equal(editor.read(), 'the quick nasa fox and the lazy Dog');
  editor.select(18, 19);
  assert(!editor.command('uppercase'));
});

test('LaTeX source has the same tools, and a read-only document refuses them', () => {
  const mount = fixture.mount(),
    editor = new LatexEditor(mount, '\\usepackage{b}\n\\usepackage{a}\n', () => {});
  cleanups.push(() => {
    editor.destroy();
    mount.remove();
  });
  assert(editor.command('sort-lines'));
  assert.equal(editor.read(), '\\usepackage{a}\n\\usepackage{b}\n');
  editor.setReadOnly(true);
  assert(!editor.command('sort-lines-descending'));
  assert.equal(editor.read(), '\\usepackage{a}\n\\usepackage{b}\n');
});

test('no text tool runs while an input method is composing', async () => {
  const { changeComposition } = await import('../../packages/editor/src/features/source-mode/state.ts');
  const editor = markdown('b\na');
  editor.view.dispatch({ effects: changeComposition.of(true) });
  assert(!editor.command('sort-lines'));
  assert.equal(editor.read(), 'b\na');
  editor.view.dispatch({ effects: changeComposition.of(false) });
  assert(editor.command('sort-lines'));
  assert.equal(editor.read(), 'a\nb');
});
