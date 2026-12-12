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
