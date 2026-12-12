import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { setupDOM } from './dom.mts';
import { sentences } from '../../packages/editor/src/features/speech/model.ts';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { referenceSyntax } from '../../packages/editor/src/features/references/syntax.ts';
import type { EditorHostEvent } from '../../packages/protocol/src/client/editor-host.ts';

const dom = setupDOM();
after(() => dom.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { setSpeechEngine } = await import('../../packages/editor/src/features/speech/view.ts');

const DOC = [
  '# A **bold** title',
  '',
  'First sentence with a [link](https://example.com/a.b). Second one has `code`[^1] and $x^2$ in it.',
  '',
  '```js',
  'skipped();',
  '```',
  '',
  '- A list item.',
  '',
  '$$',
  'E = mc^2',
  '$$',
  '',
  '中文的句子。第二句。',
  '',
  '[^1]: A footnote that is not read.',
].join('\n');

function state(doc = DOC) {
  return EditorState.create({
    doc,
    extensions: markdown({ base: markdownLanguage, extensions: [mathSyntax, referenceSyntax] }),
  });
}

test('Read Aloud speaks prose sentence by sentence, without markup, code, maths or footnotes', () => {
  const found = sentences(state(), 0, DOC.length);
  assert.deepEqual(
    found.map(sentence => sentence.text),
    [
      'A bold title',
      'First sentence with a link.',
      'Second one has code and in it.',
      'A list item.',
      '中文的句子。',
      '第二句。',
    ],
  );
  // Each sentence covers its own text in the document, markup included.
  assert.equal(DOC.slice(found[0].from, found[0].to), 'A **bold** title');
  assert.equal(DOC.slice(found[1].from, found[1].to), 'First sentence with a [link](https://example.com/a.b).');
  assert.deepEqual(
    found.map(sentence => sentence.lang),
    ['en', 'en', 'en', 'en', 'zh', 'zh'],
  );
  assert.equal(sentences(state(), 0, 20, 'de')[0].lang, 'de');
});

test('reading starts at the sentence holding the cursor and stays inside a selection', () => {
  const inside = DOC.indexOf('Second') + 3;
  assert.equal(sentences(state(), inside, DOC.length)[0].text, 'Second one has code and in it.');
  const selected = sentences(state(), DOC.indexOf('First'), DOC.indexOf('Second') - 1);
  assert.deepEqual(
    selected.map(sentence => sentence.text),
    ['First sentence with a link.'],
  );
  assert.deepEqual(sentences(state('```\ncode\n```'), 0, 12), []);
});

function fakeEngine(available = true) {
  const spoken: { text: string; end(): void }[] = [];
  let cancelled = 0;
  let paused = 0;
  setSpeechEngine({
    available: () => available,
    speak: (text, _lang, events) => spoken.push({ text, end: () => events.end() }),
    cancel: () => void cancelled++,
    pause: () => void paused++,
    resume: () => void paused--,
  });
  return { spoken, cancelled: () => cancelled, paused: () => paused };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('the editor marks the sentence being read, moves on, and the bar pauses and stops it', async () => {
  const engine = fakeEngine();
  const mount = dom.mount();
  const events: EditorHostEvent[] = [];
  const editor = new MarkdownEditor(mount, 'One. Two.\n\nThree.', event => events.push(event));
  try {
    editor.select(0);
    assert(editor.command('read-aloud'));
    assert.deepEqual(
      engine.spoken.map(item => item.text),
      ['One.'],
    );
    const panel = () => mount.querySelector<HTMLElement>('.ot-speech-panel');
    assert(panel());
    assert.equal(mount.querySelector('.ot-spoken')?.textContent, 'One.');
    engine.spoken[0].end();
    await settle();
    assert.equal(engine.spoken[1].text, 'Two.');
    assert.equal(mount.querySelector('.ot-spoken')?.textContent, 'Two.');
    // Pause and resume from the bar.
    const [pause] = panel()!.querySelectorAll('button');
    pause.click();
    assert.equal(engine.paused(), 1);
    assert.equal(panel()!.querySelector('.ot-speech-label')!.textContent, 'Paused');
    pause.click();
    assert.equal(engine.paused(), 0);
    engine.spoken[1].end();
    await settle();
    engine.spoken[2].end();
    await settle();
    // The last sentence read, the bar goes.
    assert.equal(panel(), null);
    assert.equal(mount.querySelector('.ot-spoken'), null);
    // Stop from the bar, from Escape and by editing.
    assert(editor.command('read-aloud'));
    panel()!.querySelectorAll('button')[1].click();
    assert.equal(panel(), null);
    assert(editor.command('read-aloud'));
    editor.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    assert.equal(panel(), null);
    assert(editor.command('read-aloud'));
    editor.view.dispatch({ changes: { from: 0, insert: 'Zero. ' } });
    await settle();
    assert.equal(panel(), null);
    assert(engine.cancelled() >= 3);
    // With the cursor past the last sentence, reading starts from the top.
    editor.select(editor.view.state.doc.length);
    const before = engine.spoken.length;
    assert(editor.command('read-aloud'));
    assert.equal(engine.spoken[before].text, 'Zero.');
    assert(editor.command('read-aloud'));
    assert.equal(panel(), null);
  } finally {
    editor.destroy();
    mount.remove();
  }
  fakeEngine(false);
  const quiet = dom.mount();
  const silent: EditorHostEvent[] = [];
  const unavailable = new MarkdownEditor(quiet, 'Text.', event => silent.push(event));
  try {
    assert.equal(unavailable.command('read-aloud'), false);
    assert(silent.some(event => event.kind === 'error'));
  } finally {
    unavailable.destroy();
    quiet.remove();
    setSpeechEngine(undefined);
  }
});
