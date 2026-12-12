// The writing sprint in the window: started from the View menu or the palette, shown in the
// status bar while it runs, and summed up there when it ends until you dismiss it.
import { state } from './state.ts';
import { t } from './i18n.ts';
import { isBibliography } from './preview.ts';
import { signedWords, sprintClock, WritingSprint, type SprintSummary } from './sprint.ts';

let sprint: WritingSprint | null = null;
let summary: SprintSummary | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;
let dismissTimer: ReturnType<typeof setTimeout> | undefined;
let rerender: () => void = () => {};

/** How the status bar is redrawn, given once at start-up. */
export function sprintRenders(render: () => void): void {
  rerender = render;
}

export const sprintRunning = () => sprint !== null;

export function startSprint(minutes: number): void {
  stopTicking();
  summary = null;
  sprint = new WritingSprint(minutes, Date.now());
  const session = state.document?.sessionId;
  if (session && state.words !== null && !state.selection && !isBibliography())
    sprint.count(session, state.words, Date.now());
  ticker = setInterval(tick, 1000);
  rerender();
}

/** Ends the sprint early, keeping what it came to. */
export function stopSprint(): void {
  if (sprint) finish(false);
}

/** The editor's word count for the shown document. */
export function sprintCounted(words: number, selection: boolean): void {
  const session = state.document?.sessionId;
  if (!sprint || !session || selection || isBibliography()) return;
  sprint.count(session, words, Date.now());
}

/** The window moved from one document to another. */
export function sprintSwitched(previous: string | undefined): void {
  sprint?.switched(previous, Date.now());
}

function tick(): void {
  if (sprint?.done(Date.now())) finish(true);
  else rerender();
}

function finish(finished: boolean): void {
  if (!sprint) return;
  summary = sprint.summary(Date.now(), finished);
  sprint = null;
  stopTicking();
  // The summary waits a while for someone who looked away, then clears itself.
  dismissTimer = setTimeout(dismiss, 10 * 60_000);
  rerender();
}

function dismiss(): void {
  summary = null;
  clearTimeout(dismissTimer);
  rerender();
}

function stopTicking(): void {
  clearInterval(ticker);
  clearTimeout(dismissTimer);
  ticker = undefined;
}

/** The status bar's sprint item, or nothing when no sprint runs or waits to be read. */
export function sprintStatus(): HTMLElement | null {
  if (!sprint && !summary) return null;
  const item = document.createElement('button');
  item.className = 'status-action status-sprint';
  if (sprint) {
    item.classList.add('running');
    item.textContent = t(
      'sprint.status',
      'Sprint %@ · %@ words',
      sprintClock(sprint.remaining(Date.now())),
      signedWords(sprint.words()),
    );
    item.title = t('sprint.stopTitle', 'Stop the writing sprint');
    item.addEventListener('click', stopSprint);
  } else if (summary) {
    item.textContent = summary.finished
      ? t('sprint.done', 'Sprint done · %@ words in %ld min', signedWords(summary.words), summary.minutes)
      : t('sprint.stopped', 'Sprint stopped · %@ words in %ld min', signedWords(summary.words), summary.minutes);
    item.title = t('sprint.dismissTitle', 'Dismiss');
    item.addEventListener('click', dismiss);
  }
  return item;
}
