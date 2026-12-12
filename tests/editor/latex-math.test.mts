import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Text } from '@codemirror/state';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { latexMacros, mathAt, mathSpans, mathTooltip } = await import(
  '../../packages/editor/src/features/latex/math.ts'
);
const { PreviewRenderer } = await import('../../packages/editor/src/renderers/previews.ts');

const doc = (text: string) => Text.of(text.split('\n'));

test('formulas are found with their delimiters, and dollars in comments, escapes and verbatim are not formulas', () => {
  const source = [
    'Costs \\$5 and $x^2$ % not $math$ here',
    '\\verb|$a$| then \\(a+b\\) and $$\\sum_i i$$',
    '\\begin{verbatim}',
    '$ignored$',
    '\\end{verbatim}',
    '\\[ E = mc^2 \\]',
    '\\begin{align*}',
    'a &= b \\label{eq:one} \\\\',
    'c &= d \\nonumber',
    '\\end{align*}',
    '\\begin{alignat}{2} x &= 1 \\end{alignat}',
    'A lone $ dollar',
    '',
    'and a new paragraph with $y$.',
  ].join('\n');
  const spans = mathSpans(doc(source));
  assert.deepEqual(
    spans.map(span => [source.slice(span.from, span.to), span.text, span.block]),
    [
      ['$x^2$', 'x^2', false],
      ['\\(a+b\\)', 'a+b', false],
      ['$$\\sum_i i$$', '\\sum_i i', true],
      ['\\[ E = mc^2 \\]', ' E = mc^2 ', true],
      [
        '\\begin{align*}\na &= b \\label{eq:one} \\\\\nc &= d \\nonumber\n\\end{align*}',
        '\\begin{aligned}\na &= b  \\\\\nc &= d \n\\end{aligned}',
        true,
      ],
      ['\\begin{alignat}{2} x &= 1 \\end{alignat}', '\\begin{alignedat}{2} x &= 1 \\end{alignedat}', true],
      ['$y$', 'y', false],
    ],
  );
  const text = doc(source);
  assert.equal(mathAt(text, source.indexOf('x^2'))?.text, 'x^2');
  assert.equal(mathAt(text, source.indexOf('$x^2$'))?.text, 'x^2');
  assert.equal(mathAt(text, source.indexOf('Costs')), undefined);
  assert.equal(mathAt(text, source.indexOf('ignored')), undefined);
});

test('the document’s own macros reach the typesetter; commented and optional-argument ones do not', () => {
  const macros = latexMacros(
    doc(
      [
        '\\newcommand{\\R}{\\mathbb{R}}',
        '\\renewcommand*\\norm[1]{\\left\\lVert #1 \\right\\rVert}',
        '\\def\\eps{\\varepsilon}',
        '\\DeclareMathOperator*{\\argmax}{arg\\,max}',
        '\\DeclareMathOperator{\\tr}{tr}',
        '% \\newcommand{\\gone}{x}',
        '\\newcommand{\\opt}[2][a]{#1#2}',
      ].join('\n'),
    ),
  );
  assert.deepEqual(macros, {
    '\\R': '\\mathbb{R}',
    '\\norm': '\\left\\lVert #1 \\right\\rVert',
    '\\eps': '\\varepsilon',
    '\\argmax': '\\operatorname*{arg\\,max}',
    '\\tr': '\\operatorname{tr}',
  });
});

test('hovering a formula shows it typeset, and a typesetting error says why', async () => {
  const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');
  const mount = fixture.mount(),
    raw = '\\newcommand{\\R}{\\mathbb{R}}\nLet $x \\in \\R$ and $\\frac{1$.',
    editor = new LatexEditor(mount, raw, () => {});
  const seen: unknown[] = [];
  const renderer = new PreviewRenderer(async input => {
    seen.push(input);
    if (input.text.includes('frac')) throw new Error('KaTeX parse error: Expected }');
    return { html: `<span class="typeset">${input.text}</span>` };
  });
  try {
    assert.equal(mathTooltip(editor.view, raw.indexOf('Let'), renderer), null);
    const tip = mathTooltip(editor.view, raw.indexOf('x \\in'), renderer)!;
    assert.deepEqual([tip.pos, tip.end], [raw.indexOf('$x'), raw.indexOf('$ and') + 1]);
    const shown = tip.create(editor.view).dom;
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(shown.querySelector('.typeset')?.textContent, 'x \\in \\R');
    assert.deepEqual((seen[0] as { macros: unknown }).macros, { '\\R': '\\mathbb{R}' });
    const broken = mathTooltip(editor.view, raw.indexOf('frac'), renderer)!.create(editor.view).dom;
    await new Promise(resolve => setTimeout(resolve, 10));
    assert(broken.classList.contains('cm-latex-math-error'));
    assert.match(broken.textContent!, /Expected \}/);
    assert.doesNotMatch(broken.textContent!, /KaTeX parse error/);
  } finally {
    editor.destroy();
    mount.remove();
  }
});
