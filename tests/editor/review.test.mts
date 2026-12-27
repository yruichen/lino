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

const { reviewChanges, resolved, changeAt, adjacentChange } = await import(
  '../../packages/editor/src/features/review/commands.ts'
);

function open(raw: string, caret: number) {
  const mount = fixture.mount(),
    events: unknown[] = [],
    editor = new MarkdownEditor(mount, raw, () => {});
  assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
  editor.select(caret);
  return { mount, editor, events, text: () => editor.view.state.doc.toString() };
}

test('accepting or rejecting each kind of mark leaves the text it suggests', () => {
  const raw = 'A {++new ++}word {--gone--}x {~~old~>new~~} {==this==}{>>why?<<} {>>solo<<}.';
  const state = EditorState.create({
    doc: raw,
    extensions: markdown({ base: markdownLanguage, extensions: [reviewSyntax] }),
  });
  ensureSyntaxTree(state, state.doc.length, 1000);
  const changes = reviewChanges(state);
  assert.deepEqual(
    changes.map(change => change.kind),
    ['CriticAddition', 'CriticDeletion', 'CriticSubstitution', 'CriticComment', 'CriticComment'],
  );
  assert.deepEqual(
    changes.map(change => resolved(state, change, true)),
    ['new ', '', 'new', 'this', ''],
  );
  assert.deepEqual(
    changes.map(change => resolved(state, change, false)),
    ['', 'gone', 'old', 'this', ''],
  );
  // The highlighted text and its comment are one mark, wherever the caret is in it.
  assert.equal(changeAt(state, raw.indexOf('this'))?.to, raw.indexOf(' {>>solo'));
  assert.equal(changeAt(state, raw.indexOf('why'))?.from, raw.indexOf('{==this'));
  assert.equal(changeAt(state, raw.indexOf('word') + 2), null);
});

test('settling a mark that leaves nothing behind does not leave two spaces or a space before punctuation', () => {
  const raw = 'Keep {--this--} word and {--that--}. Next {++one++}.';
  const { editor, text, mount } = open(raw, 0);
  try {
    assert(editor.command('accept-all-changes'));
    assert.equal(text(), 'Keep word and. Next one.');
    assert(editor.command('undo'));
    assert(editor.command('reject-all-changes'));
    assert.equal(text(), 'Keep this word and that. Next.');
  } finally {
    mount.remove();
  }
});

test('review commands settle the mark at the caret, the selection, or every suggestion, each as one undo step', async () => {
  const raw = 'One {++two ++}three {--four --}five {~~six~>seven~~} {==eight==}{>>check<<}.';
  const { editor, text, mount } = open(raw, raw.indexOf('two'));
  try {
    assert(editor.command('accept-change'));
    assert.equal(text(), 'One two three {--four --}five {~~six~>seven~~} {==eight==}{>>check<<}.');
    assert(editor.command('undo'));
    assert.equal(text(), raw);
    editor.select(raw.indexOf('three') + 2);
    assert(editor.command('reject-change'));
    assert.equal(text(), raw);
    await settleDOM();
    assert.match(mount.querySelector('.ot-review-notice')?.textContent ?? '', /caret in a suggestion/);
    // A selection settles every mark it touches.
    editor.select(raw.indexOf('two'), raw.indexOf('six'));
    assert(editor.command('reject-change'));
    assert.equal(text(), 'One three four five six {==eight==}{>>check<<}.');
    assert(editor.command('undo'));
    // Accept All settles suggested edits and leaves comments to be resolved one by one.
    assert(editor.command('accept-all-changes'));
    assert.equal(text(), 'One two three five seven {==eight==}{>>check<<}.');
    await settleDOM();
    assert.equal(mount.querySelector('.ot-review-notice')?.textContent, 'Suggestions accepted: 3');
    assert(editor.command('undo'));
    assert.equal(text(), raw);
    assert(editor.command('reject-all-changes'));
    assert.equal(text(), 'One three four five six {==eight==}{>>check<<}.');
  } finally {
    editor.destroy();
  }
});

test('next and previous change move round the document and say when there is nothing to review', async () => {
  const raw = 'Start {++a++} middle {>>b<<} end {--c--}.';
  const { editor, mount } = open(raw, 0);
  try {
    const at = () => {
      const change = changeAt(editor.view.state, editor.view.state.selection.main.head);
      return change && raw.slice(change.from, change.to);
    };
    editor.command('next-change');
    assert.equal(at(), '{++a++}');
    editor.command('next-change');
    assert.equal(at(), '{>>b<<}');
    editor.command('next-change');
    assert.equal(at(), '{--c--}');
    editor.command('next-change');
    assert.equal(at(), '{++a++}');
    editor.command('previous-change');
    assert.equal(at(), '{--c--}');
    assert.equal(adjacentChange(editor.view.state, false)?.from, raw.indexOf('{>>b'));
  } finally {
    editor.destroy();
  }
  const empty = open('Nothing to review.', 0);
  try {
    assert(empty.editor.command('next-change'));
    await settleDOM();
    assert.equal(
      empty.mount.querySelector('.ot-review-notice')?.textContent,
      'This document has no suggestions or comments.',
    );
    assert(empty.editor.command('accept-all-changes'));
    assert.equal(empty.text(), 'Nothing to review.');
  } finally {
    empty.editor.destroy();
  }
});

test('the card on a mark accepts, rejects or resolves it, and Add Comment wraps the selection', async () => {
  const raw = 'Keep {~~colour~>color~~} and {==this==}{>>Is it right?<<}.';
  const { editor, mount, text } = open(raw, raw.indexOf('colour') + 2);
  try {
    await settleDOM();
    let card = mount.querySelector<HTMLElement>('.ot-review-card');
    assert.equal(card?.querySelector('.ot-review-kind')?.textContent, 'Suggested replacement');
    card!.querySelector<HTMLButtonElement>('.ot-review-reject')!.click();
    assert.equal(text(), 'Keep colour and {==this==}{>>Is it right?<<}.');
    editor.select(text().indexOf('Is it'));
    await settleDOM();
    card = mount.querySelector<HTMLElement>('.ot-review-card');
    assert.equal(card?.querySelector('.ot-review-note')?.textContent, 'Is it right?');
    assert.equal(card?.querySelector('.ot-review-reject'), null);
    card!.querySelector<HTMLButtonElement>('.ot-review-accept')!.click();
    assert.equal(text(), 'Keep colour and this.');
    // No card while typing next to a mark, only inside one.
    editor.select(text().length);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-review-card'), null);

    editor.select(text().indexOf('colour'), text().indexOf('colour') + 6);
    assert(editor.command('add-comment'));
    assert.equal(text(), 'Keep {==colour==}{>><<} and this.');
    assert.equal(editor.view.state.selection.main.head, text().indexOf('<<}'));
    editor.view.dispatch(editor.view.state.replaceSelection('British spelling'));
    assert.equal(text(), 'Keep {==colour==}{>>British spelling<<} and this.');
    // Across paragraphs a comment goes at the end of the selection, with no highlight.
    editor.view.dispatch({ changes: { from: text().length, insert: '\n\nNext.' } });
    editor.select(text().indexOf('this'), text().length);
    editor.command('add-comment');
    assert(text().endsWith('Next.{>><<}'));
    // A selected space is only a place: the comment goes after it, with nothing marked.
    editor.select(4, 5);
    editor.command('add-comment');
    assert(text().startsWith('Keep {>><<}{==colour==}'));
  } finally {
    editor.destroy();
  }
});

const { changeComposition } = await import('../../packages/editor/src/features/source-mode/state.ts');

test('Suggest Edits turns typing, deleting and typing over a selection into review marks', async () => {
  const { editor, text, mount } = open('The cat sat.', 0);
  const view = editor.view;
  const type = (insert: string) => {
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      userEvent: 'input.type',
    });
  };
  const backspace = () => {
    const { from, to } = view.state.selection.main;
    const start = from === to ? from - 1 : from;
    view.dispatch({ changes: { from: start, to }, selection: { anchor: start }, userEvent: 'delete.backward' });
  };
  const forwardDelete = () => {
    const head = view.state.selection.main.head;
    view.dispatch({ changes: { from: head, to: head + 1 }, userEvent: 'delete.forward' });
  };
  try {
    assert(editor.command('suggest-edits'));
    await settleDOM();
    assert(mount.querySelector('.cm-editor.ot-suggesting'));
    assert.equal(mount.querySelector('.ot-review-notice')?.textContent?.startsWith('Suggest Edits is on'), true);
    // Typing becomes one insertion, however many keys it takes.
    editor.select('The cat'.length);
    for (const key of [' ', 'h', 'a', 's']) type(key);
    assert.equal(text(), 'The cat{++ has++} sat.');
    await settleDOM();
    assert.equal(mount.querySelector('.ot-review-card'), null);
    // Backspace inside one's own insertion takes text away; emptying it removes the mark.
    for (let i = 0; i < 4; i++) backspace();
    assert.equal(text(), 'The cat sat.');
    // Deleting becomes one deletion, backwards and forwards.
    editor.select('The cat'.length);
    for (let i = 0; i < 3; i++) backspace();
    assert.equal(text(), 'The {--cat--} sat.');
    assert.equal(view.state.selection.main.head, 'The '.length);
    backspace();
    assert.equal(text(), 'The{-- cat--} sat.');
    editor.select(text().indexOf(' sat'));
    forwardDelete();
    forwardDelete();
    // Deleting on from the end of a deletion joins it.
    assert.equal(text(), 'The{-- cat s--}at.');
    // Typing over a selection suggests a replacement, and typing on extends its new text.
    editor.select(text().indexOf('at.'), text().indexOf('at.') + 2);
    type('i');
    type('t');
    assert.equal(text(), 'The{-- cat s--}{~~at~>it~~}.');
    // Inside someone's mark, a change is refused with a notice; a comment's note is edited as it is.
    editor.select(text().indexOf('cat') + 1);
    type('x');
    assert.equal(text(), 'The{-- cat s--}{~~at~>it~~}.');
    await settleDOM();
    assert.match(mount.querySelector('.ot-review-notice')?.textContent ?? '', /Accept or reject/);
    view.dispatch({ changes: { from: text().length, insert: ' {>>note<<}' } });
    editor.select(text().indexOf('note') + 4);
    type('s');
    assert(text().endsWith('{>>notes<<}'));
    // Undo takes back a suggestion like any edit, and the marks resolve as usual.
    assert(editor.command('accept-all-changes'));
    assert.equal(text(), 'Theit. {>>notes<<}');
    assert(editor.command('suggest-edits'));
    editor.select(0);
    type('A');
    assert.equal(text(), 'ATheit. {>>notes<<}');
  } finally {
    editor.destroy();
  }
});

test('Suggest Edits marks what an input method wrote once it finishes, and leaves new lines alone', () => {
  const { editor, text } = open('你好', 2);
  const view = editor.view;
  try {
    editor.command('suggest-edits');
    view.dispatch({ effects: changeComposition.of(true) });
    view.dispatch({ changes: { from: 2, insert: 'shi' }, selection: { anchor: 5 }, userEvent: 'input.type.compose' });
    view.dispatch({
      changes: { from: 2, to: 5, insert: '世界' },
      selection: { anchor: 4 },
      userEvent: 'input.type.compose',
    });
    assert.equal(text(), '你好世界');
    view.dispatch({ effects: changeComposition.of(false) });
    assert.equal(text(), '你好{++世界++}');
    assert.equal(view.state.selection.main.head, text().indexOf('++}') + 3);
    view.dispatch({ changes: { from: 0, insert: '\n' }, userEvent: 'input.type' });
    assert.equal(text(), '\n你好{++世界++}');
  } finally {
    editor.destroy();
  }
});

test('the statistics list each open mark for the inspector, with its text on one line', async () => {
  const parent = document.createElement('div');
  document.body.append(parent);
  const events: import('../../packages/protocol/src/client/editor-host.ts').EditorHostEvent[] = [];
  const editor = new MarkdownEditor(
    parent,
    'One {++new\nline++} word, {~~old~>fresh~~} text, {==the passage==}{>>check this<<} and {>>loose note<<}.',
    event => events.push(event),
    () => {},
    undefined,
    undefined,
    { nativeAnalysis: true },
  );
  try {
    await new Promise(resolve => setTimeout(resolve, 120));
    const last = events.filter(event => event.kind === 'statistics').at(-1);
    assert(last && last.kind === 'statistics');
    assert.equal(last.reviews, 4);
    assert.deepEqual(
      last.reviewItems?.map(item => [item.kind, item.label, item.text, item.note]),
      [
        ['edit', 'Suggested insertion', 'new line', ''],
        ['edit', 'Suggested replacement', 'old → fresh', ''],
        ['comment', 'Comment', 'the passage', 'check this'],
        ['comment', 'Comment', '', 'loose note'],
      ],
    );
    // Each item starts where its mark does.
    const text = editor.snapshot().text;
    assert.deepEqual(
      last.reviewItems?.map(item => text.slice(item.from, item.from + 3)),
      ['{++', '{~~', '{==', '{>>'],
    );
  } finally {
    editor.destroy();
    parent.remove();
  }
});
