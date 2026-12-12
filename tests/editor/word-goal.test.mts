import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Text } from '@codemirror/state';
import { wordGoal } from '../../packages/editor/src/features/analysis/model.ts';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());

test('a word goal comes only from a positive number in the opening front matter', () => {
  const goal = (text: string) => wordGoal(Text.of(text.split('\n')));
  assert.equal(goal('---\ntitle: Essay\nword-goal: 1500\n---\n\nBody'), 1500);
  assert.equal(goal('---\nword_goal: "800" # for Friday\n---'), 800);
  assert.equal(goal('---\nWordGoal: 2000\n---'), 2000);
  assert.equal(goal('---\ngoal: 300\n...\n'), 300);
  assert.equal(goal('---\ntitle: x\n---\ngoal: 300'), null);
  assert.equal(goal('Intro\n---\ngoal: 300\n---'), null);
  assert.equal(goal('---\ngoal: 0\n---'), null);
  assert.equal(goal('---\ngoal: 12.5\n---'), null);
  assert.equal(goal('---\ngoals: 400\n---'), null);
  assert.equal(goal('No front matter'), null);
});

test('the editor reports the goal with its word count, and the status line shows the progress', async () => {
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const events: { kind: string; goal?: number | null; counts?: { words: number } }[] = [];
  const mount = fixture.mount(),
    editor = new MarkdownEditor(
      mount,
      '---\nword-goal: 4\n---\n\nOne two three',
      event => events.push(event),
      () => {},
      undefined,
      undefined,
      { nativeAnalysis: true },
    );
  try {
    editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: ' four' } });
    await new Promise(resolve => setTimeout(resolve, 120));
    const latest = [...events].reverse().find(event => event.kind === 'statistics');
    assert.equal(latest?.goal, 4);
  } finally {
    editor.destroy();
    mount.remove();
  }
  const { wordGoalItem } = await import('../../packages/shell/src/word-goal.ts');
  const short = wordGoalItem(3, 4);
  assert.equal(short.textContent, '3 of 4 words');
  assert(!short.classList.contains('met'));
  assert.equal(short.querySelector<HTMLElement>('.status-goal-bar')!.style.getPropertyValue('--share'), '75%');
  const done = wordGoalItem(5, 4);
  assert(done.classList.contains('met'));
  assert.equal(done.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow'), '4');
});

test('setting a goal writes it into the front matter, creating or tidying the block', async () => {
  const { wordGoalChange, parseGoal } = await import('../../packages/editor/src/features/analysis/goal.ts');
  const { EditorState } = await import('@codemirror/state');
  const apply = (text: string, goal: number | null) => {
    const state = EditorState.create({ doc: text });
    const changes = wordGoalChange(state.doc, goal);
    return changes ? state.update({ changes }).state.doc.toString() : null;
  };
  assert.equal(apply('Body', 500), '---\nword-goal: 500\n---\n\nBody');
  assert.equal(apply('---\ntitle: Essay\n---\n\nBody', 500), '---\ntitle: Essay\nword-goal: 500\n---\n\nBody');
  assert.equal(apply('---\ngoal: 300 # Friday\n---\nBody', 500), '---\nword-goal: 500\n---\nBody');
  assert.equal(apply('---\nword-goal: 500\n---\nBody', 500), null);
  // Another meaning of "goal" is left alone.
  assert.equal(apply('---\ngoal: Finish chapter 3\n---\n', 500), '---\ngoal: Finish chapter 3\nword-goal: 500\n---\n');
  assert.equal(apply('---\ntitle: Essay\nword-goal: 500\n---\nBody', null), '---\ntitle: Essay\n---\nBody');
  assert.equal(apply('---\nword-goal: 500\n---\n\nBody', null), 'Body');
  assert.equal(apply('---\nword-goal: 500\n---\n', null), '');
  assert.equal(apply('Body', null), null);
  assert.deepEqual(['1500', ' 1,500 ', '', '0', 'ten', '12.5k', '99999999'].map(parseGoal), [
    1500,
    1500,
    'clear',
    'clear',
    null,
    null,
    null,
  ]);
});

test('Set Word Goal opens a panel with the current goal, and saving updates the document', async () => {
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '---\nword-goal: 800\n---\n\nDraft', () => {});
  try {
    assert(editor.command('set-word-goal'));
    const form = mount.querySelector<HTMLFormElement>('.ot-word-goal')!;
    const input = form.querySelector('input')!;
    assert.equal(input.value, '800');
    input.value = 'lots';
    input.dispatchEvent(new fixture.dom.window.Event('input'));
    form.dispatchEvent(new fixture.dom.window.Event('submit', { cancelable: true }));
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert(form.querySelector('output')!.classList.contains('ot-word-goal-error'));
    assert.equal(editor.view.state.doc.toString(), '---\nword-goal: 800\n---\n\nDraft');
    input.value = '1200';
    input.dispatchEvent(new fixture.dom.window.Event('input'));
    form.dispatchEvent(new fixture.dom.window.Event('submit', { cancelable: true }));
    assert.equal(editor.view.state.doc.toString(), '---\nword-goal: 1200\n---\n\nDraft');
    assert.equal(mount.querySelector('.ot-word-goal'), null);
  } finally {
    editor.destroy();
    mount.remove();
  }
  const { wordCountItem } = await import('../../packages/shell/src/word-goal.ts');
  let clicked = 0;
  const button = wordCountItem(12, null, () => clicked++);
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.textContent, '12 words');
  button.click();
  assert.equal(clicked, 1);
  assert.equal(wordCountItem(12, 20, null).className, 'status-goal');
});
