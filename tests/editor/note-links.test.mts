import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, forceParsing } from '@codemirror/language';
import { readFileSync } from 'node:fs';
import { referenceSyntax } from '../../packages/editor/src/features/references/syntax.ts';
import { references, linkAt } from '../../packages/editor/src/features/references/model.ts';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
after(() => fixture.dom.window.close());

function parsed(doc: string) {
  const state = EditorState.create({
    doc,
    extensions: markdown({ base: markdownLanguage, extensions: [referenceSyntax] }),
  });
  ensureSyntaxTree(state, state.doc.length, 1000);
  return state.update({}).state;
}

test('note links name a note, a heading or both, with optional shown text', () => {
  const raw =
    'See [[Plan]], [[Projects/Plan|the plan]], [[Plan#Goals]] and [[#Intro]].\n\n' +
    'Not links: [[^1]], [[ ]], [[a|]], [[a\nb]], [[x]y]], `[[code]]` and [[a [b]]].\n';
  const state = parsed(raw),
    notes = references(state).links.filter(link => link.note);
  assert.deepEqual(
    notes.map(link => [link.url, link.label, raw.slice(link.labelFrom, link.labelTo)]),
    [
      ['Plan', 'Plan', 'Plan'],
      ['Projects/Plan', 'the plan', 'the plan'],
      ['Plan#Goals', 'Plan#Goals', 'Plan#Goals'],
      ['#Intro', '#Intro', '#Intro'],
    ],
  );
  assert.equal(linkAt(state, raw.indexOf('the plan'))?.url, 'Projects/Plan');
  assert.equal(linkAt(state, raw.indexOf('[[code]]') + 3), undefined);
});

test('note links show their text, open through the host or jump to a heading, and keep the link form away', async () => {
  const raw = '# Intro\n\nRead [[Projects/Plan|the plan]] or go to [[#intro]].\n\nend';
  const requests: [string, string | undefined][] = [];
  const mount = fixture.mount(),
    editor = new MarkdownEditor(
      mount,
      raw,
      () => {},
      () => {},
      async () => {},
      {
        imageURL: source => source,
        request: async (operation, payload) => {
          requests.push([operation, payload]);
          return 'requested';
        },
      },
    );
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    await settleDOM();
    const links = [...mount.querySelectorAll('.ot-document-link')].map(link => link.textContent);
    assert.deepEqual(links, ['the plan', '#intro']);
    assert(!mount.querySelector('.cm-content')!.textContent!.includes('[[Projects'));
    editor.select(raw.indexOf('the plan') + 2);
    assert.equal(editor.command('open-link'), true);
    assert.deepEqual(requests, [['open-note', 'Projects/Plan']]);
    editor.select(raw.indexOf('[[#intro]]') + 4);
    assert.equal(editor.command('open-link'), true);
    assert.equal(editor.view.state.selection.main.head, 0, 'the heading of this document');
    assert.equal(requests.length, 1);
    editor.select(raw.indexOf('the plan') + 2);
    editor.command('link-properties');
    await settleDOM();
    assert.match(mount.textContent ?? '', /double brackets/);
    assert.equal(editor.read(), raw, 'the link form changes nothing');
  } finally {
    editor.destroy();
  }
});

test('export shows a note link as its text and keeps a heading link', async () => {
  const exportTest = readFileSync(new URL('./export.test.mts', import.meta.url), 'utf8');
  const prefs = Function(
    `return ${exportTest.slice(exportTest.indexOf('const prefs = ') + 14, exportTest.indexOf('};\nconst source') + 1)}`,
  )();
  const plan = new ExportPlan({
    job_id: '1',
    session_id: '1',
    revision: '1',
    label: 'n.md',
    preferences: prefs,
    text: '# Goals & aims\n\nSee [[Plan|the *plan*]], [[Plan]] and [[#Goals & aims|goals]].\n',
  });
  const html = await plan.render({});
  const article = html.slice(html.indexOf('<article'));
  assert.match(article, /See the \*plan\*, Plan and <a href="#[^"]+">goals<\/a>\./);
  assert(!article.includes('[['));
});

test('typing [[ suggests notes by name, using a path only where names repeat, and closes the link', async () => {
  const { noteOptions, noteCompletionSource } = await import('../../packages/editor/src/features/references/notes.ts');
  const { CompletionContext } = await import('@codemirror/autocomplete');
  const options = noteOptions(['Course/Week 1', 'Plan', 'Projects/Plan', 'Reading list']);
  assert.deepEqual(
    options.map(option => [option.label, option.displayLabel, option.detail]),
    [
      ['Course/Week 1', 'Week 1', 'Course'],
      ['Plan', 'Plan', undefined],
      ['Projects/Plan', 'Plan', 'Projects'],
      ['Reading list', 'Reading list', undefined],
    ],
  );
  let asked = 0;
  const raw = 'See [[Wee and `[[code` here';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(
      mount,
      raw,
      () => {},
      () => {},
      async () => {},
      {
        imageURL: source => source,
        request: async operation => {
          assert.equal(operation, 'list-notes');
          asked++;
          return JSON.stringify(['Course/Week 1', 'Plan', 'Projects/Plan']);
        },
      },
    );
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    const at = raw.indexOf('[[Wee') + 5;
    // Offered as language data, so other Markdown sources keep working beside it.
    assert(editor.view.state.languageDataAt('autocomplete', at).includes(noteCompletionSource));
    const result = await noteCompletionSource(new CompletionContext(editor.view.state, at, false, editor.view));
    assert.equal(result?.from, raw.indexOf('[[Wee') + 2);
    const inCode = await noteCompletionSource(
      new CompletionContext(editor.view.state, raw.indexOf('[[code') + 6, false, editor.view),
    );
    assert.equal(inCode, null, 'code keeps its brackets');
    const week = result!.options.find(option => option.label === 'Course/Week 1')!;
    (week.apply as (view: unknown, completion: unknown, from: number, to: number) => void)(
      editor.view,
      week,
      result!.from,
      at,
    );
    assert.equal(editor.read(), 'See [[Week 1]] and `[[code` here');
    assert.equal(editor.view.state.selection.main.head, 'See [[Week 1]]'.length);
    const plan = result!.options.find(option => option.label === 'Projects/Plan')!;
    editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: ' [[]]' } });
    const end = editor.view.state.doc.length - 2;
    (plan.apply as (view: unknown, completion: unknown, from: number, to: number) => void)(editor.view, plan, end, end);
    assert.equal(editor.read(), 'See [[Week 1]] and `[[code` here [[Projects/Plan]]');
    assert.equal(editor.view.state.selection.main.head, editor.view.state.doc.length);
    await noteCompletionSource(new CompletionContext(editor.view.state, 6, true, editor.view));
    assert.equal(asked, 1, 'the list is asked for once while fresh');
  } finally {
    editor.destroy();
  }
});
