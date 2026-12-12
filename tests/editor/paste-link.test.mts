import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import { undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { pasteLink, pastedLink } from '../../packages/editor/src/features/markdown/paste-link.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');

/** `«` and `»` mark the selection. */
function linkFor(text: string, address: string): string | null {
  const from = text.indexOf('«'),
    to = text.indexOf('»') - 1;
  const state = EditorState.create({
    doc: text.replace('«', '').replace('»', ''),
    selection: EditorSelection.single(from, to),
    extensions: [markdown({ base: markdownLanguage, extensions: [mathSyntax] })],
  });
  return pastedLink(state, address);
}

test('a web address pasted over words makes a link', () => {
  assert.equal(linkFor('See «the paper» here.', 'https://doi.org/10.1000/1'), '[the paper](https://doi.org/10.1000/1)');
  assert.equal(linkFor('Mail «me» now', ' mailto:a@b.org\n'), '[me](mailto:a@b.org)');
  assert.equal(
    linkFor('«Wiki» page', 'https://en.wikipedia.org/wiki/Set_(mathematics'),
    '[Wiki](<https://en.wikipedia.org/wiki/Set_(mathematics>)',
  );
  assert.equal(
    linkFor('«Wiki» page', 'https://en.wikipedia.org/wiki/Set_(mathematics)'),
    '[Wiki](https://en.wikipedia.org/wiki/Set_(mathematics))',
  );
});

test('everything else pastes as usual', () => {
  assert.equal(linkFor('See «the paper» here.', 'not an address'), null);
  assert.equal(linkFor('See «the paper» here.', 'https://a.org and more'), null);
  assert.equal(linkFor('See «» here.', 'https://a.org'), null, 'nothing selected');
  assert.equal(linkFor('Two «lines\nhere» ok', 'https://a.org'), null);
  assert.equal(linkFor('Old «https://old.org» link', 'https://new.org'), null, 'an address over an address');
  assert.equal(linkFor('Use `«code»` here', 'https://a.org'), null);
  assert.equal(linkFor('Already [a link](https://x.org) — «a» b', 'https://a.org'), '[a](https://a.org)');
  assert.equal(linkFor('See [«old»](https://x.org)', 'https://a.org'), null, 'inside a link already');
  assert.equal(linkFor('$$\n«x»\n$$', 'https://a.org'), null);
});

test('in the editor, one Undo gives back the plain address and a second the words', () => {
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, 'Read the paper today.', () => {});
  try {
    const view = editor.view;
    view.dispatch({ selection: EditorSelection.single(5, 14) });
    assert.ok(pasteLink(view, 'https://doi.org/10.1/x'));
    assert.equal(view.state.doc.toString(), 'Read [the paper](https://doi.org/10.1/x) today.');
    undo(view);
    assert.equal(view.state.doc.toString(), 'Read https://doi.org/10.1/x today.');
    undo(view);
    assert.equal(view.state.doc.toString(), 'Read the paper today.');
    assert.equal(pasteLink(view, 'plain words'), false);
  } finally {
    editor.destroy();
    mount.remove();
  }
});
