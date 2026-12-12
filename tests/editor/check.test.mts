import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { forceParsing } from '@codemirror/language';
import { checkProse } from '../../packages/editor/src/features/check/rules.ts';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { issuesIn, issueAt, applyFix, issueCard } = await import('../../packages/editor/src/features/check/check.ts');
after(() => fixture.dom.window.close());

const found = (text: string, locale: 'en' | 'fr' | 'zh-Hans' = 'en') =>
  checkProse(text, 0, locale as Parameters<typeof checkProse>[2]).map(
    issue => `${issue.kind}:${text.slice(issue.from, issue.to)}→${issue.replacement ?? ''}`,
  );

test('the rules find repeated words, extra spaces, spaces before punctuation and wordy phrases', () => {
  assert.deepEqual(found('We went to the the shop  today .'), ['repeated: the→', 'spaces:  → ', 'punctuation: →']);
  // A doubled word that is often meant, a word inside another, and different words are left alone.
  assert.deepEqual(found('He had had enough. The theme then the end.'), []);
  assert.deepEqual(found('In order to win, we must make a decision.'), [
    'wordy:In order to→To',
    'wordy:make a decision→decide',
  ]);
  // Wordy phrases are English only, and French spaces before ; : ! ? are correct.
  assert.deepEqual(found('In order to win !', 'fr'), []);
});

test('a sentence over forty words, or a hundred Chinese characters, is long', () => {
  const long = `${Array.from({ length: 41 }, (_, i) => `word${String.fromCharCode(97 + (i % 26))}`).join(' ')}. Short one.`;
  assert.deepEqual(
    checkProse(long, 0, 'en').map(issue => issue.kind),
    ['long'],
  );
  assert.equal(checkProse(`${'这'.repeat(101)}。短句。`, 0, 'zh-Hans')[0]?.kind, 'long');
  assert.deepEqual(checkProse(`${'这'.repeat(90)}。`, 0, 'zh-Hans'), []);
});

function open(raw: string) {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
  return { mount, editor, text: () => editor.view.state.doc.toString() };
}

test('the check reads prose only, underlines what it finds and applies a fix as one undo step', async () => {
  const raw = [
    'The the cat sat in order to rest.',
    '',
    '`code code` and [a link](http://a.b/c "c c") are left alone.',
    '',
    '```',
    'the the',
    '```',
    '',
    '> Quoted quoted words.',
  ].join('\n');
  const { mount, editor, text } = open(raw);
  try {
    // Off by default: nothing is underlined.
    await settleDOM();
    assert.equal(mount.querySelectorAll('.ot-check').length, 0);
    assert(editor.command('check-writing'));
    await settleDOM();
    assert.equal(mount.querySelector('.ot-check-notice')?.textContent, 'Writing suggestions: 3');
    assert.deepEqual(
      issuesIn(editor.view.state).map(issue => raw.slice(issue.from, issue.to)),
      [' the', 'in order to', ' quoted'],
    );
    assert.equal(mount.querySelectorAll('.ot-check').length, 3);
    const issue = issueAt(editor.view.state, raw.indexOf('order'))!;
    assert.equal(issue.kind, 'wordy');
    assert(applyFix(editor.view, issue));
    assert.equal(text().split('\n')[0], 'The the cat sat to rest.');
    assert(editor.command('undo'));
    assert.equal(text(), raw);
    // The card offers the fix, and Ignore sets the issue aside for the session.
    const repeated = issueAt(editor.view.state, raw.indexOf('the cat') - 1)!;
    const card = issueCard(editor.view, repeated);
    assert.equal(card.querySelector('p')?.textContent, '“the” is written twice');
    assert.equal(card.querySelector('.ot-check-fix')?.textContent, 'Remove');
    card.querySelector<HTMLButtonElement>('.ot-check-ignore')!.click();
    assert.deepEqual(
      issuesIn(editor.view.state).map(issue => raw.slice(issue.from, issue.to)),
      ['in order to', ' quoted'],
    );
    // Turning it off says so and clears the underlines.
    assert(editor.command('check-writing'));
    await settleDOM();
    assert.equal(mount.querySelectorAll('.ot-check').length, 0);
    assert.equal(mount.querySelector('.ot-check-notice')?.textContent, 'Writing check off');
  } finally {
    editor.destroy();
  }
});

test('the status counts suggestions, and next and previous step through them with their card open', async () => {
  const raw = 'One one. Two  spaces.\n\nIn order to go , we go.';
  const { mount, editor, text } = open(raw);
  try {
    assert.equal(editor.status().writingCheck, false);
    assert.equal(editor.status().suggestions, null);
    // Stepping turns the check on when it's off.
    assert(editor.command('next-suggestion'));
    const selected = () => {
      const { from, to } = editor.view.state.selection.main;
      return text().slice(from, to);
    };
    assert.equal(selected(), ' one');
    await settleDOM();
    assert.equal(mount.querySelector('.ot-check-card p')?.textContent, '“one” is written twice');
    assert(editor.command('next-suggestion'));
    assert.equal(selected(), '  ');
    assert(editor.command('next-suggestion'));
    assert.equal(selected(), 'In order to');
    assert(editor.command('next-suggestion'));
    assert.equal(selected(), ' ');
    // It wraps round, and previous goes back.
    assert(editor.command('next-suggestion'));
    assert.equal(selected(), ' one');
    assert(editor.command('previous-suggestion'));
    assert.equal(selected(), ' ');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(editor.status().writingCheck, true);
    assert.equal(editor.status().suggestions, 4);
    // Fixing from the card lowers the count once typing settles.
    mount.querySelector<HTMLButtonElement>('.ot-check-card .ot-check-fix')!.click();
    assert.equal(text(), 'One one. Two  spaces.\n\nIn order to go, we go.');
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(editor.status().suggestions, 3);
    assert.equal(mount.querySelector('.ot-check-card'), null);
  } finally {
    editor.destroy();
  }
});
