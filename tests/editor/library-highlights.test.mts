import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { HighlightRow } from '../../packages/protocol/src/generated/HighlightRow.ts';

// The shell's modules may reach PDF.js, which this test never calls: its worker,
// imported as a bundler URL, stands in as an empty one.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const dom = setupDOM();
after(() => dom.dom.window.close());

test('a highlight is quoted for the document it goes into', async () => {
  // Named in a variable so the editor's type check stays out of the shell's bundler imports.
  const module = '../../packages/shell/src/highlights.ts';
  const { quotation }: { quotation(row: HighlightRow, kind: string | undefined): string } = await import(module);
  const highlight = (page: number, text: string, entry: HighlightRow['entry']): HighlightRow => ({
    path: '/papers/time.pdf',
    name: 'time.pdf',
    entry,
    id: 'a',
    page,
    text,
    comment: null,
  });
  // Quoted with its citation when the paper is in the library, by title and page when not.
  const entry = { key: 'lamport78', title: 'Time, Clocks', author: 'Lamport', year: '1978' };
  const known = highlight(2, 'happened  before\n relation', entry);
  const unknown = highlight(5, 'passage b', null);
  assert.equal(quotation(known, 'latex'), "``happened before relation'' \\cite[p.~2]{lamport78}");
  assert.equal(quotation(known, 'markdown'), '“happened before relation” [@lamport78, p. 2]');
  assert.equal(quotation(unknown, 'latex'), "``passage b'' (time, p.~5)");
  assert.equal(quotation(unknown, undefined), '“passage b” (time, p. 5)');
});
