// The sidebar's Papers page: the PDFs in the open folder, recently read first, with the
// page reading stopped at, highlights, whether a note exists, and My Library's entry
// (decision 0024). PDFs not yet identified are read here one at a time while the page is
// in view, as a reading tab reads its own; the host remembers what each was found to be.
import type { PaperFileIdentity } from '@lino/protocol/generated/PaperFileIdentity';
import type { PaperList } from '@lino/protocol/generated/PaperList';
import type { PaperRow } from '@lino/protocol/generated/PaperRow';
import type { ReadingStatus } from '@lino/protocol/generated/ReadingStatus';
import { showMenu } from './context.ts';
import { t } from './i18n.ts';
import { icon } from './icons.ts';
import { identityAt } from './pdf.ts';
import type { Row } from './rows.ts';
import { post, state } from './state.ts';

export type PaperFilter = 'all' | 'to-read' | 'reading' | 'finished' | 'notes' | 'missing';

/** Undefined until the host has listed the folder; null when it has no folder. */
let list: PaperList | null | undefined;
let listedRoot: string | null | undefined;
let requested = false;
let filter: PaperFilter = 'all';
let query = '';
/** The PDF being read for its identifier, and those waiting. */
let reading: string | undefined;
let waiting: string[] = [];
let rerender: () => void = () => {};
let frame = 0;

const filterInput = document.createElement('input');
filterInput.className = 'sidebar-filter';
filterInput.type = 'search';

function refresh(): void {
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      rerender();
    });
}

/** Whether the page is where the reader can see it: identification runs only then. */
const inView = (): boolean => state.page === 'papers' && !state.collapsed;

/** The page is drawn: lists the folder when it has not been, or changed, and goes on
 * identifying (it stops while the page is out of view). */
export function papersDrawn(again: () => void): void {
  rerender = again;
  if (listedRoot !== state.root) {
    listedRoot = state.root;
    list = undefined;
    waiting = [];
    requested = false;
  }
  if (!requested) {
    requested = true;
    post({ kind: 'paper-list' });
  }
  readNext();
}

/** The sidebar's Library section counts the papers without showing them: lists the
 * folder when it has not been, but reads no PDF for its identifier. */
export function papersCounted(again: () => void): void {
  if (state.page !== 'papers') rerender = again;
  if (listedRoot !== state.root) {
    listedRoot = state.root;
    list = undefined;
    waiting = [];
    requested = false;
  }
  if (!requested && state.root) {
    requested = true;
    post({ kind: 'paper-list' });
  }
}

/** How many papers each of the Library section's rows holds; null until listed. */
export function paperCounts(): Record<'all' | 'reading' | 'to-read' | 'finished', number> | null {
  if (!list) return null;
  const count = (kind: PaperFilter) => list!.papers.filter(paper => passes(paper, kind)).length;
  return {
    all: list.papers.length,
    reading: count('reading'),
    'to-read': count('to-read'),
    finished: count('finished'),
  };
}

/** Shows the papers a Library row stands for, the next time the page is drawn. */
export function choosePaperFilter(next: PaperFilter): void {
  filter = next;
  query = '';
}

/** Lists the folder again the next time the page is drawn: when it is chosen. */
export function relistPapers(): void {
  requested = false;
}

export function paperList(next: PaperList | null): void {
  list = next;
  waiting = (next?.papers ?? []).filter(paper => !paper.identified).map(paper => paper.path);
  refresh();
  readNext();
}

function readNext(): void {
  if (reading || !inView()) return;
  const next = waiting.shift();
  if (!next) return;
  reading = next;
  post({ kind: 'paper-read', path: next });
}

export async function paperFileReady(path: string, url: string): Promise<void> {
  const text = await identityAt(url);
  post({ kind: 'paper-read-text', path, text });
}

export function paperFileIdentified(found: PaperFileIdentity): void {
  const paper = list?.papers.find(row => row.path === found.path);
  if (paper) {
    paper.identified = true;
    paper.identifier = found.identity.identifier;
    paper.entry = found.identity.entry;
  }
  if (reading !== found.path) return refresh();
  reading = undefined;
  refresh();
  // The host writes what it remembered once reading pauses.
  if (!waiting.length || !inView()) post({ kind: 'papers-idle' });
  readNext();
}

/** Puts a paper on the reading list, marks it finished, or takes it off. The row shows
 * it at once; the host keeps it beside the PDF, through the tab reading it if one is. */
export function setPaperStatus(paper: PaperRow, status: ReadingStatus | null): void {
  paper.status = status;
  post({ kind: 'paper-status', path: paper.path, status });
  refresh();
}

/** The host could not keep a paper's status, and said why: show what is kept. */
export function paperStatusFailed(): void {
  requested = true;
  post({ kind: 'paper-list' });
  rerender();
}

/** How many PDFs are still to be read for their identifiers. */
const unread = (): number => (list?.papers ?? []).filter(paper => !paper.identified).length;

function title(paper: PaperRow): string {
  return paper.entry?.title || paper.name.replace(/\.pdf$/i, '');
}

function passes(paper: PaperRow, kind: PaperFilter): boolean {
  switch (kind) {
    case 'to-read':
      if (paper.status !== 'to-read') return false;
      break;
    case 'reading':
      if (paper.status === 'finished') return false;
      if (paper.page === null && paper.bookmarks === 0 && paper.highlights === 0) return false;
      break;
    case 'finished':
      if (paper.status !== 'finished') return false;
      break;
    case 'notes':
      if (!paper.note) return false;
      break;
    case 'missing':
      if (!paper.identified || paper.entry) return false;
      break;
  }
  return true;
}

function matches(paper: PaperRow): boolean {
  if (!passes(paper, filter)) return false;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [
    paper.name,
    paper.folder,
    paper.entry?.title,
    paper.entry?.author,
    paper.entry?.year,
    paper.entry?.key,
    paper.identifier,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.every(word => text.includes(word));
}

/** Recently read first, then by title. */
function order(a: PaperRow, b: PaperRow): number {
  return (b.read ?? 0) - (a.read ?? 0) || title(a).localeCompare(title(b), undefined, { numeric: true });
}

function paperMenu(paper: PaperRow, event: MouseEvent): void {
  const entry = paper.entry;
  showMenu(
    [
      { label: t('reading.open', 'Open'), run: () => post({ kind: 'open-file', path: paper.path }) },
      {
        label: paper.note ? t('reading.openNote', 'Open Note') : t('reading.newNote', 'New Note'),
        run: () => post({ kind: 'paper-open-note', path: paper.path }),
      },
      ...(entry
        ? [
            { label: t('reading.cite', 'Cite'), run: () => post({ kind: 'paper-cite', key: entry.key }) },
            {
              label: t('reading.copyKey', 'Copy Key'),
              run: () => post({ kind: 'paper-copy-key', key: entry.key }),
            },
          ]
        : []),
      ...statusItems(paper),
    ],
    event.clientX,
    event.clientY,
  );
}

/** The reading list, from a paper's menu: each item offered only when it changes something. */
function statusItems(paper: PaperRow): { label: string; run: () => void }[] {
  const items: { label: string; run: () => void }[] = [];
  if (paper.status !== 'to-read')
    items.push({
      label: t('reading.addToList', 'Add to Reading List'),
      run: () => setPaperStatus(paper, 'to-read'),
    });
  if (paper.status !== 'finished')
    items.push({
      label: t('reading.markFinished', 'Mark as Finished'),
      run: () => setPaperStatus(paper, 'finished'),
    });
  if (paper.status)
    items.push({
      label: t('reading.removeFromList', 'Remove from Reading List'),
      run: () => setPaperStatus(paper, null),
    });
  return items;
}

function paperRow(paper: PaperRow): Row {
  return {
    key: paper.path,
    render(element) {
      element.classList.add('paper-row');
      element.innerHTML = `${icon('file', 14)}<span class="label"></span><span class="paper-who"></span><span class="paper-marks"></span>`;
      element.querySelector('.label')!.textContent = title(paper);
      const entry = paper.entry;
      element.querySelector('.paper-who')!.textContent = entry
        ? [entry.author, entry.year].filter(Boolean).join(' ')
        : '';
      const marks: string[] = [];
      if (paper.highlights)
        marks.push(`<span class="paper-highlights"><span class="swatch"></span>${paper.highlights}</span>`);
      if (paper.note) marks.push(icon('pen', 12));
      if (paper.status === 'to-read') marks.push(`<span class="paper-status">${t('reading.toRead', 'To Read')}</span>`);
      else if (paper.status === 'finished') marks.push(icon('check', 12));
      else if (paper.page !== null) marks.push(`<span class="page-number">p. ${paper.page}</span>`);
      element.querySelector('.paper-marks')!.innerHTML = marks.join('');
      const status = !paper.identified
        ? t('reading.notYetRead', 'Not yet identified')
        : entry
          ? `${entry.key}`
          : paper.identifier
            ? t('reading.notInLibraryNamed', '%@ — not in My Library', paper.identifier)
            : t('reading.noIdentifier', 'No DOI or arXiv identifier found');
      element.title = [paper.folder ? `${paper.folder}/${paper.name}` : paper.name, status].join('\n');
      element.classList.toggle('paper-missing', paper.identified && !entry);
    },
    activate: () => post({ kind: 'open-file', path: paper.path }),
    menu: event => paperMenu(paper, event),
  };
}

/** The filter field and the choice of which papers to show. */
export function papersControls(): HTMLElement[] {
  filterInput.placeholder = t('latex.filter', 'Filter');
  filterInput.value = query;
  filterInput.oninput = () => {
    query = filterInput.value;
    rerender();
  };
  filterInput.onkeydown = event => {
    if (event.key !== 'Escape') return;
    filterInput.value = query = '';
    rerender();
  };
  const choices = document.createElement('div');
  choices.className = 'paper-filters';
  const options: [PaperFilter, string][] = [
    ['all', t('reading.filterAll', 'All')],
    ['to-read', t('reading.toRead', 'To Read')],
    ['reading', t('reading.filterReading', 'Reading')],
    ['finished', t('reading.finished', 'Finished')],
    ['notes', t('reading.filterNotes', 'Notes')],
    ['missing', t('reading.filterMissing', 'Not in Library')],
  ];
  for (const [value, label] of options) {
    const button = document.createElement('button');
    button.textContent = label;
    button.dataset.filter = value;
    button.setAttribute('aria-pressed', String(filter === value));
    button.addEventListener('click', () => {
      filter = value;
      rerender();
    });
    choices.append(button);
  }
  return [filterInput, choices];
}

/** The rows to show, and what to say above or instead of them. */
export function papersRows(): { rows: Row[]; empty: string; notes: string[] } {
  if (list === undefined) return { rows: [], empty: t('reading.listing', 'Looking for PDFs…'), notes: [] };
  if (list === null)
    return { rows: [], empty: t('navigation.empty', 'Open a folder to see its documents here.'), notes: [] };
  const rows = list.papers.filter(matches).sort(order).map(paperRow);
  const notes: string[] = [];
  const left = unread();
  if (left) notes.push(t('reading.identifying', 'Identifying %@ PDFs…', String(left)));
  if (list.truncated) notes.push(t('reading.truncated', 'Some PDFs in this folder are not listed.'));
  const empty = list.papers.length
    ? t('latex.noMatch', 'Nothing matches.')
    : t('reading.noPapers', 'No PDFs in this folder.');
  return { rows, empty, notes };
}
