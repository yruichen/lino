import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupDOM } from './dom.mts';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { foldable } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { LatexEditor } from '../../packages/editor/src/profiles/latex.ts';
import { latexMarkup, latexMarkupCommands } from '../../packages/editor/src/features/latex/markup.ts';
import { latexHeadings } from '../../packages/editor/src/features/latex/structure.ts';
import { latexCounts } from '../../packages/editor/src/features/latex/statistics.ts';
import { latexCompletionSource, referenceInsertion } from '../../packages/editor/src/features/latex/completion.ts';
import { lineKeys } from '../../packages/editor/src/features/latex/references.ts';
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
    const moved = events.filter(event => event.kind === 'outline').at(-1);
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

test('ConTeXt sections are outlined, and \\start … \\stop pairs fold', () => {
  const context = [
    '\\starttext', // 1
    '\\startchapter[title={Results, {\\em first}},reference=ch:res]', // 2
    '\\startsection[reference=sec:a, title=Plain]', // 3
    'Text.', // 4
    '\\stopsection', // 5
    '\\startformula', // 6
    '  E = mc^2', // 7
    '\\stopformula', // 8
    '\\stopchapter', // 9
    '\\stoptext', // 10
  ].join('\n');
  withEditor(context, editor => {
    const state = editor.view.state;
    const line = (number: number) => state.doc.line(number);
    assert.deepEqual(
      latexHeadings(state.doc).map(heading => [heading.level, heading.title]),
      [
        [1, 'Results, first'],
        [2, 'Plain'],
      ],
    );
    assert.deepEqual(foldable(state, line(3).from, line(3).to), { from: line(3).to, to: line(4).to });
    assert.deepEqual(foldable(state, line(6).from, line(6).to), { from: line(6).to, to: line(7).to });
    assert.deepEqual(foldable(state, line(2).from, line(2).to), { from: line(2).to, to: line(8).to });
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

test('a citation suggestion says who wrote the paper and when', () => {
  const text = 'As in \\cite{';
  const state = EditorState.create({ doc: text });
  const result = latexCompletionSource(() => ({
    labels: [],
    citations: ['child2019sparse', 'bare'],
    entries: [
      {
        key: 'child2019sparse',
        title: 'Generating Long Sequences with Sparse Transformers',
        author: 'Child et al.',
        year: '2019',
        file: 'refs.bib',
        line: 1,
      },
    ],
  }))(new CompletionContext(state, text.length, false)) as CompletionResult;
  const [child, bare] = result.options;
  assert.equal(child.detail, 'Child et al. 2019');
  assert.equal(bare.detail, undefined);
});

test('citations also offer My References entries the project lacks, and choosing one asks for its entry', () => {
  withEditor('As in \\cite{sm', (editor, events) => {
    editor.setSymbols({
      labels: [],
      citations: ['knuth1984'],
      library: [
        { key: 'Smith2020', title: 'A Study' },
        { key: 'KNUTH1984', title: 'Known already' },
      ],
    });
    const view = editor.view;
    const result = latexCompletionSource(
      () => ({ labels: [], citations: ['knuth1984'], library: [{ key: 'Smith2020', title: 'A Study' }] }),
      key => events.push({ kind: 'library-cite', key }),
    )(new CompletionContext(view.state, view.state.doc.length, true)) as CompletionResult;
    assert.deepEqual(
      result.options.map(option => [option.label, option.section ? 'library' : 'project']),
      [
        ['knuth1984', 'project'],
        ['Smith2020', 'library'],
      ],
    );
    const library = result.options[1];
    (library.apply as (view: unknown, completion: unknown, from: number, to: number) => void)(
      view,
      library,
      result.from,
      view.state.doc.length,
    );
    assert.equal(view.state.doc.toString(), 'As in \\cite{Smith2020}');
    assert.deepEqual(events.at(-1), { kind: 'library-cite', key: 'Smith2020' });
  });
});

test('a label or key chosen in the sidebar writes the command, or completes the key in one', () => {
  const insert = (text: string, kind: 'ref' | 'cite', key: string) => {
    // `|` marks the cursor; `[` and `]` a selection.
    const anchor = text.includes('[') ? text.indexOf('[') : text.indexOf('|');
    const head = text.includes(']') ? text.indexOf(']') - 1 : anchor;
    const doc = text.replace(/[|[\]]/g, '');
    let state = EditorState.create({ doc, selection: EditorSelection.single(anchor, head) });
    state = state.update(referenceInsertion(state, kind, key)).state;
    const cursor = state.selection.main.head;
    return `${state.doc.sliceString(0, cursor)}|${state.doc.sliceString(cursor)}`;
  };
  assert.equal(insert('See |.', 'ref', 'ch:intro'), 'See \\ref{ch:intro}|.');
  assert.equal(insert('See [this].', 'ref', 'ch:intro'), 'See \\ref{ch:intro}|.');
  assert.equal(insert('See \\ref{ch:|}.', 'ref', 'ch:intro'), 'See \\ref{ch:intro|}.');
  assert.equal(insert('As in \\cite{lamport, kn|uth}', 'cite', 'knuth1984'), 'As in \\cite{lamport, knuth1984|}');
  // Braces left open are closed, so the sentence goes on outside the citation.
  assert.equal(insert('As in \\cite{kn| and so', 'cite', 'knuth1984'), 'As in \\cite{knuth1984}| and so');
  assert.equal(insert('As in \\cite{kn|, lamport}', 'cite', 'knuth1984'), 'As in \\cite{knuth1984|, lamport}');
  // A citation key does not go into a reference's braces.
  assert.equal(insert('See \\ref{|}', 'cite', 'knuth1984'), 'See \\ref{\\cite{knuth1984}|}');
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

function selectText(editor: LatexEditor, text: string): void {
  const from = editor.read().indexOf(text);
  assert.ok(from >= 0, `"${text}" is in the document`);
  editor.view.dispatch({ selection: EditorSelection.range(from, from + text.length) });
}

test('Format commands write TeX markup and take it off again', () => {
  withEditor('A word here.\n', editor => {
    selectText(editor, 'word');
    assert.equal(editor.command('bold'), true);
    assert.equal(editor.read(), 'A \\textbf{word} here.\n');
    assert.equal(
      editor.view.state.sliceDoc(editor.view.state.selection.main.from, editor.view.state.selection.main.to),
      'word',
    );
    editor.command('bold');
    assert.equal(editor.read(), 'A word here.\n');
    editor.command('italic');
    editor.command('math-inline');
    assert.equal(editor.read(), 'A \\textit{$word$} here.\n');
    // One undo takes back one command.
    editor.command('undo');
    assert.equal(editor.read(), 'A \\textit{word} here.\n');
  });
});

test('headings, lists and environments shape whole lines', () => {
  withEditor('Intro\none\ntwo\n\n', editor => {
    editor.view.dispatch({ selection: { anchor: 1 } });
    editor.command('heading-2');
    assert.equal(editor.read().split('\n')[0], '\\subsection{Intro}');
    editor.command('heading-1');
    assert.equal(editor.read().split('\n')[0], '\\section{Intro}');
    editor.command('heading-1');
    assert.equal(editor.read().split('\n')[0], 'Intro');
    selectText(editor, 'one\ntwo');
    editor.command('bullet-list');
    assert.equal(editor.read(), 'Intro\n\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}\n\n');
    // On an empty line, an empty environment waits for its text.
    const empty = editor.read().length - 1;
    editor.view.dispatch({ selection: { anchor: empty } });
    editor.command('math-block');
    assert.ok(editor.read().endsWith('\\begin{equation}\n  \n\\end{equation}\n'));
    assert.equal(editor.view.state.selection.main.head, empty + '\\begin{equation}\n  '.length);
  });
});

test('the menus and the LaTeX editor name the same Format commands', () => {
  assert.deepEqual(Object.keys(latexMarkup).sort(), [...latexMarkupCommands].sort());
  withEditor('x', editor => {
    // Commands with no TeX form are left to the menus, which keep them off.
    assert.equal(editor.command('highlight'), false);
    assert.equal(editor.read(), 'x');
  });
});

test('word count reads the prose a reader of the PDF sees', () => {
  assert.equal(
    latexCounts(PAPER).words,
    ['Introduction', 'to', 'Text', 'Details', 'of', 'One', 'Results', 'More'].length,
  );
  assert.equal(
    latexCounts(
      'See \\ref{fig:one} and \\cite{knuth} where $a + b$ holds. % not this\n\\begin{equation}x=1\\end{equation}',
    ).words,
    ['See', 'and', 'where', 'holds'].length,
  );
  withEditor(PAPER, (editor, events) => {
    const last = () => events.filter(event => event.kind === 'statistics').at(-1);
    assert.equal(last()?.kind === 'statistics' && last()?.counts.words, 8);
    selectText(editor, 'Text.');
    assert.deepEqual(last()?.kind === 'statistics' && [last()?.counts.words, last()?.selection], [1, true]);
  });
});

test('a main file counts the words of the files it reads in, so a thesis shows its whole length', () => {
  const main =
    '\\documentclass{book}\n\\title{Long}\n\\begin{document}\n\\include{one}\n\\include{two}\n\\end{document}\n';
  withEditor(main, (editor, events) => {
    const last = () => events.filter(event => event.kind === 'statistics').at(-1);
    assert.deepEqual(last()?.kind === 'statistics' && [last()?.counts.words, !!last()?.project], [0, false]);
    editor.setSymbols({
      labels: [],
      citations: [],
      included: [
        { path: 'one.tex', text: '\\chapter{First}\nThree more words.' },
        { path: 'two.tex', text: '\\chapter{Second}\n第二章 % not this\n' },
      ],
    });
    assert.deepEqual(last()?.kind === 'statistics' && [last()?.counts.words, !!last()?.project], [8, true]);
    editor.setSymbols({ labels: [], citations: [] });
    assert.deepEqual(last()?.kind === 'statistics' && [last()?.counts.words, !!last()?.project], [0, false]);
  });
});

test('LaTeX source shows line numbers', () => {
  withEditor(PAPER, editor => {
    const numbers = [...editor.view.dom.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].map(
      element => element.textContent,
    );
    assert.ok(numbers.includes('1') && numbers.includes('12'));
  });
});

test('citation keys and label references are found on a line, outside its comment', () => {
  const line = String.raw`See \citep[see][p.~3]{a, b}, \cref{fig:x,tab:y} and \nocite{*} % \cite{c}`;
  assert.deepEqual(
    lineKeys(line, 10).map(({ kind, key, from, to }) => [kind, key, line.slice(from - 10, to - 10)]),
    [
      ['cite', 'a', 'a'],
      ['cite', 'b', 'b'],
      ['ref', 'fig:x', 'fig:x'],
      ['ref', 'tab:y', 'tab:y'],
    ],
  );
});

test('keys the project does not define are underlined once the project is read whole', () => {
  const source = String.raw`\cite{Known} \cite{missing} \ref{sec:a} \ref{nolabel} \label{own}\ref{own} \cite{item}
\bibitem{item} \cite{fromlib}`;
  withEditor(source, editor => {
    const marked = () => [...editor.view.dom.querySelectorAll('.cm-latex-undefined')].map(mark => mark.textContent);
    const symbols = {
      labels: [],
      citations: [],
      entries: [{ key: 'known', title: 'T', author: 'A', year: '2000', file: 'refs.bib', line: 3 }],
      sites: [{ name: 'sec:a', file: 'main.tex', line: 9 }],
      library: [{ key: 'fromlib', title: 'L' }],
    };
    editor.setSymbols({ ...symbols, complete: { citations: false, labels: false } });
    assert.deepEqual(marked(), []);
    editor.setSymbols({ ...symbols, complete: { citations: true, labels: true } });
    assert.deepEqual(marked(), ['missing', 'nolabel', 'fromlib']);
    // The key being typed is left alone.
    editor.view.dispatch({ selection: { anchor: source.indexOf('missing') + 3 } });
    assert.deepEqual(marked(), ['nolabel', 'fromlib']);
  });
});

test('the Document view switches with the source toggle and leaves the file byte for byte as it was', () => {
  withEditor(PAPER.replace(/\n/g, '\r\n'), (editor, events) => {
    const raw = editor.read();
    assert.equal(editor.status().mode, 'source');
    assert(!editor.view.dom.querySelector('.cm-tex-heading'));
    assert.equal(editor.command('toggle-source'), true);
    assert.equal(editor.status().mode, 'visual');
    assert(editor.view.dom.querySelector('.cm-tex-heading'), 'section lines read as headings');
    assert(events.some(event => event.kind === 'status' && event.status.mode === 'visual'));
    assert.equal(editor.read(), raw);
    // Asking for the view already shown changes nothing; Source goes back.
    assert.equal(editor.command('visual'), true);
    assert.equal(editor.status().mode, 'visual');
    assert.equal(editor.command('source'), true);
    assert.equal(editor.status().mode, 'source');
    assert(!editor.view.dom.querySelector('.cm-tex-heading'));
    assert.equal(editor.read(), raw);
  });
});
