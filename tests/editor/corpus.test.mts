import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { undoDepth } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

// Shared synthetic documents. Opening, rendering and switching modes must never change their bytes.
const root = new URL('../fixtures/', import.meta.url).pathname;
const documents = ['markdown', 'tables', 'unicode'].flatMap(folder =>
  readdirSync(join(root, folder))
    .filter(name => name.endsWith('.md'))
    .map(name => join(folder, name)),
);

test('the fixture corpus is present', () => assert(documents.length >= 6, documents.join(', ')));
for (const name of documents) {
  test(`${name} opens, renders and switches modes without changing its source`, async () => {
    const raw = readFileSync(join(root, name), 'utf8'),
      mount = fixture.mount();
    const errors: string[] = [];
    const editor = new MarkdownEditor(mount, raw, event => {
      if (event.kind === 'error') errors.push(event.message);
    });
    try {
      ensureSyntaxTree(editor.view.state, editor.view.state.doc.length, 5000);
      editor.view.dispatch({});
      await settleDOM();
      assert.equal(editor.read(), raw, 'visual rendering');
      editor.command('source');
      assert.equal(editor.read(), raw, 'source mode');
      editor.command('visual');
      await settleDOM();
      assert.equal(editor.read(), raw, 'back to visual');
      assert.equal(undoDepth(editor.view.state), 0, 'no edit was recorded');
      assert.deepEqual(errors, []);
    } finally {
      editor.destroy();
      mount.remove();
    }
  });
}
