import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { OpenedReading } from '../../packages/protocol/src/generated/OpenedReading.ts';
import type { ReadingHighlight } from '../../packages/protocol/src/generated/ReadingHighlight.ts';
import type { ReadingState } from '../../packages/protocol/src/generated/ReadingState.ts';

// The reader shows PDFs with PDF.js, which this test never gets as far as: its worker,
// imported as a bundler URL, stands in as an empty one.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const dom = setupDOM();
// The reader lays its pages out as the window changes, which jsdom never does.
class Unobserved {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
Object.assign(globalThis, { ResizeObserver: Unobserved, IntersectionObserver: Unobserved });
after(() => dom.dom.window.close());

interface Reader {
  openReading(opened: OpenedReading): Promise<void>;
  highlightMenu(mark: ReadingHighlight, x: number, y: number): void;
  readingHighlights(): ReadingHighlight[];
}

const passage: ReadingHighlight = {
  id: 'h1',
  page: 3,
  text: 'Attention is all\nyou need',
  rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.02 }],
};

test('a comment is written on a highlight from its menu, kept, changed and taken away', async () => {
  const posted: { kind: string; state?: ReadingState }[] = [];
  (window as unknown as { ipc: unknown }).ipc = { postMessage: (text: string) => posted.push(JSON.parse(text)) };
  for (const id of ['panes', 'editor', 'note-divider', 'reader', 'overlay'])
    document.body.append(Object.assign(document.createElement('div'), { id }));
  // Named in a variable so the editor's type check stays out of PDF.js's bundler imports.
  const path = '../../packages/shell/src/reading.ts';
  const reader: Reader = await import(path);
  await reader.openReading({
    name: 'paper.pdf',
    url: 'lino://paper/missing.pdf',
    note: null,
    problem: null,
    page: null,
    state: { bookmarks: [], highlights: [passage] },
  } as unknown as OpenedReading);
  const kept = () => posted.filter(message => message.kind === 'reading-state').at(-1)?.state?.highlights[0];
  const choose = (label: string) => {
    reader.highlightMenu(reader.readingHighlights()[0], 40, 40);
    const item = [...document.querySelectorAll('.context-menu [role=menuitem]')].find(
      item => item.textContent === label,
    ) as HTMLElement;
    assert.ok(item, `the menu offers ${label}`);
    item.click();
    return document.querySelector('.reader-comment textarea') as HTMLTextAreaElement;
  };
  const key = (field: HTMLTextAreaElement, init: KeyboardEventInit) =>
    field.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  // The box quotes the passage on one line and starts empty.
  let field = choose('Add Comment…');
  assert.equal(document.querySelector('.reader-comment-quote')!.textContent, 'Attention is all you need');
  assert.equal(field.value, '');
  // Escape leaves the highlight as it was.
  field.value = 'Not this';
  key(field, { key: 'Escape' });
  assert.equal(document.querySelector('.reader-comment'), null);
  assert.equal(reader.readingHighlights()[0].comment, undefined);

  // ⌘Return keeps it, trimmed, and the host is asked to save it at once.
  field = choose('Add Comment…');
  field.value = '  The transformer paper.  ';
  key(field, { key: 'Enter', metaKey: true });
  assert.equal(document.querySelector('.reader-comment'), null);
  assert.equal(reader.readingHighlights()[0].comment, 'The transformer paper.');
  assert.equal(kept()?.comment, 'The transformer paper.');

  // Return alone is a new line; while composing, nothing is saved.
  field = choose('Edit Comment…');
  assert.equal(field.value, 'The transformer paper.');
  assert.equal(key(field, { key: 'Enter' }), true);
  key(field, { key: 'Enter', metaKey: true, isComposing: true });
  assert.ok(document.querySelector('.reader-comment'));

  // Remove takes the comment away, and the highlight stays.
  const remove = [...document.querySelectorAll('.reader-comment-buttons button')].find(
    button => button.textContent === 'Remove',
  ) as HTMLElement;
  remove.click();
  assert.equal(reader.readingHighlights()[0].comment, undefined);
  assert.equal(kept()?.comment, undefined);
  assert.equal(reader.readingHighlights().length, 1);
});
