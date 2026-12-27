import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { settleDOM, setupDOM } from './dom.mts';
import type { CardNotes } from '../../packages/protocol/src/generated/CardNotes.ts';
import type { HighlightList } from '../../packages/protocol/src/generated/HighlightList.ts';
import type { PaperList } from '../../packages/protocol/src/generated/PaperList.ts';
import type { PaperRow } from '../../packages/protocol/src/generated/PaperRow.ts';
import type { Command } from '../../packages/shell/src/palette.ts';

// The page reads PDFs with PDF.js, which this test never calls: its worker, imported as a
// bundler URL, stands in as an empty one.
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
Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
for (const id of [
  'app',
  'overlay',
  'sidebar',
  'panes',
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
interface Library {
  openLibrary(view: string): void;
  renderLibrary(): void;
  showPaper(id: number): void;
  addByIdentifier(): void;
  paperNotFound(reason: string): void;
}
const { openLibrary, renderLibrary, showPaper, addByIdentifier, paperNotFound }: Library = await import(
  `${shell}library.ts`
);
const { paperList }: { paperList(list: PaperList): void } = await import(`${shell}papers.ts`);
const { highlightList }: { highlightList(list: HighlightList): void } = await import(`${shell}highlights.ts`);
const { cardNotes }: { cardNotes(notes: CardNotes): void } = await import(`${shell}review.ts`);
const { commands }: { commands(actions: object): Command[] } = await import(`${shell}commands.ts`);

// As the page's main.ts does.
onChange(renderLibrary);

const paper = (id: number, key: string, more: Partial<PaperRow> = {}): PaperRow => ({
  id,
  key,
  title: null,
  author: null,
  authors: '',
  year: null,
  source: null,
  identifier: null,
  tags: [],
  collections: [],
  added: id,
  path: `/library/Papers/${key}/${key}.pdf`,
  name: `${key}.pdf`,
  identified: true,
  page: null,
  bookmarks: 0,
  highlights: 0,
  note: false,
  read: null,
  status: null,
  ...more,
});
const papers = (): PaperRow[] => [
  paper(1, 'later', { status: 'to-read', read: 100 }),
  paper(2, 'lamport78', {
    title: 'Time, Clocks',
    author: 'Lamport',
    authors: 'Lamport, Leslie',
    year: '1978',
    page: 4,
    read: 300,
    highlights: 1,
    collections: [7],
    tags: ['clocks'],
  }),
  paper(3, 'done', { page: 12, status: 'finished', read: 200, note: true }),
  paper(4, 'untouched', { identifier: 'arXiv:2101.00001' }),
  paper(5, 'cited', { path: null, name: null }),
];
const send = async (rows: PaperRow[], more: Partial<PaperList> = {}) => {
  paperList({ papers: rows, collections: [{ id: 7, name: 'Systems' }], folder: '/library', problem: null, ...more });
  await settleDOM();
};

const rows = () =>
  [...document.querySelectorAll<HTMLElement>('#library .row.library-item')].sort(
    (a, b) => Number(a.dataset.index) - Number(b.dataset.index),
  );
const titles = () => rows().map(row => (row.querySelector('.title') ?? row.querySelector('.label'))!.textContent);
const row = (title: string) => rows()[titles().indexOf(title)];
const press = (element: Element, detail: number) =>
  element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail }));
const view = (name: string) => document.querySelector<HTMLButtonElement>(`.library-collection[data-view="${name}"]`)!;
const count = (name: string) => view(name).querySelector('.count')!.textContent;
const details = () => document.querySelector<HTMLElement>('.library-detail')!;
const field = (name: string) => details().querySelector<HTMLElement>(`[data-detail="${name}"]`)!;
const act = (label: string) =>
  [...details().querySelectorAll('button')].find(button => button.textContent === label)!.click();
const type = (element: Element, key: string) =>
  element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const key = (name: string) => type(document.querySelector('#library .rows')!, name);
const menu = () => [...document.querySelectorAll<HTMLElement>('.context-menu [role=menuitem]')];
const choose = (label: string) =>
  menu()
    .find(item => item.textContent === label)!
    .click();

test('the tab lists the library, added last first, and each view holds its papers', async () => {
  openLibrary('all');
  const kinds = posted.map(message => message.kind);
  for (const kind of ['paper-list', 'paper-highlights', 'card-notes', 'library-shown']) assert.ok(kinds.includes(kind));
  await send(papers());
  assert.deepEqual(titles(), ['cited', 'untouched', 'done', 'Time, Clocks', 'later']);
  assert.deepEqual(
    ['all', 'reading', 'to-read', 'finished', 'notes', 'unsorted', 'collection:7', 'tag:clocks'].map(count),
    ['5', '1', '1', '1', '1', '4', '1', '1'],
  );
  assert.equal(row('cited').querySelector('.progress')!.textContent, 'No PDF');
  // Reading is what is under way: a finished paper is not.
  view('reading').click();
  assert.deepEqual(titles(), ['Time, Clocks']);
  // PDFs dropped while a collection is open go into it, so the host knows which one is.
  view('collection:7').click();
  assert.deepEqual(titles(), ['Time, Clocks']);
  assert.deepEqual(posted.at(-1), { kind: 'paper-view', collection: 7 });
  view('all').click();
  assert.deepEqual(posted.at(-1), { kind: 'paper-view', collection: null });
});

test('one click or an arrow key selects a paper and shows its details; two clicks or Return open it', () => {
  posted.length = 0;
  press(row('untouched'), 1);
  assert.ok(row('untouched').classList.contains('selected'));
  assert.equal(field('identifier').textContent, 'arXiv:2101.00001');
  assert.deepEqual(posted, [], 'selecting opens nothing');
  key('ArrowDown');
  assert.ok(row('done').classList.contains('selected'));
  key('Enter');
  assert.deepEqual(posted.at(-1), { kind: 'open-file', path: '/library/Papers/done/done.pdf' });
  press(row('Time, Clocks'), 1);
  press(row('Time, Clocks'), 2);
  assert.deepEqual(posted.at(-1), { kind: 'open-file', path: '/library/Papers/lamport78/lamport78.pdf' });
  // One the library knows only from a .bib file asks for its PDF.
  press(row('cited'), 2);
  assert.deepEqual(posted.at(-1), { kind: 'paper-attach', id: 5 });
});

test('a heading sorts by its column, and again the other way; blanks stay last', () => {
  const sort = (column: string) =>
    document.querySelector<HTMLButtonElement>(`.library-columns [data-column="${column}"]`)!.click();
  sort('title');
  assert.deepEqual(titles(), ['cited', 'done', 'later', 'Time, Clocks', 'untouched']);
  sort('title');
  assert.deepEqual(titles(), ['untouched', 'Time, Clocks', 'later', 'done', 'cited']);
  sort('read');
  sort('read');
  assert.deepEqual(titles(), ['later', 'done', 'Time, Clocks', 'cited', 'untouched']);
  sort('added');
});

test('search narrows the list by any word of the details, and Escape clears it', () => {
  const search = document.querySelector<HTMLInputElement>('.library-search')!;
  search.value = 'leslie 1978 clocks';
  search.dispatchEvent(new window.Event('input'));
  assert.deepEqual(titles(), ['Time, Clocks']);
  search.value = 'nothing like this';
  search.dispatchEvent(new window.Event('input'));
  assert.equal(document.querySelector('.library-empty')!.textContent, 'Nothing matches.');
  type(search, 'Escape');
  assert.equal(titles().length, 5);
});

test('a detail is kept when Return is pressed or the keyboard leaves it, and Escape puts it back', async () => {
  press(row('untouched'), 1);
  posted.length = 0;
  const title = field('title');
  title.focus();
  title.textContent = '  A  Better Title ';
  type(title, 'Enter');
  assert.deepEqual(posted, [{ kind: 'paper-edit', id: 4, detail: 'title', value: 'A Better Title' }]);
  await send(papers().map(row => (row.id === 4 ? { ...row, title: 'A Better Title' } : row)));
  assert.ok(row('A Better Title'));
  // Leaving it unchanged asks for nothing.
  posted.length = 0;
  field('title').focus();
  field('title').blur();
  field('title').focus();
  field('title').textContent = 'A Mistake';
  type(field('title'), 'Escape');
  assert.equal(field('title').textContent, 'A Better Title');
  assert.deepEqual(posted, []);

  // The list coming again while something is typed leaves the field, and what is in it, alone.
  const authors = field('authors');
  authors.focus();
  authors.textContent = 'Doe, Ja';
  await send(papers().map(row => (row.id === 4 ? { ...row, title: 'A Better Title', page: 2 } : row)));
  assert.equal(field('authors'), authors);
  assert.equal(document.activeElement, authors);
  assert.equal(authors.textContent, 'Doe, Ja');
  type(authors, 'Escape');
  await send(papers());
});

test('the details act on the paper: its status, its note, its tags, citing it', async () => {
  press(row('untouched'), 1);
  const path = '/library/Papers/untouched/untouched.pdf';
  act('To Read');
  assert.deepEqual(posted.at(-1), { kind: 'paper-status', path, status: 'to-read' });
  await settleDOM();
  // It shows at once, and pressing it again takes the paper off the list.
  assert.equal(row('untouched').querySelector('.progress')!.textContent, 'To Read');
  assert.equal(count('to-read'), '2');
  act('To Read');
  assert.deepEqual(posted.at(-1), { kind: 'paper-status', path, status: null });
  act('New Note');
  assert.deepEqual(posted.at(-1), { kind: 'paper-open-note', path });
  act('Cite');
  assert.deepEqual(posted.at(-1), { kind: 'paper-cite', key: 'untouched' });
  act('Look Up Details');
  assert.deepEqual(posted.at(-1), { kind: 'paper-look-up', id: 4, identifier: 'arXiv:2101.00001' });

  const tag = document.querySelector<HTMLInputElement>('.library-tag-field')!;
  tag.focus();
  tag.value = 'to discuss';
  type(tag, 'Enter');
  assert.deepEqual(posted.at(-1), { kind: 'paper-tags', id: 4, tags: ['to discuss'] });
  await settleDOM();
  assert.equal(count('tag:to discuss'), '1');
  assert.equal(document.activeElement, tag, 'the next tag can be typed at once');
  details().querySelector<HTMLButtonElement>('[aria-label="Remove to discuss"]')!.click();
  assert.deepEqual(posted.at(-1), { kind: 'paper-tags', id: 4, tags: [] });
  await settleDOM();

  // The right-click menu offers only what changes something.
  row('later').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 1, clientY: 1 }));
  const items = menu().map(item => item.textContent);
  assert.ok(!items.includes('Add to Reading List') && !items.includes('Remove from Collection'));
  assert.ok(items.includes('Mark as Finished') && items.includes('Remove from Reading List'));
  choose('Remove from Library…');
  assert.deepEqual(posted.at(-1), { kind: 'paper-remove', id: 1, title: 'later' });
});

test('collections are made, renamed and filled where they are listed', async () => {
  document.querySelector<HTMLButtonElement>('.library-nav h2 .icon-button')!.click();
  const name = () => document.querySelector<HTMLInputElement>('.library-name')!;
  name().value = 'Proofs';
  type(name(), 'Enter');
  assert.deepEqual(posted.at(-1), { kind: 'paper-collection', action: 'add', name: 'Proofs' });
  assert.equal(name(), null);

  const right = (element: Element) =>
    element.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 1, clientY: 1 }));
  right(view('collection:7'));
  choose('Rename…');
  assert.equal(name().value, 'Systems');
  // Escape leaves it as it was.
  posted.length = 0;
  name().value = 'Nothing';
  type(name(), 'Escape');
  assert.deepEqual(posted, []);
  right(view('collection:7'));
  choose('Delete Collection');
  assert.deepEqual(posted.at(-1), { kind: 'paper-collection', action: 'remove', collection: 7 });

  // From a paper's details, the menu puts it in one; the chip takes it out again.
  press(row('untouched'), 1);
  act('Add to Collection');
  choose('Systems');
  assert.deepEqual(posted.at(-1), { kind: 'paper-collection', action: 'place', id: 4, collection: 7, inside: true });
  await settleDOM();
  assert.equal(count('collection:7'), '2');
  // A paper dragged there is put in too; a file or some text is not.
  const drop = (data: Record<string, string>) => {
    const event = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { types: Object.keys(data), getData: (type: string) => data[type] ?? '' } });
    view('collection:7').dispatchEvent(event);
  };
  posted.length = 0;
  drop({ 'text/plain': '3' });
  assert.deepEqual(posted, []);
  drop({ 'application/x-lino-paper': '3' });
  assert.deepEqual(posted, [{ kind: 'paper-collection', action: 'place', id: 3, collection: 7, inside: true }]);
  await send(papers());
});

test('a paper is added by its identifier, and selected once it is listed', async () => {
  addByIdentifier();
  const line = document.querySelector<HTMLElement>('.library-finder')!;
  const input = line.querySelector('input')!;
  assert.equal(line.hidden, false);
  input.value = '10.1/none';
  type(input, 'Enter');
  assert.deepEqual(posted.at(-1), { kind: 'paper-add-identifier', identifier: '10.1/none', collection: null });
  assert.equal(input.readOnly, true);
  // What was typed stays, to be put right, with why nothing was found.
  paperNotFound('not-found');
  assert.equal(input.value, '10.1/none');
  assert.match(line.textContent!, /doi\.org does not know this identifier/);
  showPaper(6);
  assert.equal(line.hidden, true);
  await send([...papers(), paper(6, 'found', { title: 'Found' })]);
  assert.ok(row('Found').classList.contains('selected'));
  await send(papers());
});

test('highlights are listed under their paper, and open its PDF at their page', () => {
  const mark = (of: PaperRow, id: string, page: number, comment: string | null = null) => ({
    path: of.path!,
    entry: { id: of.id, key: of.key, title: of.title, author: of.author, year: of.year },
    id,
    page,
    text: `passage ${id}`,
    comment,
  });
  const [, time, done] = papers();
  highlightList({ highlights: [mark(done, 'a', 1), mark(time, 'b', 2, 'key idea')] });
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
  assert.deepEqual(posted.at(-1), { kind: 'paper-open-page', path: time.path, page: 2 });
});

test('notes with cards due come first and open with their review started', () => {
  const note = (relative: string, text: string) => ({ path: `/notes/${relative}`, relative, name: relative, text });
  cardNotes({ notes: [note('German.md', 'later'), note('Cells.md', 'due')], truncated: false });
  view('review').click();
  assert.deepEqual(titles(), ['Cells', 'German']);
  assert.equal(count('review'), '2');
  act('Review Cards');
  assert.deepEqual(posted.at(-1), { kind: 'open-review', path: '/notes/Cells.md' });
  press(row('German'), 2);
  assert.deepEqual(posted.at(-1), { kind: 'open-file', path: '/notes/German.md' });
});

test('an empty library says how to fill it, and one that cannot be read says why', async () => {
  openLibrary('all');
  await send([], { collections: [], folder: null });
  const empty = () => document.querySelector<HTMLElement>('.library-empty')!;
  assert.match(empty().textContent!, /^Drop PDFs here\./);
  [...empty().querySelectorAll('button')].find(button => button.textContent === 'Add PDFs…')!.click();
  assert.deepEqual(posted.at(-1), { kind: 'paper-add-files', collection: null });

  await send([], { collections: [], problem: 'The library is not where it was.' });
  assert.match(empty().textContent!, /^The library is not where it was\./);
  const add = [...document.querySelectorAll<HTMLButtonElement>('.library-main header .button')].at(-1)!;
  assert.equal(add.hidden, true, 'nothing is added to a library that cannot be read');
  [...empty().querySelectorAll('button')].find(button => button.textContent === 'Choose Folder…')!.click();
  assert.deepEqual(posted.at(-1), { kind: 'library', action: 'change' });

  // Quick Open offers what works in this tab.
  const offered = commands({}).map(command => command.id);
  for (const id of ['show-highlights', 'find', 'add-pdfs', 'import-bibliography', 'new-collection'])
    assert.ok(offered.includes(id), id);
  for (const editing of ['save', 'undo', 'export-pdf', 'toggle-inspector']) assert.ok(!offered.includes(editing));
});
