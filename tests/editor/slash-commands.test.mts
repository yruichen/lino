import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import {
  CompletionContext,
  completionStatus,
  currentCompletions,
  type Completion,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import type { EditorCommand } from '@lino/protocol/editor-host';
import { localeFacet } from '../../packages/editor/src/localization/editor.ts';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import {
  SLASH_ITEMS,
  matchingItems,
  slashCompletionSource,
  slashQuery,
  today,
} from '../../packages/editor/src/features/markdown/slash-commands.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');

/** `|` marks the cursor. */
function stateFor(text: string, locale: 'en' | 'zh-Hans' = 'en') {
  const pos = text.indexOf('|');
  const state = EditorState.create({
    doc: text.replace('|', ''),
    extensions: [markdown({ base: markdownLanguage, extensions: [mathSyntax] }), localeFacet.of(locale)],
  });
  return { state, pos };
}
function complete(text: string, locale: 'en' | 'zh-Hans' = 'en'): CompletionResult | null {
  const { state, pos } = stateFor(text, locale);
  return slashCompletionSource(() => true)(new CompletionContext(state, pos, false));
}
const labels = (result: CompletionResult | null) => result?.options.map(option => option.label) ?? [];

test('/ lists blocks only at the start of an empty line, outside code, maths and tables', () => {
  assert.equal(labels(complete('Intro\n\n/|')).length, SLASH_ITEMS.length);
  assert.ok(labels(complete('  /ta|')).includes('Table'));
  assert.equal(complete('Some text /|'), null, 'mid-line slashes are text');
  assert.equal(complete('/usr/bin|'), null, 'a path is text');
  assert.equal(complete('/|tail'), null, 'text after the cursor');
  assert.equal(complete('```\n/|\n```'), null);
  assert.equal(complete('$$\n/|\n$$'), null);
  assert.equal(complete('| a | b |\n| - | - |\n| /| | |'), null);
  assert.equal(complete('/zzzz|'), null, 'nothing matches, nothing shows');
  const from = slashQuery(stateFor('  /h2|').state, 5);
  assert.deepEqual(from, { from: 2, query: 'h2' });
});

test('typing filters by the shown name or the English name, starts-with first', () => {
  assert.deepEqual(labels(complete('/h2|')), ['Heading 2']);
  assert.deepEqual(labels(complete('/todo|')), ['Task list']);
  assert.equal(labels(complete('/list|'))[0], 'Bulleted list');
  assert.ok(labels(complete('/list|')).includes('Numbered list'));
  // In Chinese the menu reads in Chinese, and both Chinese and English names find a block.
  assert.deepEqual(labels(complete('/表格|', 'zh-Hans')), ['表格']);
  assert.deepEqual(labels(complete('/table|', 'zh-Hans')), ['表格']);
  const label = (item: (typeof SLASH_ITEMS)[number]) => item.label;
  assert.equal(matchingItems('', label).length, SLASH_ITEMS.length);
});

test('each item shows the Markdown it writes, and today is year-month-day', () => {
  const result = complete('/|')!;
  const detail = (name: string) => result.options.find(option => option.label === name)?.detail;
  assert.equal(detail('Heading 1'), '#');
  assert.equal(detail('Task list'), '- [ ]');
  assert.equal(detail('Formula block'), '$$');
  assert.equal(today(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(detail('Today’s date'), today());
});

test('choosing an item removes the /… and runs its command; the date is written in place', () => {
  const ran: EditorCommand[] = [];
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, 'Notes\n\n/h', () => {});
  try {
    const view = editor.view;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const run = (command: EditorCommand) => {
      ran.push(command);
      return editor.command(command);
    };
    const pick = (label: string) => {
      const result = slashCompletionSource(run)(new CompletionContext(view.state, view.state.doc.length, false))!;
      const option = result.options.find(candidate => candidate.label === label) as Completion;
      (option.apply as (view: unknown, completion: Completion, from: number, to: number) => void)(
        view,
        option,
        result.from,
        view.state.doc.length,
      );
    };
    pick('Heading 1');
    assert.deepEqual(ran, ['heading-1']);
    assert.equal(view.state.doc.toString(), 'Notes\n\n# ');
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'Plan\n\n/da' } });
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    pick('Today’s date');
    assert.equal(view.state.doc.toString(), `Notes\n\n# Plan\n\n${today()}`);
    assert.deepEqual(ran, ['heading-1'], 'the date runs no command');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('typing / in the editor opens the menu, and ; opens the snippets', async () => {
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, 'Text.\n\n', () => {});
  try {
    const view = editor.view;
    view.focus();
    const type = (text: string) => {
      const end = view.state.doc.length;
      view.dispatch({
        changes: { from: end, insert: text },
        selection: { anchor: end + text.length },
        userEvent: 'input.type',
      });
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 400));
    type('/');
    await settle();
    assert.equal(completionStatus(view.state), 'active');
    assert.equal(currentCompletions(view.state).length, SLASH_ITEMS.length);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Text.\n\n' } });
    type(';');
    await settle();
    assert.equal(completionStatus(view.state), 'active');
    assert.ok(currentCompletions(view.state).some(option => option.label === ';table'));
  } finally {
    editor.destroy();
    mount.remove();
  }
});
