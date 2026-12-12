// Read Aloud in the PDF reader: the system voice reads the paper from where the reader is,
// or just the selected text, sentence by sentence. The sentence being read is framed on its
// page and kept in view, and a bar at the foot of the reader pauses, resumes and stops it.
// Escape stops it too, and so does opening another paper.
import type { PdfView } from './pdf.ts';
import {
  latinLanguage,
  offsetBelow,
  selectionPlace,
  sentencesFrom,
  type SpokenSentence,
  type TextPlace,
} from './pdf-speech.ts';
import { t } from './i18n.ts';

/** The voice: the system's speech synthesis in the app, a stand-in in tests. */
export interface Voice {
  available(): boolean;
  speak(text: string, lang: string | undefined, end: () => void): void;
  cancel(): void;
  pause(): void;
  resume(): void;
}

const systemVoice: Voice = {
  available: () => typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined',
  speak(text, lang, end) {
    const utterance = new SpeechSynthesisUtterance(text);
    if (lang) {
      utterance.lang = lang;
      const voices = speechSynthesis.getVoices().filter(voice => voice.lang.toLowerCase().startsWith(lang));
      const voice = voices.find(voice => voice.default) ?? voices.find(voice => voice.localService) ?? voices[0];
      if (voice) utterance.voice = voice;
    }
    // A cancelled utterance ends with an error; the session ignores ends it did not wait for.
    utterance.onend = utterance.onerror = () => end();
    speechSynthesis.speak(utterance);
  },
  cancel: () => speechSynthesis.cancel(),
  pause: () => speechSynthesis.pause(),
  resume: () => speechSynthesis.resume(),
};
let voice = systemVoice;
/** For tests: a voice that records what it is asked to say. */
export function useVoice(next: Voice): void {
  voice = next;
}

/** What the reading needs from the reader. */
export interface SpeechTarget {
  view(): PdfView | undefined;
  /** The page (from 0) and how far down it the reader is. */
  place(): { index: number; fraction: number };
  /** Where the bar goes. */
  container(): HTMLElement;
  focus(): void;
}

let session = 0;
let paused = false;
let current: SpokenSentence | null = null;
let target: SpeechTarget | undefined;

const bar = document.createElement('div');
bar.className = 'reader-speech';
bar.setAttribute('role', 'toolbar');
bar.hidden = true;
const label = document.createElement('span');
label.className = 'reader-speech-label';
const pauseButton = document.createElement('button');
pauseButton.type = 'button';
pauseButton.addEventListener('click', () => pauseReading());
const stopButton = document.createElement('button');
stopButton.type = 'button';
stopButton.className = 'reader-speech-stop';
stopButton.addEventListener('click', () => stopReading());
for (const button of [pauseButton, stopButton]) button.addEventListener('mousedown', event => event.preventDefault());
bar.append(label, pauseButton, stopButton);

function drawBar(): void {
  label.textContent = paused ? t('reading.speechPaused', 'Paused') : t('reading.speechReading', 'Reading aloud');
  pauseButton.textContent = paused ? t('reading.speechResume', 'Resume') : t('reading.speechPause', 'Pause');
  stopButton.textContent = t('reading.speechStop', 'Stop');
}

export const speechAvailable = (): boolean => voice.available();
export const readingAloud = (): boolean => !bar.hidden;
export const readingPaused = (): boolean => paused;

/**
 * Reads the selected text, when there is a selection, or else the paper from the first
 * line in view to its end. Returns false when there is nothing to read.
 */
export async function readAloud(reader: SpeechTarget): Promise<boolean> {
  const view = reader.view();
  if (!view || !voice.available()) return false;
  stopReading();
  const mine = ++session;
  target = reader;
  const pages = await view.pageTexts();
  if (mine !== session || !pages.length) return false;
  let start: TextPlace, end: TextPlace | undefined;
  const selected = view.selection().filter(piece => piece.text.trim());
  const first = selected[0],
    last = selected.at(-1);
  const from =
    first && pages[first.index] ? selectionPlace(pages[first.index], first.index, first.text, first.rects[0]) : null;
  const to = last && pages[last.index] ? selectionPlace(pages[last.index], last.index, last.text, last.rects[0]) : null;
  if (first && last && from && to) {
    start = { index: first.index, offset: from.from };
    end = { index: last.index, offset: to.to };
    getSelection()?.removeAllRanges();
  } else {
    const place = reader.place();
    start = { index: place.index, offset: offsetBelow(pages[place.index] ?? pages[0], place.fraction) };
  }
  const latin = latinLanguage(
    pages
      .slice(start.index, start.index + 3)
      .map(page => page.text)
      .join(' '),
  );
  const sentences = sentencesFrom(pages, start, end, latin);
  const opening = sentences.next();
  // A scanned page has pictures of words, not text: say so, briefly, rather than nothing.
  if (opening.done) {
    showNothing(reader);
    return false;
  }
  paused = false;
  bar.hidden = false;
  drawBar();
  reader.container().append(bar);
  let step: IteratorResult<SpokenSentence> = opening;
  const next = (): void => {
    if (mine !== session) return;
    if (step.done) return stopReading();
    current = step.value;
    view.setSpoken(current);
    let ended = false;
    voice.speak(current.text, current.lang, () => {
      if (ended || mine !== session) return;
      ended = true;
      // Ends arrive from the voice's own queue; leave its callback before going on.
      step = sentences.next();
      queueMicrotask(next);
    });
  };
  next();
  return true;
}

const nothing = document.createElement('div');
nothing.className = 'reader-speech';
nothing.setAttribute('role', 'status');
let nothingTimer: ReturnType<typeof setTimeout> | undefined;
function showNothing(reader: SpeechTarget): void {
  nothing.textContent = t('reading.speechNothing', 'There is no text here to read aloud.');
  reader.container().append(nothing);
  clearTimeout(nothingTimer);
  nothingTimer = setTimeout(() => nothing.remove(), 3000);
}

/** Pauses the reading, or resumes it where it paused. */
export function pauseReading(): void {
  if (!readingAloud()) return;
  paused = !paused;
  if (paused) voice.pause();
  else voice.resume();
  drawBar();
}

/** Ends the reading and takes the bar and the frame away. */
export function stopReading(): void {
  const was = readingAloud();
  session++;
  if (current) target?.view()?.setSpoken(null);
  current = null;
  paused = false;
  bar.hidden = true;
  bar.remove();
  if (was) {
    voice.cancel();
    target?.focus();
  }
}

// On the window, after the page's own listeners: an Escape that closed something else
// (the find bar, a menu) leaves the reading going.
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !readingAloud()) return;
  const element = event.target;
  if (element instanceof Element && element.closest('input, textarea, [contenteditable="true"], #overlay > *')) return;
  event.preventDefault();
  stopReading();
});
