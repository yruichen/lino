import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const posted: Record<string, unknown>[] = [];
(window as unknown as { ipc: { postMessage(text: string): void } }).ipc = {
  postMessage: text => posted.push(JSON.parse(text)),
};
const { state } = await import('../../packages/shell/src/state.ts');
const { backlinkRows, receiveBacklinks, requestBacklinks } = await import('../../packages/shell/src/links.ts');
after(() => fixture.dom.window.close());

test('the Outline lists the notes that link here and opens one at its line', () => {
  state.document = { sessionId: 'a', hasFile: false, dirty: false, saving: false, label: 'Untitled' };
  requestBacklinks();
  assert.equal(posted.length, 0, 'an unsaved note has no folder to look in');
  state.document = { ...state.document, hasFile: true, documentKind: 'markdown' };
  requestBacklinks();
  requestBacklinks();
  assert.deepEqual(
    posted.map(message => message.kind),
    ['backlinks'],
    'asked once while the answer is fresh',
  );
  requestBacklinks(true);
  assert.equal(posted.length, 2, 'a change on disk asks again');
  assert.deepEqual(backlinkRows(), [], 'nothing is shown before the answer');

  const links = [
    { path: '/notes/Inbox.md', line: 2, preview: 'See [[Plan]]' },
    { path: '/notes/Projects/Status.markdown', line: 1, preview: 'Done: [[Plan#Goals]]' },
  ];
  assert.equal(receiveBacklinks('other', links), false, 'an answer for another tab is ignored');
  assert.equal(receiveBacklinks('a', links), true);
  assert.equal(receiveBacklinks('a', links), false, 'the same answer draws nothing new');
  const rows = backlinkRows();
  const drawn = rows.map(row => {
    const element = document.createElement('div');
    row.render(element);
    return [element.querySelector('.label')?.textContent, element.querySelector('.detail')?.textContent];
  });
  assert.deepEqual(drawn, [
    ['Linked from', '2'],
    ['Inbox', 'notes'],
    ['Status', 'Projects'],
  ]);
  rows[2].activate!(new window.MouseEvent('click'));
  assert.deepEqual(posted.at(-1), {
    kind: 'open-at',
    path: '/notes/Projects/Status.markdown',
    line: 1,
    channel: 'shell',
  });

  state.document = { ...state.document, documentKind: 'latex' };
  assert.deepEqual(backlinkRows(), [], 'a LaTeX file has no note links');
  state.document = { ...state.document, documentKind: 'text' };
  assert.deepEqual(backlinkRows(), [], 'nor has a plain text file');
  state.document = { ...state.document, documentKind: 'markdown', sessionId: 'b' };
  assert.deepEqual(backlinkRows(), [], 'another tab shows its own links only');
});
