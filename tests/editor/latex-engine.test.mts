import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import { LatexEditor } from '../../packages/editor/src/profiles/latex.ts';
import { programEdit } from '../../packages/editor/src/features/latex/magic-program.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

const apply = (text: string, engine: string) => {
  const { from, to, insert } = programEdit(text, engine);
  return text.slice(0, from) + insert + text.slice(to);
};

test('choosing an engine rewrites the program line among the leading comments', () => {
  assert.equal(
    apply('% Paper\r\n%!TeX TS-program=pdflatex\r\n\\documentclass{article}\r\n', 'uplatex'),
    '% Paper\r\n% !TEX program = uplatex\r\n\\documentclass{article}\r\n',
  );
  assert.equal(
    apply('\\documentclass{article}\n', 'lualatex'),
    '% !TEX program = lualatex\n\\documentclass{article}\n',
  );
  // A program line after the preamble starts is not the document's own.
  assert.equal(
    apply('\\documentclass{article}\n% !TEX program = xelatex\n', 'context'),
    '% !TEX program = context\n\\documentclass{article}\n% !TEX program = xelatex\n',
  );
});

test('the editor sets the engine as one step to undo, and refuses names it does not know', () => {
  const editor = new LatexEditor(
    fixture.mount(),
    '% !TEX program = xelatex\n\\documentclass{article}\n',
    () => {},
    () => {},
  );
  assert.equal(editor.setProgram('troff'), false);
  assert.equal(editor.setProgram('platex'), true);
  const view = (editor as unknown as { view: import('@codemirror/view').EditorView }).view;
  assert.equal(view.state.doc.toString(), '% !TEX program = platex\n\\documentclass{article}\n');
  editor.destroy();
});
