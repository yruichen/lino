import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { forceParsing } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { EditorView } = await import('@codemirror/view');
const { smartPunctuationExtension } = await import('../../packages/editor/src/features/writing/punctuation.ts');
after(() => fixture.dom.window.close());

function open(raw: string) {
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, raw, () => {});
  editor.view.dispatch({ effects: StateEffect.appendConfig.of(smartPunctuationExtension) });
  const view = editor.view;
  /** Types at `pos` one character at a time, as the keyboard would. */
  const type = (pos: number, text: string) => {
    view.dispatch({ selection: { anchor: pos } });
    for (const char of text) {
      forceParsing(view, view.state.doc.length, 50);
      const { from, to } = view.state.selection.main;
      const insert = () => view.state.update({ changes: { from, to, insert: char }, selection: { anchor: from + 1 } });
      if (!view.state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, char, insert)))
        view.dispatch(insert());
    }
  };
  return { editor, view, type, text: () => view.state.doc.toString() };
}

test('quotes curl, two hyphens make an en dash, three an em dash, three dots an ellipsis', () => {
  const { editor, type, text } = open('');
  try {
    type(0, `She said "it's 1990-2000 -- or so..." and left---quickly. 'Quoted' word.`);
    assert.equal(text(), 'She said “it’s 1990-2000 – or so…” and left—quickly. ‘Quoted’ word.');
  } finally {
    editor.destroy();
  }
});

test('code, math, links, rules, tables and front matter keep what was typed', () => {
  const raw = ['---', 'title: x', '---', '', 'Text `code` and $x$ here.', '', '```', 'x', '```', ''].join('\n');
  const { editor, type, text } = open(raw);
  try {
    const at = (needle: string) => text().indexOf(needle);
    type(at('code`') + 2, '"--');
    type(at('x$') + 1, "'");
    type(at('\n```\nx') + 6, '"...');
    type(text().length, '---\n\n| a | b |\n|---|---|\n\n`open "quote` <!-- c -->\n');
    assert.equal(
      text(),
      [
        '---',
        'title: x',
        '---',
        '',
        'Text `co"--de` and $x\'$ here.',
        '',
        '```',
        'x"...',
        '```',
        '---',
        '',
        '| a | b |',
        '|---|---|',
        '',
        '`open "quote` <!-- c -->',
        '',
      ].join('\n'),
    );
  } finally {
    editor.destroy();
  }
});

test('Backspace straight after a replacement brings back what was typed', () => {
  const { editor, view, type, text } = open('');
  try {
    type(0, 'a "');
    assert.equal(text(), 'a “');
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' } });
    type(0, 'wait...');
    const backspace = () =>
      view.contentDOM.dispatchEvent(
        new fixture.dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }),
      );
    backspace();
    assert.equal(text(), 'wait...');
    // Only straight after: once the caret moves, Backspace deletes as usual.
    type(text().length, ' --');
    view.dispatch({ selection: { anchor: 0 } });
    view.dispatch({ selection: { anchor: text().length } });
    backspace();
    assert.equal(text(), 'wait... ');
  } finally {
    editor.destroy();
  }
});
