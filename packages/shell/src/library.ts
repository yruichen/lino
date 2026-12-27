// The Papers tab, the literature library: collections and tags on the left, the chosen one's
// papers (or highlights, or notes with flashcards) as a list in the middle, and the selected
// one's details on the right. One click selects, two open, in a tab beside this one. PDFs
// dropped here are copied into the library (decision 0029).
import type { HighlightRow } from '@lino/protocol/generated/HighlightRow';
import type { LookupFailure } from '@lino/protocol/generated/LookupFailure';
import type { PaperRow } from '@lino/protocol/generated/PaperRow';
import { showMenu, type MenuItem } from './context.ts';
import { searchBox, textButton } from './controls.ts';
import {
  dragsQuotation,
  highlightCopies,
  highlightMenu,
  highlightsDrawn,
  highlightsMatching,
  listedHighlights,
  openHighlight,
  passage,
  relistHighlights,
} from './highlights.ts';
import { t } from './i18n.ts';
import { icon, kindMark } from './icons.ts';
import { dayOf, paperDetails, text } from './paper-details.ts';
import {
  collectionOf,
  listedCollections,
  listedPapers,
  listedTags,
  lookupFailure,
  openPaper,
  paperCounts,
  paperMenu,
  paperOf,
  paperProgress,
  papersDrawn,
  papersIn,
  papersUnread,
  paperTitle,
  paperViews,
  placePaper,
  relistPapers,
  type PaperView,
} from './papers.ts';
import { KeptParts, placeChildren } from './place.ts';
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
import { rowHeight, RowList, type Row } from './rows.ts';
import { changed, post, state } from './state.ts';

type View = PaperView | 'highlights' | 'review';
type Column = 'title' | 'author' | 'year' | 'progress' | 'read' | 'added';

/** One thing the middle list shows: what it is, how it opens, and its details. */
interface Item {
  key: string;
  render(element: HTMLElement): void;
  open(): void;
  menu: () => MenuItem[];
  details: () => HTMLElement;
  /** A paper's heading above its highlights: passed over by the arrow keys. */
  heading?: boolean;
}

let view: View = 'all';
let query = '';
/** What was added last comes first, until a column's heading is pressed. */
let sort: { column: Column; descending: boolean } = { column: 'added', descending: true };
/** The selected item's key in each view, so coming back finds it again. */
const selected = new Map<View, string>();
let items: Item[] = [];
/** A collection being named: which one, or a new one, for `paper` when there is one. */
let naming: { collection: number | null; paper?: number } | null = null;
/** A paper just added, to be selected once it is listed. */
let wished: number | null = null;

const element = document.createElement('div');
element.id = 'library';
const page = document.createElement('div');
page.className = 'library-page';
const nav = document.createElement('nav');
nav.className = 'library-nav';
const navParts = new KeptParts();
const main = document.createElement('section');
main.className = 'library-main';
const details = document.createElement('aside');
details.className = 'library-details';
const detailParts = new KeptParts();
const heading = document.createElement('h1');
const search = document.createElement('input');
search.className = 'library-search';
const add = textButton('', () => {
  const { right, bottom } = add.getBoundingClientRect();
  showMenu(addMenu(), right, bottom + 4);
});
const finder = document.createElement('div');
finder.className = 'library-finder';
const identifier = document.createElement('input');
identifier.className = 'field';
identifier.spellcheck = false;
const finding = document.createElement('span');
finding.setAttribute('role', 'status');
finder.append(identifier, finding);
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
  bar.append(heading, searchBox(search), add);
  main.append(bar, finder, columns, list.element, empty, note);
  page.append(nav, main, details);
  element.append(page);
}

const papersShown = (which: View): which is PaperView => which !== 'highlights' && which !== 'review';

function viewTitle(which: View): string {
  switch (which) {
    case 'all':
      return t('sidebar.allPapers', 'All Papers');
    case 'reading':
      return t('reading.filterReading', 'Reading');
    case 'to-read':
      return t('reading.toRead', 'To Read');
    case 'finished':
      return t('reading.finished', 'Finished');
    case 'notes':
      return t('library.withNotes', 'With Notes');
    case 'unsorted':
      return t('library.unsorted', 'Unsorted');
    case 'highlights':
      return t('library.highlights', 'Highlights');
    case 'review':
      return t('library.review', 'Review');
  }
  if (which.startsWith('tag:')) return which.slice('tag:'.length);
  return listedCollections().find(collection => collection.id === collectionOf(which))?.name ?? '';
}

/** Whether there is such a view: a collection or tag may have been removed meanwhile. */
function known(which: string): which is View {
  if ((paperViews as readonly string[]).includes(which) || which === 'highlights' || which === 'review') return true;
  if (which.startsWith('tag:')) return listedTags().includes(which.slice('tag:'.length));
  return listedCollections().some(collection => collection.id === collectionOf(which));
}

/** The host made this tab the Papers tab, or it is one already and shows another view. */
export function openLibrary(next: string): void {
  state.library = true;
  document.body.classList.add('library');
  if (!element.isConnected) document.getElementById('panes')!.append(element);
  if (known(next)) choose(next);
  relist();
  changed();
  post({ kind: 'library-shown' });
}

function choose(next: View): void {
  if (view === next) return;
  query = '';
  view = next;
  // PDFs dropped on an open collection go into it.
  post({ kind: 'paper-view', collection: collectionOf(view) });
}

export const focusLibrary = (): void => list.element.focus();
export function findInLibrary(): void {
  search.focus();
  search.select();
}

/** The host added this paper: selects it, in the view shown if it is there. The list with it
 * may still be on its way. */
export function showPaper(id: number): void {
  wished = id;
  closeFinder();
  renderLibrary();
}

function takeWish(): void {
  const paper = wished === null ? undefined : paperOf(wished);
  if (!paper) return;
  wished = null;
  if (!papersShown(view) || !papersIn(view, query).includes(paper)) {
    query = '';
    if (!papersShown(view) || !papersIn(view).includes(paper)) choose('all');
  }
  selected.set(view, paperKey(paper.id));
  pending = true;
}
/** The selected row is to be scrolled to once the list is drawn. */
let pending = false;

function relist(): void {
  relistPapers();
  relistHighlights();
  relistReview();
}

let relistTimer: ReturnType<typeof setTimeout> | undefined;
/** A paper's reading state, a note or the folder changed. A run of saves is read once, after it. */
export function libraryChanged(): void {
  clearTimeout(relistTimer);
  relistTimer = setTimeout(() => {
    relist();
    renderLibrary();
  }, 400);
}

export function renderLibrary(): void {
  if (!state.library) return;
  papersDrawn(renderLibrary);
  highlightsDrawn(renderLibrary);
  reviewDrawn(renderLibrary);
  if (listedPapers() && !known(view)) choose('all');
  takeWish();
  renderNav();
  heading.textContent = viewTitle(view);
  search.placeholder = t('workspace.quickSearch', 'Search');
  search.setAttribute('aria-label', search.placeholder);
  if (search.value !== query) search.value = query;
  add.textContent = t('navigation.add', 'Add');
  add.hidden = !!listedPapers()?.problem;
  renderFinder();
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
  if (pending && items.length) {
    pending = false;
    list.scrollToRow(items.findIndex(item => item.key === selected.get(view)));
  }
  if (!items.length) renderEmpty();
  note.textContent = viewNote();
  note.hidden = !note.textContent;
  renderDetails();
}

const tableRow = () => rowHeight('--table-row');

export const addFiles = (): void => post({ kind: 'paper-add-files', collection: collectionOf(view) });
export const addFolder = (): void => post({ kind: 'paper-add-folder', collection: collectionOf(view) });
export const importBibliography = (): void => post({ kind: 'paper-import' });
/** Writes the papers of the collection shown, or all of them, to a .bib file. */
export function exportBibliography(collection = collectionOf(view)): void {
  const shown = listedCollections().find(({ id }) => id === collection);
  post({
    kind: 'paper-export',
    collection: shown?.id ?? null,
    name: shown?.name ?? t('reading.papers', 'Papers'),
  });
}

const addMenu = (): MenuItem[] => [
  { label: t('library.addPdfs', 'Add PDFs…'), run: addFiles },
  { label: t('library.addFolder', 'Add PDFs in a Folder…'), run: addFolder },
  { label: t('library.addIdentifier', 'Add by DOI or arXiv…'), run: addByIdentifier },
  { label: t('library.importBib', 'Import .bib File…'), run: importBibliography, rule: true },
  { label: t('library.exportBib', 'Export .bib File…'), run: () => exportBibliography() },
];

/** The line under the title where a DOI or arXiv identifier is typed, and how it went. */
let finderState: 'closed' | 'open' | 'waiting' | LookupFailure = 'closed';
export function addByIdentifier(): void {
  if (finderState === 'closed') finderState = 'open';
  renderFinder();
  identifier.focus();
}
function closeFinder(): void {
  if (finderState === 'closed') return;
  const typing = finder.contains(document.activeElement);
  finderState = 'closed';
  identifier.value = '';
  renderFinder();
  if (typing) focusLibrary();
}
/** The identifier typed was not found; it stays, to be put right. */
export function paperNotFound(reason: LookupFailure): void {
  if (finderState === 'waiting') finderState = reason;
  renderFinder();
}
function renderFinder(): void {
  finder.hidden = finderState === 'closed';
  identifier.placeholder = t('library.identifierHint', 'DOI, arXiv identifier or link');
  identifier.setAttribute('aria-label', identifier.placeholder);
  identifier.readOnly = finderState === 'waiting';
  const failed = finderState !== 'closed' && finderState !== 'open' && finderState !== 'waiting';
  if (failed) identifier.setAttribute('aria-invalid', 'true');
  else identifier.removeAttribute('aria-invalid');
  finding.textContent =
    finderState === 'waiting'
      ? t('library.lookingUp', 'Looking up…')
      : failed
        ? lookupFailure(finderState as LookupFailure)
        : '';
}
identifier.addEventListener('input', () => {
  finderState = 'open';
  renderFinder();
});
identifier.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Escape') closeFinder();
  else if (event.key === 'Enter' && identifier.value.trim() && finderState !== 'waiting') {
    finderState = 'waiting';
    renderFinder();
    post({ kind: 'paper-add-identifier', identifier: identifier.value.trim(), collection: collectionOf(view) });
  } else return;
  event.preventDefault();
});

/** Rows that look the same as before stay in place, so the list keeps where it is scrolled to. */
function renderNav(): void {
  const counts = paperCounts();
  const entry = (which: View, symbol: string, count: number | null) => {
    const row = document.createElement('button');
    row.className = 'action library-collection';
    row.dataset.view = which;
    row.setAttribute('aria-current', String(view === which));
    row.innerHTML = `<i class="lead">${symbol}</i><span class="label"></span><span class="count"></span>`;
    row.querySelector('.label')!.textContent = row.title = viewTitle(which);
    // A count says something is there; an empty view says so by having none.
    row.querySelector('.count')!.textContent = count ? count.toLocaleString() : '';
    row.addEventListener('click', () => {
      choose(which);
      renderLibrary();
      focusLibrary();
    });
    return row;
  };
  const papers = (which: PaperView, symbol: string) =>
    navParts.part(which, entry(which, symbol, counts.get(which) ?? null));
  const dot = (which: string) => `<span class="dot ${which}"></span>`;
  const title = (name: string, label: string) => navParts.part(name, text('h2', '', label));
  const collections = listedCollections();
  const tags = listedTags();
  placeChildren(nav, [
    papers('all', kindMark('pdf')),
    papers('reading', dot('reading')),
    papers('to-read', dot('to-read')),
    papers('finished', dot('finished')),
    papers('notes', icon('pen')),
    // Where the papers not yet put anywhere are, once there is somewhere to put them.
    ...(collections.length ? [papers('unsorted', dot('unsorted'))] : []),
    navParts.part('h-collections', collectionsHeading()),
    ...collections.map(({ id }) =>
      naming?.collection === id
        ? navParts.part(`name-${id}`, nameField(id))
        : navParts.part(
            `collection:${id}`,
            takesPapers(entry(`collection:${id}`, icon('folder'), counts.get(`collection:${id}`) ?? null), id),
          ),
    ),
    ...(naming && naming.collection === null ? [navParts.part('name-new', nameField(null))] : []),
    ...(tags.length ? [title('h-tags', t('library.tags', 'Tags'))] : []),
    ...tags.map(tag => papers(`tag:${tag}`, '<span class="hash">#</span>')),
    title('h-study', t('library.study', 'Study')),
    navParts.part('highlights', entry('highlights', icon('highlight'), listedHighlights()?.highlights.length ?? null)),
    navParts.part('review', entry('review', icon('cards'), cardsDueCount())),
  ]);
}

function collectionsHeading(): HTMLElement {
  const made = text('h2', '', t('library.collections', 'Collections'));
  const more = document.createElement('button');
  more.className = 'icon-button';
  more.title = t('library.newCollection', 'New Collection…');
  more.setAttribute('aria-label', more.title);
  more.innerHTML = icon('plus', 14);
  more.hidden = !!listedPapers()?.problem;
  more.addEventListener('click', () => nameCollection(null));
  made.append(more);
  return made;
}

/** Opens the field a collection is named in: a new one, with `paper` in it, or one there is. */
function nameCollection(collection: number | null, paper?: number): void {
  naming = { collection, paper };
  renderNav();
  const field = nav.querySelector<HTMLInputElement>('.library-name');
  field?.focus();
  field?.select();
  field?.scrollIntoView({ block: 'nearest' });
}
export const newCollection = (): void => nameCollection(null);

function nameField(collection: number | null): HTMLElement {
  const field = document.createElement('input');
  field.className = 'field library-name';
  field.spellcheck = false;
  field.placeholder = t('library.collectionName', 'Collection Name');
  field.setAttribute('aria-label', field.placeholder);
  const was = listedCollections().find(({ id }) => id === collection)?.name ?? '';
  field.value = was;
  const done = (keep: boolean) => {
    if (!naming) return;
    const { paper } = naming;
    const name = field.value.normalize('NFC').trim();
    naming = null;
    if (keep && name && name !== was)
      post(
        collection === null
          ? { kind: 'paper-collection', action: 'add', name, ...(paper === undefined ? {} : { id: paper }) }
          : { kind: 'paper-collection', action: 'rename', collection, name },
      );
    renderNav();
  };
  field.addEventListener('keydown', event => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    done(event.key === 'Enter');
    focusLibrary();
  });
  field.addEventListener('blur', () => done(true));
  return field;
}

/** What a paper being dragged is known by, so nothing else dropped here is taken for one. */
const DRAGGED = 'application/x-lino-paper';
function takesPapers(row: HTMLElement, collection: number): HTMLElement {
  row.addEventListener('contextmenu', event => {
    event.preventDefault();
    showMenu(
      [
        { label: t('navigation.rename', 'Rename…'), run: () => nameCollection(collection) },
        { label: t('library.exportBib', 'Export .bib File…'), run: () => exportBibliography(collection) },
        {
          label: t('library.removeCollection', 'Delete Collection'),
          run: () => post({ kind: 'paper-collection', action: 'remove', collection }),
          rule: true,
        },
      ],
      event.clientX,
      event.clientY,
    );
  });
  const over = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes(DRAGGED)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    row.classList.add('taking');
  };
  row.addEventListener('dragenter', over);
  row.addEventListener('dragover', over);
  row.addEventListener('dragleave', () => row.classList.remove('taking'));
  row.addEventListener('drop', event => {
    row.classList.remove('taking');
    const id = Number(event.dataTransfer?.getData(DRAGGED));
    if (!id) return;
    event.preventDefault();
    placePaper(id, collection, true);
  });
  return row;
}

function sortValue(paper: PaperRow, column: Column): string | number {
  switch (column) {
    case 'title':
      return paperTitle(paper);
    case 'author':
      return paper.author ?? '';
    case 'year':
      return paper.year ?? '';
    case 'progress':
      // Under way, then waiting, then done; a paper not started comes last.
      return paper.status === 'to-read' ? 2 : paper.status === 'finished' ? 1 : paper.page === null ? 0 : 3;
    case 'read':
      return paper.read ?? 0;
    case 'added':
      return paper.added;
  }
}

const names = new Intl.Collator(undefined, { numeric: true });
/** The papers in view, by the chosen column, those alike by title. Choosing one with the
 * arrow keys does not match and sort them all again. */
let ordered: { of: unknown[]; papers: PaperRow[] } | undefined;
function orderedPapers(which: PaperView): PaperRow[] {
  const { column, descending } = sort;
  const of = [listedPapers(), which, query, column, descending];
  if (ordered && of.every((value, index) => value === ordered!.of[index])) return ordered.papers;
  const papers = papersIn(which, query).sort((a, b) => {
    const [x, y] = [sortValue(a, column), sortValue(b, column)];
    // One with nothing in the column goes last whichever way it is sorted.
    if (!x !== !y) return x ? -1 : 1;
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : names.compare(String(x), String(y));
    return (descending ? -order : order) || names.compare(paperTitle(a), paperTitle(b));
  });
  ordered = { of, papers };
  return papers;
}

function viewItems(): Item[] {
  if (papersShown(view)) return orderedPapers(view).map(paperItem);
  if (view === 'review') return notesMatching(query).map(noteItem);
  const shown = highlightsMatching(query);
  const counts = new Map<number, number>();
  for (const { entry } of shown) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  return shown.flatMap((row, index) => [
    ...(shown[index - 1]?.entry.id === row.entry.id ? [] : [highlightedPaper(row, counts.get(row.entry.id) ?? 0)]),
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
  ['read', t('library.lastRead', 'Last Read')],
  ['added', t('library.columnAdded', 'Added')],
];

function renderColumns(): void {
  columns.hidden = !papersShown(view) || !items.length;
  if (columns.hidden) return;
  columns.replaceChildren(
    ...columnTitles().map(([column, title]) => {
      const chosen = sort.column === column;
      const head = document.createElement('button');
      head.className = `cell ${column}`;
      head.textContent = title;
      head.dataset.column = column;
      head.addEventListener('click', () => {
        // Dates and years start from the latest; names from A.
        const latest = column !== 'title' && column !== 'author';
        sort = { column, descending: chosen ? !sort.descending : latest };
        renderLibrary();
      });
      if (chosen) {
        head.dataset.sorted = sort.descending ? 'descending' : 'ascending';
        head.insertAdjacentHTML('beforeend', icon('chevronDown', 11));
      }
      return head;
    }),
  );
}

const paperKey = (id: number): string => `paper:${id}`;
function paperItem(paper: PaperRow): Item {
  return {
    key: paperKey(paper.id),
    render(row) {
      row.classList.add('paper-item');
      row.classList.toggle('bare', !paper.path);
      const cells: Record<Column, string> = {
        title: paperTitle(paper),
        author: paper.author ?? '',
        year: paper.year ?? '',
        progress: paperProgress(paper),
        read: dayOf(paper.read),
        added: dayOf(paper.added),
      };
      row.append(...columnTitles().map(([column]) => text('span', `cell ${column}`, cells[column])));
      row.title = cells.title;
      row.draggable = true;
      row.ondragstart = event => {
        event.dataTransfer?.setData(DRAGGED, String(paper.id));
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      };
    },
    // Read from the list as it is then: a row that looks the same outlasts its paper's changes.
    open: () => openPaper(paperOf(paper.id) ?? paper),
    menu: () => paperMenu(paperOf(paper.id) ?? paper, view),
    details: () => paperDetails(paper, id => nameCollection(null, id)),
  };
}

function highlightedPaper(row: HighlightRow, count: number): Item {
  const open = () => post({ kind: 'open-file', path: row.path });
  return {
    key: `of:${row.entry.id}`,
    heading: true,
    render(element) {
      element.append(text('span', 'label', paperTitle(row.entry)), text('span', 'count', count.toLocaleString()));
    },
    open,
    menu: () => [{ label: t('reading.open', 'Open'), run: open }],
    details: () => document.createElement('div'),
  };
}

function highlightItem(row: HighlightRow): Item {
  return {
    key: `${row.entry.id}#${row.id}`,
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
      return detail(`${row.entry.id}#${row.id}`, [
        quote,
        ...(row.comment ? [text('p', 'comment', row.comment)] : []),
        text('p', 'byline', `${paperTitle(row.entry)}, ${t('reading.page', 'Page %@', row.page)}`),
        actions([{ label: t('reading.open', 'Open'), run: () => openHighlight(row) }, ...highlightCopies(row)]),
      ]);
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
    details: () =>
      detail(counted.path, [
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
        text('p', 'byline', counted.relative),
        actions([{ label: openLabel(counted), run: () => openNote(counted) }]),
      ]),
  };
}

const openLabel = (counted: CountedNote): string =>
  counted.due ? t('library.reviewCards', 'Review Cards') : t('reading.open', 'Open');

function detail(key: string, parts: HTMLElement[]): HTMLElement {
  const body = document.createElement('div');
  body.className = 'library-detail';
  body.dataset.of = key;
  body.append(...parts);
  return detailParts.part('detail', body);
}

function actions(offered: MenuItem[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'library-actions';
  row.append(...offered.map(item => textButton(item.label, item.run)));
  return row;
}

function renderDetails(): void {
  const item = items.find(item => item.key === selected.get(view) && !item.heading);
  placeChildren(details, item ? [item.details()] : []);
}

/** Said under the list: what is still being read, and what was left out. */
function viewNote(): string {
  const left = papersUnread();
  if (papersShown(view) && left) return t('reading.identifying', 'Identifying %@ PDFs…', left);
  if (view === 'review' && someNotesUnread()) return t('library.notesLeftOut', 'Some notes were not read.');
  return '';
}

function renderEmpty(): void {
  const parts = emptyParts();
  empty.replaceChildren(...parts.said.map(line => text('p', '', line)));
  if (parts.offered.length) empty.append(actions(parts.offered));
}

function emptyParts(): { said: string[]; offered: MenuItem[] } {
  const papers = listedPapers();
  if (papers?.problem)
    return {
      said: [papers.problem],
      offered: [
        { label: t('library.locate', 'Choose Folder…'), run: () => post({ kind: 'library', action: 'change' }) },
        { label: t('library.startNew', 'New Library'), run: () => post({ kind: 'library', action: 'new' }) },
      ],
    };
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
        : [papers?.papers, '', ''];
  if (!listed) return { said: [waiting], offered: [] };
  if (query && listed.length) return { said: [t('latex.noMatch', 'Nothing matches.')], offered: [] };
  if (!papersShown(view)) return { said: [none], offered: [] };
  if (!listed.length)
    return {
      said: [
        t(
          'library.empty',
          'Drop PDFs here. Each is copied into your library, and its title, authors and year are filled in from its DOI or arXiv identifier.',
        ),
      ],
      offered: [
        { label: t('library.addPdfs', 'Add PDFs…'), run: addFiles },
        { label: t('library.importBib', 'Import .bib File…'), run: importBibliography },
      ],
    };
  return {
    said: [
      collectionOf(view) === null
        ? t('library.nothingHere', 'Nothing here yet.')
        : t('library.emptyCollection', 'Drag papers onto this collection’s name, or drop PDFs here.'),
    ],
    offered: [],
  };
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

// Reading moves on in other tabs and windows; coming back shows where it stands now.
window.addEventListener('focus', () => {
  if (state.library) libraryChanged();
});
