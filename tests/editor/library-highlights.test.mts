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

test('a highlight is quoted with its citation, for the document it goes into', async () => {
  // Named in a variable so the editor's type check stays out of the shell's bundler imports.
  const module = '../../packages/shell/src/highlights.ts';
  const { quotation }: { quotation(row: HighlightRow, kind: string | undefined): string } = await import(module);
  const highlight: HighlightRow = {
    path: '/library/Papers/time/time.pdf',
    entry: { id: 1, key: 'lamport78', title: 'Time, Clocks', author: 'Lamport', year: '1978' },
    id: 'a',
    page: 2,
    text: 'happened  before\n relation',
    comment: null,
  };
  assert.equal(quotation(highlight, 'latex'), "``happened before relation'' \\cite[p.~2]{lamport78}");
  assert.equal(quotation(highlight, 'markdown'), '“happened before relation” [@lamport78, p. 2]');
  assert.equal(quotation(highlight, undefined), '“happened before relation” [@lamport78, p. 2]');
});
