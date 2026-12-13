import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { citationLabel, referenceLabel, visualDecorations, visualItems } = await import(
  '../../packages/editor/src/features/latex/visual.ts'
);

const source = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section[Short]{Method and \\emph{scope}}',
  'We follow \\citet[p.~3]{smith2020, lee2021} as in Figure~\\ref{fig:arch}. % check this',
  'The cost is $O(n^2)$, written \\verb|\\emph{x}| and \\textbf{bold \\texttt{code}}.',
  '\\begin{equation}',
  'E = mc^2 \\label{eq:energy}',
  '\\end{equation}',
  '\\begin{verbatim}',
  '\\section{not a heading}',
  '\\end{verbatim}',
  '\\unknownmacro{kept} and \\emph{unclosed',
  '',
  'next paragraph',
  '\\end{document}',
].join('\n');
const doc = Text.of(source.split('\n'));
const at = (text: string, offset = 0) => source.indexOf(text) + offset;

test('the Document view finds headings, styles, citations, references, formulas, comments and other commands', () => {
  const items = visualItems(doc);
  const kinds = items.map(item => `${item.kind}:${source.slice(item.from, item.to)}`);
  assert.deepEqual(
    kinds.filter(kind => !kind.startsWith('command:')),
    [
      'env:\\begin{document}',
      'heading:\\section[Short]{Method and \\emph{scope}}',
      'style:\\emph{scope}',
      'cite:\\citet[p.~3]{smith2020, lee2021}',
      'ref:\\ref{fig:arch}',
      'comment:% check this',
      'math:$O(n^2)$',
      'style:\\textbf{bold \\texttt{code}}',
      'style:\\texttt{code}',
      'math:\\begin{equation}\nE = mc^2 \\label{eq:energy}\n\\end{equation}',
      'env:\\end{document}',
    ],
  );
  const cite = items.find(item => item.kind === 'cite');
  assert.deepEqual(cite?.kind === 'cite' && cite.keys, ['smith2020', 'lee2021']);
  const commands = items.filter(item => item.kind === 'command').map(item => source.slice(item.from, item.to));
  // \verb and verbatim stay whole, as code; an unknown command and an unclosed one are left as code.
  assert(commands.includes('\\verb|\\emph{x}|'));
  assert(commands.includes('\\begin{verbatim}\n\\section{not a heading}\n\\end{verbatim}'));
  assert(commands.includes('\\unknownmacro'));
  assert(commands.includes('\\emph'));
  assert(!items.some(item => item.kind === 'heading' && source.slice(item.from, item.to).includes('not a heading')));
});

const hiddenRanges = (state: EditorState) => {
  const ranges: string[] = [];
  visualDecorations(state).between(0, state.doc.length, (from, to, decoration) => {
    if (decoration.spec.widget || (to > from && !decoration.spec.class && !decoration.spec.attributes))
      ranges.push(state.doc.sliceString(from, to));
  });
  return ranges;
};

test('markup is hidden away from the cursor and shows again where the cursor is', () => {
  const far = EditorState.create({ doc: source, selection: EditorSelection.cursor(doc.length) });
  const hidden = hiddenRanges(far);
  assert(hidden.includes('\\section[Short]{'));
  assert(hidden.includes('\\citet[p.~3]{smith2020, lee2021}'));
  assert(hidden.includes('\\ref{fig:arch}'));
  assert(hidden.includes('$O(n^2)$'));
  assert(hidden.includes('\\begin{equation}\nE = mc^2 \\label{eq:energy}\n\\end{equation}'));
  // The cursor in the heading's title and on the citation shows their source.
  const near = EditorState.create({
    doc: source,
    extensions: EditorState.allowMultipleSelections.of(true),
    selection: EditorSelection.create([EditorSelection.cursor(at('Method')), EditorSelection.cursor(at('smith2020'))]),
  });
  const shown = hiddenRanges(near);
  assert(!shown.includes('\\section[Short]{'));
  assert(!shown.includes('\\citet[p.~3]{smith2020, lee2021}'));
  assert(shown.includes('\\ref{fig:arch}'));
  // The text itself is never changed.
  assert.equal(near.doc.toString(), source);
});

test('list items draw as bullets, numbers and terms, counted per list', () => {
  const list = [
    '\\begin{enumerate}',
    '\\item First',
    '\\begin{itemize}',
    '  \\item Nested',
    '\\end{itemize}',
    '\\item Second',
    '\\end{enumerate}',
    '\\begin{description}',
    '\\item[Term] Meaning',
    '\\end{description}',
    '\\item outside a list',
  ].join('\n');
  const items = visualItems(Text.of(list.split('\n'))).filter(item => item.kind === 'item');
  assert.deepEqual(
    items.map(
      item => item.kind === 'item' && `${item.list}:${item.number}:${item.term}:${list.slice(item.from, item.to)}`,
    ),
    ['number:1::\\item ', 'bullet:1::\\item ', 'number:2::\\item ', 'term:1:Term:\\item[Term] '],
  );
});

test('citations read as authors and years from the .bib, and references by what their label names', () => {
  const symbols = {
    labels: [],
    citations: [],
    entries: [
      {
        key: 'smith2020',
        title: null,
        author: 'Smith, John and Lee, Ann and Park, Ji',
        year: '2020',
        file: 'refs.bib',
        line: 1,
      },
      { key: 'lee2021', title: null, author: 'Ann Lee and Bo Chen', year: '2021', file: 'refs.bib', line: 9 },
      { key: 'solo', title: null, author: '{World Health Organization}', year: null, file: 'refs.bib', line: 20 },
    ],
  };
  assert.equal(citationLabel(['smith2020', 'lee2021'], symbols, 'en'), 'Smith et al. 2020; Lee & Chen 2021');
  assert.equal(citationLabel(['solo', 'unknown'], symbols, 'en'), 'World Health Organization; unknown');
  assert.equal(citationLabel(['smith2020'], symbols, 'zh-Hans'), 'Smith 等 2020');
  assert.equal(referenceLabel(['fig:arch', 'tab:results', 'plain'], 'en'), 'Figure arch, Table results, plain');
  assert.equal(referenceLabel(['eq:energy'], 'zh-Hans'), '式 energy');
});

test('a figure draws as its environment, caption, label and image, with its edges hidden', () => {
  const figure = [
    '\\begin{figure}[t]',
    '  \\centering',
    '  \\includegraphics[width=0.8\\linewidth]{figures/arch.pdf}',
    '  \\caption{The \\emph{system} architecture.}',
    '  \\label{fig:arch}',
    '\\end{figure}',
  ].join('\n');
  const state = EditorState.create({ doc: figure + '\n', selection: EditorSelection.cursor(figure.length + 1) });
  const items = visualItems(state.doc).map(item => `${item.kind}:${figure.slice(item.from, item.to)}`);
  assert.deepEqual(items, [
    'env:\\begin{figure}[t]',
    'command:\\centering',
    'tag:\\includegraphics[width=0.8\\linewidth]{figures/arch.pdf}',
    'style:\\caption{The \\emph{system} architecture.}',
    'style:\\emph{system}',
    'tag:\\label{fig:arch}',
    'env:\\end{figure}',
  ]);
  const hidden = hiddenRanges(state);
  for (const part of ['\\begin{figure}[t]', '\\end{figure}', '\\label{fig:arch}', '\\caption{'])
    assert(hidden.includes(part), part);
  assert(!hidden.includes('\\centering'));
});
