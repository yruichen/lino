// The PDFs in the open folder, which the Papers window lists: how far each was read, its
// highlights, whether a note exists, and My References' entry (decision 0024). PDFs not yet
// identified are read here one at a time while that window is open, as a reading tab reads
// its own; the host remembers what each was found to be.
import type { PaperFileIdentity } from '@lino/protocol/generated/PaperFileIdentity';
import type { PaperList } from '@lino/protocol/generated/PaperList';
import type { PaperRow } from '@lino/protocol/generated/PaperRow';
import type { ReadingStatus } from '@lino/protocol/generated/ReadingStatus';
import type { MenuItem } from './context.ts';
import { t } from './i18n.ts';
import { identityAt } from './pdf.ts';
import { post, state } from './state.ts';

export const paperCollections = ['all', 'reading', 'to-read', 'finished', 'notes', 'missing'] as const;
export type PaperCollection = (typeof paperCollections)[number];

/** Undefined until the host has listed the folder; null when it has no folder. */
let list: PaperList | null | undefined;
let listedRoot: string | null | undefined;
let requested = false;
/** The PDF being read for its identifier, and those waiting. */
let reading: string | undefined;
let waiting: string[] = [];
let redraw: () => void = () => {};
let frame = 0;

function refresh(): void {
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      redraw();
    });
}

/** The window is drawn: lists the folder when it has not been, or changed. */
export function papersDrawn(again: () => void): void {
  redraw = again;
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
}

/** Lists the folder again the next time the window is drawn. */
export function relistPapers(): void {
  requested = false;
}

export function paperList(next: PaperList | null): void {
  list = next;
  waiting = (next?.papers ?? []).filter(paper => !paper.identified).map(paper => paper.path);
  refresh();
  readNext();
}

export const listedPapers = (): PaperList | null | undefined => list;

function readNext(): void {
  if (reading) return;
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
  refresh();
  if (reading !== found.path) return;
  reading = undefined;
  // The host writes what it remembered once reading pauses.
  if (!waiting.length) post({ kind: 'papers-idle' });
  readNext();
}

/** How many PDFs are still to be read for their identifiers. */
export const papersUnread = (): number => (list?.papers ?? []).filter(paper => !paper.identified).length;

/** Puts a paper on the reading list, marks it finished, or takes it off. It shows at
 * once; the host keeps it beside the PDF, through the tab reading it if one is. */
export function setPaperStatus(paper: PaperRow, status: ReadingStatus | null): void {
  paper.status = status;
  post({ kind: 'paper-status', path: paper.path, status });
  refresh();
}

/** The host could not keep a paper's status, and said why: show what is kept. */
export function paperStatusFailed(): void {
  requested = true;
  post({ kind: 'paper-list' });
}

export const paperTitle = (paper: Pick<PaperRow, 'name' | 'entry'>): string =>
  paper.entry?.title || paper.name.replace(/\.pdf$/i, '');

/** Started and not finished: a place, a bookmark or a highlight is kept. */
const underWay = (paper: PaperRow): boolean =>
  paper.status !== 'finished' && (paper.page !== null || paper.bookmarks > 0 || paper.highlights > 0);

function belongs(paper: PaperRow, collection: PaperCollection): boolean {
  switch (collection) {
    case 'all':
      return true;
    case 'reading':
      return underWay(paper);
    case 'to-read':
    case 'finished':
      return paper.status === collection;
    case 'notes':
      return paper.note;
    case 'missing':
      return paper.identified && !paper.entry;
  }
}

/** Where reading stands, in a word or two; empty for a paper not started. */
export function paperProgress(paper: PaperRow): string {
  if (paper.status === 'to-read') return t('reading.toRead', 'To Read');
  if (paper.status === 'finished') return t('reading.finished', 'Finished');
  return paper.page === null ? '' : t('reading.page', 'Page %@', paper.page);
}

/** What the paper was found to be. */
export function paperIdentity(paper: PaperRow): string {
  if (!paper.identified) return t('reading.notYetRead', 'Not yet identified');
  if (paper.entry) return paper.entry.key;
  return paper.identifier
    ? t('reading.notInLibraryNamed', '%@ — not in My References', paper.identifier)
    : t('reading.noIdentifier', 'No DOI or arXiv identifier found');
}

/** Whether every word of `query` is somewhere in `parts`. */
export function found(query: string, parts: (string | null | undefined)[]): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = parts.filter(Boolean).join(' ').toLowerCase();
  return words.every(word => text.includes(word));
}

/** The papers of a collection that match `query`, in the folder's order. */
export function papersIn(collection: PaperCollection, query = ''): PaperRow[] {
  return (list?.papers ?? []).filter(
    paper =>
      belongs(paper, collection) &&
      found(query, [
        paper.name,
        paper.folder,
        paper.entry?.title,
        paper.entry?.author,
        paper.entry?.year,
        paper.entry?.key,
        paper.identifier,
      ]),
  );
}

export const openPaper = (paper: PaperRow): void => post({ kind: 'open-file', path: paper.path });
export const openPaperNote = (paper: PaperRow): void => post({ kind: 'paper-open-note', path: paper.path });
export const noteLabel = (paper: PaperRow): string =>
  paper.note ? t('reading.openNote', 'Open Note') : t('reading.newNote', 'New Note');

/** Cite and Copy Key, for a paper My References has. */
export function citing(paper: PaperRow): MenuItem[] {
  const key = paper.entry?.key;
  if (!key) return [];
  return [
    { label: t('reading.cite', 'Cite'), run: () => post({ kind: 'paper-cite', key }) },
    { label: t('reading.copyKey', 'Copy Key'), run: () => post({ kind: 'paper-copy-key', key }) },
  ];
}

/** A paper's right-click menu. Its reading status is offered only where it changes something. */
export function paperMenu(paper: PaperRow): MenuItem[] {
  const items: MenuItem[] = [
    { label: t('reading.open', 'Open'), run: () => openPaper(paper) },
    { label: noteLabel(paper), run: () => openPaperNote(paper) },
    ...citing(paper),
  ];
  const status = (label: string, next: ReadingStatus | null) =>
    items.push({ label, run: () => setPaperStatus(paper, next) });
  if (paper.status !== 'to-read') status(t('reading.addToList', 'Add to Reading List'), 'to-read');
  if (paper.status !== 'finished') status(t('reading.markFinished', 'Mark as Finished'), 'finished');
  if (paper.status) status(t('reading.removeFromList', 'Remove from Reading List'), null);
  return items;
}
