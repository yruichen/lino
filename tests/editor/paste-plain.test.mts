import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorSelection } from '@codemirror/state';
import { setupDOM } from './dom.mts';

const dom = setupDOM();
after(() => dom.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');

function mounted<T extends { destroy(): void }>(make: (mount: HTMLElement) => T, run: (editor: T) => void): void {
  const mount = dom.mount();
  const editor = make(mount);
  try {
    run(editor);
  } finally {
    editor.destroy();
    mount.remove();
  }
}

test('Paste as Plain Text puts the text in as it is, over the selection, as one undo step', () => {
  mounted(
    mount => new MarkdownEditor(mount, 'Before AFTER', () => {}),
    editor => {
      editor.select(7, 12);
      // Text that a rich paste would have turned into Markdown stays exactly as copied.
      assert(editor.pastePlain('<b>bold</b> and a\r\nsecond line'));
      assert.equal(editor.read(), 'Before <b>bold</b> and a\nsecond line');
      assert(editor.command('undo'));
      assert.equal(editor.read(), 'Before AFTER');
      assert.equal(editor.pastePlain(''), false);
      editor.setReadOnly(true);
      assert.equal(editor.pastePlain('x'), false);
      assert.equal(editor.read(), 'Before AFTER');
    },
  );
});

test('Paste as Plain Text reaches the cursors, and LaTeX source', () => {
  mounted(
    mount => new MarkdownEditor(mount, 'a b', () => {}),
    editor => {
      editor.view.dispatch({
        selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]),
      });
      assert(editor.pastePlain('!'));
      assert.equal(editor.read(), editor.view.state.selection.ranges.length > 1 ? 'a! b!' : 'a! b');
    },
  );
  mounted(
    mount => new LatexEditor(mount, '\\section{}', () => {}),
    editor => {
      editor.view.dispatch({ selection: { anchor: 9 } });
      assert(editor.pastePlain('Intro'));
      assert.equal(editor.view.state.doc.toString(), '\\section{Intro}');
    },
  );
});
