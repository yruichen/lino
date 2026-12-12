import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree, ensureSyntaxTree, forceParsing } from '@codemirror/language';
import { reviewSyntax } from '../../packages/editor/src/features/review/syntax.ts';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
after(() => fixture.dom.window.close());

function nodes(doc: string) {
  const state = EditorState.create({
    doc,
    extensions: markdown({ base: markdownLanguage, extensions: [reviewSyntax] }),
  });
  ensureSyntaxTree(state, state.doc.length, 1000);
  const found: string[] = [];
  syntaxTree(state).iterate({
    enter: node => {
      if (node.name.startsWith('Critic') && node.name !== 'CriticMark')
        found.push(`${node.name}:${doc.slice(node.from, node.to)}`);
    },
  });
  return found;
}

test('review marks parse as one element each, before emphasis and strikethrough', () => {
  assert.deepEqual(nodes('A {++new++} and {--old--} word.'), ['CriticAddition:{++new++}', 'CriticDeletion:{--old--}']);
  assert.deepEqual(nodes('Use {~~colour~>color~~} here.'), [
    'CriticSubstitution:{~~colour~>color~~}',
    'CriticOld:colour',
    'CriticNew:color',
  ]);
  assert.deepEqual(nodes('{==this==}{>>check the date<<}'), [
    'CriticHighlight:{==this==}',
    'CriticComment:{>>check the date<<}',
    'CriticNote:check the date',
  ]);
  // Unclosed marks, a substitution without its arrow and marks inside code stay text.
  assert.deepEqual(nodes('{++open and {~~no arrow~~} and `{++code++}`'), []);
});

test('review marks show as styled changes, hiding their markers until the cursor reaches them', async () => {
  const raw = 'Start here.\n\nWe {++really ++}like {--bad --}{~~colour~>color~~} and {==this==}{>>Check the source<<}.';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(0);
    await settleDOM();
    const line = mount.querySelectorAll('.cm-line')[2] as HTMLElement;
    assert.equal(line.querySelector('.ot-critic-addition')?.textContent, 'really ');
    assert.deepEqual(
      [...line.querySelectorAll('.ot-critic-deletion')].map(node => node.textContent),
      ['bad ', 'colour'],
    );
    assert.equal(line.querySelector('.ot-critic-highlight')?.textContent, 'this');
    const note = line.querySelector<HTMLElement>('.ot-critic-note');
    assert.equal(note?.title, 'Check the source');
    assert.equal(note?.getAttribute('role'), 'note');
    assert.equal(line.textContent?.includes('{++'), false);
    assert.equal(line.textContent?.includes('Check the source'), false);

    editor.select(raw.indexOf('Check'));
    await settleDOM();
    const active = mount.querySelectorAll('.cm-line')[2] as HTMLElement;
    assert.equal(active.querySelector('.ot-critic-note'), null);
    assert(active.textContent?.includes('{>>Check the source<<}'));
  } finally {
    editor.destroy();
  }
});

test('export shows review marks as tracked changes with the comment escaped', async () => {
  const raw = 'We {++**really**++} like {--it--}{~~colour~>color~~}, {==this==}{>>A <b>note</b><<}.';
  const html = await new ExportPlan({
    job_id: '1',
    session_id: '1',
    revision: '1',
    text: raw,
    label: 'review.md',
    preferences: { theme: 'light', theme_family: 'paper', custom_themes: [], language: 'en' } as never,
  }).render({});
  const doc = new fixture.dom.window.DOMParser().parseFromString(html, 'text/html');
  assert.equal(doc.querySelector('ins.critic strong')?.textContent, 'really');
  assert.deepEqual(
    [...doc.querySelectorAll('del.critic')].map(node => node.textContent),
    ['it', 'colour'],
  );
  assert.equal(doc.querySelectorAll('ins.critic')[1]?.textContent, 'color');
  assert.equal(doc.querySelector('mark.critic')?.textContent, 'this');
  assert.equal(doc.querySelector('.critic-comment')?.textContent, 'A <b>note</b>');
  assert.equal(doc.querySelector('article b'), null);
  assert.equal(doc.body.textContent?.includes('{++'), false);
});
