import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { setupDOM } from './dom.mts';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { mathAt, mathCompletionSource } from '../../packages/editor/src/features/media/math-completion.ts';
import {
  DISPLAY_ENVIRONMENTS,
  MATH_ENVIRONMENTS,
  MATH_STRUCTURES,
  MATH_SYMBOLS,
  templateSample,
} from '../../packages/editor/src/features/latex/math-commands.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { renderSync } = await import('../../packages/editor/src/renderers/math.ts');

const language = markdown({ base: markdownLanguage, extensions: [mathSyntax] });
/** `|` marks the cursor. */
function stateFor(text: string): { state: EditorState; pos: number } {
  const pos = text.indexOf('|');
  return { state: EditorState.create({ doc: text.replace('|', ''), extensions: [language] }), pos };
}
function complete(text: string, explicit = false): CompletionResult | null {
  const { state, pos } = stateFor(text);
  return mathCompletionSource(new CompletionContext(state, pos, explicit));
}
const labels = (result: CompletionResult | null) => result?.options.map(option => option.label) ?? [];

test('every maths suggestion renders with KaTeX, so choosing one never breaks the formula', () => {
  const render = (text: string, block = false) => {
    assert.doesNotThrow(() => renderSync({ kind: 'math', text, block, dark: false }), text);
  };
  for (const [name] of MATH_SYMBOLS) render(`\\${name}`);
  for (const [template] of MATH_STRUCTURES) render(`\\${templateSample(template)}`);
  for (const [name, rows] of MATH_ENVIRONMENTS) {
    const bare = /^[a-zA-Z]+/.exec(name)![0];
    render(
      `\\begin{${bare}}${templateSample(name.slice(bare.length))} ${templateSample(rows.join(' '))} \\end{${bare}}`,
    );
  }
  for (const [name, rows] of DISPLAY_ENVIRONMENTS)
    render(`\\begin{${name}} ${templateSample(rows.join(' '))} \\end{${name}}`, true);
});

test('suggestions come only inside maths, closed or still being typed', () => {
  assert.ok(labels(complete('Energy $\\al|$ here.')).includes('\\alpha'));
  assert.ok(labels(complete('$$\n\\fr|\n$$')).includes('\\frac'));
  assert.ok(labels(complete('Still typing $x = \\sq|')).includes('\\sqrt'));
  assert.equal(complete('A plain \\al| in prose'), null);
  assert.equal(complete('Code `$\\al|$` stays code'), null);
  assert.equal(complete('Closed $x$then \\al|'), null);
  assert.equal(complete('Costs \\$5 and \\al|'), null);
  // `\\` ends a row; Enter after it should start a new line, not take a suggestion.
  assert.equal(complete('$$\n\\begin{matrix} a \\\\|\n$$'), null);
  const symbol = complete('$\\leq|$')!.options.find(option => option.label === '\\leq')!;
  assert.equal(symbol.detail, '≤');
});

test('mathAt finds the formula inside its marks, inline and display', () => {
  const inline = stateFor('See $a+b|$.');
  assert.deepEqual(mathAt(inline.state, inline.pos), { from: 5, to: 8, display: false });
  const display = stateFor('Inline $$x|$$ display.');
  assert.equal(mathAt(display.state, display.pos)?.display, true);
  const outside = stateFor('See $a+b$|.');
  assert.equal(mathAt(outside.state, outside.pos), null);
});

test('environments: display-only ones only in display maths, and \\end offers the open one', () => {
  const inline = labels(complete('$\\begin{|$'));
  assert.ok(inline.includes('pmatrix') && inline.includes('cases'));
  assert.ok(!inline.includes('align*'));
  assert.ok(labels(complete('$$\n\\begin{al|\n$$')).includes('align*'));
  assert.deepEqual(labels(complete('$$\n\\begin{cases}\n1 & x\n\\end{|\n$$')), ['cases']);
  assert.equal(complete('$\\begin{matrix} a \\end{matrix} \\end{|$'), null);
});

function choose(text: string, label: string, detail?: string): EditorView {
  const { state, pos } = stateFor(text);
  const view = new EditorView({ state, parent: fixture.mount() });
  view.dispatch({ selection: { anchor: pos } });
  const result = mathCompletionSource(new CompletionContext(view.state, pos, true))!;
  const option = result.options.find(
    candidate => candidate.label === label && (detail === undefined || candidate.detail === detail),
  ) as Completion;
  assert.ok(option, label);
  const apply = option.apply as (view: EditorView, completion: Completion, from: number, to: number) => void;
  apply(view, option, result.from, pos);
  return view;
}

test('choosing a command writes it with its fields; braces stay LaTeX braces', () => {
  const fraction = choose('$\\fr|$', '\\frac');
  assert.equal(fraction.state.doc.toString(), '$\\frac{a}{b}$');
  assert.equal(fraction.state.sliceDoc(fraction.state.selection.main.from, fraction.state.selection.main.to), 'a');
  fraction.destroy();
  const set = choose('$\\le|$', '\\left', '{ }');
  assert.equal(set.state.doc.toString(), '$\\left\\{  \\right\\}$');
  set.destroy();
});

test('choosing an environment writes its \\end and cells, on lines in a display block', () => {
  const block = choose('$$\n\\begin{pm|\n$$', 'pmatrix');
  assert.equal(block.state.doc.toString(), '$$\n\\begin{pmatrix}\n  a & b \\\\\n  c & d\n\\end{pmatrix}\n$$');
  block.destroy();
  const inline = choose('$\\begin{ca|}$', 'cases');
  assert.equal(
    inline.state.doc.toString(),
    '$\\begin{cases} x & \\text{if } x > 0 \\\\ y & \\text{otherwise} \\end{cases}$',
  );
  inline.destroy();
  const array = choose('$$\n\\begin{ar|\n$$', 'array');
  assert.match(array.state.doc.toString(), /\\begin\{array\}\{cc\}\n/);
  array.destroy();
});
