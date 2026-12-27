// The Papers window's page: collections on the left, the chosen one's papers (or
// highlights, or notes with flashcards) as a list in the middle, and the selected item
// with what can be done with it on the right. One click selects, two open. Papers open in
// the window documents are in, so the library stays beside them (decision 0026).
import type { HighlightRow } from '@lino/protocol/generated/HighlightRow';
import type { PaperRow } from '@lino/protocol/generated/PaperRow';
import type { ReadingStatus } from '@lino/protocol/generated/ReadingStatus';
import { showMenu, type MenuItem } from './context.ts';
import { t } from './i18n.ts';
import { icon, kindMark } from './icons.ts';
import {
  dragsQuotation,
  highlightCopies,
  highlightMenu,
  highlightsDrawn,
  highlightsMatching,
  highlightsOf,
  listedHighlights,
  openHighlight,
  passage,
  relistHighlights,
} from './highlights.ts';
import {
  citing,
  listedPapers,
  noteLabel,
  openPaper,
  openPaperNote,
  paperCollections,
  paperIdentity,
  paperMenu,
  paperProgress,
  papersDrawn,
  papersIn,
  papersUnread,
  paperTitle,
  relistPapers,
  setPaperStatus,
  type PaperCollection,
} from './papers.ts';
import {
  cardsDueCount,
  listedNotes,
  notesMatching,
  noteTitle,
  openNote,
  relistReview,
  reviewDrawn,
  someNotesUnread,
  type CountedNote,
} from './review.ts';
import { searchBox } from './controls.ts';
import { folderFoot } from './folder-foot.ts';
import { rowHeight, RowList, type Row } from './rows.ts';
import { baseName, changed, post, state, values } from './state.ts';

type View = PaperCollection | 'highlights' | 'review';
type Column = 'title' | 'author' | 'year' | 'progress' | 'highlights' | 'read';

/** One thing the middle list shows: what it is, how it opens, and its details. */
interface Item {
  key: string;
  render(element: HTMLElement): void;
  open(): void;
  menu: () => MenuItem[];
  details: () => HTMLElement[];
  /** A paper's heading above its highlights: passed over by the arrow keys. */
  heading?: boolean;
}

let view: View = 'all';
let query = '';
/** Recently read first, until a column's heading is pressed. */
let sort: { column: Column; descending: boolean } = { column: 'read', descending: true };
/** The selected item's key in each view, so coming back finds it again. */
const selected = new Map<View, string>();
let items: Item[] = [];

const element = document.createElement('div');
element.id = 'library';
const nav = document.createElement('nav');
nav.className = 'library-nav';
const main = document.createElement('section');
main.className = 'library-main';
const details = document.createElement('aside');
details.className = 'library-details';
const heading = document.createElement('h1');
const search = document.createElement('input');
search.className = 'library-search';
const columns = document.createElement('div');
columns.className = 'library-columns';
const note = document.createElement('p');
note.className = 'library-note';
const empty = document.createElement('div');
empty.className = 'library-empty';
const list = new RowList();
list.element.tabIndex = 0;
list.element.setAttribute('role', 'listbox');
{
  const bar = document.createElement('header');
  bar.dataset.drag = heading.dataset.drag = '';
  bar.append(heading, searchBox(search));
  main.append(bar, columns, list.element, empty, note);
  element.append(nav, main, details);
}

const views: readonly string[] = [...paperCollections, 'highlights', 'review'];
const papersShown = (which: View): which is PaperCollection => which !== 'highlights' && which !== 'review';
const viewTitle = (which: View): string =>
  ({
    all: t('sidebar.allPapers', 'All Papers'),
    reading: t('reading.filterReading', 'Reading'),
    'to-read': t('reading.toRead', 'To Read'),
    finished: t('reading.finished', 'Finished'),
    notes: t('library.withNotes', 'With Notes'),
    missing: t('reading.filterMissing', 'Not in References'),
    highlights: t('library.highlights', 'Highlights'),
    review: t('library.review', 'Review'),
  })[which];

/** The host shows the window, or a window already open at another view. */
export function openLibrary(next: string): void {
  state.library = true;
  document.body.classList.add('library');
  if (!element.isConnected) document.getElementById('app')!.append(element);
  if (views.includes(next)) choose(next as View);
  relist();
  changed();
  post({ kind: 'library-shown' });
}

function choose(next: View): void {
  if (view !== next) query = '';
  view = next;
}

export const focusLibrary = (): void => list.element.focus();
export function findInLibrary(): void {
  search.focus();
  search.select();
}

function relist(): void {
  relistPapers();
  relistHighlights();
  relistReview();
}

let relistTimer: ReturnType<typeof setTimeout> | undefined;
/** A file or a reading state in the folder changed. A run of saves is read once, after it. */
export function libraryChanged(): void {
  clearTimeout(relistTimer);
  relistTimer = setTimeout(() => {
    relist();
    renderLibrary();
  }, 400);
}

export function renderLibrary(): void {
  papersDrawn(renderLibrary);
  highlightsDrawn(renderLibrary);
  reviewDrawn(renderLibrary);
  renderNav();
  heading.textContent = viewTitle(view);
  search.placeholder = t('workspace.quickSearch', 'Search');
  search.setAttribute('aria-label', search.placeholder);
  if (search.value !== query) search.value = query;
  items = viewItems();
  main.dataset.view = papersShown(view) ? 'papers' : view;
  if (!items.some(item => item.key === selected.get(view) && !item.heading)) {
    const first = items.find(item => !item.heading);
    if (first) selected.set(view, first.key);
  }
  renderColumns();
  list.element.setAttribute('aria-label', viewTitle(view));
  // Shown before its rows are set, which fill the height it has.
  list.element.hidden = !items.length;
  empty.hidden = !!items.length;
  list.set(items.map(itemRow), tableRow());
  if (!items.length) renderEmpty();
  // What a command did, for a moment; else what is still being worked out.
  note.textContent = state.notice || viewNote();
  note.hidden = !note.textContent;
  renderDetails();
}

const tableRow = () => rowHeight('--table-row');

function button(label: string, run: () => void, className = 'button'): HTMLButtonElement {
  const made = document.createElement('button');
  made.className = className;
  made.textContent = label;
  made.addEventListener('click', run);
  return made;
}

function text(tag: string, className: string, content: string): HTMLElement {
  const made = document.createElement(tag);
  made.className = className;
  made.textContent = content;
  return made;
}

function renderNav(): void {
  const bar = document.createElement('header');
  bar.dataset.drag = '';
  const body = document.createElement('div');
  body.className = 'library-collections';
  const collection = (which: View, symbol: string | null, count: number | null) => {
    const row = document.createElement('button');
    row.className = 'action library-collection';
    row.dataset.view = which;
    row.setAttribute('aria-current', String(view === which));
    row.innerHTML = `<i class="lead">${symbol ?? `<span class="dot ${which}"></span>`}</i><span class="label"></span><span class="count"></span>`;
    row.querySelector('.label')!.textContent = viewTitle(which);
    // A count says something is there; an empty collection says so by having none.
    row.querySelector('.count')!.textContent = count ? count.toLocaleString() : '';
    row.addEventListener('click', () => {
      choose(which);
      renderLibrary();
      focusLibrary();
    });
    return row;
  };
  const papers = (which: PaperCollection, symbol: string | null) => collection(which, symbol, papersIn(which).length);
  body.append(
    text('h2', '', t('reading.papers', 'Papers')),
    papers('all', kindMark('pdf')),
    papers('reading', null),
    papers('to-read', null),
    papers('finished', null),
    papers('notes', icon('pen')),
    papers('missing', null),
    text('h2', '', t('library.study', 'Study')),
    collection('highlights', icon('highlight'), listedHighlights()?.highlights.length ?? null),
    collection('review', icon('cards'), cardsDueCount()),
    text('h2', '', t('library.references', 'References')),
  );
  // My References is a .bib document: it opens as one, beside the papers.
  const references = document.createElement('button');
  references.className = 'action library-collection';
  references.innerHTML = `<i class="lead">${kindMark('references')}</i><span class="label"></span>`;
  references.querySelector('.label')!.textContent = t('library.title', 'My References');
  references.title = listedPapers()?.library ?? '';
  references.addEventListener('click', () => post({ kind: 'menu', id: 'my-library' }));
  body.append(references);
  const foot = folderFoot(folder => {
    const box = folder.getBoundingClientRect();
    showMenu(
      [
        ...(state.navigation?.values.locations ?? [])
          .filter(location => location !== state.root)
          .map(location => ({
            label: baseName(location),
            run: () => post({ kind: 'switch-folder', root: location }),
          })),
        {
          label: t('workspace.openFolder', 'Open Folder…'),
          run: () => post({ kind: 'choose-folder' }),
          rule: true,
        },
      ],
      box.left,
      box.top,
    );
  });
  nav.replaceChildren(bar, body, foot);
}

function sortValue(paper: PaperRow, column: Column): string | number {
  switch (column) {
    case 'title':
      return paperTitle(paper);
    case 'author':
      return paper.entry?.author ?? '';
    case 'year':
      return paper.entry?.year ?? '';
    case 'progress':
      // Under way, then waiting, then done; a paper not started comes last.
      return paper.status === 'to-read' ? 2 : paper.status === 'finished' ? 1 : paper.page === null ? 0 : 3;
    case 'highlights':
      return paper.highlights;
    case 'read':
      return paper.read ?? 0;
  }
}

function inOrder(a: PaperRow, b: PaperRow): number {
  const [x, y] = [sortValue(a, sort.column), sortValue(b, sort.column)];
  // A paper with nothing in the column goes last whichever way it is sorted.
  if (!x !== !y) return x ? -1 : 1;
  const order =
    typeof x === 'number' && typeof y === 'number'
      ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true });
  return (sort.descending ? -order : order) || paperTitle(a).localeCompare(paperTitle(b), undefined, { numeric: true });
}

function viewItems(): Item[] {
  if (papersShown(view)) return papersIn(view, query).sort(inOrder).map(paperItem);
  if (view === 'review') return notesMatching(query).map(noteItem);
  const shown = highlightsMatching(query);
  const counts = new Map<string, number>();
  for (const row of shown) counts.set(row.path, (counts.get(row.path) ?? 0) + 1);
  return shown.flatMap((row, index) => [
    ...(shown[index - 1]?.path === row.path ? [] : [highlightedPaper(row, counts.get(row.path) ?? 0)]),
    highlightItem(row),
  ]);
}

function itemRow(item: Item, index: number): Row {
  return {
    key: item.key,
    opens: item.heading,
    render(row) {
      item.render(row);
      if (item.heading) return row.classList.add('library-heading');
      const chosen = item.key === selected.get(view);
      row.id = `library-item-${index}`;
      row.classList.add('library-item');
      row.classList.toggle('selected', chosen);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(chosen));
      if (chosen) list.element.setAttribute('aria-activedescendant', row.id);
    },
    activate(event) {
      if (!item.heading) select(item.key);
      if (event.detail === 2) item.open();
    },
    menu(event) {
      if (!item.heading) select(item.key);
      showMenu(item.menu(), event.clientX, event.clientY);
    },
  };
}

function select(key: string): void {
  selected.set(view, key);
  renderLibrary();
}

const columnTitles = (): [Column, string][] => [
  ['title', t('library.columnTitle', 'Title')],
  ['author', t('library.columnAuthor', 'Author')],
  ['year', t('library.columnYear', 'Year')],
  ['progress', t('library.columnStatus', 'Status')],
  ['highlights', t('library.highlights', 'Highlights')],
  ['read', t('library.lastRead', 'Last Read')],
];

function renderColumns(): void {
  columns.hidden = !papersShown(view) || !items.length;
  if (columns.hidden) return;
  columns.replaceChildren(
    ...columnTitles().map(([column, title]) => {
      const chosen = sort.column === column;
      const head = button(
        title,
        () => {
          // Numbers and dates start from the most; names from A.
          const most = column !== 'title' && column !== 'author';
          sort = { column, descending: chosen ? !sort.descending : most };
          renderLibrary();
        },
        `cell ${column}`,
      );
      head.dataset.column = column;
      if (chosen) {
        head.dataset.sorted = sort.descending ? 'descending' : 'ascending';
        head.insertAdjacentHTML('beforeend', icon('chevronDown', 11));
      }
      return head;
    }),
  );
}

/** When it was last read, in the interface language: the day, with its year when another. */
function lastRead(paper: PaperRow): string {
  if (!paper.read) return '';
  const day = new Date(paper.read * 1000);
  const year = day.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  const language = values()?.language;
  return day.toLocaleDateString(language && language !== 'system' ? language : undefined, {
    month: 'short',
    day: 'numeric',
    year,
  });
}

function paperItem(paper: PaperRow): Item {
  return {
    key: paper.path,
    render(row) {
      row.classList.add('paper-item');
      const cells: Record<Column, string> = {
        title: paperTitle(paper),
        author: paper.entry?.author ?? '',
        year: paper.entry?.year ?? '',
        progress: paperProgress(paper),
        highlights: paper.highlights ? paper.highlights.toLocaleString() : '',
        read: lastRead(paper),
      };
      row.append(...columnTitles().map(([column]) => text('span', `cell ${column}`, cells[column])));
      row.title = paper.folder ? `${paper.folder}/${paper.name}` : paper.name;
    },
    open: () => openPaper(paper),
    menu: () => paperMenu(paper),
    details: () => paperDetails(paper),
  };
}

function highlightedPaper(row: HighlightRow, count: number): Item {
  const open = () => post({ kind: 'open-file', path: row.path });
  return {
    key: `paper:${row.path}`,
    heading: true,
    render(element) {
      element.append(text('span', 'label', paperTitle(row)), text('span', 'count', count.toLocaleString()));
      element.title = row.name;
    },
    open,
    menu: () => [{ label: t('reading.open', 'Open'), run: open }],
    details: () => [],
  };
}

function highlightItem(row: HighlightRow): Item {
  return {
    key: `${row.path}#${row.id}`,
    render(element) {
      element.classList.add('highlight-item');
      element.append(
        text('span', 'mark', ''),
        text('span', 'label', passage(row)),
        text('span', 'count', t('reading.page', 'Page %@', row.page)),
      );
      dragsQuotation(element, row);
    },
    open: () => openHighlight(row),
    menu: () => highlightMenu(row),
    details: () => {
      const quote = text('blockquote', '', row.text.trim());
      dragsQuotation(quote, row);
      return [
        quote,
        ...(row.comment ? [text('p', 'comment', row.comment)] : []),
        text('p', 'byline', `${paperTitle(row)}, ${t('reading.page', 'Page %@', row.page)}`),
        actions([{ label: t('reading.open', 'Open'), run: () => openHighlight(row) }, ...highlightCopies(row)]),
      ];
    },
  };
}

function noteItem(counted: CountedNote): Item {
  return {
    key: counted.path,
    render(row) {
      row.classList.add('note-item');
      row.classList.toggle('done', !counted.due);
      row.append(
        text('span', 'dot', ''),
        text('span', 'label', noteTitle(counted)),
        text(
          'span',
          'count',
          counted.due ? t('library.cardsDue', '%ld due', counted.due.toLocaleString()) : counted.total.toLocaleString(),
        ),
      );
      row.title = counted.relative;
    },
    open: () => openNote(counted),
    menu: () => [{ label: openLabel(counted), run: () => openNote(counted) }],
    details: () => [
      text('h2', '', noteTitle(counted)),
      text(
        'p',
        'byline',
        t(
          'library.cardsInNote',
          '%1$ld cards, %2$ld due today',
          counted.total.toLocaleString(),
          counted.due.toLocaleString(),
        ),
      ),
      actions([{ label: openLabel(counted), run: () => openNote(counted) }]),
      facts([[t('library.file', 'File'), counted.relative]]),
    ],
  };
}

const openLabel = (counted: CountedNote): string =>
  counted.due ? t('library.reviewCards', 'Review Cards') : t('reading.open', 'Open');

function actions(offered: MenuItem[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'library-actions';
  row.append(...offered.map(item => button(item.label, item.run)));
  return row;
}

function facts(entries: [string, string | HTMLElement][]): HTMLElement {
  const table = document.createElement('dl');
  for (const [name, value] of entries) {
    if (!value) continue;
    const about = document.createElement('dd');
    about.append(value);
    table.append(text('dt', '', name), about);
  }
  return table;
}

/** To Read and Finished, as two buttons that press in; pressing one again clears it. */
function statusChoice(paper: PaperRow): HTMLElement {
  const choice = document.createElement('div');
  choice.className = 'library-status';
  for (const [status, label] of [
    ['to-read', t('reading.toRead', 'To Read')],
    ['finished', t('reading.finished', 'Finished')],
  ] as [ReadingStatus, string][]) {
    const chosen = paper.status === status;
    const option = button(label, () => setPaperStatus(paper, chosen ? null : status), 'button small');
    option.dataset.status = status;
    option.setAttribute('aria-pressed', String(chosen));
    choice.append(option);
  }
  return choice;
}

function paperDetails(paper: PaperRow): HTMLElement[] {
  const entry = paper.entry;
  const who = [entry?.author, entry?.year].filter(Boolean).join(', ');
  const marked = highlightsOf(paper.path);
  const [cite, copyKey] = citing(paper);
  // Copy Key sits with the key it copies.
  const reference = document.createElement('span');
  reference.append(paperIdentity(paper));
  if (copyKey) reference.append(button(copyKey.label, copyKey.run, 'link-button library-link'));
  return [
    text('h2', '', paperTitle(paper)),
    ...(who ? [text('p', 'byline', who)] : []),
    actions([
      { label: t('reading.open', 'Open'), run: () => openPaper(paper) },
      { label: noteLabel(paper), run: () => openPaperNote(paper) },
      ...(cite ? [cite] : []),
    ]),
    facts([
      [t('library.columnStatus', 'Status'), statusChoice(paper)],
      [t('library.stoppedAt', 'Stopped at'), paper.page === null ? '' : t('reading.page', 'Page %@', paper.page)],
      [t('library.lastRead', 'Last Read'), lastRead(paper)],
      [t('library.reference', 'Reference'), reference],
      [t('library.file', 'File'), paper.folder ? `${paper.folder}/${paper.name}` : paper.name],
    ]),
    ...(marked.length ? [text('h3', '', t('library.highlights', 'Highlights')), ...marked.map(markedPassage)] : []),
  ];
}

/** A highlight under its paper's details: a click opens the PDF there. */
function markedPassage(row: HighlightRow): HTMLElement {
  const made = button('', () => openHighlight(row), 'library-passage');
  made.append(text('span', 'passage', passage(row)), text('span', 'count', t('reading.page', 'Page %@', row.page)));
  if (row.comment) made.append(text('span', 'comment', row.comment));
  dragsQuotation(made, row);
  made.addEventListener('contextmenu', event => {
    event.preventDefault();
    showMenu(highlightMenu(row), event.clientX, event.clientY);
  });
  return made;
}

let detailed = '';
function renderDetails(): void {
  const item = items.find(item => item.key === selected.get(view) && !item.heading);
  const bar = document.createElement('header');
  bar.dataset.drag = '';
  const body = document.createElement('div');
  body.className = 'library-detail';
  body.append(...(item?.details() ?? []));
  // Drawn again for the same item, as when its status changes, it stays where it was.
  const key = item?.key ?? '';
  const top = key === detailed ? (details.querySelector('.library-detail')?.scrollTop ?? 0) : 0;
  detailed = key;
  details.replaceChildren(bar, body);
  body.scrollTop = top;
}

/** Said under the list: what is still being read, and what was left out. */
function viewNote(): string {
  const left = papersUnread();
  const lines: string[] = [];
  if (papersShown(view) && left) lines.push(t('reading.identifying', 'Identifying %@ PDFs…', left));
  if (view === 'review' ? someNotesUnread() : listedPapers()?.truncated)
    lines.push(
      view === 'review'
        ? t('library.notesLeftOut', 'Some notes in this folder were not read.')
        : t('reading.truncated', 'Some PDFs in this folder are not listed.'),
    );
  return lines.join(' ');
}

function renderEmpty(): void {
  const [listed, waiting, none] =
    view === 'highlights'
      ? [
          listedHighlights()?.highlights,
          t('library.gathering', 'Gathering highlights…'),
          t('library.noHighlights', 'Highlight text in a PDF and it gathers here.'),
        ]
      : view === 'review'
        ? [
            listedNotes(),
            t('library.counting', 'Counting flashcards…'),
            t('library.noCards', 'Write a card in a note as Term :: definition, and it shows here when it is due.'),
          ]
        : [
            listedPapers()?.papers,
            t('reading.listing', 'Looking for PDFs…'),
            t('reading.noPapers', 'No PDFs in this folder.'),
          ];
  if (!state.root) {
    empty.replaceChildren(
      text('p', '', t('library.noFolder', 'Open a folder to see its papers here.')),
      button(t('workspace.openFolder', 'Open Folder…'), () => post({ kind: 'choose-folder' })),
    );
    return;
  }
  const said = !listed ? waiting : listed.length && query ? t('latex.noMatch', 'Nothing matches.') : none;
  const kept = listed?.length && !query ? t('library.nothingHere', 'Nothing here yet.') : said;
  empty.replaceChildren(text('p', '', kept));
}

search.addEventListener('input', () => {
  query = search.value;
  renderLibrary();
});
search.addEventListener('keydown', event => {
  if (event.key === 'Escape' && query) {
    query = '';
    renderLibrary();
  } else if (event.key === 'Escape' || event.key === 'ArrowDown') {
    event.preventDefault();
    focusLibrary();
  } else if (event.key === 'Enter' && !event.isComposing) openSelected();
});

const openSelected = (): void => items.find(item => item.key === selected.get(view))?.open();

list.element.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Enter') return openSelected();
  const choices = items.filter(item => !item.heading);
  const at = choices.findIndex(item => item.key === selected.get(view));
  const page = Math.max(1, Math.floor(list.element.clientHeight / tableRow()) - 1);
  const steps: Record<string, number> = {
    ArrowUp: at - 1,
    ArrowDown: at + 1,
    PageUp: at - page,
    PageDown: at + page,
    Home: 0,
    End: choices.length - 1,
  };
  const next = choices[Math.max(0, Math.min(choices.length - 1, steps[event.key] ?? -1))];
  if (steps[event.key] === undefined || !next) return;
  event.preventDefault();
  select(next.key);
  list.scrollToRow(items.indexOf(next));
});

// Reading moves on in the other windows; coming back shows where it stands now.
window.addEventListener('focus', () => {
  if (state.library) libraryChanged();
});
