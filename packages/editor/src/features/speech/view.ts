import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, showPanel, type Panel, type ViewUpdate } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';
import { sentences, type Sentence } from './model.ts';

// Read Aloud speaks the document from the cursor, or the selection, one sentence at a
// time, marks the sentence being spoken and keeps it in view. A bar under the text
// pauses, resumes and stops it; Escape stops it too, and so does editing.

export interface SpeechEvents {
  start(): void;
  end(): void;
}
/** The voice: the system's speech synthesis in the app, a stand-in in tests. */
export interface SpeechEngine {
  available(): boolean;
  speak(text: string, lang: string | undefined, events: SpeechEvents): void;
  cancel(): void;
  pause(): void;
  resume(): void;
}

const browserEngine: SpeechEngine = {
  available: () => typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined',
  speak(text, lang, events) {
    const utterance = new SpeechSynthesisUtterance(text);
    if (lang) {
      utterance.lang = lang;
      const voices = speechSynthesis.getVoices().filter(voice => voice.lang.toLowerCase().startsWith(lang));
      const voice = voices.find(voice => voice.default) ?? voices.find(voice => voice.localService) ?? voices[0];
      if (voice) utterance.voice = voice;
    }
    utterance.onstart = () => events.start();
    // A cancelled utterance ends with an error; the session ignores ends it did not wait for.
    utterance.onend = utterance.onerror = () => events.end();
    speechSynthesis.speak(utterance);
  },
  cancel: () => speechSynthesis.cancel(),
  pause: () => speechSynthesis.pause(),
  resume: () => speechSynthesis.resume(),
};
let engine: SpeechEngine = browserEngine;
/** Tests speak through their own engine. */
export function setSpeechEngine(next: SpeechEngine | undefined): void {
  engine = next ?? browserEngine;
}
export const speechAvailable = (): boolean => engine.available();

interface Spoken {
  range: { from: number; to: number } | null;
  paused: boolean;
}
const IDLE: Spoken = { range: null, paused: false };
const setSpoken = StateEffect.define<Spoken | null>();
const spokenMark = Decoration.mark({ class: 'ot-spoken' });

export const spokenState = StateField.define<Spoken | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setSpoken)) return effect.value;
    if (value?.range && transaction.docChanged)
      return {
        ...value,
        range: { from: transaction.changes.mapPos(value.range.from), to: transaction.changes.mapPos(value.range.to) },
      };
    return value;
  },
  provide: field => [
    EditorView.decorations.from(field, value =>
      value?.range && value.range.to > value.range.from
        ? Decoration.set(spokenMark.range(value.range.from, value.range.to))
        : Decoration.none,
    ),
    showPanel.from(field, value => (value ? view => new SpeechPanel(view) : null)),
  ],
});

class Session {
  private index = -1;
  private stopped = false;
  private readonly view: EditorView;
  private readonly queue: Sentence[];
  constructor(view: EditorView, queue: Sentence[]) {
    this.view = view;
    this.queue = queue;
  }
  begin(): void {
    this.next();
  }
  private next(): void {
    if (this.stopped) return;
    this.index++;
    const sentence = this.queue[this.index];
    if (!sentence) return void stopReading(this.view);
    const spoken = this.view.state.field(spokenState, false);
    const effects: StateEffect<unknown>[] = [
      setSpoken.of({ range: { from: sentence.from, to: sentence.to }, paused: spoken?.paused ?? false }),
    ];
    // Keep the sentence in view as the reading moves on, without jumping when it shows.
    effects.push(EditorView.scrollIntoView(sentence.from, { y: 'nearest', yMargin: 48 }));
    this.view.dispatch({ effects });
    let ended = false;
    engine.speak(sentence.text, sentence.lang, {
      start: () => {},
      end: () => {
        if (ended) return;
        ended = true;
        // Ends arrive from the voice's own queue; leave its callback before going on.
        queueMicrotask(() => this.next());
      },
    });
  }
  stop(): void {
    this.stopped = true;
    engine.cancel();
  }
}
const sessions = new WeakMap<EditorView, Session>();

export const reading = (view: EditorView): boolean => !!view.state.field(spokenState, false);

/** Ends the reading and takes the bar and the mark away. */
export function stopReading(view: EditorView): boolean {
  const session = sessions.get(view);
  sessions.delete(view);
  session?.stop();
  if (!reading(view)) return !!session;
  view.dispatch({ effects: setSpoken.of(null) });
  return true;
}

export function pauseReading(view: EditorView): boolean {
  const spoken = view.state.field(spokenState, false);
  if (!spoken) return false;
  if (spoken.paused) engine.resume();
  else engine.pause();
  view.dispatch({ effects: setSpoken.of({ ...spoken, paused: !spoken.paused }) });
  return true;
}

export type ReadingResult = 'started' | 'stopped' | 'unavailable' | 'empty';

/** Starts reading the selection, or from the cursor to the end (from the top when the
 * cursor is past the last sentence); stops a reading under way. */
export function toggleReading(view: EditorView): ReadingResult {
  if (reading(view) || sessions.has(view)) {
    stopReading(view);
    return 'stopped';
  }
  if (!engine.available()) return 'unavailable';
  const { state } = view;
  const locale = state.facet(localeFacet);
  const latin = ['de', 'fr', 'es'].includes(locale) ? locale : 'en';
  const main = state.selection.main;
  let queue = main.empty
    ? sentences(state, main.from, state.doc.length, latin)
    : sentences(state, main.from, main.to, latin);
  if (!queue.length && main.empty) queue = sentences(state, 0, state.doc.length, latin);
  if (!queue.length) return 'empty';
  const session = new Session(view, queue);
  sessions.set(view, session);
  view.dispatch({ effects: setSpoken.of({ ...IDLE }) });
  session.begin();
  return 'started';
}

class SpeechPanel implements Panel {
  readonly dom: HTMLElement;
  private readonly label: HTMLElement;
  private readonly pause: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private readonly view: EditorView;
  constructor(view: EditorView) {
    this.view = view;
    this.dom = document.createElement('div');
    this.dom.className = 'ot-speech-panel';
    this.dom.setAttribute('role', 'toolbar');
    this.label = document.createElement('span');
    this.label.className = 'ot-speech-label';
    this.label.setAttribute('aria-live', 'polite');
    this.pause = document.createElement('button');
    this.pause.type = 'button';
    this.pause.addEventListener('click', () => pauseReading(this.view));
    this.stop = document.createElement('button');
    this.stop.type = 'button';
    this.stop.className = 'ot-speech-stop';
    this.stop.addEventListener('click', () => stopReading(this.view));
    // The buttons act on the reading; the cursor stays in the text.
    for (const button of [this.pause, this.stop]) button.addEventListener('mousedown', event => event.preventDefault());
    this.dom.append(this.label, this.pause, this.stop);
    this.render();
  }
  private render(): void {
    const locale = this.view.state.facet(localeFacet);
    const paused = !!this.view.state.field(spokenState, false)?.paused;
    this.label.textContent = tFor(locale, paused ? 'speech.paused' : 'speech.reading');
    this.pause.textContent = tFor(locale, paused ? 'speech.resume' : 'speech.pause');
    this.stop.textContent = tFor(locale, 'speech.stop');
    this.stop.title = tFor(locale, 'speech.stopHint');
  }
  update(update: ViewUpdate): void {
    if (update.transactions.some(transaction => transaction.effects.some(effect => effect.is(setSpoken))))
      this.render();
    else if (update.startState.facet(localeFacet) !== update.state.facet(localeFacet)) this.render();
  }
}

/** The mark, the bar, Escape, and stopping when the text changes or the editor goes. */
export const readAloud: Extension = [
  spokenState,
  Prec.high(keymap.of([{ key: 'Escape', run: view => reading(view) && stopReading(view) }])),
  ViewPlugin.fromClass(
    class {
      private readonly view: EditorView;
      constructor(view: EditorView) {
        this.view = view;
      }
      update(update: ViewUpdate) {
        // What comes next was measured on the old text; editing ends the reading.
        if (update.docChanged && sessions.has(this.view)) queueMicrotask(() => stopReading(this.view));
      }
      destroy() {
        sessions.get(this.view)?.stop();
        sessions.delete(this.view);
      }
    },
  ),
];
