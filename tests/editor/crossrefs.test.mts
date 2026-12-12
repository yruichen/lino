import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { sourceNode } from '../../packages/editor/src/features/media/model.ts';
import { referenceSyntax } from '../../packages/editor/src/features/references/syntax.ts';
import { citationSyntax } from '../../packages/editor/src/features/citations/syntax.ts';
import { crossrefSyntax } from '../../packages/editor/src/features/crossrefs/syntax.ts';
import {
  crossCard,
  crossCompletionSource,
  crossIndex,
  crossReferences,
} from '../../packages/editor/src/features/crossrefs/crossrefs.ts';
import { forceParsing, syntaxTree } from '@codemirror/language';
import { setupDOM } from './dom.mts';

const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

const language = markdown({
  base: markdownLanguage,
  extensions: [mathSyntax, referenceSyntax, citationSyntax, crossrefSyntax],
});
const parsed = (doc: string, extensions: unknown[] = []) => {
  const state = EditorState.create({ doc, extensions: [language, ...(extensions as [])] });
  ensureSyntaxTree(state, state.doc.length, 1000);
  return state.update({}).state;
};

const doc = [
  '# Introduction {#sec:intro}',
  '',
  '![A sunrise over the bay](sun.png){#fig:sun}',
  '',
  '$$',
  'E = mc^2',
  '$$ {#eq:energy}',
  '',
  '| A | B |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  'Table: Results by group {#tbl:results}',
  '',
  '![Second](two.png){#fig:two}',
  '',
  'See @fig:two and [@fig:sun; @tbl:results], @eq:energy, @sec:intro and @fig:gone.',
  'Mail me@fig:sun or `@fig:code`.',
].join('\n');

test('labels are numbered by kind in document order, with what they label', () => {
  const state = parsed(doc);
  const index = crossReferences(state);
  assert.deepEqual(
    [...index.targets.values()].map(target => [target.name, target.number, target.caption]),
    [
      ['sec:intro', 1, 'Introduction'],
      ['fig:sun', 1, 'A sunrise over the bay'],
      ['eq:energy', 1, 'E = mc^2'],
      ['tbl:results', 1, 'Results by group'],
      ['fig:two', 2, 'Second'],
    ],
  );
  assert.deepEqual(
    index.uses.map(use => use.name),
    ['fig:two', 'fig:sun', 'tbl:results', 'eq:energy', 'sec:intro', 'fig:gone'],
  );
  // A labelled equation still previews as the same math.
  let math: unknown;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'MathBlock') math = sourceNode(state, node.node);
    },
  });
  assert.equal((math as { text: string }).text, 'E = mc^2');
});

test('the cards say what a reference points to, and typing @fig: suggests the figures', () => {
  const state = parsed(doc + '\n\nNow @fig:', [crossIndex]);
  assert.match(crossCard(state, 'fig:two').textContent!, /^Figure 2Second/);
  assert.match(crossCard(state, 'sec:intro').textContent!, /^Introduction/);
  assert.equal(
    crossCard(state, 'fig:gone').textContent,
    'No figure, table, equation or section has the label fig:gone.',
  );
  const result = crossCompletionSource(new CompletionContext(state, state.doc.length, false));
  assert(result);
  assert.equal(result.from, state.doc.length - 'fig:'.length);
  const sun = result.options.find(option => option.label === 'fig:sun')!;
  assert.equal(sun.detail, 'Figure 1');
  assert.equal(sun.info, 'A sunrise over the bay');
  // A bare @ is left to citations.
  assert.equal(crossCompletionSource(new CompletionContext(parsed('[@'), 2, false)), null);
});

test('in the visual view labels show their number and references what they name', () => {
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, doc, () => {});
  const view = editor.view;
  try {
    assert(forceParsing(view, view.state.doc.length, 500));
    view.dispatch({ selection: { anchor: 0 } });
    const chips = [...mount.querySelectorAll('.ot-cross-label-chip')].map(node => node.textContent);
    assert(chips.includes('Figure 2'), chips.join());
    const refs = [...mount.querySelectorAll('.ot-cross-ref')].map(node => node.textContent);
    assert(refs.includes('Figure 2'), refs.join());
    assert(refs.includes('Introduction'), refs.join());
    assert.deepEqual(
      [...mount.querySelectorAll('.ot-citation-missing')].map(node => node.textContent),
      ['@fig:gone'],
    );
  } finally {
    editor.destroy();
    mount.remove();
  }
});
