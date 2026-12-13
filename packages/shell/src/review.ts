// The Library's Review page: the flashcards due today across the folder's notes. The host
// reads the notes that may hold cards; the editor counts their cards the way a review
// shows them. A note opens with its review started, and the counts follow along as its
// cards are rated.
import type { CardNotes } from '@lino/protocol/generated/CardNotes';
import { t } from './i18n.ts';
import type { Row } from './rows.ts';
import { lino, post, state } from './state.ts';

interface Counted {
  path: string;
  relative: string;
  name: string;
  total: number;
  due: number;
}

/** Undefined until the host has read the notes; null when there is no folder. */
let notes: Counted[] | null | undefined;
/** The notes read but not yet counted, while the editor's script is still loading. */
let uncounted: CardNotes | null = null;
let truncated = false;
let listedRoot: string | null | undefined;
let requested = false;
let rerender: () => void = () => {};
/** A note opened from the page, whose review starts once its cards are counted. */
let pending: string | null = null;

function ensureListed(): void {
  if (listedRoot !== state.root) {
    listedRoot = state.root;
    notes = undefined;
    uncounted = null;
    requested = false;
  }
  if (!requested && state.root) {
    requested = true;
    post({ kind: 'card-notes' });
  }
}

/** The page or the Library section is drawn: reads the notes when they have not been,
 * or the folder changed. */
export function reviewDrawn(again: () => void): void {
  rerender = again;
  ensureListed();
  count();
}

/** Reads the notes again the next time the page is drawn: when it is chosen. */
export function relistReview(): void {
  requested = false;
}

function count(): void {
  if (!uncounted) return;
  const counter = lino()?.flashcardCounts;
  if (!counter) return;
  const read = uncounted;
  uncounted = null;
  const counts = counter(read.notes.map(note => note.text));
  notes = read.notes
    .map((note, index) => ({
      path: note.path,
      relative: note.relative,
      name: note.name,
      total: counts[index]?.total ?? 0,
      due: counts[index]?.due ?? 0,
    }))
    .filter(note => note.total > 0);
  truncated = read.truncated;
}

export function cardNotes(next: CardNotes | null): void {
  uncounted = next;
  if (!next) notes = null;
  count();
  rerender();
}

/** The open note's cards were counted again, as after a rating: its row follows, and a
 * review asked for from the page starts. */
export function reviewCounted(flashcards: { total: number; due: number } | undefined): void {
  const current = state.current;
  if (!current || state.document?.documentKind !== 'markdown') return;
  if (pending === current) {
    pending = null;
    if (flashcards?.due) void lino()?.command('review-flashcards');
  }
  if (!notes || !flashcards) return;
  const index = notes.findIndex(note => note.relative === current);
  const was = notes[index];
  if (was && was.total === flashcards.total && was.due === flashcards.due) return;
  if (was) notes[index] = { ...was, ...flashcards };
  // A note that gained its first card joins the list the next time it is read.
  else return;
  rerender();
}

function noteRow(note: Counted): Row {
  return {
    key: note.path,
    render(element) {
      element.classList.add('review-note-row');
      element.classList.toggle('done', note.due === 0);
      element.innerHTML = '<span class="dot"></span><span class="label"></span><span class="detail"></span>';
      element.querySelector('.label')!.textContent = note.name.replace(/\.(md|markdown|mdown|mkd)$/i, '');
      element.querySelector('.detail')!.textContent = note.due
        ? t('library.cardsDue', '%ld due', note.due.toLocaleString())
        : note.total.toLocaleString();
      element.title = [
        note.relative,
        t(
          'library.cardsInNote',
          '%1$ld cards, %2$ld due today',
          note.total.toLocaleString(),
          note.due.toLocaleString(),
        ),
      ].join('\n');
    },
    activate() {
      if (note.relative === state.current) {
        if (note.due) void lino()?.command('review-flashcards');
        return;
      }
      pending = note.due ? note.relative : null;
      post({ kind: 'open-file', path: note.path });
    },
  };
}

/** The rows to show, notes with cards due first, and what to say instead of them. */
export function reviewRows(): { rows: Row[]; empty: string; notes: string[] } {
  if (notes === undefined) return { rows: [], empty: t('library.counting', 'Counting flashcards…'), notes: [] };
  if (notes === null)
    return { rows: [], empty: t('navigation.empty', 'Open a folder to see its documents here.'), notes: [] };
  const sorted = [...notes].sort((a, b) => b.due - a.due || a.relative.localeCompare(b.relative));
  const total = notes.reduce((sum, note) => sum + note.due, 0);
  const lines = notes.length
    ? [
        total
          ? t('library.dueToday', '%ld cards due today. Choose a note to review it.', total.toLocaleString())
          : t('library.nothingDue', 'Nothing is due today.'),
      ]
    : [];
  if (truncated) lines.push(t('library.notesLeftOut', 'Some notes in this folder were not read.'));
  return {
    rows: sorted.map(noteRow),
    empty: t('library.noCards', 'Write a card in a note as Term :: definition, and it shows here when it is due.'),
    notes: lines,
  };
}

/** How many cards are due today across the folder; null until counted. */
export function cardsDueCount(): number | null {
  return notes ? notes.reduce((sum, note) => sum + note.due, 0) : null;
}
