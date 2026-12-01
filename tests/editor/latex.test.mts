import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupDOM } from './dom.mts';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { foldable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { LatexEditor } from '../../packages/editor/src/profiles/latex.ts';
import { latexCompletionSource } from '../../packages/editor/src/features/latex/completion.ts';
import type { EditorHostEvent } from '../../packages/protocol/src/client/editor-host.ts';

const fixture = setupDOM();

function withEditor(raw: string, run: (editor: LatexEditor, events: EditorHostEvent[]) => void): void {
  const mount = fixture.mount();
  const events: EditorHostEvent[] = [];
  const editor = new LatexEditor(mount, raw, event => events.push(event));
  try {
    run(editor, events);
  } finally {
    editor.destroy();
    mount.remove();
  }
}

const PAPER = [
  '\\documentclass{article}', // 1
  '\\begin{document}', // 2
  '\\section{Introduction to \\LaTeX}', // 3
  'Text.', // 4
  '% \\section{Commented out}', // 5
  '\\subsection*[Short]{Details of $x^2$}', // 6
  '\\begin{itemize}', // 7
  '  \\item One', // 8
  '\\end{itemize}', // 9
  '\\section{Results}', // 10
  'More.', // 11
  '\\end{document}', // 12
].join('\n');

test('LaTeX profile edits source without Markdown presentation or newline loss', () => {
  const raw = '\\documentclass{article}\r\n\\begin{document}\r\n中文\r\n\\end{document}\r\n';
  const mount = fixture.mount();
  const editor = new LatexEditor(mount, raw, () => {});
  try {
    assert.equal(editor.read(), raw);
    assert.equal(editor.status().mode, 'source');
    assert.equal(editor.status().changedFromInitial, false);
    editor.view.dispatch({ changes: { from: 0, insert: '% draft\n' } });
    assert.equal(editor.read(), '% draft\r\n' + raw);
    assert.equal(editor.status().changedFromInitial, true);
    editor.setReadOnly(true);
    assert.equal(editor.command('bold'), false);
    assert.equal(editor.read(), '% draft\r\n' + raw);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('LaTeX outline lists sections from the source, skipping comments, and follows the cursor', () => {
  withEditor(PAPER, (editor, events) => {
    editor.setOutlineVisible(true, '1');
    const outline = events.filter(event => event.kind === 'outline').at(-1);
    assert.equal(outline?.kind, 'outline');
    if (outline?.kind !== 'outline') return;
    assert.deepEqual(
      outline.entries?.map(entry => [entry.level, entry.title]),
      [
        [2, 'Introduction to'],
        [3, 'Details of x^2'],
        [2, 'Results'],
      ],
    );
    const results = outline.entries![2];
    assert.equal(editor.acceptsHeading(results.from, outline.token), true);
    assert.equal(editor.acceptsHeading(results.from, 'stale'), false);
    editor.view.dispatch({ selection: { anchor: editor.view.state.doc.line(11).from } });
    const moved = events.at(-1);
    assert.ok(moved?.kind === 'outline' && moved.current === results.from && moved.entries === undefined);
  });
});

test('LaTeX sections and environments fold up to their end', () => {
  withEditor(PAPER, editor => {
    const state = editor.view.state;
    const line = (number: number) => state.doc.line(number);
    // A section runs to the next heading of its level; an environment to its \end.
    assert.deepEqual(foldable(state, line(3).from, line(3).to), { from: line(3).to, to: line(9).to });
    assert.deepEqual(foldable(state, line(7).from, line(7).to), { from: line(7).to, to: line(8).to });
    assert.deepEqual(foldable(state, line(10).from, line(10).to), { from: line(10).to, to: line(11).to });
    assert.equal(foldable(state, line(4).from, line(4).to), null);
  });
});

test('Enter after an unclosed \\begin opens the environment; a closed one is left alone', () => {
  withEditor('\\begin{document}\n\\end{document}\n', editor => {
    const view = editor.view;
    view.dispatch({ changes: { from: 17, insert: '\\begin{enumerate}\n' }, selection: { anchor: 34 } });
    view.focus();
    const enter = () =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
      );
    enter();
    const opened = '\\begin{document}\n\\begin{enumerate}\n  \n\\end{enumerate}\n\\end{document}\n';
    assert.equal(view.state.doc.toString(), opened);
    assert.equal(view.state.selection.main.head, view.state.doc.line(3).to);
    // Now closed, Enter on the same line is an ordinary new line.
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    enter();
    assert.equal(view.state.doc.line(3).text, '');
    assert.equal(view.state.doc.toString().match(/\\end\{enumerate\}/g)?.length, 1);
  });
});

test('LaTeX completion offers commands, environments, the open \\end, labels and citations', () => {
  const symbols = () => ({ labels: ['fig:project'], citations: ['knuth1984'] });
  const complete = (text: string, explicit = false) => {
    const state = EditorState.create({ doc: text });
    const result = latexCompletionSource(symbols)(
      new CompletionContext(state, text.length, explicit),
    ) as CompletionResult;
    return { from: result?.from, labels: result?.options.map(option => option.label) ?? [] };
  };
  assert.ok(complete('See \\sec').labels.includes('\\section'));
  assert.ok(complete('\\begin{ite').labels.includes('itemize'));
  assert.deepEqual(complete('\\begin{proof}\nDone.\n\\end{').labels, ['proof']);
  const reference = complete('\\label{sec:intro}\nSee \\ref{');
  assert.deepEqual(reference.labels, ['sec:intro', 'fig:project']);
  const citation = complete('As in \\citep[p.~3]{lamport, kn');
  assert.deepEqual(citation.labels, ['knuth1984']);
  assert.equal(citation.from, 'As in \\citep[p.~3]{lamport, '.length);
  assert.equal(complete('plain text').labels.length, 0);
});

test('compile diagnostics mark their lines and move with edits', () => {
  withEditor(PAPER, editor => {
    editor.setDiagnostics([
      { line: 4, severity: 'warning', message: 'Overfull \\hbox' },
      { line: 11, severity: 'error', message: 'Undefined control sequence.' },
    ]);
    const marked = () =>
      [...editor.view.contentDOM.querySelectorAll('.cm-latex-problem')].map(line => [
        line.textContent,
        line.classList.contains('cm-latex-error') ? 'error' : 'warning',
        line.getAttribute('title'),
      ]);
    assert.deepEqual(marked(), [
      ['Text.', 'warning', 'Overfull \\hbox'],
      ['More.', 'error', 'Undefined control sequence.'],
    ]);
    editor.view.dispatch({ changes: { from: 0, insert: '% new first line\n' } });
    assert.deepEqual(
      marked().map(([text]) => text),
      ['Text.', 'More.'],
    );
    editor.setDiagnostics([]);
    assert.equal(marked().length, 0);
  });
});
