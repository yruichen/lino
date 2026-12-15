import type { OpenedReading } from '@lino/protocol/generated/OpenedReading';
import type { ReadingBookmark } from '@lino/protocol/generated/ReadingBookmark';
import type { ReadingHighlight } from '@lino/protocol/generated/ReadingHighlight';
import type { ReadingState } from '@lino/protocol/generated/ReadingState';
import type { ReadingStatus } from '@lino/protocol/generated/ReadingStatus';
import type { PaperIdentity } from '@lino/protocol/generated/PaperIdentity';
import type { EntryLookup } from '@lino/protocol/generated/EntryLookup';
import { PdfView } from './pdf.ts';
import { readingFind } from './reading-find.ts';
import { changed, post } from './state.ts';
import { showMenu } from './context.ts';
import { t, keys } from './i18n.ts';
import { readAloud, speechAvailable, stopReading, type SpeechTarget } from './reading-speech.ts';
import { relistHighlights } from './highlights.ts';
import { relistPapers } from './papers.ts';

// A PDF read in its own tab. The host serves the file to this page and keeps the reader's
// place, bookmarks and highlights beside the PDF; the PDF itself is never written. Text
// highlighted here is also quoted into the paper's Markdown note, through the host.
export interface ContentsEntry {
  title: string;
  /** From 0. */
  index: number;
  level: number;
}

const element = document.getElementById('reader')!;
let view: PdfView | undefined;
const find = readingFind(
  () => view,
  () => page,
  () => focusReader(),
);
let name = '';
let note = '';
let failure = '';
/** Why the state beside the PDF cannot be kept; nothing is saved then. */
let problem: string | null = null;
let page = 0;
let fraction = 0;
let bookmarks: ReadingBookmark[] = [];
let highlights: ReadingHighlight[] = [];
let contents: ContentsEntry[] = [];
/** On the reading list, or finished: kept beside the PDF with the place. */
let status: ReadingStatus | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

export const readingShown = (): boolean => document.body.classList.contains('reading');
export const readingName = (): string => name;
export const readingNote = (): string => note;
export const readingPage = (): number => page;
export const readingPages = (): number => view?.pageCount ?? 0;
export const readingZoom = (): number => view?.zoomLevel ?? 1;
export const readingContents = (): ContentsEntry[] => contents;
export const readingBookmarks = (): ReadingBookmark[] => bookmarks;
export const readingHighlights = (): ReadingHighlight[] => highlights;
export const readingProblem = (): string => failure || problem || '';
export const readingStatus = (): ReadingStatus | null => status;
export const onLastPage = (): boolean => !!view && view.pageCount > 0 && page >= view.pageCount - 1;
export const pageBookmarked = (): boolean => bookmarks.some(bookmark => bookmark.page === page + 1);

function state(): ReadingState {
  return { position: { page: page + 1, fraction }, bookmarks, highlights, ...(status ? { status } : {}) };
}
// The Library's Highlights and Papers pages list what is kept beside each PDF. A mark or a
// status changed here is listed again there once the host has written it.
const stale = new Set<'highlights' | 'papers'>();

/** The host wrote the state beside the PDF: the pages that list it gather it again. */
export function readingKept(): void {
  if (!stale.size) return;
  if (stale.has('highlights')) relistHighlights();
  if (stale.has('papers')) relistPapers();
  stale.clear();
  changed();
  // Other tabs list them again when they come into view.
  post({ kind: 'lists-changed' });
}

/** Marks are kept at once; the place once scrolling pauses. */
function keep(now: boolean): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (problem !== null || !view) return;
  if (now) post({ kind: 'reading-state', state: state() });
  else saveTimer = setTimeout(() => keep(true), 600);
}

function drawMarks(): void {
  view?.setMarks(
    highlights.map(mark => ({ id: mark.id, index: mark.page - 1, rects: mark.rects, commented: !!mark.comment })),
  );
}

export async function openReading(opened: OpenedReading): Promise<void> {
  document.body.classList.add('reading');
  closeComment();
  stopReading();
  name = opened.name;
  note = opened.note;
  problem = opened.problem;
  bookmarks = opened.state.bookmarks;
  highlights = opened.state.highlights;
  status = opened.state.status ?? null;
  const at = opened.page ? { page: opened.page, fraction: 0 } : (opened.state.position ?? { page: 1, fraction: 0 });
  page = at.page - 1;
  fraction = at.fraction;
  view = new PdfView(
    () => {},
    place => {
      const turned = place.index !== page;
      page = place.index;
      fraction = Math.min(0.999, place.fraction);
      hideSelectionMenu();
      // A paper on the reading list is being read once its first page is turned.
      if (turned && page > 0 && status === 'to-read') status = null;
      keep(false);
      if (turned) {
        renderPaper();
        changed();
      }
    },
    // A letter page at about 920 pixels: comfortable to read in a wide window.
    1.5,
    true,
  );
  view.element.tabIndex = 0;
  element.replaceChildren(paperBar, find.element, view.element, selectionMenu);
  watchSelection(view);
  changed();
  try {
    const response = await fetch(opened.url);
    if (!response.ok) throw new Error(await response.text());
    await view.show(new Uint8Array(await response.arrayBuffer()), { index: page, fraction });
    page = Math.min(page, view.pageCount - 1);
    drawMarks();
    find.refresh();
    renderPaper();
    contents = await view.contents();
    identityText = await view.identityText();
    identifyPaper();
  } catch (error) {
    showFailure(t('reading.unreadable', 'This PDF could not be shown: %@', String(error)));
  }
  changed();
  focusReader();
  post({ kind: 'reading-shown' });
}

function showFailure(message: string): void {
  failure = message;
  const box = document.createElement('div');
  box.className = 'reader-problem';
  box.textContent = message;
  element.replaceChildren(box);
}

export function readingFailed(message: string): void {
  document.body.classList.add('reading');
  showFailure(message);
  changed();
  post({ kind: 'reading-shown' });
}

/** Puts this paper on the reading list, marks it finished, or takes it off: from the
 * paper bar, the palette, or the Papers page while this tab reads it. */
export function setReadingStatus(next: ReadingStatus | null): void {
  status = next;
  stale.add('papers');
  keep(true);
  renderPaper();
  changed();
}

/** The state beside the PDF could not be written; say so once, keep reading. */
export function readingNotKept(message: string): void {
  if (problem !== null) return;
  problem = message;
  changed();
}

export function focusReader(): void {
  view?.element.focus({ preventScroll: true });
}

// The paper's note, in this page's editor, beside the PDF. The host attaches it; the
// page shows or hides it and keeps its width.
const panes = document.getElementById('panes')!;
const noteDivider = document.getElementById('note-divider')!;
let noteAttachedHere = false;
export const noteShown = (): boolean => document.body.classList.contains('note-beside');
/** Whether the keyboard is in the note rather than the PDF. */
export const noteFocused = (): boolean =>
  noteShown() && document.getElementById('editor')!.contains(document.activeElement);

const widthKey = 'reading.note.width';
function noteWidth(): number {
  try {
    return Number(localStorage.getItem(widthKey)) || 0;
  } catch {
    return 0;
  }
}
function applyNoteWidth(width = noteWidth()): void {
  // The note takes about two fifths at first; each pane keeps a readable column.
  const total = panes.clientWidth;
  const chosen = width || total * 0.42;
  const clamped = Math.round(Math.min(Math.max(chosen, 280), Math.max(280, total - 360)));
  document.body.style.setProperty('--note-width', `${clamped}px`);
}

function setNoteShown(shown: boolean): void {
  if (shown === noteShown()) return;
  document.body.classList.toggle('note-beside', shown);
  if (shown) applyNoteWidth();
  post({ kind: 'note-shown', shown });
  changed();
}

/** The host put the note in this page's editor. */
export function noteAttached(): void {
  noteAttachedHere = true;
  setNoteShown(true);
}

/** The Note button once the note is here: put it away, or bring it back. */
export function toggleNote(): void {
  if (!noteAttachedHere) return;
  setNoteShown(!noteShown());
  if (!noteShown()) focusReader();
}

noteDivider.addEventListener('mousedown', event => {
  event.preventDefault();
  const start = event.clientX;
  const initial = document.getElementById('editor')!.offsetWidth;
  document.body.classList.add('resizing');
  const move = (next: MouseEvent) => applyNoteWidth(initial - (next.clientX - start));
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing');
    try {
      localStorage.setItem(widthKey, String(document.getElementById('editor')!.offsetWidth));
    } catch {
      // The width is a convenience; storage may be unavailable.
    }
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
noteDivider.addEventListener('dblclick', () => {
  try {
    localStorage.removeItem(widthKey);
  } catch {
    // As above.
  }
  applyNoteWidth(0);
});
new ResizeObserver(() => {
  if (noteShown()) applyNoteWidth();
}).observe(panes);

export function goToPage(index: number, at = 0): void {
  view?.goTo(index, at);
  focusReader();
}

export function readingCommand(command: string): void {
  if (!view) return;
  if (command === 'zoom-in') view.setZoom(view.zoomLevel * 1.2);
  else if (command === 'zoom-out') view.setZoom(view.zoomLevel / 1.2);
  else if (command === 'zoom-reset') view.setZoom(1);
  else if (command === 'bookmark') toggleBookmark();
  else if (command === 'highlight') highlightSelection();
  // Find starts from the words selected in the PDF, as Find does in any text.
  else if (command === 'find')
    find.open(
      view
        .selection()
        .map(piece => piece.text)
        .join(' '),
    );
  else if (command === 'find-next' || command === 'find-previous') find.step(command === 'find-previous');
  hideSelectionMenu();
  changed();
}

/** The contents entry a page falls under, for a bookmark's default name. */
function sectionOf(index: number): string {
  let found = '';
  for (const entry of contents) if (entry.index <= index) found = entry.title;
  return found;
}

/** Marks the page in view, or unmarks it. */
export function toggleBookmark(): void {
  if (!view) return;
  const at = page + 1;
  bookmarks = pageBookmarked()
    ? bookmarks.filter(bookmark => bookmark.page !== at)
    : [...bookmarks, { page: at, label: sectionOf(page) }].sort((a, b) => a.page - b.page);
  keep(true);
  changed();
}

export function removeBookmark(at: number): void {
  bookmarks = bookmarks.filter(bookmark => bookmark.page !== at);
  keep(true);
  changed();
}

let made = 0;
const newId = () => `${Date.now().toString(36)}-${(made++).toString(36)}`;

/** Highlights the selected text, page by page, and quotes it in the paper's note. */
export function highlightSelection(): boolean {
  const pieces = view?.selection() ?? [];
  if (!pieces.length) return false;
  highlights = [
    ...highlights,
    ...pieces.map(piece => ({ id: newId(), page: piece.index + 1, rects: piece.rects, text: piece.text })),
  ];
  drawMarks();
  stale.add('highlights');
  keep(true);
  document.getSelection()?.removeAllRanges();
  hideSelectionMenu();
  post({ kind: 'reading-quote', text: pieces.map(piece => piece.text).join('\n'), page: pieces[0].index + 1 });
  changed();
  return true;
}

/** Takes the highlight off the page. Its quote in the note is the reader's to keep. */
export function removeHighlight(id: string): void {
  highlights = highlights.filter(mark => mark.id !== id);
  if (commentBox?.dataset.mark === id) closeComment();
  drawMarks();
  stale.add('highlights');
  keep(true);
  changed();
}

export function goToHighlight(mark: ReadingHighlight): void {
  goToPage(mark.page - 1, Math.max(0, (mark.rects[0]?.y ?? 0) - 0.05));
}

export function highlightMenu(mark: ReadingHighlight, x: number, y: number): void {
  showMenu(
    [
      {
        label: mark.comment ? t('reading.editComment', 'Edit Comment…') : t('reading.addComment', 'Add Comment…'),
        run: () => editComment(mark.id, x, y),
      },
      { label: t('reading.copyHighlight', 'Copy Text'), run: () => void navigator.clipboard?.writeText(mark.text) },
      { label: t('reading.removeHighlight', 'Remove Highlight'), run: () => removeHighlight(mark.id) },
    ],
    x,
    y,
  );
}

/** Keeps what the reader wrote about a highlight; blank text takes the comment away. */
export function setComment(id: string, comment: string): void {
  const text = comment.trim();
  highlights = highlights.map(mark => {
    if (mark.id !== id) return mark;
    const { comment: _, ...rest } = mark;
    return text ? { ...rest, comment: text } : rest;
  });
  stale.add('highlights');
  keep(true);
  drawMarks();
  changed();
}

// The reader's comment on a highlight, written in a small box where it was asked for.
let commentBox: HTMLElement | undefined;
export function closeComment(): void {
  commentBox?.remove();
  commentBox = undefined;
}
export function editComment(id: string, x: number, y: number): void {
  const mark = highlights.find(item => item.id === id);
  if (!mark) return;
  closeComment();
  const box = document.createElement('div');
  box.className = 'reader-comment';
  box.dataset.mark = id;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', t('reading.comment', 'Comment'));
  const quote = document.createElement('p');
  quote.className = 'reader-comment-quote';
  quote.textContent = mark.text.split(/\s+/).join(' ').trim();
  const field = document.createElement('textarea');
  field.value = mark.comment ?? '';
  field.placeholder = t('reading.commentPlaceholder', 'What do you make of this passage?');
  field.maxLength = 4000;
  field.rows = 4;
  const save = () => {
    setComment(id, field.value);
    closeComment();
    focusReader();
  };
  const cancel = () => {
    closeComment();
    focusReader();
  };
  const buttons = document.createElement('div');
  buttons.className = 'reader-comment-buttons';
  const button = (label: string, run: () => void, primary = false) => {
    const element = document.createElement('button');
    element.textContent = label;
    element.classList.toggle('primary', primary);
    element.addEventListener('click', run);
    return element;
  };
  if (mark.comment)
    buttons.append(
      button(t('reading.removeComment', 'Remove'), () => {
        field.value = '';
        save();
      }),
    );
  buttons.append(button(t('button.cancel', 'Cancel'), cancel), button(t('button.save', 'Save'), save, true));
  // Return makes a new line; ⌘Return saves, as in a message; Escape leaves it as it was.
  field.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      save();
    }
  });
  box.append(quote, field, buttons);
  (document.getElementById('overlay') ?? document.body).append(box);
  commentBox = box;
  const width = box.offsetWidth || 320,
    height = box.offsetHeight || 180;
  box.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  box.style.top = `${Math.max(8, y + height + 8 > innerHeight ? y - height - 8 : y + 8)}px`;
  field.focus();
}

// A small button beside selected text: Highlight.
const selectionMenu = document.createElement('div');
selectionMenu.className = 'reader-selection-menu';
selectionMenu.hidden = true;
const highlightButton = document.createElement('button');
highlightButton.textContent = t('reading.highlight', 'Highlight');
highlightButton.title = keys(`${t('reading.highlightTitle', 'Highlight and quote in the note')} (⌃⌘H)`);
// Keeps the selection: a press on the button would otherwise clear it first.
highlightButton.addEventListener('mousedown', event => event.preventDefault());
highlightButton.addEventListener('click', () => highlightSelection());
selectionMenu.append(highlightButton);
// Reads the selected text aloud, where the system has a voice.
const readButton = document.createElement('button');
readButton.textContent = t('reading.readAloud', 'Read Aloud');
readButton.addEventListener('mousedown', event => event.preventDefault());
readButton.addEventListener('click', () => {
  hideSelectionMenu();
  void readAloud(speechTarget);
});
if (speechAvailable()) selectionMenu.append(readButton);

/** What Read Aloud reads from: this tab's paper, from the first line in view. */
const speechTarget: SpeechTarget = {
  view: () => view,
  place: () => ({ index: page, fraction }),
  container: () => element,
  focus: () => focusReader(),
};
/** Reads the selection aloud, or the paper from where the reader is. */
export const readPaperAloud = (): Promise<boolean> => readAloud(speechTarget);

function hideSelectionMenu(): void {
  selectionMenu.hidden = true;
}

function watchSelection(pdf: PdfView): void {
  pdf.element.addEventListener('mouseup', event => {
    if (event.button !== 0) return;
    // Let the selection settle after the click that made it.
    requestAnimationFrame(() => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || !pdf.selection().length) {
        hideSelectionMenu();
        const mark = pdf.markAt(event.clientX, event.clientY);
        const found = mark && highlights.find(item => item.id === mark.id);
        if (found && selection?.isCollapsed !== false) highlightMenu(found, event.clientX, event.clientY);
        return;
      }
      const box = selection.getRangeAt(0).getBoundingClientRect();
      const frame = element.getBoundingClientRect();
      selectionMenu.hidden = false;
      const width = selectionMenu.offsetWidth;
      const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2 - frame.left), frame.width - width - 8);
      const above = box.top - frame.top - selectionMenu.offsetHeight - 8;
      selectionMenu.style.left = `${left}px`;
      selectionMenu.style.top = `${above > 8 ? above : box.bottom - frame.top + 8}px`;
    });
  });
  pdf.element.addEventListener('contextmenu', event => {
    const mark = pdf.markAt(event.clientX, event.clientY);
    const found = mark && highlights.find(item => item.id === mark.id);
    if (!found) return;
    event.preventDefault();
    highlightMenu(found, event.clientX, event.clientY);
  });
  document.addEventListener('selectionchange', () => {
    if (document.getSelection()?.isCollapsed) hideSelectionMenu();
  });
}

// A page closing keeps where its reader got to.
window.addEventListener('pagehide', () => {
  if (saveTimer !== undefined) keep(true);
});
document.addEventListener('keydown', event => {
  if (!readingShown()) return;
  const target = event.target;
  const inPages = !!view && target instanceof Node && view.element.contains(target);
  if (event.key === 'Escape' && inPages && find.shown) {
    event.preventDefault();
    find.close();
    return;
  }
  // ⌘G steps through the matches from the pages and from the words alike.
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'g' && !event.altKey && find.shown) {
    if (inPages || element.contains(target as Node)) {
      event.preventDefault();
      find.step(event.shiftKey);
    }
    return;
  }
  if (!(event.metaKey || event.ctrlKey)) return;
  if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) return;
  const key = event.key.toLowerCase();
  if (key === 'd' && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    toggleBookmark();
  } else if (key === 'h' && event.metaKey && event.ctrlKey) {
    event.preventDefault();
    highlightSelection();
  }
});

// Which paper this is, above its pages: My Library's entry with Cite, or the identifier
// the PDF names with Add to My Library, looked up online only when pressed.
const paperBar = document.createElement('div');
paperBar.className = 'reader-paper';
paperBar.hidden = true;
let identityText = '';
let identity: PaperIdentity | undefined;
/** A look-up under way or answered, for the identifier the PDF names. */
let lookup: 'waiting' | EntryLookup | undefined;

export const paperIdentity = (): PaperIdentity | undefined => identity;

/** Asks the host which paper this is, again after My Library changes. */
export function identifyPaper(): void {
  if (identityText) post({ kind: 'paper-identity', text: identityText });
}

export function paperIdentified(next: PaperIdentity): void {
  identity = next;
  if (next.entry) lookup = undefined;
  renderPaper();
}

export function paperLookedUp(found: EntryLookup): void {
  if (lookup !== 'waiting') return;
  lookup = found;
  renderPaper();
}

function paperButton(label: string, run: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = label;
  button.addEventListener('click', run);
  return button;
}

function paperText(className: string, value: string, title = value): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = value;
  span.title = title;
  return span;
}

const lookupFailures: Record<string, string> = {
  'not-an-identifier': t('reading.lookupNotIdentifier', 'This is not a DOI or arXiv identifier.'),
  'not-found': t('reading.lookupNotFound', 'doi.org does not know this identifier.'),
  unreachable: t('reading.lookupUnreachable', 'doi.org could not be reached.'),
  unreadable: t('reading.lookupUnreadable', 'doi.org sent an entry Lino cannot read.'),
};

function renderPaper(): void {
  const parts: HTMLElement[] = [];
  const entry = identity?.entry;
  const identifier = identity?.identifier;
  if (entry) {
    const who = [entry.author, entry.year].filter(Boolean).join(' ');
    if (who) parts.push(paperText('paper-who', who));
    parts.push(paperText('paper-title', entry.title ?? entry.key));
    parts.push(paperText('paper-key', entry.key, t('reading.citationKey', 'Citation key')));
    parts.push(
      paperButton(t('reading.cite', 'Cite'), () => post({ kind: 'paper-cite', key: entry.key })),
      paperButton(t('reading.copyKey', 'Copy Key'), () => post({ kind: 'paper-copy-key', key: entry.key })),
    );
  } else if (identifier && lookup === 'waiting') {
    parts.push(paperText('paper-title', t('reading.lookingUp', 'Looking up %@…', identifier)));
  } else if (identifier && lookup && lookup !== 'waiting' && lookup.status === 'found') {
    const found = lookup;
    const who = [found.author, found.year].filter(Boolean).join(' ');
    if (who) parts.push(paperText('paper-who', who));
    parts.push(paperText('paper-title', found.title ?? found.doi));
    parts.push(
      paperButton(t('reading.addEntry', 'Add to %@', identity?.library ?? 'My Library'), () => {
        lookup = undefined;
        post({ kind: 'paper-add', entry: found.text, key: found.key });
        renderPaper();
      }),
      paperButton(t('reading.cancel', 'Cancel'), () => {
        lookup = undefined;
        renderPaper();
      }),
    );
  } else if (identifier) {
    parts.push(paperText('paper-id', identifier));
    if (lookup && lookup !== 'waiting' && lookup.status === 'failed')
      parts.push(paperText('paper-title', lookupFailures[lookup.reason] ?? ''));
    else
      parts.push(
        paperText(
          'paper-title',
          identity?.library
            ? t('reading.notInLibrary', 'Not in %@', identity.library)
            : t('reading.noLibraryYet', 'No library chosen'),
        ),
      );
    parts.push(
      paperButton(t('reading.lookUp', 'Add to My Library…'), () => {
        lookup = 'waiting';
        post({ kind: 'paper-look-up', identifier });
        renderPaper();
      }),
    );
  }
  // Done reading: on the last page, one press marks the paper finished.
  if (status === 'finished') parts.push(paperText('paper-finished', t('reading.finished', 'Finished')));
  else if (onLastPage())
    parts.push(paperButton(t('reading.markFinished', 'Mark as Finished'), () => setReadingStatus('finished')));
  paperBar.replaceChildren(...parts);
  paperBar.hidden = parts.length === 0;
}
