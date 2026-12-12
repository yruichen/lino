// Flashcards written in Markdown notes, and the spaced-review schedule kept beside each one.
// The schedule lives in the file, as a comment after the card, so it travels with the note.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { ChangeSpec, EditorState } from '@codemirror/state';

/** When a card is next due, after how many days, and how quickly its interval grows. */
export interface Schedule {
  /** The next review, as a local date: `YYYY-MM-DD`. */
  due: string;
  /** Days between the last review and the next. */
  interval: number;
  /** The interval's growth factor in hundredths (250 means ×2.5). */
  ease: number;
}
export type Rating = 'again' | 'hard' | 'good' | 'easy';
export const ratings: readonly Rating[] = ['again', 'hard', 'good', 'easy'];

export interface Flashcard {
  /** What is asked, without the list marker or the schedule. */
  front: string;
  /** What is answered. */
  back: string;
  /** The card's source, for jumping to it. */
  from: number;
  to: number;
  /** Which direction this is: 0 as written, 1 the reverse of a two-way card. */
  side: number;
  /** How many directions its source makes: 1, or 2 for `:::` and `??`. */
  sides: number;
  /** null for a card never reviewed. */
  schedule: Schedule | null;
  /** The schedule comment of this card's source, or where one goes when there is none. */
  memo: { from: number; to: number };
  /** Every direction's schedule of this card's source, to rewrite the comment whole. */
  schedules: readonly (Schedule | null)[];
}

const MEMO = /\s*<!--SR:((?:![^!]*)+)-->\s*$/;
const MEMO_ENTRY = /^(\d{4}-\d{2}-\d{2}),(\d{1,5}),(\d{2,4})$/;
const START_EASE = 250;
const MIN_EASE = 130;
const MAX_INTERVAL = 36_500;

/** The schedules a comment holds, one per direction; a malformed entry reads as new. */
export function parseMemo(text: string): (Schedule | null)[] | null {
  const match = MEMO.exec(text);
  if (!match) return null;
  return match[1]
    .split('!')
    .slice(1)
    .map(entry => {
      const parts = MEMO_ENTRY.exec(entry.trim());
      return parts && validDate(parts[1])
        ? { due: parts[1], interval: Number(parts[2]), ease: Number(parts[3]) }
        : null;
    });
}

function validDate(text: string): boolean {
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The comment for a card's schedules. A direction never reviewed is written as due today. */
export function formatMemo(schedules: readonly (Schedule | null)[], today: string): string {
  return `<!--SR:${schedules
    .map(schedule => `!${schedule?.due ?? today},${schedule?.interval ?? 0},${schedule?.ease ?? START_EASE}`)
    .join('')}-->`;
}

/** A local date as `YYYY-MM-DD`. */
export function localDate(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function addDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + days));
  return next.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const time = (day: string) => {
    const [year, month, date] = day.split('-').map(Number);
    return Date.UTC(year, month - 1, date);
  };
  return Math.round((time(to) - time(from)) / 86_400_000);
}

/**
 * The schedule after a review: a small variant of SM-2. A card never reviewed, or
 * written as due with no interval yet, counts as new.
 */
export function rate(schedule: Schedule | null, rating: Rating, today: string): Schedule {
  const fresh = !schedule || schedule.interval < 1;
  const previous = fresh ? 0 : schedule.interval;
  let ease = schedule?.ease && schedule.ease >= MIN_EASE ? schedule.ease : START_EASE;
  let interval: number;
  const grown = Math.max(previous + 1, previous === 1 ? 3 : Math.round((previous * ease) / 100));
  if (rating === 'again') {
    interval = 1;
    ease = Math.max(MIN_EASE, ease - 20);
  } else if (rating === 'hard') {
    interval = Math.max(1, Math.round(previous * 1.2));
    ease = Math.max(MIN_EASE, ease - 15);
  } else if (rating === 'good') {
    interval = fresh ? 1 : grown;
  } else {
    interval = fresh ? 4 : Math.max(grown + 1, Math.round(((previous * ease) / 100) * 1.3));
    ease += 15;
  }
  interval = Math.min(MAX_INTERVAL, interval);
  return { due: addDays(today, interval), interval, ease };
}

/** A card is due when it is new or its date has come. */
export function isDue(card: Flashcard, today: string): boolean {
  return !card.schedule || card.schedule.due <= today;
}

/** Due cards first, the longest overdue leading, then new cards in document order. */
export function reviewQueue(cards: readonly Flashcard[], today: string): Flashcard[] {
  const due = cards.filter(card => card.schedule && card.schedule.due <= today);
  const fresh = cards.filter(card => !card.schedule);
  due.sort((a, b) => a.schedule!.due.localeCompare(b.schedule!.due) || a.from - b.from || a.side - b.side);
  return [...due, ...fresh];
}

/** The edit that stores a new schedule for one direction of a card. */
export function scheduleChange(card: Flashcard, schedule: Schedule, today: string): ChangeSpec {
  const schedules = card.schedules.map((entry, side) => (side === card.side ? schedule : entry));
  return { from: card.memo.from, to: card.memo.to, insert: ` ${formatMemo(schedules, today)}` };
}

const SEPARATOR = /(?<=\S)\s+(:::?)\s+(?=\S)/g;
// Nodes whose text is never a card: code, math, raw HTML, quotes and front matter.
const OPAQUE = /^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock|Blockquote|FrontMatter|MathBlock|Table)$/;
const INLINE_OPAQUE = /^(?:InlineCode|InlineMath|URL|Autolink|Comment)$/;

function insideInline(state: EditorState, position: number): boolean {
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(
      position,
      1,
    );
    node;
    node = node.parent
  )
    if (INLINE_OPAQUE.test(node.name)) return true;
  return false;
}

function clean(text: string): string {
  return text
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .trim();
}

/** Every card in a Markdown document, in document order, each direction separately. */
export function flashcards(state: EditorState): Flashcard[] {
  // Most documents have no cards: a plain text check spares walking their syntax tree.
  if (!/\s:::?\s|^[ \t]*\?\??[ \t]*$/m.test(state.doc.toString())) return [];
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  const cards: Flashcard[] = [];
  const push = (
    source: { front: string; back: string; from: number; to: number; sides: number },
    memo: Flashcard['memo'],
    schedules: (Schedule | null)[],
  ) => {
    if (!source.front || !source.back) return;
    const all = Array.from({ length: source.sides }, (_, side) => schedules[side] ?? null);
    for (let side = 0; side < source.sides; side++)
      cards.push({
        front: side ? source.back : source.front,
        back: side ? source.front : source.back,
        from: source.from,
        to: source.to,
        side,
        sides: source.sides,
        schedule: all[side],
        memo,
        schedules: all,
      });
  };
  tree.iterate({
    enter(node) {
      if (OPAQUE.test(node.name)) return false;
      if (node.name !== 'Paragraph') return;
      const first = state.doc.lineAt(node.from).number,
        last = state.doc.lineAt(node.to).number;
      const lines = [];
      for (let number = first; number <= last; number++) {
        const line = state.doc.line(number);
        const from = number === first ? node.from : line.from;
        lines.push({ from, to: line.to, text: state.sliceDoc(from, line.to) });
      }
      const ask = lines.findIndex(line => /^\s*\?\??\s*$/.test(line.text));
      if (ask > 0 && ask < lines.length - 1) {
        // A paragraph split by a `?` line: the lines above ask, the lines below answer.
        // The schedule goes at the end of the last answer line, where visual mode hides it.
        // A comment on the line after, as other apps write it, belongs to the card too.
        const answer = lines.slice(ask + 1);
        const end = answer[answer.length - 1];
        const trailing = MEMO.exec(end.text);
        const lastText = trailing ? end.text.slice(0, trailing.index) : end.text;
        const below = last < state.doc.lines ? state.doc.line(last + 1) : null;
        const after = !trailing && below && /^\s*<!--SR:/.test(below.text) && MEMO.exec(below.text) ? below : null;
        const answerEnd = end.from + lastText.trimEnd().length;
        push(
          {
            front: clean(
              lines
                .slice(0, ask)
                .map(line => line.text)
                .join('\n'),
            ),
            back: clean([...answer.slice(0, -1).map(line => line.text), lastText].join('\n')),
            from: lines[0].from,
            to: answerEnd,
            sides: lines[ask].text.trim() === '??' ? 2 : 1,
          },
          trailing
            ? { from: end.from + trailing.index, to: end.to }
            : // Rewriting a comment on its own line moves it up onto the answer.
              { from: answerEnd, to: after ? after.to : answerEnd },
          parseMemo(trailing ? trailing[0] : (after?.text ?? '')) ?? [],
        );
        return false;
      }
      for (const line of lines) {
        const memoMatch = MEMO.exec(line.text);
        const body = memoMatch ? line.text.slice(0, memoMatch.index) : line.text;
        SEPARATOR.lastIndex = 0;
        let separator: RegExpExecArray | null;
        while ((separator = SEPARATOR.exec(body))) {
          const at = line.from + separator.index + separator[0].indexOf(separator[1]);
          if (insideInline(state, at)) continue;
          push(
            {
              front: clean(body.slice(0, separator.index)),
              back: clean(body.slice(separator.index + separator[0].length)),
              from: line.from,
              to: line.from + body.trimEnd().length,
              sides: separator[1] === ':::' ? 2 : 1,
            },
            memoMatch
              ? { from: line.from + memoMatch.index, to: line.to }
              : { from: line.from + body.trimEnd().length, to: line.from + body.trimEnd().length },
            (memoMatch && parseMemo(memoMatch[0])) || [],
          );
          break;
        }
      }
      return false;
    },
  });
  return cards;
}
