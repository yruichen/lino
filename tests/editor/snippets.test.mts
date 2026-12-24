import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { CompletionContext, completionStatus } from '@codemirror/autocomplete';
import { setupDOM } from './dom.mts';
import {
  expandSnippet,
  latexLiteral,
  latexSnippets,
  markdownSnippets,
  snippetSource,
} from '../../packages/editor/src/features/snippets/snippets.ts';
import type { EditorView } from '@codemirror/view';
import { tableCellFocus } from '../../packages/editor/src/features/tables/state.ts';

const dom = setupDOM();
after(() => dom.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');

const mac = /Mac/.test(navigator.platform);
const tab = (view: EditorView, shift = false) =>
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, shiftKey: shift, bubbles: true, cancelable: true }),
  );
void mac;

function offered(doc: string, position = doc.length) {
  const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage }) });
  const result = snippetSource(() => markdownSnippets)(new CompletionContext(state, position, false));
  return result && { from: result.from, labels: result.options.map(option => option.label) };
}

test('the list opens for ;name at the start of a word, never after a word or in code', () => {
  assert.deepEqual(offered(';ta')?.from, 0);
  assert(offered('Some text ;')!.labels.includes(';table'));
  assert(offered('(;li')!.labels.includes(';link'));
  assert.equal(offered('word;ta'), null);
  assert.equal(offered('Use `;ta'), null);
  assert.equal(offered('```\n;ta'), null);
  // Every name is unique, so Tab can find exactly one.
  for (const list of [markdownSnippets, latexSnippets]) {
    const names = list.map(item => item.name);
    assert.equal(new Set(names).size, names.length);
  }
});

test(';table puts in a grid with its first cell ready to type in', () => {
  const mount = dom.mount();
  const editor = new MarkdownEditor(mount, 'Intro\n\n', () => {});
  try {
    const { view } = editor;
    view.dispatch({ changes: { from: 7, insert: ';table' }, selection: { anchor: 13 } });
    tab(view);
    assert.equal(editor.read(), 'Intro\n\n| New column 1 | New column 2 |\n| --- | --- |\n|   |   |');
    assert.deepEqual(view.state.field(tableCellFocus), { tableFrom: 7, row: 0, column: 0 });
  } finally {
    editor.destroy();
  }
});

test('Tab after a ;name in Markdown puts the snippet in and moves through its fields', () => {
  const mount = dom.mount();
  const editor = new MarkdownEditor(mount, 'Intro\n\n', () => {});
  try {
    const { view } = editor;
    view.dispatch({ changes: { from: 7, insert: ';code' }, selection: { anchor: 12 } });
    tab(view);
    assert.equal(editor.read(), 'Intro\n\n```language\n\n```\n');
    const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    assert.equal(selected(), 'language');
    assert.equal(view.state.selection.main.from, 10);
    tab(view);
    assert.equal(view.state.selection.main.from, 19);
    view.dispatch(view.state.replaceSelection('x = 1'));
    assert.match(editor.read(), /```language\nx = 1\n```/);
    // A ;date becomes today's date; an unknown name leaves Tab alone.
    view.dispatch({
      changes: { from: view.state.doc.length, insert: '\n;date' },
      selection: { anchor: view.state.doc.length + 6 },
    });
    assert(expandSnippet(view, () => markdownSnippets));
    assert.match(editor.read(), /\n\d{4}-\d{2}-\d{2}$/);
    view.dispatch({
      changes: { from: view.state.doc.length, insert: ' ;nothing' },
      selection: { anchor: view.state.doc.length + 9 },
    });
    assert.equal(
      expandSnippet(view, () => markdownSnippets),
      false,
    );
    // Insert ▸ Snippet… types the ; and opens the list.
    view.dispatch({ selection: { anchor: 0 } });
    assert(editor.command('insert-snippet'));
    assert.equal(editor.read().slice(0, 6), ';Intro');
    assert.equal(completionStatus(view.state), 'pending');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('LaTeX has its own snippets, and none inside a comment', () => {
  const mount = dom.mount();
  const editor = new LatexEditor(mount, '', () => {});
  try {
    const { view } = editor;
    view.dispatch({ changes: { from: 0, insert: ';eq' }, selection: { anchor: 3 } });
    tab(view);
    assert.equal(view.state.doc.toString(), '\\begin{equation}\n  \n  \\label{eq:label}\n\\end{equation}\n');
    assert.equal(view.state.selection.main.from, 19);
    const comment = EditorState.create({ doc: 'x % ;eq' });
    assert(latexLiteral(comment, 7));
    assert.equal(latexLiteral(EditorState.create({ doc: '50\\% ;eq' }), 8), false);
    assert(editor.command('insert-snippet'));
  } finally {
    editor.destroy();
    mount.remove();
  }
});
