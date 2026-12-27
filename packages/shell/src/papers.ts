// The literature library as the Papers tab knows it (decision 0029): its papers, what was
// read of each, the collections and tags they are in, and the changes asked of the host. The
// host keeps the library and sends the list again after every change, whoever made it. A PDF
// just added is read here, one at a time, as a reading tab reads its own, for the identifier
// its details are looked up by.
import type { LookupFailure } from '@lino/protocol/generated/LookupFailure';
import type { PaperCollection } from '@lino/protocol/generated/PaperCollection';
import type { PaperList } from '@lino/protocol/generated/PaperList';
import type { PaperRow } from '@lino/protocol/generated/PaperRow';
import type { ReadingStatus } from '@lino/protocol/generated/ReadingStatus';
import type { MenuItem } from './context.ts';
import { revealLabel, t } from './i18n.ts';
import { identityAt } from './pdf.ts';
import { post } from './state.ts';

export const paperViews = ['all', 'reading', 'to-read', 'finished', 'notes', 'unsorted'] as const;
/** What the list holds: papers by how far they were read, a collection's, or a tag's. */
export type PaperView = (typeof paperViews)[number] | `collection:${number}` | `tag:${string}`;

/** Undefined until the host has listed the library. */
let list: PaperList | undefined;
let requested = false;
/** The paper whose PDF is being read for its identifier, and those waiting. */
let reading: number | undefined;
let waiting: number[] = [];
/** Papers being looked up, and why the last look-up of others found nothing. */
const lookups = new Map<number, 'waiting' | LookupFailure>();
let redraw: () => void = () => {};
let frame = 0;

function refresh(): void {
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      redraw();
    });
}

/** The tab is drawn: asks for the library when it has not been listed. */
export function papersDrawn(again: () => void): void {
  redraw = again;
  if (requested) return;
  requested = true;
  post({ kind: 'paper-list' });
}

/** Lists the library again the next time the tab is drawn. */
export function relistPapers(): void {
  requested = false;
}

export function paperList(next: PaperList): void {
  list = next;
  requested = true;
  const unread = next.papers.filter(paper => !paper.identified).map(paper => paper.id);
  if (reading !== undefined && !unread.includes(reading)) reading = undefined;
  waiting = unread.filter(id => id !== reading);
  refresh();
  readNext();
}

export const listedPapers = (): PaperList | undefined => list;
export const listedCollections = (): PaperCollection[] => list?.collections ?? [];
export const paperOf = (id: number): PaperRow | undefined => list?.papers.find(paper => paper.id === id);

/** Every tag some paper has, by name. */
export const listedTags = (): string[] =>
  [...paperCounts().keys()]
    .filter(view => view.startsWith('tag:'))
    .map(view => view.slice('tag:'.length))
    .sort((a, b) => a.localeCompare(b));

function readNext(): void {
  if (reading !== undefined) return;
  reading = waiting.shift();
  if (reading !== undefined) post({ kind: 'paper-read', id: reading });
}

/** The host serves the PDF at `url`: what it names goes back, and the list comes again. */
export async function paperFileReady(id: number, url: string): Promise<void> {
  const text = await identityAt(url);
  post({ kind: 'paper-read-text', id, text });
}

/** How many PDFs are still to be read for their details. */
export const papersUnread = (): number => (list?.papers ?? []).filter(paper => !paper.identified).length;

export const lookupOf = (id: number): 'waiting' | LookupFailure | undefined => lookups.get(id);

/** Looks a paper's details up at doi.org again. */
export function lookUpPaper(id: number): void {
  const identifier = paperOf(id)?.identifier;
  if (!identifier || lookups.get(id) === 'waiting') return;
  lookups.set(id, 'waiting');
  post({ kind: 'paper-look-up', id, identifier });
  refresh();
}

/** A look-up ended: the details follow with the next list, or it says why there are none. */
export function paperLookedUpAs(id: number, failed: LookupFailure | null): void {
  if (failed) lookups.set(id, failed);
  else lookups.delete(id);
  refresh();
}

export function lookupFailure(reason: LookupFailure): string {
  switch (reason) {
    case 'not-an-identifier':
      return t('reading.lookupNotIdentifier', 'This is not a DOI or arXiv identifier.');
    case 'not-found':
      return t('reading.lookupNotFound', 'doi.org does not know this identifier.');
    case 'unreachable':
      return t('reading.lookupUnreachable', 'doi.org could not be reached.');
    case 'unreadable':
      return t('reading.lookupUnreadable', 'doi.org sent an entry Lino cannot read.');
  }
}

/** Puts a paper on the reading list, marks it finished, or takes it off. It shows at
 * once; the host keeps it beside the PDF, through the tab reading it if one is. */
export function setPaperStatus(id: number, status: ReadingStatus | null): void {
  const path = paperOf(id)?.path;
  if (!path) return;
  post({ kind: 'paper-status', path, status });
  shown(id, { status });
}

/** A change shows at once, before the host sends the list with it. */
function shown(id: number, change: Partial<PaperRow>): void {
  if (!list) return;
  list = { ...list, papers: list.papers.map(paper => (paper.id === id ? { ...paper, ...change } : paper)) };
  refresh();
}

/** The host could not keep a paper's status, and said why: show what is kept. */
export function paperStatusFailed(): void {
  post({ kind: 'paper-list' });
}

export function tagPaper(id: number, tags: string[]): void {
  post({ kind: 'paper-tags', id, tags });
  shown(id, { tags });
}

/** Puts a paper in a collection, or takes it out of that one. */
export function placePaper(id: number, collection: number, inside: boolean): void {
  const paper = paperOf(id);
  if (!paper || paper.collections.includes(collection) === inside) return;
  post({ kind: 'paper-collection', action: 'place', id, collection, inside });
  const others = paper.collections.filter(other => other !== collection);
  shown(id, { collections: inside ? [...others, collection] : others });
}

export const paperTitle = (paper: Pick<PaperRow, 'title' | 'key'>): string => paper.title || paper.key;

/** Started and not finished: a place, a bookmark or a highlight is kept. */
const underWay = (paper: PaperRow): boolean =>
  paper.status !== 'finished' && (paper.page !== null || paper.bookmarks > 0 || paper.highlights > 0);

function belongs(paper: PaperRow, view: PaperView): boolean {
  switch (view) {
    case 'all':
      return true;
    case 'reading':
      return underWay(paper);
    case 'to-read':
    case 'finished':
      return paper.status === view;
    case 'notes':
      return paper.note;
    case 'unsorted':
      return !paper.collections.length;
  }
  return view.startsWith('tag:')
    ? paper.tags.includes(view.slice('tag:'.length))
    : paper.collections.includes(collectionOf(view)!);
}

/** How many papers each view holds, counted once for each list. */
let counted: { of: PaperList | undefined; counts: Map<PaperView, number> } | undefined;
export function paperCounts(): Map<PaperView, number> {
  if (counted && counted.of === list) return counted.counts;
  const counts = new Map<PaperView, number>();
  const count = (view: PaperView) => counts.set(view, (counts.get(view) ?? 0) + 1);
  for (const paper of list?.papers ?? []) {
    for (const view of paperViews) if (belongs(paper, view)) count(view);
    for (const id of paper.collections) count(`collection:${id}`);
    for (const tag of paper.tags) count(`tag:${tag}`);
  }
  counted = { of: list, counts };
  return counts;
}

/** The collection a view shows, when it shows one. */
export const collectionOf = (view: string): number | null =>
  view.startsWith('collection:') ? Number(view.slice('collection:'.length)) : null;

/** Where reading stands, in a word or two; empty for a paper not started. */
export function paperProgress(paper: PaperRow): string {
  if (!paper.path) return paper.name ? t('library.pdfMissing', 'PDF Missing') : t('library.noPdf', 'No PDF');
  if (paper.status === 'to-read') return t('reading.toRead', 'To Read');
  if (paper.status === 'finished') return t('reading.finished', 'Finished');
  return paper.page === null ? '' : t('reading.page', 'Page %@', paper.page);
}

/** Whether every word of `query` is somewhere in `parts`. */
export function found(query: string, parts: (string | null | undefined)[]): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = parts.filter(Boolean).join(' ').toLowerCase();
  return words.every(word => text.includes(word));
}

/** The papers of a view that match `query`, in the order they were added. */
export const papersIn = (view: PaperView, query = ''): PaperRow[] =>
  (list?.papers ?? []).filter(
    paper =>
      belongs(paper, view) &&
      found(query, [
        paper.title,
        paper.authors,
        paper.author,
        paper.year,
        paper.source,
        paper.key,
        paper.identifier,
        paper.name,
        ...paper.tags,
      ]),
  );

/** Reads the paper; one without its PDF asks for it. */
export function openPaper(paper: PaperRow): void {
  if (paper.path) post({ kind: 'open-file', path: paper.path });
  else attachPdf(paper.id);
}
export const attachPdf = (id: number): void => post({ kind: 'paper-attach', id });
export const openPaperNote = (path: string): void => post({ kind: 'paper-open-note', path });
export const noteLabel = (paper: PaperRow): string =>
  paper.note ? t('reading.openNote', 'Open Note') : t('reading.newNote', 'New Note');
export const citePaper = (key: string): void => post({ kind: 'paper-cite', key });
export const copyPaperKey = (key: string): void => post({ kind: 'paper-copy-key', key });
export const openPaperPage = (identifier: string): void => post({ kind: 'paper-web', identifier });
export const removePaper = (paper: PaperRow): void =>
  post({ kind: 'paper-remove', id: paper.id, title: paperTitle(paper) });

/** A paper's right-click menu, which offers only what changes something. `view` is where it
 * is listed: in a collection, it can be taken out of that one. */
export function paperMenu(paper: PaperRow, view: string): MenuItem[] {
  const { id, path, identifier, key } = paper;
  const items: MenuItem[] = path
    ? [
        { label: t('reading.open', 'Open'), run: () => openPaper(paper) },
        { label: noteLabel(paper), run: () => openPaperNote(path) },
      ]
    : [{ label: t('library.addPdf', 'Add PDF…'), run: () => attachPdf(id) }];
  items.push(
    { label: t('reading.cite', 'Cite'), run: () => citePaper(key), rule: true },
    { label: t('reading.copyKey', 'Copy Key'), run: () => copyPaperKey(key) },
    { label: t('library.copyBibtex', 'Copy BibTeX'), run: () => post({ kind: 'paper-copy-entry', key }) },
  );
  if (path) {
    const status = (label: string, next: ReadingStatus | null, rule = false) =>
      items.push({ label, run: () => setPaperStatus(id, next), rule });
    if (paper.status !== 'to-read') status(t('reading.addToList', 'Add to Reading List'), 'to-read', true);
    if (paper.status !== 'finished')
      status(t('reading.markFinished', 'Mark as Finished'), 'finished', paper.status === 'to-read');
    if (paper.status) status(t('reading.removeFromList', 'Remove from Reading List'), null);
    items.push({ label: revealLabel(), run: () => post({ kind: 'paper-reveal', path }), rule: true });
  }
  if (identifier)
    items.push(
      { label: t('library.openPage', 'Open in Browser'), run: () => openPaperPage(identifier), rule: !path },
      { label: t('library.lookUp', 'Look Up Details'), run: () => lookUpPaper(id) },
    );
  const collection = collectionOf(view);
  if (collection !== null)
    items.push({
      label: t('library.removeFromCollection', 'Remove from Collection'),
      run: () => placePaper(id, collection, false),
      rule: true,
    });
  items.push({
    label: t('library.removePaper', 'Remove from Library…'),
    run: () => removePaper(paper),
    rule: collection === null,
  });
  return items;
}
