// A writing sprint: a set stretch of time with the words written in it counted as you go.
// This is the arithmetic only, so it can be tested without a window; status.ts shows it.

/** What a sprint came to, for the line that stays in the status bar after it. */
export interface SprintSummary {
  /** Whole minutes written, at least one. */
  minutes: number;
  /** Words added across every document written in, less any removed. */
  words: number;
  /** Ran to its end, rather than stopped early. */
  finished: boolean;
}

interface Count {
  latest: number;
  previous?: number;
  at: number;
}

export const SPRINT_LENGTHS = [15, 25, 45] as const;

export class WritingSprint {
  readonly minutes: number;
  readonly started: number;
  readonly ends: number;
  // Each document counts from the words it had when first seen during the sprint, so
  // opening a long file adds nothing and writing in two notes adds both.
  private readonly baselines = new Map<string, number>();
  private readonly counts = new Map<string, Count>();
  private suspect: { session: string; words: number } | undefined;

  constructor(minutes: number, now: number) {
    this.minutes = minutes;
    this.started = now;
    this.ends = now + minutes * 60_000;
  }

  /** A document's word count, as the editor reports it; selections are not counts. */
  count(session: string, words: number, now: number): void {
    // A count that reached the window just before a switch may belong to the document
    // opening; when the opening one's first count matches it, it was never the old one's.
    const suspect = this.suspect;
    this.suspect = undefined;
    if (suspect && suspect.session !== session && !this.baselines.has(session) && suspect.words === words) {
      const old = this.counts.get(suspect.session);
      if (old && old.previous !== undefined) this.counts.set(suspect.session, { latest: old.previous, at: old.at });
    }
    if (!this.baselines.has(session)) this.baselines.set(session, words);
    const before = this.counts.get(session);
    this.counts.set(session, { latest: words, previous: before?.latest, at: now });
  }

  /** The window moved to another document; `previous` was the one shown before. */
  switched(previous: string | undefined, now: number): void {
    const last = previous === undefined ? undefined : this.counts.get(previous);
    if (previous !== undefined && last && last.previous !== undefined && now - last.at < 1000)
      this.suspect = { session: previous, words: last.latest };
  }

  /** Net words added so far. */
  words(): number {
    let total = 0;
    for (const [session, base] of this.baselines) total += (this.counts.get(session)?.latest ?? base) - base;
    return total;
  }

  remaining(now: number): number {
    return Math.max(0, this.ends - now);
  }

  done(now: number): boolean {
    return now >= this.ends;
  }

  summary(now: number, finished: boolean): SprintSummary {
    const elapsed = finished
      ? this.minutes
      : Math.max(1, Math.round((Math.min(now, this.ends) - this.started) / 60_000));
    return { minutes: elapsed, words: this.words(), finished };
  }
}

/** Time left as m:ss, rounding up so the last second still reads 0:01. */
export function sprintClock(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Words as a signed figure: +156, −12, or 0. */
export function signedWords(words: number): string {
  if (words > 0) return `+${words.toLocaleString()}`;
  if (words < 0) return `−${Math.abs(words).toLocaleString()}`;
  return '0';
}
