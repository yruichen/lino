import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { previewSources, sourceNode } from '../../packages/editor/src/features/media/model.ts';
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
  // The visual view numbers it as references do.
  assert.deepEqual(
    previewSources(state)
      .filter(item => item.kind === 'math')
      .map(item => item.number),
    [1],
  );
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

test('export numbers figures, tables and equations and links references to them', async () => {
  const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
  const { headings } = await import('../../packages/editor/src/features/analysis/model.ts');
  assert.equal(headings(parsed(doc)).entries[0].title, 'Introduction');
  const prefs = JSON.parse(
    JSON.stringify({
      language: 'en',
      theme: 'light',
      code_wrap: true,
      background_opacity: 0,
      font_size: 16,
      line_height: 160,
      page_width: 800,
      content_width: 'adaptive',
      theme_family: 'paper',
      custom_themes: [],
    }),
  );
  const raw = doc.replace('![A sunrise', '![A sunrise').replace('Mail me@fig:sun or `@fig:code`.', '');
  const plan = new ExportPlan(
    { job_id: '1', session_id: '1', revision: '1', text: raw, label: 'x.md', preferences: prefs } as never,
    { request: async () => ({ html: '<span class="katex-display">E</span>' }) } as never,
  );
  const pixel =
    'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const html = await plan.render({ 'sun.png': pixel, 'two.png': pixel });
  const page = new fixture.dom.window.DOMParser().parseFromString(html, 'text/html');
  assert.equal(page.querySelector('h1')?.id, 'sec:intro');
  assert.equal(page.querySelector('h1')?.textContent?.trim(), 'Introduction');
  assert.equal(page.querySelector('#fig\\:sun .image-caption')?.textContent, 'Figure 1: A sunrise over the bay');
  assert.equal(page.querySelector('#fig\\:two .image-caption')?.textContent, 'Figure 2: Second');
  assert.equal(page.querySelector('#eq\\:energy .equation-number')?.textContent, '(1)');
  assert.equal(page.querySelector('table#tbl\\:results caption')?.textContent, 'Table 1: Results by group');
  assert(!page.body.textContent!.includes('{#'));
  assert(!page.body.textContent!.includes('Table:'));
  assert.deepEqual(
    [...page.querySelectorAll('a.cross-reference')].map(link => [link.textContent, link.getAttribute('href')]),
    [
      ['Figure 2', '#fig:two'],
      ['Figure 1', '#fig:sun'],
      ['Table 1', '#tbl:results'],
      ['Equation 1', '#eq:energy'],
      ['Introduction', '#sec:intro'],
    ],
  );
  // A reference to a missing label stays as written.
  assert(page.body.textContent!.includes('@fig:gone'));
});
