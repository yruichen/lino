import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeLatex, markdownToLatex } from '../../packages/editor/src/export/latex.ts';
import type { CitationEntry } from '../../packages/editor/src/features/citations/citations.ts';

const latex = (text: string, entries?: CitationEntry[], locale: 'en' | 'zh-Hans' = 'en') =>
  markdownToLatex(text, { locale, entries });
/** The document's body, between \begin{document} and \end{document}. */
const body = (text: string, entries?: CitationEntry[]) => {
  const out = latex(text, entries);
  return out.slice(out.indexOf('\\begin{document}') + 16, out.indexOf('\\end{document}')).trim();
};

/** Environments open and close in order, and braces balance outside verbatim and escapes. */
function assertWellFormed(out: string) {
  const stack: string[] = [];
  for (const match of out.matchAll(/\\(begin|end)\{([^}]+)\}/g)) {
    if (match[1] === 'begin') stack.push(match[2]);
    else assert.equal(stack.pop(), match[2], `\\end{${match[2]}} closes ${stack.at(-1)}`);
  }
  assert.deepEqual(stack, []);
  let depth = 0;
  const plain = out.replace(/\\begin\{verbatim\}[\s\S]*?\\end\{verbatim\}/g, '').replace(/\\[{}%$&#_]/g, '');
  for (const char of plain.replace(/(^|[^\\])%.*$/gm, '$1')) {
    if (char === '{') depth++;
    if (char === '}') depth--;
    assert(depth >= 0, 'a closing brace comes before its opening one');
  }
  assert.equal(depth, 0);
}

const entry = (key: string, fields: Partial<CitationEntry>): CitationEntry => ({
  key,
  title: null,
  author: null,
  year: null,
  names: null,
  source: null,
  file: '',
  line: 0,
  library: true,
  ...fields,
});

test('text that means something to TeX is written so it prints as typed', () => {
  assert.equal(
    escapeLatex('50% & $5 #1 a_b {x} ~ ^ \\ <|>'),
    '50\\% \\& \\$5 \\#1 a\\_b \\{x\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{} \\textless{}\\textbar{}\\textgreater{}',
  );
  assert.equal(body('Costs 50% & more_than $5.'), 'Costs 50\\% \\& more\\_than \\$5.');
});

test('inline formatting, links, code and math become their LaTeX forms', () => {
  assert.equal(
    body('*a* **b** ~~c~~ `x_{1}` ==d== H~2~O x^2^ $e^{i\\pi}$ [site](https://e.com/a#b) <https://f.org> me@g.com'),
    '\\emph{a} \\textbf{b} \\sout{c} \\texttt{x\\_\\{1\\}} \\colorbox{yellow!40}{d} H\\textsubscript{2}O x\\textsuperscript{2} $e^{i\\pi}$ \\href{https://e.com/a\\#b}{site} \\url{https://f.org} \\href{mailto:me@g.com}{me@g.com}',
  );
  const out = latex('~~gone~~ ==bright==');
  assert.match(out, /\\usepackage\[normalem\]\{ulem\}/);
  assert.match(out, /\\usepackage\{xcolor\}/);
  assert.doesNotMatch(latex('plain'), /ulem|xcolor|natbib|booktabs/);
  assert.equal(body('[not a link] and [!x]'), '[not a link] and [!x]');
  assert.equal(body('Line  \nnext'), 'Line\\\\\nnext');
});

test('headings, labels and cross-references map to sections, \\label and \\ref', () => {
  const out = body(
    [
      '# Intro {#sec:intro}',
      '',
      'See @fig:sun, [@tbl:r; @eq:e] and @sec:intro.',
      '',
      '## Method',
      '',
      '![The sun](img/sun.png){#fig:sun}',
      '',
      '$$',
      'E = mc^2',
      '$$ {#eq:e}',
      '',
      '$$',
      'a + b',
      '$$',
      '',
      '| Group | Score |',
      '|:------|------:|',
      '| A     | 1     |',
      '',
      'Table: Results by group {#tbl:r}',
    ].join('\n'),
  );
  assert.match(out, /^\\section\{Intro\}\\label\{sec:intro\}/);
  assert.match(
    out,
    /See Figure~\\ref\{fig:sun\}, Table~\\ref\{tbl:r\}, Equation~\\ref\{eq:e\} and \\nameref\{sec:intro\}\./,
  );
  assert.match(out, /\\subsection\{Method\}/);
  assert.match(
    out,
    /\\begin\{figure\}\[htbp\]\n\\centering\n\\includegraphics\{img\/sun\.png\}\n\\caption\{The sun\}\\label\{fig:sun\}\n\\end\{figure\}/,
  );
  assert.match(out, /\\begin\{equation\}\nE = mc\^2\n\\label\{eq:e\}\n\\end\{equation\}/);
  assert.match(out, /\\\[\na \+ b\n\\\]/);
  assert.match(
    out,
    /\\caption\{Results by group\}\\label\{tbl:r\}\n\\begin\{tabular\}\{lr\}\n\\toprule\nGroup & Score \\\\\n\\midrule\nA & 1 \\\\\n\\bottomrule/,
  );
  assert(!out.includes('Table:'), 'the caption line is used once, as the caption');
  // The reader's language names the figure.
  assert.match(latex('@fig:a\n\n![x](a.png){#fig:a}', undefined, 'zh-Hans'), /图~\\ref\{fig:a\}/);
});

test('a document that opens with its only top heading takes it as the title', () => {
  const out = latex('# A Short Paper\n\n## One\n\nText.');
  assert.match(out, /\\title\{A Short Paper\}/);
  assert.match(out, /\\maketitle/);
  assert(!out.includes('\\section{A Short Paper}'));
  // Two top headings are sections, and so is a labelled one.
  assert.match(latex('# One\n\n# Two'), /\\section\{One\}[\s\S]*\\section\{Two\}/);
  assert.doesNotMatch(latex('# One\n\n# Two'), /\\maketitle/);
  assert.match(latex('# One {#sec:one}\n\nText'), /\\section\{One\}\\label\{sec:one\}/);
  // A heading that repeats the front matter's title isn't a section under that title too;
  // a different one is.
  const repeated = latex('---\ntitle: Sparse routing\n---\n\n# Sparse  Routing\n\nText.');
  assert.match(repeated, /\\title\{Sparse routing\}/);
  assert.doesNotMatch(repeated, /\\section/);
  assert.match(latex('---\ntitle: Paper\n---\n\n# Introduction\n\nText.'), /\\section\{Introduction\}/);
  // A link to another note reads as its words.
  assert.equal(
    body('See [[sparse-attention]] and [[notes/a|the note]] and [[#Method]].'),
    'See sparse-attention and the note and Method.',
  );
});

test('the front matter gives the title block and abstract', () => {
  const out = latex(
    [
      '---',
      'title: "On *things*: 50% done"',
      'author:',
      '  - Ada Lovelace',
      '  - Alan Turing',
      'date: May 2026',
      'abstract: |',
      '  We show $x > 0$.',
      '  It holds.',
      '---',
      '',
      '# Intro',
    ].join('\n'),
  );
  assert.match(out, /\\title\{On \\emph\{things\}: 50\\% done\}/);
  assert.match(out, /\\author\{Ada Lovelace \\and Alan Turing\}/);
  assert.match(out, /\\date\{May 2026\}/);
  assert.match(out, /\\begin\{abstract\}\nWe show \$x > 0\$\.\nIt holds\.\n\\end\{abstract\}/);
  // The front matter's title wins, so the heading stays a section.
  assert.match(out, /\\section\{Intro\}/);
});

test('citations become natbib commands, with prefixes, pages and years alone', () => {
  assert.equal(body('[@doe]'), '\\citep{doe}');
  assert.equal(body('[@doe; @roe]'), '\\citep{doe,roe}');
  assert.equal(body('[see @doe, p. 3]'), '\\citep[see][p.~3]{doe}');
  assert.equal(body('[@doe, ch. 2]'), '\\citep[ch. 2]{doe}');
  assert.equal(body('Doe says [-@doe]'), 'Doe says \\citeyearpar{doe}');
  assert.equal(body('[-@doe, p. 4]'), '\\citetext{\\citeyear{doe}, p.~4}');
  assert.equal(body('[see @doe; -@roe]'), '\\citetext{\\citealp[see][]{doe}; \\citeyear{roe}}');
  assert.match(latex('[@doe]'), /\\usepackage\[round\]\{natbib\}/);
});

test('a bibliography the front matter names is used; otherwise the entries are written in', () => {
  const named = latex('---\nbibliography: [refs.bib, more.bib]\n---\n\nText [@doe].\n\n## References\n');
  assert.match(
    named,
    /\\renewcommand\{\\refname\}\{References\}\n\\bibliographystyle\{plainnat\}\n\\bibliography\{refs,more\}\n\n\\end\{document\}/,
  );
  assert(!named.includes('\\subsection{References}'), 'the heading names the list instead');

  const entries = [
    entry('doe', {
      author: 'Doe',
      names: 'Doe, Jane and Roe, Rick',
      year: '2020',
      title: 'On 50% of things',
      source: 'Journal & Co',
    }),
    entry('zed', { author: 'Zed', year: '2019', title: 'Unused' }),
  ];
  const written = latex('Text [@doe] and [@nobody].', entries);
  assert.match(
    written,
    /\\begin\{thebibliography\}\{1\}\n\\bibitem\[Doe\(2020\)\]\{doe\}\nDoe, Jane and Roe, Rick \(2020\)\. \\emph\{On 50\\% of things\}\. Journal \\& Co\.\n\\end\{thebibliography\}/,
  );
  assert(!written.includes('zed'), 'only cited works are listed');
  // No citations: no list, and a References heading stays as written.
  assert.match(latex('Text.\n\n## References\n\nA list by hand.'), /\\subsection\{References\}/);
  assert.doesNotMatch(latex('---\nsuppress-bibliography: true\nbibliography: r.bib\n---\n[@doe]'), /\\bibliography\{/);
  assert.match(
    latex('---\nreference-section-title: Works Cited\nbibliography: r.bib\n---\n[@doe]'),
    /\\renewcommand\{\\refname\}\{Works Cited\}/,
  );
});

test('lists, tasks, quotes, callouts, code and footnotes', () => {
  const out = body(
    [
      '- [ ] open',
      '- [x] done',
      '  - nested',
      '',
      '3. third',
      '4. fourth',
      '',
      '> [!WARNING] Mind the gap',
      '> Careful *here*.',
      '',
      '> plain quote',
      '',
      '```python',
      'print("50% \\\\end{verbatim}")',
      '```',
      '',
      'A claim.[^n]',
      '',
      '---',
      '',
      '[^n]: Shown in *Doe* [@doe].',
    ].join('\n'),
  );
  assert.match(
    out,
    /\\begin\{itemize\}\n\\item\[\$\\square\$\] open\n\\item\[\$\\boxtimes\$\] done\n\n\\begin\{itemize\}\n\\item nested\n\\end\{itemize\}\n\\end\{itemize\}/,
  );
  assert.match(
    out,
    /\\begin\{enumerate\}\n\\setcounter\{enumi\}\{2\}\n\\item third\n\\item fourth\n\\end\{enumerate\}/,
  );
  assert.match(out, /\\begin\{quote\}\n\\textbf\{Mind the gap\.\} Careful \\emph\{here\}\.\n\\end\{quote\}/);
  assert.match(out, /\\begin\{quote\}\nplain quote\n\\end\{quote\}/);
  assert.match(out, /\\begin\{verbatim\}\nprint\("50% \\\\end \{verbatim\}"\)\n\\end\{verbatim\}/);
  assert.match(out, /A claim\.\\footnote\{Shown in \\emph\{Doe\} \\citep\{doe\}\.\}/);
  assert.match(out, /\\noindent\\rule\{\\linewidth\}\{0\.4pt\}/);
  assert(!out.includes('[^n]'));
});

test('a whole document is well formed and names only the packages it uses', () => {
  const doc = [
    '---',
    'title: Notes',
    'bibliography: refs.bib',
    '---',
    '',
    '# Intro {#sec:intro}',
    '',
    'Text with *every* **kind** of `code`, $x$, [@doe, p. 2], @fig:a and a note.[^1]',
    '',
    '![A figure](a.png){#fig:a}',
    '',
    '| a | b |',
    '|---|---|',
    '| `|` | {c} |',
    '',
    '- item',
    '',
    '<div>raw html</div>',
    '',
    '[^1]: Note with `code` and a block:',
    '',
    '        indented code',
  ].join('\n');
  const out = latex(doc);
  assertWellFormed(out);
  assert.match(out, /^% Exported from Lino/);
  assert.match(out, /\\usepackage\{booktabs\}/);
  assert.match(out, /% <div>raw html<\/div>/);
  assert.doesNotMatch(out, /xeCJK/);
  assert.match(latex('中文文本'), /\\ifXeTeX\\usepackage\{xeCJK\}\\fi/);
  // Windows line endings read the same.
  assert.equal(latex(doc.replace(/\n/g, '\r\n')), out);
});
