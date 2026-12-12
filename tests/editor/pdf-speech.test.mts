import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import { pageText, type FoundMatch, type PageText } from '../../packages/shell/src/pdf-find.ts';
import {
  latinLanguage,
  offsetBelow,
  pageSentences,
  selectionPlace,
  sentencesFrom,
} from '../../packages/shell/src/pdf-speech.ts';

const dom = setupDOM();
after(() => dom.dom.window.close());

const line = (text: string, y: number, eol = true) => ({ text, eol, box: { x: 0.1, y, width: 0.8, height: 0.02 } });

const paper: PageText[] = [
  pageText([
    line('Attention Is All You Need', 0.05),
    line('The dominant sequence transduction models are based on com-', 0.2),
    line('plex recurrent networks. We propose a new archi-', 0.23),
    line('tecture, the Transformer.', 0.26),
    line('1', 0.95, false),
  ]),
  pageText([line('Experiments on two tasks show these models are better. 注意力就是一切。', 0.1, false)]),
];

test('a page is read as sentences: broken lines run on, hyphenated words are whole, page numbers are not read', () => {
  const sentences = pageSentences(paper[0], 0);
  assert.deepEqual(
    sentences.map(sentence => sentence.text),
    [
      'Attention Is All You Need The dominant sequence transduction models are based on complex recurrent networks.',
      'We propose a new architecture, the Transformer.',
    ],
  );
  // Each sentence points back at the characters it came from, and is framed line by line.
  const second = sentences[1];
  assert.equal(paper[0].text.slice(second.from, second.to), 'We propose a new archi-\ntecture, the Transformer.');
  assert.equal(second.rects.length, 2);
  assert.equal(second.lang, 'en');
  // A sentence in Chinese gets a Chinese voice.
  assert.deepEqual(
    pageSentences(paper[1], 1, 'de').map(sentence => [sentence.text, sentence.lang]),
    [
      ['Experiments on two tasks show these models are better.', 'de'],
      ['注意力就是一切。', 'zh'],
    ],
  );
});

test('a long sentence is read in parts, after a comma where it can', () => {
  const words = Array.from({ length: 40 }, (_, at) => `word${at}`).join(' ');
  const long = pageText([line(`${words}, ${words}.`, 0.1, false)]);
  const parts = pageSentences(long, 0).map(sentence => sentence.text);
  assert.ok(parts.length >= 2);
  assert.ok(parts.every(part => part.length <= 280));
  assert.ok(parts[0].endsWith(','));
  assert.equal(parts.join(' '), `${words}, ${words}.`);
});

test('reading starts at the sentence a place falls in, and stops after the one the end falls in', () => {
  const start = paper[0].text.indexOf('propose');
  const read = [...sentencesFrom(paper, { index: 0, offset: start })].map(sentence => sentence.text);
  assert.equal(read[0], 'We propose a new architecture, the Transformer.');
  assert.equal(read.length, 3, 'and on to the next page');
  const until = [...sentencesFrom(paper, { index: 0, offset: 0 }, { index: 0, offset: start })];
  assert.equal(until.length, 2);
  // The first line in view: everything above a fraction of the page is skipped.
  assert.equal(offsetBelow(paper[0], 0.21), paper[0].text.indexOf('The dominant'));
  assert.equal(offsetBelow(paper[0], 0), 0);
});

test('selected text is found in its page, nearest where it is drawn', () => {
  const page = pageText([line('the model; the model works.', 0.1, true), line('And the model fails.', 0.5, false)]);
  const place = selectionPlace(page, 0, 'the model fails.', { x: 0.1, y: 0.5, width: 0.3, height: 0.02 })!;
  assert.equal(page.text.slice(place.from, place.to), 'the model fails.');
  assert.equal(selectionPlace(page, 0, 'nowhere at all'), null);
});

test('a paper in Latin script is read in the language its common words show', () => {
  assert.equal(latinLanguage('The results of this study show that the model is robust.'), 'en');
  assert.equal(latinLanguage('Die Ergebnisse zeigen, dass das Modell nicht robust ist und die Daten fehlen.'), 'de');
  assert.equal(latinLanguage('Les résultats de cette étude montrent que le modèle est robuste dans les cas.'), 'fr');
  assert.equal(latinLanguage('12345'), 'en');
});

interface Speech {
  useVoice(voice: {
    available(): boolean;
    speak(text: string, lang: string | undefined, end: () => void): void;
    cancel(): void;
    pause(): void;
    resume(): void;
  }): void;
  readAloud(target: {
    view(): unknown;
    place(): { index: number; fraction: number };
    container(): HTMLElement;
    focus(): void;
  }): Promise<boolean>;
  pauseReading(): void;
  stopReading(): void;
  readingAloud(): boolean;
}

test('Read Aloud reads on from the first line in view, frames each sentence, and pauses and stops', async () => {
  // Named in a variable so the editor's type check stays out of PDF.js's bundler imports.
  const path = '../../packages/shell/src/reading-speech.ts';
  const speech: Speech = await import(path);
  const said: string[] = [];
  const calls: string[] = [];
  let finish: (() => void) | undefined;
  speech.useVoice({
    available: () => true,
    speak(text, _lang, end) {
      said.push(text);
      finish = end;
    },
    cancel: () => calls.push('cancel'),
    pause: () => calls.push('pause'),
    resume: () => calls.push('resume'),
  });
  const framed: (string | null)[] = [];
  const view = {
    pageTexts: async () => paper,
    selection: () => [],
    setSpoken: (sentence: FoundMatch | null) =>
      framed.push(sentence ? paper[sentence.index].text.slice(sentence.from, sentence.to) : null),
  };
  const container = document.createElement('div');
  let focused = 0;
  const target = {
    view: () => view,
    place: () => ({ index: 0, fraction: 0.22 }),
    container: () => container,
    focus: () => focused++,
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(await speech.readAloud(target), true);
  assert.equal(said.length, 1);
  // The sentence the first line in view falls inside is read whole.
  assert.match(said[0], /^Attention Is All You Need The dominant/);
  assert.ok(container.querySelector('.reader-speech'));
  assert.equal(container.querySelector('.reader-speech-label')!.textContent, 'Reading aloud');

  finish!();
  await tick();
  assert.equal(said[1], 'We propose a new architecture, the Transformer.');
  assert.equal(framed.at(-1), 'We propose a new archi-\ntecture, the Transformer.');

  speech.pauseReading();
  assert.equal(container.querySelector('.reader-speech-label')!.textContent, 'Paused');
  speech.pauseReading();
  assert.deepEqual(calls, ['pause', 'resume']);

  // Escape stops it: the bar and the frame go, and the reader has the keyboard back.
  // An Escape that something else used first (here, a cancelled one) leaves it reading.
  const used = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  used.preventDefault();
  document.dispatchEvent(used);
  assert.equal(speech.readingAloud(), true);
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(speech.readingAloud(), false);
  assert.equal(container.querySelector('.reader-speech'), null);
  assert.equal(framed.at(-1), null);
  assert.equal(focused, 1);
  assert.equal(calls.at(-1), 'cancel');
  // An end that arrives after the stop reads nothing more.
  finish!();
  await tick();
  assert.equal(said.length, 2);

  // A page with no text (a scan) says so, and nothing is read.
  const scanned = { ...view, pageTexts: async () => [pageText([])] };
  assert.equal(await speech.readAloud({ ...target, view: () => scanned }), false);
  assert.match(container.textContent!, /no text here/);
  assert.equal(speech.readingAloud(), false);
});
