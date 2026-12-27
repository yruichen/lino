import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { InspectorTab } from '../../packages/shell/src/state.ts';

// The inspector shows a PDF's bookmarks through the reader, which imports PDF.js: its
// worker, imported as a bundler URL, stands in as an empty one.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const fixture = setupDOM();
const posted: Record<string, unknown>[] = [];
(window as unknown as { ipc: { postMessage(text: string): void } }).ipc = {
  postMessage: text => {
    const { channel: _channel, ...message } = JSON.parse(text);
    posted.push(message);
  },
};
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: class {
    observe() {}
    disconnect() {}
  },
});
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 2000 });
for (const id of [
  'inspector',
  'resizer',
  'sidebar',
  'editor',
  'reader',
  'note-divider',
  'divider',
  'preview',
  'status',
  'overlay',
])
  document.body.append(Object.assign(document.createElement('div'), { id }));
const visits: [string, number][] = [];
const headings: number[] = [];
(window as unknown as { lino: object }).lino = {
  goToReview: (owner: string, from: number) => visits.push([owner, from]) > 0,
  navigateHeading: (from: number) => headings.push(from) > 0,
  focusEditor() {},
  command: () => true,
};
const { state, onChange } = await import('../../packages/shell/src/state.ts');
// The inspector reaches PDF.js, whose bundler-only import the type check cannot follow,
// so it is loaded by a path the checker does not read.
interface Inspector {
  renderInspector(): void;
  showInspector(tab: InspectorTab): void;
  toggleInspector(): void;
  outlineWanted(): boolean;
}
const shell = '../../packages/shell/src/';
const inspector: Inspector = await import(`${shell}inspector.ts`);
onChange(() => inspector.renderInspector());
after(() => fixture.dom.window.close());

const panel = () => document.getElementById('inspector')!;
const rows = () =>
  [...panel().querySelectorAll<HTMLElement>('.row')]
    .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
    .map(row => row.textContent!.trim());
const tabs = () => [...panel().querySelectorAll<HTMLElement>('.inspector-tab')];

test('the inspector shows the outline beside a note, and its Review tab lists the open marks', () => {
  state.document = { documentKind: 'markdown', sessionId: 's1' } as typeof state.document;
  state.headings = [
    { id: 'a', from: 0, level: 1, title: 'Introduction', words: 120 },
    { id: 'b', from: 40, level: 2, title: 'Method' },
  ];
  inspector.renderInspector();
  assert.equal(panel().childElementCount, 0, 'it starts hidden');
  assert.equal(inspector.outlineWanted(), false);

  inspector.toggleInspector();
  assert.ok(document.body.classList.contains('inspecting'));
  assert.ok(inspector.outlineWanted(), 'the editor is asked for its headings');
  assert.deepEqual(
    tabs().map(tab => tab.textContent),
    ['Outline', 'Review'],
  );
  assert.deepEqual(rows(), ['Introduction120', 'Method']);
  panel().querySelectorAll<HTMLElement>('.row')[1].click();
  assert.deepEqual(headings, [40]);
  assert.deepEqual(posted.at(-1), {
    kind: 'presentation',
    value: { width: 264, page: 'files', collapsed: false, inspector: true, inspectorTab: 'outline' },
  });

  state.reviews = 2;
  state.reviewItems = [
    { from: 5, kind: 'edit', label: 'Suggested insertion', text: 'new words', note: '' },
    { from: 30, kind: 'comment', label: 'Comment', text: 'the passage', note: 'check this' },
  ];
  tabs()[1].click();
  assert.equal(state.inspectorTab, 'review');
  assert.equal(tabs()[1].textContent, 'Review2');
  assert.deepEqual(rows(), ['new words', 'check this the passage']);
  panel().querySelectorAll<HTMLElement>('.row')[1].click();
  assert.deepEqual(visits, [['s1', 30]]);

  state.reviews = 0;
  state.reviewItems = [];
  inspector.renderInspector();
  assert.match(panel().textContent!, /No suggestions or comments in this document/);
});

test('a document with no review marks shows only its outline, and the close button hides the inspector', () => {
  state.document = { documentKind: 'text', sessionId: 's2' } as typeof state.document;
  state.headings = [];
  inspector.renderInspector();
  assert.deepEqual(
    tabs().map(tab => tab.textContent),
    ['Outline'],
  );
  assert.ok(tabs()[0].classList.contains('chosen'), 'Review falls back to the outline');
  assert.doesNotMatch(panel().textContent!, /No headings/, 'not said before the page has reported its headings');
  state.headingToken = 's2:0';
  inspector.renderInspector();
  assert.match(panel().textContent!, /No headings in this document/);
  panel().querySelector<HTMLButtonElement>('.inspector-header .icon-button')!.click();
  assert.equal(state.inspector, false);
  assert.equal(panel().childElementCount, 0);
  assert.ok(!document.body.classList.contains('inspecting'));
});
