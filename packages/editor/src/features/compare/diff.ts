// A small text diff for comparing a document with its saved version: lines are compared
// first, then the words of each changed block, so a one-word edit shows as one word and
// not as a whole paragraph. Pure functions, no editor state.

/** A change from the old text to the new one, as character ranges in each. */
export interface Change {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

/** Past this many edits between two blocks, the diff gives up and reports one change. */
const MAX_EDITS = 1000;

/**
 * Myers' O(ND) diff of two token lists. Returns the matching runs as [indexA, indexB, length],
 * or null when the lists differ by more than MAX_EDITS.
 */
function matches(a: readonly string[], b: readonly string[]): [number, number, number][] | null {
  const n = a.length,
    m = b.length,
    max = Math.min(n + m, MAX_EDITS),
    offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;
  // Walk back through the saved frontiers to recover the snakes.
  const runs: [number, number, number][] = [];
  let x = n,
    y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = prev[offset + prevK];
    const prevY = prevX - prevK;
    const startX = down ? prevX : prevX + 1;
    const startY = startX - k;
    if (x > startX) runs.push([startX, startY, x - startX]);
    x = prevX;
    y = prevY;
  }
  if (x > 0) runs.push([0, 0, x]);
  return runs.reverse();
}

/** Turns matching runs into changes between them, in token indices. */
function gaps(runs: [number, number, number][], n: number, m: number): Change[] {
  const changes: Change[] = [];
  let a = 0,
    b = 0;
  for (const [ra, rb, length] of [...runs, [n, m, 0] as [number, number, number]]) {
    if (ra > a || rb > b) changes.push({ fromA: a, toA: ra, fromB: b, toB: rb });
    a = ra + length;
    b = rb + length;
  }
  return changes;
}

/** Splits text into tokens whose joined length gives offsets: lines with their newline. */
function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
/** Words, runs of spaces and single other characters, so punctuation changes stay small. */
function words(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

function offsets(tokens: readonly string[], start: number): number[] {
  const at = [start];
  for (const token of tokens) at.push(at[at.length - 1] + token.length);
  return at;
}

/** Diffs token lists and maps the changes back to character offsets from `startA` and `startB`. */
function diffTokens(a: string[], b: string[], startA: number, startB: number): Change[] | null {
  const runs = matches(a, b);
  if (!runs) return null;
  const at = offsets(a, startA),
    bt = offsets(b, startB);
  return gaps(runs, a.length, b.length).map(change => ({
    fromA: at[change.fromA],
    toA: at[change.toA],
    fromB: bt[change.fromB],
    toB: bt[change.toB],
  }));
}

/** The changes that turn `before` into `after`, in order. */
export function diffText(before: string, after: string): Change[] {
  if (before === after) return [];
  // Common start and end are trimmed first, so a small edit in a long document is cheap.
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < shortest - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  )
    end++;
  // Widen to whole lines, so the line diff below lines up with line starts.
  const lineStart = start === 0 ? 0 : before.lastIndexOf('\n', start - 1) + 1;
  const tailA = before.indexOf('\n', before.length - end);
  const tailB = after.indexOf('\n', after.length - end);
  const endA = tailA < 0 ? before.length : tailA + 1;
  const endB = tailB < 0 ? after.length : tailB + 1;
  const a = before.slice(lineStart, endA),
    b = after.slice(lineStart, endB);
  const blocks = diffTokens(lines(a), lines(b), lineStart, lineStart) ?? [
    { fromA: lineStart, toA: endA, fromB: lineStart, toB: endB },
  ];
  const result: Change[] = [];
  for (const block of blocks) {
    const oldText = before.slice(block.fromA, block.toA),
      newText = after.slice(block.fromB, block.toB);
    // A block replaced by another is refined by words, unless it is too large to be worth it.
    const refined =
      oldText && newText && oldText.length + newText.length < 20000
        ? diffTokens(words(oldText), words(newText), block.fromA, block.fromB)
        : null;
    for (const change of refined ?? [block]) {
      // Changes split only by a space read as one: "10000" → "ten thousand", not two edits.
      const last = result[result.length - 1];
      const sameKind =
        last &&
        ((last.fromA === last.toA && change.fromA === change.toA) ||
          (last.fromB === last.toB && change.fromB === change.toB));
      if (last && !sameKind && /^[ \t]+$/.test(before.slice(last.toA, change.fromA)))
        result[result.length - 1] = { fromA: last.fromA, toA: change.toA, fromB: last.fromB, toB: change.toB };
      else result.push(change);
    }
  }
  return result.map((change, index) => slide(before, after, change, result[index + 1]));
}

/**
 * A pure insertion or removal can often sit in more than one place ("\n\nB" or "B\n\n"
 * after "A"). Slide it forward to whole lines where it can, so a removed paragraph reads
 * as that paragraph and not as the blank line before it.
 */
function slide(before: string, after: string, change: Change, next: Change | undefined): Change {
  const removal = change.fromB === change.toB;
  if (removal === (change.fromA === change.toA)) return change;
  const text = removal ? before : after;
  let from = removal ? change.fromA : change.fromB,
    to = removal ? change.toA : change.toB;
  const limit = Math.min(text.length, next ? (removal ? next.fromA : next.fromB) : text.length);
  const whole = (f: number, t: number) => (f === 0 || text[f - 1] === '\n') && text[t - 1] === '\n';
  let shift = 0;
  while (!whole(from + shift, to + shift) && to + shift < limit && text[from + shift] === text[to + shift]) shift++;
  // A blank line at its start moves to its end: the paragraph, then the gap after it.
  while (
    whole(from + shift, to + shift) &&
    text[from + shift] === '\n' &&
    to + shift < limit &&
    text[to + shift] === '\n'
  )
    shift++;
  if (!shift || !whole(from + shift, to + shift)) return change;
  from += shift;
  to += shift;
  return removal
    ? { fromA: from, toA: to, fromB: change.fromB + shift, toB: change.fromB + shift }
    : { fromA: change.fromA + shift, toA: change.fromA + shift, fromB: from, toB: to };
}

/** Applies changes to `before`, giving `after`; used to check the diff. */
export function applyChanges(before: string, after: string, changes: readonly Change[]): string {
  let out = '',
    at = 0;
  for (const change of changes) {
    out += before.slice(at, change.fromA) + after.slice(change.fromB, change.toB);
    at = change.toA;
  }
  return out + before.slice(at);
}
