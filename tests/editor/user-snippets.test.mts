import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { setupDOM } from './dom.mts';
import {
  expandSnippet,
  latexLiteral,
  latexSnippets,
  markdownSnippets,
  snippetsFor,
  userSnippets,
} from '../../packages/editor/src/features/snippets/snippets.ts';
import type { UserSnippet } from '../../packages/protocol/src/generated/UserSnippet.ts';
import type { EditorPreferences } from '../../packages/protocol/src/generated/EditorPreferences.ts';

const dom = setupDOM();
after(() => dom.dom.window.close());

const own = (name: string, language: string, body: string, description = ''): UserSnippet => ({
  name,
  language,
  body,
  description,
});

test('your snippets come first in their own editor, and one of yours replaces a built-in name', () => {
  const state = EditorState.create({
    extensions: userSnippets.of([
      own('sig', 'markdown', 'Best,\nYuri'),
      own('date', 'markdown', 'Today'),
      own('proof', 'latex', '\\begin{proof}\n  ${1}\n\\end{proof}', 'Proof'),
    ]),
  });
  const markdown = snippetsFor('markdown', markdownSnippets)(state);
  assert.deepEqual(
    markdown.slice(0, 2).map(item => item.name),
    ['sig', 'date'],
  );
  assert.equal(markdown.filter(item => item.name === 'date').length, 1);
  assert.equal(markdown.length, markdownSnippets.length + 1);
  assert(!markdown.some(item => item.name === 'proof'));
  // The list shows the description, or the start of the text.
  assert.deepEqual(markdown[0].detail, { text: 'Best,' });
  const latex = snippetsFor('latex', latexSnippets)(state);
  assert.equal(latex[0].name, 'proof');
  assert.deepEqual(latex[0].detail, { text: 'Proof' });
  // With none of your own, the built-in list is used as it is.
  assert.equal(snippetsFor('latex', latexSnippets)(EditorState.create({})), latexSnippets);
});

test('a snippet of yours goes in as you wrote it, backslashed braces and all', () => {
  const mount = dom.mount();
  const view = new EditorView({
    parent: mount,
    state: EditorState.create({
      doc: ';set',
      selection: { anchor: 4 },
      extensions: userSnippets.of([own('set', 'latex', '\\left\\{ ${1:x} \\mid ${2} \\right\\}${}')]),
    }),
  });
  try {
    assert(expandSnippet(view, snippetsFor('latex', latexSnippets), latexLiteral));
    assert.equal(view.state.doc.toString(), '\\left\\{ x \\mid  \\right\\}');
    const { from, to } = view.state.selection.main;
    assert.equal(view.state.sliceDoc(from, to), 'x');
  } finally {
    view.destroy();
    mount.remove();
  }
});

test('the Snippets page checks a snippet before saving it, and saves it to the preferences', async () => {
  const posted: { kind: string; values?: EditorPreferences }[] = [];
  (window as unknown as { ipc: unknown }).ipc = { postMessage: (text: string) => posted.push(JSON.parse(text)) };
  const { state } = await import('../../packages/shell/src/state.ts');
  const { newSnippet, onSnippetDraft, snippetProblem, snippets } = await import(
    '../../packages/shell/src/settings/snippets.ts'
  );
  const existing = [own('sig', 'markdown', 'Best')];
  assert.match(snippetProblem(own('a b', 'markdown', 'x'), existing), /letters, digits/);
  assert.match(snippetProblem(own('ok', 'markdown', '  '), existing), /text/);
  assert.match(snippetProblem(own('SIG', 'markdown', 'x'), existing), /;SIG/);
  assert.equal(snippetProblem(own('sig', 'latex', 'x'), existing), '');
  assert.match(snippetProblem(own('ok', 'markdown', 'x', 'a'.repeat(81)), existing), /80/);

  state.preferences = {
    schema_version: 1,
    revision: '1',
    values: { snippets: existing } as unknown as EditorPreferences,
  };
  let redraws = 0;
  onSnippetDraft(() => redraws++);
  const page = () => snippets(state.preferences!.values);
  // The list, with nothing being edited.
  let groups = page();
  assert.equal(groups.length, 1);
  assert.match(groups[0].textContent!, /;sig/);
  // New Snippet starts from the editor's selection, in the editor's language.
  (window as unknown as { lino: unknown }).lino = {
    snippetSelection: () => ({ language: 'latex', text: '\\todo{}' }),
  };
  newSnippet();
  groups = page();
  assert.equal(groups.length, 2);
  const form = groups[0];
  const body = form.querySelector('textarea')!;
  assert.equal(body.value, '\\todo{}');
  assert.equal(form.querySelector('.segmented .chosen')!.textContent, 'LaTeX');
  // A bad name is shown, nothing is saved.
  const name = form.querySelector<HTMLInputElement>('.snippet-name')!;
  name.value = 'to do';
  name.dispatchEvent(new window.Event('input'));
  const save = [...form.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
  save.click();
  assert.equal(posted.length, 0);
  assert.equal(redraws, 1);
  assert.match(page()[0].querySelector('[role=alert]')!.textContent!, /letters, digits/);
  // A good one is added to the preferences, and the form closes.
  name.value = ';todo';
  name.dispatchEvent(new window.Event('input'));
  save.click();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].kind, 'preferences');
  assert.deepEqual(posted[0].values!.snippets, [
    existing[0],
    { name: 'todo', language: 'latex', body: '\\todo{}', description: '' },
  ]);
  assert.equal(page().length, 1);
});
