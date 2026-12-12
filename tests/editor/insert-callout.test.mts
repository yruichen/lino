import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());

test('Insert Callout opens an empty note callout or wraps the selected lines, kept apart by blank lines', async () => {
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const cases: [string, number, number, string, string][] = [
    ['', 0, 0, '> [!NOTE]\n> ', '> [!NOTE]\n> '],
    ['Intro\nOutro', 5, 5, 'Intro\n\n> [!NOTE]\n> \n\nOutro', 'Intro\n\n> [!NOTE]\n> '],
    [
      'Before\n\nOne\n\nTwo\n\nAfter',
      9,
      13,
      'Before\n\n> [!NOTE]\n> One\n>\n> Two\n\nAfter',
      'Before\n\n> [!NOTE]\n> One\n>\n> Two',
    ],
  ];
  for (const [raw, anchor, head, expected, beforeCursor] of cases) {
    const mount = fixture.mount(),
      editor = new MarkdownEditor(mount, raw, () => {});
    try {
      editor.view.dispatch({ selection: { anchor, head } });
      assert(editor.command('insert-callout'));
      assert.equal(editor.read(), expected);
      assert.equal(editor.view.state.selection.main.head, beforeCursor.length);
      assert(editor.command('undo'));
      assert.equal(editor.read(), raw);
    } finally {
      editor.destroy();
      mount.remove();
    }
  }
});
