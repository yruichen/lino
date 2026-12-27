import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const posted: Record<string, unknown>[] = [];
(window as unknown as { ipc: { postMessage(text: string): void } }).ipc = {
  postMessage: text => {
    const { channel: _channel, ...message } = JSON.parse(text);
    posted.push(message);
  },
};
const { state } = await import('../../packages/shell/src/state.ts');
const {
  adoptFolderSearch,
  folderResults,
  folderSearchControls,
  folderSearchRows,
  markMatches,
  matcher,
  nearMatch,
  runFolderSearch,
} = await import('../../packages/shell/src/folder-search.ts');
after(() => fixture.dom.window.close());

const draw = (row: { render(element: HTMLElement): void }) => {
  const element = document.createElement('div');
  row.render(element);
  return element;
};

test('Find in Folder searches as you type, lists lines under their file and opens one', async () => {
  let drawn = 0;
  state.root = null;
  let [box, choices] = folderSearchControls(() => drawn++);
  assert.match(folderSearchRows().empty, /Open a folder to search/);

  state.root = '/notes';
  [box, choices] = folderSearchControls(() => drawn++);
  const input = box.querySelector('input')!;
  assert.match(folderSearchRows().empty, /Type to search/);
  input.value = 'plan';
  input.dispatchEvent(new window.Event('input'));
  assert.equal(posted.length, 0, 'it waits for a pause in typing');
  await new Promise(resolve => setTimeout(resolve, 300));
  const asked = posted.at(-1)!;
  assert.equal(asked.kind, 'find-in-folder');
  assert.equal(asked.text, 'plan');
  assert.equal(asked.caseSensitive, false);
  assert.match(folderSearchRows().empty, /Searching/);

  // An answer for an older request is dropped.
  folderResults(Number(asked.id) - 1, { hits: [{ path: 'x.md', line: 1, preview: 'plan' }] });
  assert.match(folderSearchRows().empty, /Searching/);
  folderResults(Number(asked.id), {
    hits: [
      { path: 'Inbox.md', line: 3, preview: '  The Plan is a plan.' },
      { path: 'Projects/Status.md', line: 1, preview: 'plan B' },
      { path: 'Inbox.md', line: 9, preview: 'planning' },
    ],
    truncated: false,
    skipped: 1,
  });
  const { rows, notes } = folderSearchRows();
  assert.deepEqual(notes, ['3 lines in 2 files', '1 files could not be read or are too large.']);
  const texts = rows.map(row => draw(row).textContent);
  assert.deepEqual(texts, ['Inbox.md2', '3The Plan is a plan.', '9planning', 'Status.mdProjects1', '1plan B']);
  assert.deepEqual(
    [...draw(rows[1]).querySelectorAll('mark')].map(mark => mark.textContent),
    ['Plan', 'plan'],
  );
  rows[1].activate!(new window.MouseEvent('click'));
  assert.deepEqual(posted.at(-1), { kind: 'open-hit', path: 'Inbox.md', line: 3 });

  // Folding a file hides its lines.
  rows[0].activate!(new window.MouseEvent('click'));
  assert.equal(folderSearchRows().rows.length, 3);

  // A way of matching starts a new search at once, cancelling the one still running.
  const before = posted.length;
  (choices.querySelector('button') as HTMLButtonElement).click();
  assert.equal(posted[before].kind, 'find-in-folder');
  assert.equal(posted[before].caseSensitive, true);
  (choices.querySelectorAll('button')[2] as HTMLButtonElement).click();
  assert.deepEqual(posted[before + 1], { kind: 'find-in-folder-cancel', id: posted[before].id });
  const last = posted.at(-1)!;
  assert.equal(last.regex, true);
  folderResults(Number(last.id), { error: 'regex parse error' });
  assert.match(folderSearchRows().empty, /not a regular expression/);

  // Escape clears the field and the results.
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(input.value, '');
  assert.match(folderSearchRows().empty, /Type to search/);
  assert(drawn > 0);
  runFolderSearch();
});

test('a finished search goes to the tab a match opens in, and is taken over there', () => {
  state.root = '/notes';
  const [box] = folderSearchControls(() => {});
  const input = box.querySelector('input')!;
  input.value = 'plan';
  input.dispatchEvent(new window.Event('input'));
  runFolderSearch();
  const answer = { hits: [{ path: 'Inbox.md', line: 3, preview: 'the plan' }], truncated: false, skipped: 0 };
  folderResults(Number(posted.at(-1)!.id), answer);
  const shared = posted.at(-1)!;
  assert.equal(shared.kind, 'sidebar-search');
  const view = shared.value as Parameters<typeof adoptFolderSearch>[0];
  assert.deepEqual([view.root, view.text, view.result], ['/notes', 'plan', answer]);

  // The other tab's page: its own search gives way to this one, without searching again.
  posted.length = 0;
  adoptFolderSearch({ ...view, id: view.id + 1, text: 'draft', folded: ['Inbox.md'] });
  assert.equal(folderSearchControls(() => {})[0].querySelector('input')!.value, 'draft');
  assert.equal(folderSearchRows().rows.length, 1, 'its folded file stays folded');
  assert.deepEqual(posted, []);
  // One made in another folder does not belong here.
  adoptFolderSearch({ ...view, id: view.id + 2, root: '/other', text: 'elsewhere' });
  assert.equal(folderSearchControls(() => {})[0].querySelector('input')!.value, 'draft');
});

test('matches are marked the way the search found them', () => {
  const element = document.createElement('span');
  markMatches(element, 'a.b a+b', matcher('a.b', { caseSensitive: false, wholeWord: false, regex: false }));
  assert.equal(element.innerHTML, '<mark>a.b</mark> a+b');
  markMatches(element, 'cat concat Cat', matcher('cat', { caseSensitive: true, wholeWord: true, regex: false }));
  assert.equal(element.innerHTML, '<mark>cat</mark> concat Cat');
  markMatches(element, 'x1 y22', matcher('\\d+', { caseSensitive: false, wholeWord: false, regex: true }));
  assert.equal(element.innerHTML, 'x<mark>1</mark> y<mark>22</mark>');
  assert.equal(matcher('(', { caseSensitive: false, wholeWord: false, regex: true }), null);
  markMatches(element, '<b>', null);
  assert.equal(element.innerHTML, '&lt;b&gt;');
});

test('a long line is shown from a little before its first match', () => {
  const line = '- [ ] Ask Ada about the warm-up schedule of the router before Friday';
  const shown = nearMatch(line, /router/giu);
  assert.match(shown, /^…/);
  assert(shown.includes('router before Friday'));
  assert(shown.indexOf('router') < 24);
  // A match near the start, or no pattern, leaves the line as it is.
  assert.equal(nearMatch('The router never sees the answer', /router/giu), 'The router never sees the answer');
  assert.equal(nearMatch(line, null), line);
});
