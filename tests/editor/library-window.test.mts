import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { settleDOM, setupDOM } from './dom.mts';
import type { CardNotes } from '../../packages/protocol/src/generated/CardNotes.ts';
import type { HighlightList } from '../../packages/protocol/src/generated/HighlightList.ts';
import type { PaperList } from '../../packages/protocol/src/generated/PaperList.ts';
import type { PaperRow } from '../../packages/protocol/src/generated/PaperRow.ts';
import type { Command } from '../../packages/shell/src/palette.ts';

// The window's page reads PDFs with PDF.js, which this test never calls: its worker,
// imported as a bundler URL, stands in as an empty one.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const fixture = setupDOM();
after(() => fixture.dom.window.close());
// The list draws only the rows in view; give it a tall view and something to watch it with.
for (const observer of ['ResizeObserver', 'IntersectionObserver'])
  Object.defineProperty(globalThis, observer, {
    configurable: true,
    value: class {
      observe() {}
      disconnect() {}
    },
  });
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 2000 });
for (const id of [
  'app',
  'overlay',
  'sidebar',
  'editor',
  'reader',
  'note-divider',
  'divider',
  'preview',
  'status',
  'resizer',
])
  document.body.append(Object.assign(document.createElement('div'), { id }));

type Message = Record<string, unknown>;
const posted: Message[] = [];
Object.assign(window, {
  ipc: {
    postMessage: (text: string) => {
      const { channel: _channel, ...message } = JSON.parse(text);
      posted.push(message);
    },
  },
  lino: { flashcardCounts: (texts: string[]) => texts.map(text => ({ total: 3, due: text === 'due' ? 2 : 0 })) },
});

const { state, onChange } = await import('../../packages/shell/src/state.ts');
// Loaded by paths the type check does not read, which stay out of PDF.js's bundler imports.
const shell = '../../packages/shell/src/';
const { openLibrary, renderLibrary }: { openLibrary(view: string): void; renderLibrary(): void } = await import(
  `${shell}library.ts`
);
const { paperList }: { paperList(list: PaperList | null): void } = await import(`${shell}papers.ts`);
const { highlightList }: { highlightList(list: HighlightList): void } = await import(`${shell}highlights.ts`);
const { cardNotes }: { cardNotes(notes: CardNotes): void } = await import(`${shell}review.ts`);
const { commands }: { commands(actions: object): Command[] } = await import(`${shell}commands.ts`);

// As the page's main.ts does for the Library window.
onChange(renderLibrary);

const paper = (name: string, more: Partial<PaperRow> = {}): PaperRow => ({
  path: `/papers/${name}.pdf`,
  name: `${name}.pdf`,
  folder: '',
  page: null,
  bookmarks: 0,
  highlights: 0,
  note: false,
  read: null,
  identified: true,
  identifier: null,
  entry: null,
  status: null,
  ...more,
});
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('#library .row.library-item')].sort(
    (a, b) => Number(a.dataset.index) - Number(b.dataset.index),
  );
const titles = () => rows().map(row => (row.querySelector('.title') ?? row.querySelector('.label'))!.textContent);
const row = (title: string) => rows()[titles().indexOf(title)];
const press = (element: Element, detail: number) =>
  element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail }));
const collection = (view: string) =>
  document.querySelector<HTMLButtonElement>(`.library-collection[data-view="${view}"]`)!;
const details = () => document.querySelector('.library-detail')!;
const act = (label: string) =>
  [...details().querySelectorAll('button')].find(button => button.textContent === label)!.click();
const key = (name: string) =>
  document
    .querySelector('#library .rows')!
    .dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

const entry = { key: 'lamport78', title: 'Time, Clocks', author: 'Lamport', year: '1978' };
const list = async () => {
  paperList({
    papers: [
      paper('later', { status: 'to-read', read: 100 }),
      paper('halfway', { page: 4, read: 300, entry, highlights: 1 }),
      paper('done', { page: 12, status: 'finished', read: 200, note: true }),
      paper('untouched', { identifier: 'arXiv:2101.00001' }),
    ],
    truncated: false,
    library: 'refs.bib',
  });
  await settleDOM();
};

test('the window lists the folder, recently read first, and each collection holds its papers', async () => {
  state.root = '/papers';
  openLibrary('all');
  const kinds = posted.map(message => message.kind);
  for (const kind of ['paper-list', 'paper-highlights', 'card-notes', 'library-shown']) assert.ok(kinds.includes(kind));
  await list();
  assert.deepEqual(titles(), ['Time, Clocks', 'done', 'later', 'untouched']);
  const counts = Object.fromEntries(
    ['all', 'reading', 'to-read', 'finished', 'notes', 'missing'].map(view => [
      view,
      collection(view).querySelector('.count')!.textContent,
    ]),
  );
  assert.deepEqual(counts, { all: '4', reading: '1', 'to-read': '1', finished: '1', notes: '1', missing: '3' });
  // Reading is what is under way: a finished paper is not.
  collection('reading').click();
  assert.deepEqual(titles(), ['Time, Clocks']);
  collection('finished').click();
  assert.deepEqual(titles(), ['done']);
  collection('all').click();
});

test('one click or an arrow key selects a paper and shows its details; two clicks or Return open it', () => {
  posted.length = 0;
  press(row('untouched'), 1);
  assert.ok(row('untouched').classList.contains('selected'));
  assert.match(details().textContent!, /arXiv:2101\.00001 — not in My References/);
  assert.deepEqual(posted, [], 'selecting opens nothing');
  key('ArrowUp');
  assert.ok(row('later').classList.contains('selected'));
  key('Enter');
  assert.deepEqual(posted.at(-1), { kind: 'open-file', path: '/papers/later.pdf' });
  press(row('done'), 1);
  press(row('done'), 2);
  assert.deepEqual(posted.at(-1), { kind: 'open-file', path: '/papers/done.pdf' });
});

test('a heading sorts by its column, and again the other way; blanks stay last', () => {
  const sort = (column: string) =>
    document.querySelector<HTMLButtonElement>(`.library-columns [data-column="${column}"]`)!.click();
  sort('title');
  assert.deepEqual(titles(), ['done', 'later', 'Time, Clocks', 'untouched']);
  sort('title');
  assert.deepEqual(titles(), ['untouched', 'Time, Clocks', 'later', 'done']);
  sort('read');
  sort('read');
  assert.deepEqual(titles(), ['later', 'done', 'Time, Clocks', 'untouched']);
  sort('read');
});

test('search narrows the list by any word of the entry, and Escape clears it', () => {
  const search = document.querySelector<HTMLInputElement>('.library-search')!;
  search.value = 'lamport 1978';
  search.dispatchEvent(new window.Event('input'));
  assert.deepEqual(titles(), ['Time, Clocks']);
  search.value = 'nothing like this';
  search.dispatchEvent(new window.Event('input'));
  assert.equal(document.querySelector('.library-empty')!.textContent, 'Nothing matches.');
  search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(titles().length, 4);
});

test('the details act on the paper: its status, its note, citing it', async () => {
  press(row('untouched'), 1);
  act('To Read');
  assert.deepEqual(posted.at(-1), { kind: 'paper-status', path: '/papers/untouched.pdf', status: 'to-read' });
  await settleDOM();
  // It shows at once, and pressing it again takes the paper off the list.
  assert.equal(row('untouched').querySelector('.progress')!.textContent, 'To Read');
  assert.equal(collection('to-read').querySelector('.count')!.textContent, '2');
  act('To Read');
  assert.deepEqual(posted.at(-1), { kind: 'paper-status', path: '/papers/untouched.pdf', status: null });
  await settleDOM();
  act('New Note');
  assert.deepEqual(posted.at(-1), { kind: 'paper-open-note', path: '/papers/untouched.pdf' });
  press(row('Time, Clocks'), 1);
  act('Cite');
  assert.deepEqual(posted.at(-1), { kind: 'paper-cite', key: 'lamport78' });

  // The right-click menu offers only the statuses that change something.
  row('later').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 1, clientY: 1 }));
  const items = [...document.querySelectorAll('.context-menu [role=menuitem]')].map(item => item.textContent);
  assert.ok(!items.includes('Add to Reading List'));
  assert.ok(items.includes('Mark as Finished') && items.includes('Remove from Reading List'));
});

test('highlights are listed under their paper, and open its PDF at their page', () => {
  const mark = (name: string, id: string, page: number, comment: string | null = null) => ({
    path: `/papers/${name}.pdf`,
    name: `${name}.pdf`,
    entry: name === 'halfway' ? entry : null,
    id,
    page,
    text: `passage ${id}`,
    comment,
  });
  highlightList({ highlights: [mark('done', 'a', 1), mark('halfway', 'b', 2, 'key idea')], truncated: false });
  // The paper's own details hold its highlights too.
  press(row('Time, Clocks'), 1);
  assert.match(details().querySelector('.library-passage')!.textContent!, /passage b/);
  openLibrary('highlights');
  assert.deepEqual(titles(), ['passage a', 'passage b']);
  assert.deepEqual(
    [...document.querySelectorAll('.row.library-heading .label')].map(heading => heading.textContent),
    ['done', 'Time, Clocks'],
  );
  // The arrow keys pass over the headings.
  key('End');
  assert.match(details().textContent!, /passage bkey ideaTime, Clocks, Page 2/);
  key('Enter');
  assert.deepEqual(posted.at(-1), { kind: 'paper-open-page', path: '/papers/halfway.pdf', page: 2 });
});

test('notes with cards due come first and open with their review started', () => {
  const note = (relative: string, text: string) => ({ path: `/papers/${relative}`, relative, name: relative, text });
  cardNotes({ notes: [note('German.md', 'later'), note('Cells.md', 'due')], truncated: false });
  collection('review').click();
  assert.deepEqual(titles(), ['Cells', 'German']);
  assert.equal(collection('review').querySelector('.count')!.textContent, '2');
  act('Review Cards');
  assert.deepEqual(posted.at(-1), { kind: 'open-review', path: '/papers/Cells.md' });
  press(row('German'), 2);
  assert.deepEqual(posted.at(-1), { kind: 'open-file', path: '/papers/German.md' });
});

test('without a folder the window offers to open one, and only commands that work are offered', async () => {
  state.root = null;
  paperList(null);
  openLibrary('all');
  await settleDOM();
  const empty = document.querySelector('.library-empty')!;
  assert.match(empty.textContent!, /Open a folder to see its papers here/);
  empty.querySelector('button')!.click();
  assert.deepEqual(posted.at(-1), { kind: 'choose-folder' });
  const offered = commands({}).map(command => command.id);
  assert.ok(offered.includes('show-highlights') && offered.includes('find'));
  for (const editing of ['save', 'undo', 'export-pdf', 'toggle-inspector']) assert.ok(!offered.includes(editing));
  // A message from the host shows here: the window has no status line.
  state.root = '/papers';
  state.notice = 'Copied.';
  renderLibrary();
  assert.equal(document.querySelector('.library-note')!.textContent, 'Copied.');
});
