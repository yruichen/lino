import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { citationLabel, inputFile, latexVisual, referenceLabel, visualDecorations, visualItems } = await import(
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
      'text:~',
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

test('a Beamer overlay on an item reads as the item itself', () => {
  const list = ['\\begin{itemize}', '\\item<2-> Later', '\\item<3>[Then] Last', '\\end{itemize}'].join('\n');
  const items = visualItems(Text.of(list.split('\n'))).filter(item => item.kind === 'item');
  assert.deepEqual(
    items.map(item => item.kind === 'item' && `${item.term}:${list.slice(item.from, item.to)}`),
    [':\\item<2-> ', 'Then:\\item<3>[Then] '],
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
  // The project's own entries come already short, as the app reads them from the .bib.
  const short = {
    labels: [],
    citations: [],
    entries: [
      { key: 'child', title: null, author: 'Child et al.', year: '2019', file: 'refs.bib', line: 1 },
      { key: 'pair', title: null, author: 'Knuth & Lamport', year: '1990', file: 'refs.bib', line: 5 },
      { key: 'one', title: null, author: 'Lamport', year: '1994', file: 'refs.bib', line: 9 },
    ],
  };
  assert.equal(
    citationLabel(['child', 'pair', 'one'], short, 'en'),
    'Child et al. 2019; Knuth & Lamport 1990; Lamport 1994',
  );
  assert.equal(citationLabel(['child'], short, 'zh-Hans'), 'Child 等 2019');
  assert.equal(referenceLabel(['fig:arch', 'tab:results', 'plain'], 'en'), 'Figure arch, Table results, plain');
  assert.equal(referenceLabel(['eq:energy'], 'zh-Hans'), '式 energy');
  // Once compiled, a reference reads as the PDF prints it.
  const numbers = { 'tab:results': '3.1', 'eq:energy': '2' };
  assert.equal(referenceLabel(['tab:results'], 'en', numbers), '3.1');
  assert.equal(referenceLabel(['eq:energy'], 'en', numbers, 'eqref'), '(2)');
  assert.equal(referenceLabel(['tab:results'], 'zh-Hans', numbers, 'autoref'), '表 3.1');
  assert.equal(referenceLabel(['tab:results', 'fig:new'], 'en', numbers), '3.1, Figure new');
  assert.equal(referenceLabel(['tab:results'], 'en', numbers, 'pageref'), 'Table results');
});

test('a figure draws as its image and caption, and shows all its commands while the cursor is inside', () => {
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
    'layout:\\centering',
    'tag:\\includegraphics[width=0.8\\linewidth]{figures/arch.pdf}',
    'style:\\caption{The \\emph{system} architecture.}',
    'style:\\emph{system}',
    'tag:\\label{fig:arch}',
    'env:\\end{figure}',
  ]);
  const scaffolding = ['\\begin{figure}[t]', '  \\centering', '  \\label{fig:arch}', '\\end{figure}'];
  const hidden = hiddenRanges(state);
  for (const part of [...scaffolding, '\\caption{']) assert(hidden.includes(part), part);
  const inside = EditorState.create({ doc: figure, selection: EditorSelection.cursor(figure.indexOf('architecture')) });
  const shown = hiddenRanges(inside);
  for (const part of scaffolding) assert(!shown.includes(part), part);
});

test('a main file reads as its page: the preamble closed, the title printed, chapters by their titles', async () => {
  const { bodyStart, visualSymbols } = await import('../../packages/editor/src/features/latex/visual.ts');
  const page = [
    '\\documentclass{article}',
    '\\title{Fast \\emph{and} Slow}',
    '\\author{Ann Lee\\\\Uni A \\and Bo~Chen}',
    '\\begin{document}',
    '\\maketitle',
    'Text',
    '\\begin{table}',
    '\\caption{Costs}',
    '\\label{tab:cost}',
    '\\end{table}',
    '\\input{sections/intro}',
    'See \\citep{known} and \\citep{gone}.',
    '\\end{document}',
  ].join('\n');
  const drawn = (cursor: number) => {
    const state = EditorState.create({
      doc: page,
      selection: EditorSelection.cursor(cursor),
      extensions: visualSymbols.of(() => ({
        labels: ['tab:cost'],
        citations: ['known'],
        numbers: { 'tab:cost': '4' },
        complete: { labels: true, citations: true },
        included: [{ path: 'sections/intro.tex', text: '% note\n\\section{Introduction}\nHello' }],
      })),
    });
    const blocks: { text: string; classes: string }[] = [];
    visualDecorations(state).between(0, state.doc.length, (_from, _to, decoration) => {
      const element = (decoration.spec.widget as { toDOM?: (view: null) => HTMLElement } | undefined)?.toDOM?.(null);
      if (element) blocks.push({ text: element.textContent!, classes: element.className });
    });
    return blocks;
  };
  const body = page.indexOf('Text');
  const blocks = drawn(body);
  const texts = blocks.map(block => block.text);
  assert.equal(texts[0], 'Preamble');
  assert.equal(texts[1], 'Fast and SlowAnn LeeUni ABo Chen');
  assert(texts.includes('Table 4.'));
  assert(texts.includes('Introductionsections/intro'));
  // A key the project doesn't have stands out; one it has doesn't.
  assert.deepEqual(
    blocks.filter(block => block.classes.includes('cm-tex-undefined')).map(block => block.text),
    ['gone'],
  );
  // The cursor in the preamble opens it, and a page starts at its text.
  assert(!drawn(page.indexOf('article')).some(block => block.text === 'Preamble'));
  assert.equal(bodyStart(Text.of(page.split('\n'))), page.indexOf('\\maketitle'));
  assert.equal(bodyStart(Text.of(['\\section{A chapter}'])), 0);
});

test('layout, included files, units, colours, signs, table rules and references read as what they print', () => {
  const page = [
    '\\frontmatter',
    '\\maketitle',
    '\\tableofcontents \\newpage',
    '\\input{sections/intro}',
    'Speed \\SI{343}{\\metre\\per\\second}, \\si{\\kilo\\metre}, \\num{6371}, \\num{1e-3} and \\si{\\furlong}.',
    'Typeset in \\LaTeX{} \\ldots\\ \\textcolor{teal}{coloured}, \\textcolor{brand}{custom}.',
    '\\vspace{1em}',
    '\\toprule',
    '\\begin{thebibliography}{9}',
    '  \\bibitem{knuth} D. Knuth.',
    '  \\bibitem[KL]{lamport} L. Lamport.',
    '\\end{thebibliography}',
    '\\bibliography{refs}',
  ].join('\n');
  const state = EditorState.create({ doc: page + '\n', selection: EditorSelection.cursor(page.length + 1) });
  const items = visualItems(state.doc).map(item => `${item.kind}:${page.slice(item.from, item.to)}`);
  for (const expected of [
    'layout:\\frontmatter',
    'layout:\\maketitle',
    'layout:\\tableofcontents',
    'layout:\\newpage',
    'file:\\input{sections/intro}',
    'text:\\SI{343}{\\metre\\per\\second}',
    'text:\\si{\\kilo\\metre}',
    'text:\\num{6371}',
    'text:\\LaTeX{}',
    'text:\\ldots',
    'color:\\textcolor{teal}{coloured}',
    'layout:\\vspace{1em}',
    'rule:\\toprule',
    'item:\\bibitem{knuth} ',
    'item:\\bibitem[KL]{lamport} ',
    'layout:\\bibliography{refs}',
  ])
    assert(items.includes(expected), expected);
  // A unit or colour not known here keeps its source.
  assert(items.includes('command:\\si'));
  assert(items.includes('command:\\textcolor'));
  const texts = visualItems(state.doc).flatMap(item => (item.kind === 'text' ? [item.text] : []));
  assert.deepEqual(texts, ['343\u2009m\u2009s⁻¹', 'km', '6371', '1\u2009×\u200910⁻³', 'LaTeX', '…']);
  const widgets: string[] = [];
  visualDecorations(state).between(0, state.doc.length, (_from, _to, decoration) => {
    const widget = decoration.spec.widget as { text?: string } | undefined;
    if (widget?.text) widgets.push(widget.text);
  });
  for (const label of ['Title', 'Contents', 'Page break', '[1]', '[KL]', 'References'])
    assert(widgets.includes(label), label);
  // What only places things leaves nothing behind.
  const hidden = hiddenRanges(state);
  assert(hidden.includes('\\frontmatter'));
  assert(hidden.includes('\\vspace{1em}'));
});

test('a tabular reads into rows, cells, rules and column alignment, or stays source when unsure', async () => {
  const { columnSpec, parseTabular } = await import('../../packages/editor/src/features/latex/visual-table.ts');
  assert.deepEqual(
    columnSpec('|l*{2}{c}|r|')?.map(column => `${column.left ? '|' : ''}${column.align}${column.right ? '|' : ''}`),
    ['|left', 'center', 'center|', 'right|'],
  );
  assert.deepEqual(
    columnSpec('l S[table-format=4.2] p{3cm} @{} X')?.map(column => column.align),
    ['left', 'center', 'left', 'left'],
  );
  assert.equal(columnSpec('l q'), null);
  const table = parseTabular(
    'lcr',
    [
      '  \\toprule',
      '  Name & \\multicolumn{2}{c}{Both} \\\\ \\midrule',
      '  a \\& b & $x^2$ & 50\\% \\\\[2pt] % a comment & with an ampersand',
      '  \\bottomrule',
    ].join('\n'),
  );
  assert.deepEqual(
    table?.rows.map(row => [row.rule, ...row.cells.map(cell => `${cell.text}/${cell.span}`)]),
    [
      ['thick', 'Name/1', 'Both/2'],
      ['thin', 'a \\& b/1', '$x^2$/1', '50\\%/1'],
    ],
  );
  assert.equal(table?.bottom, 'thick');
  // Nested environments, \multirow and too many cells keep the source.
  assert.equal(parseTabular('l', 'a & b \\\\'), null);
  assert.equal(parseTabular('ll', '\\multirow{2}{*}{a} & b \\\\'), null);
  assert.equal(parseTabular('ll', '\\begin{tabular}{l} x \\end{tabular} & b'), null);
});

test('a table draws whole away from the cursor, and theorems read by their printed names', () => {
  const page = [
    '\\newtheorem{thm}{Theorem}',
    '\\begin{document}',
    '\\begin{tabular}{l|r}',
    '  Speed & \\SI{343}{\\metre\\per\\second} \\\\',
    '  \\textbf{Total} & \\unknown{1} \\\\',
    '\\end{tabular}',
    '\\begin{thm}[Euclid]',
    'There are infinitely many primes.',
    '\\end{thm}',
    '\\begin{proof}',
    'Suppose not.',
    '\\end{proof}',
    '\\end{document}',
  ].join('\n');
  const far = EditorState.create({ doc: page, selection: EditorSelection.cursor(page.length) });
  let html = '';
  const labels: string[] = [];
  visualDecorations(far).between(0, far.doc.length, (_from, _to, decoration) => {
    const widget = decoration.spec.widget as { toDOM?: (view: null) => HTMLElement; text?: string } | undefined;
    if (widget?.constructor.name === 'TableWidget') html = widget.toDOM!(null).outerHTML;
    else if (widget?.text) labels.push(widget.text);
  });
  assert.match(html, /<td style="text-align: left;[^"]*border-right[^"]*">Speed<\/td>/);
  assert.match(html, /343 m s⁻¹/);
  assert.match(html, /<strong>Total<\/strong>/);
  assert.match(html, /<span class="cm-tex-command">\\unknown<\/span>1/);
  assert(labels.includes('Theorem (Euclid).'));
  assert(labels.includes('Proof.'));
  assert(labels.includes('∎'));
  // With the cursor in the table, its source shows and nothing is drawn over it.
  const inside = EditorState.create({ doc: page, selection: EditorSelection.cursor(page.indexOf('Speed')) });
  let drawn = false;
  visualDecorations(inside).between(0, inside.doc.length, (_from, _to, decoration) => {
    if ((decoration.spec.widget as object | undefined)?.constructor.name === 'TableWidget') drawn = true;
  });
  assert(!drawn);
});

test('a figure image is looked for as graphicx looks for it, and a PDF figure shows as its path', async () => {
  const { GraphicWidget, graphicCandidates, graphicWidth, graphicsPaths, mainFolder } = await import(
    '../../packages/editor/src/features/latex/visual-graphic.ts'
  );
  assert.deepEqual(graphicsPaths(Text.of(['\\graphicspath{{figures/}{ img }}'])), ['figures/', 'img/']);
  assert.deepEqual(graphicCandidates('arch.png', ['figures/']), ['arch.png', 'figures/arch.png']);
  assert.deepEqual(graphicCandidates('arch.pdf', ['figures/']), []);
  // A chapter in its own folder finds figures where TeX does: from the main file's folder.
  assert.equal(mainFolder('chapters/method.tex'), '../');
  assert.equal(mainFolder('main.tex'), '');
  assert.equal(mainFolder('../other/x.tex'), '');
  assert.deepEqual(graphicCandidates('figures/cost.png', ['img/'], mainFolder('chapters/method.tex')), [
    '../figures/cost.png',
    '../img/figures/cost.png',
    'figures/cost.png',
    'img/figures/cost.png',
  ]);
  assert.deepEqual(graphicCandidates('plots/v1.2/loss', []).slice(0, 2), [
    'plots/v1.2/loss.png',
    'plots/v1.2/loss.jpg',
  ]);
  assert.equal(graphicWidth('[width=0.8\\linewidth]'), 0.8);
  assert.equal(graphicWidth('[height=3cm, width=\\textwidth]'), 1);
  assert.equal(graphicWidth('[scale=0.5]'), null);
  const page = ['\\begin{figure}', '  \\includegraphics[width=0.5\\linewidth]{arch.pdf}', '\\end{figure}', ''].join(
    '\n',
  );
  const state = EditorState.create({ doc: page, selection: EditorSelection.cursor(page.length) });
  let graphic: InstanceType<typeof GraphicWidget> | undefined;
  visualDecorations(state).between(0, state.doc.length, (_from, _to, decoration) => {
    if (decoration.spec.widget instanceof GraphicWidget) graphic = decoration.spec.widget;
  });
  assert.equal(graphic?.path, 'arch.pdf');
  assert.equal(graphic?.width, 0.5);
  const view = { requestMeasure() {} } as unknown as Parameters<InstanceType<typeof GraphicWidget>['toDOM']>[0];
  assert.equal(graphic?.toDOM(view).textContent, 'arch.pdf');
});

test('a chapter draws with the macros and theorem names its main file defines', async () => {
  const { projectPreamble } = await import('../../packages/editor/src/features/latex/math.ts');
  const chapter = ['Let $x \\in \\R$.', '\\begin{lemma}', 'It holds.', '\\end{lemma}', 'end'].join('\n');
  const preamble = '\\documentclass{article}\n\\newcommand{\\R}{\\mathbb{R}}\n\\newtheorem{lemma}{Lemma}\n';
  const drawn = (main?: string) => {
    const state = EditorState.create({
      doc: chapter,
      selection: EditorSelection.cursor(chapter.length),
      extensions: projectPreamble.of(() => main),
    });
    const labels: string[] = [];
    const macros: Record<string, string>[] = [];
    visualDecorations(state).between(0, state.doc.length, (_from, _to, decoration) => {
      const widget = decoration.spec.widget as { text?: string; macros?: Record<string, string> } | undefined;
      if (widget?.macros) macros.push(widget.macros);
      else if (widget?.text) labels.push(widget.text);
    });
    return { labels, macros };
  };
  const alone = drawn();
  assert(!alone.labels.includes('Lemma.'));
  assert.equal(alone.macros[0]?.['\\R'], undefined);
  const read = drawn(preamble);
  assert(read.labels.includes('Lemma.'));
  assert.equal(read.macros[0]?.['\\R'], '\\mathbb{R}');
});

test('a formula the typesetter cannot read keeps its source, and the rest of the page still draws', async () => {
  const { EditorView } = await import('@codemirror/view');
  const { latexVisual } = await import('../../packages/editor/src/features/latex/visual.ts');
  const math = await import('../../packages/editor/src/renderers/math.ts');
  const win = fixture.dom.window as unknown as { LinoMath?: typeof math };
  win.LinoMath = math;
  const page = [
    '\\section{Method}\\label{sec:m}',
    'Set $\\lambda = \\frobnicate{3}$, $\\eta = \\num{1e-3}$, $v = \\SI{343}{\\metre\\per\\second}$ and $x^2$.',
    'end',
  ].join('\n');
  const errors: unknown[] = [];
  const view = new EditorView({
    state: EditorState.create({
      doc: page,
      selection: EditorSelection.cursor(page.length),
      extensions: [latexVisual(() => undefined), EditorView.exceptionSink.of(error => void errors.push(error))],
    }),
    parent: document.body,
  });
  try {
    assert.deepEqual(errors, []);
    const broken = view.contentDOM.querySelector<HTMLElement>('.cm-tex-formula-error');
    assert.equal(broken?.textContent, '\\lambda = \\frobnicate{3}');
    assert.match(broken?.title ?? '', /\\frobnicate/);
    // siunitx, which the typesetter lacks, is written out for it: 1 × 10⁻³ and m s⁻¹.
    assert.equal(view.contentDOM.querySelectorAll('.cm-tex-formula-error').length, 1);
    assert.match(view.contentDOM.textContent!, /×/);
    assert.match(view.contentDOM.textContent!, /m\u2009s⁻¹/);
    assert(view.contentDOM.querySelector('.cm-tex-formula .katex'));
    // The label after the heading prints nothing, so it is out of sight.
    assert(!view.contentDOM.textContent!.includes('\\label'));
  } finally {
    view.destroy();
    delete win.LinoMath;
  }
});

test('an included file opens as TeX reads it: .tex added to a name without an extension', () => {
  assert.equal(inputFile('sections/method'), 'sections/method.tex');
  assert.equal(inputFile(' ./sections/method.tex '), 'sections/method.tex');
  assert.equal(inputFile('appendix.v2/table.csv'), 'appendix.v2/table.csv');
  assert.equal(inputFile('appendix.v2/notes'), 'appendix.v2/notes.tex');
});

test("a Beamer slide's title reads as a title", () => {
  const slides = String.raw`\begin{frame}{The problem}
\frametitle{Results}
\end{frame}`;
  const items = visualItems(Text.of(slides.split('\n'))).map(
    item => `${item.kind}:${slides.slice(item.from, item.to)}`,
  );
  assert.deepEqual(items.slice(0, 2), ['env:\\begin{frame}', 'style:{The problem}']);
  assert(items.includes('heading:\\frametitle{Results}'));
});

test('a file opened with the cursor at its start shows its first heading typeset until the writer moves', () => {
  const page = '\\section{Introduction}\nText.\n';
  const opened = EditorState.create({ doc: page, extensions: latexVisual() });
  assert(hiddenRanges(opened).includes('\\section{'));
  const clicked = opened.update({ selection: { anchor: 3 }, userEvent: 'select.pointer' }).state;
  assert(!hiddenRanges(clicked).includes('\\section{'));
});
