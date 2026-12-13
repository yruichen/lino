import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';

// Export checks whether a PDF is being read, through the reader, which imports PDF.js:
// its worker, imported as a bundler URL, stands in as an empty one.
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
for (const id of ['overlay', 'panes', 'editor', 'reader', 'note-divider', 'divider', 'preview', 'status'])
  document.body.append(Object.assign(document.createElement('div'), { id }));
const { state } = await import('../../packages/shell/src/state.ts');
// Export reaches PDF.js, whose bundler-only import the type check cannot follow, so it
// is loaded by a path the checker does not read.
interface ExportSheet {
  showExport(): void;
  exportOpen(): boolean;
  exportable(): boolean;
}
const shell = '../../packages/shell/src/';
const sheet: ExportSheet = await import(`${shell}export-dialog.ts`);
after(() => fixture.dom.window.close());

const names = () => [...document.querySelectorAll('.export-format .name')].map(name => name.textContent);
const key = (name: string) =>
  document
    .querySelector('.export-sheet')!
    .dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true }));

test('a Markdown document lists every format, and choosing one asks for that export', () => {
  state.document = { documentKind: 'markdown', sessionId: 's1' } as typeof state.document;
  assert.ok(sheet.exportable());
  sheet.showExport();
  assert.ok(sheet.exportOpen());
  assert.deepEqual(names(), ['PDF', 'Word Document', 'HTML', 'Slides', 'EPUB', 'LaTeX', 'Print']);
  assert.match(document.querySelector('.export-format')!.textContent!, /Pages to share or print/);
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(document.querySelector('.export-format.chosen .name')!.textContent, 'HTML');
  key('Enter');
  assert.deepEqual(posted.at(-1), { kind: 'menu', id: 'export-html' });
  assert.ok(!sheet.exportOpen());

  // The format chosen last comes first next time; Escape closes without exporting.
  sheet.showExport();
  assert.equal(document.querySelector('.export-format.chosen .name')!.textContent, 'HTML');
  const before = posted.length;
  key('Escape');
  assert.ok(!sheet.exportOpen());
  assert.equal(posted.length, before);
});

test('a LaTeX document saves its compiled PDF, and a plain text file has nothing to export', () => {
  state.document = { documentKind: 'latex', sessionId: 's2' } as typeof state.document;
  sheet.showExport();
  assert.deepEqual(names(), ['Save PDF']);
  document.querySelector<HTMLButtonElement>('.export-format')!.click();
  assert.deepEqual(posted.at(-1), { kind: 'menu', id: 'export-pdf' });

  state.document = { documentKind: 'text', sessionId: 's3' } as typeof state.document;
  assert.ok(!sheet.exportable());
  sheet.showExport();
  assert.ok(!sheet.exportOpen());
});
