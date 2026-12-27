// The flashcards due today across the folder's notes, which the Library window lists. The
// host reads the notes that may hold cards; the editor counts their cards the way a review
// shows them. A note with cards due opens with its review started.
import type { CardNotes } from '@lino/protocol/generated/CardNotes';
import { found } from './papers.ts';
import { lino, post, state } from './state.ts';

export interface CountedNote {
  path: string;
  relative: string;
  name: string;
  total: number;
  due: number;
}

/** Undefined until the host has read the notes; null when there is no folder. */
let notes: CountedNote[] | null | undefined;
/** The notes read but not yet counted, while the editor's script is still loading. */
let uncounted: CardNotes | null = null;
let truncated = false;
let listedRoot: string | null | undefined;
let requested = false;
let redraw: () => void = () => {};

/** The window is drawn: reads the notes when they have not been, or the folder changed. */
export function reviewDrawn(again: () => void): void {
  redraw = again;
  if (listedRoot !== state.root) {
    listedRoot = state.root;
    notes = undefined;
    uncounted = null;
    requested = false;
  }
  if (!requested) {
    requested = true;
    post({ kind: 'card-notes' });
  }
  count();
}

/** Reads the notes again the next time the window is drawn. */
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
    .filter(note => note.total > 0)
    .sort((a, b) => b.due - a.due || a.relative.localeCompare(b.relative));
  truncated = read.truncated;
}

export function cardNotes(next: CardNotes | null): void {
  uncounted = next;
  if (!next) notes = null;
  redraw();
}

export const listedNotes = (): CountedNote[] | null | undefined => notes;
export const someNotesUnread = (): boolean => truncated;

/** The notes with cards whose path matches `query`, those with cards due first. */
export const notesMatching = (query: string): CountedNote[] =>
  (notes ?? []).filter(note => found(query, [note.relative]));

/** How many cards are due today across the folder; null until counted. */
export const cardsDueCount = (): number | null => (notes ? notes.reduce((sum, note) => sum + note.due, 0) : null);

export const noteTitle = (note: CountedNote): string => note.name.replace(/\.(md|markdown|mdown|mkd)$/i, '');

/** Opens the note, with its review started when cards are due. */
export const openNote = (note: CountedNote): void =>
  post({ kind: note.due ? 'open-review' : 'open-file', path: note.path });
