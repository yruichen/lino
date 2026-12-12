import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { syntaxTree } from '@codemirror/language';
import { setupDOM, settleDOM } from './dom.mts';
import { TextEditor, languageForFile } from '../../packages/editor/src/profiles/text.ts';
import type { EditorHostEvent } from '../../packages/protocol/src/client/editor-host.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

test('a text file takes the language its name calls for, and plain text otherwise', () => {
  assert.equal(languageForFile('main.py')?.name, 'Python');
  assert.equal(languageForFile('/work/src/lib.RS')?.name, 'Rust');
  assert.equal(languageForFile('settings.toml')?.name, 'TOML');
  assert.equal(languageForFile('Dockerfile')?.name, 'Dockerfile');
  assert.equal(languageForFile('notes.log'), null);
  assert.equal(languageForFile(''), null);
});

test('a code file opens as highlighted source and keeps its bytes, counts and commands', async () => {
  const raw = 'def greet(name):\r\n    return f"hello {name}"\r\n\r\n# 中文 note\r\n';
  const mount = fixture.mount(),
    events: EditorHostEvent[] = [];
  const editor = new TextEditor(mount, raw, 'greet.py', event => events.push(event));
  try {
    assert.equal(await editor.languageReady, 'Python');
    await settleDOM();
    assert.equal(syntaxTree(editor.view.state).type.name, 'Script');
    assert(mount.querySelector('.cm-lineNumbers'));
    assert.equal(editor.read(), raw);
    assert.equal(editor.status().mode, 'source');
    const statistics = [...events].reverse().find(event => event.kind === 'statistics');
    assert(statistics && statistics.kind === 'statistics');
    assert.equal(statistics.counts.words, 10);
    assert.equal(statistics.selection, false);

    // Shared source commands work; writing views are accepted with nothing to show.
    assert.equal(editor.command('toggle-outline'), true);
    assert.equal(editor.command('bold'), false);
    editor.view.dispatch({ changes: { from: 0, insert: '# top\n' } });
    assert.equal(editor.command('undo'), true);
    assert.equal(editor.read(), raw);

    events.length = 0;
    editor.setOutlineVisible(true, '7');
    assert.deepEqual(
      events.map(event => event.kind === 'outline' && [event.entries, event.complete]),
      [[[], true]],
    );
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('a file with no known language reads as plain text', async () => {
  const mount = fixture.mount();
  const editor = new TextEditor(mount, 'a,b\n1,2\n', 'table.csv', () => {});
  try {
    assert.equal(await editor.languageReady, null);
    assert.equal(editor.read(), 'a,b\n1,2\n');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
