import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { HighlightList } from '../../packages/protocol/src/generated/HighlightList.ts';
import type { HighlightRow } from '../../packages/protocol/src/generated/HighlightRow.ts';
import type { Row } from '../../packages/shell/src/rows.ts';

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

interface HighlightsPage {
  highlightsDrawn(again: () => void): void;
  highlightList(list: HighlightList | null): void;
  highlightsControls(): HTMLElement[];
  highlightsRows(): { rows: Row[]; empty: string };
  highlightCount(): number | null;
  quotation(row: HighlightRow, kind: string | undefined): string;
}

const highlight = (name: string, id: string, page: number, more: Partial<HighlightRow> = {}): HighlightRow => ({
  path: `/papers/${name}.pdf`,
  name: `${name}.pdf`,
  entry: null,
  id,
  page,
  text: `passage ${id}`,
  comment: null,
  ...more,
});

test('highlights are listed under their paper, filtered, and quoted for the open document', async () => {
  const posted: { channel?: string; kind: string; path?: string; page?: number }[] = [];
  (window as unknown as { ipc: unknown }).ipc = { postMessage: (text: string) => posted.push(JSON.parse(text)) };
  const { state } = await import('../../packages/shell/src/state.ts');
  // Named in a variable so the editor's type check stays out of the shell's bundler imports.
  const module = '../../packages/shell/src/highlights.ts';
  const page: HighlightsPage = await import(module);
  state.root = '/papers';
  page.highlightsDrawn(() => {});
  assert.equal(posted.at(-1)?.kind, 'paper-highlights');
  assert.equal(page.highlightCount(), null);

  const entry = { key: 'lamport78', title: 'Time, Clocks', author: 'Lamport', year: '1978' };
  page.highlightList({
    highlights: [
      highlight('time', 'a', 2, { entry, text: 'happened  before\n relation' }),
      highlight('time', 'b', 5, { comment: 'key idea' }),
      highlight('paxos', 'c', 1),
    ],
    truncated: false,
  });
  assert.equal(page.highlightCount(), 3);
  const keys = () => page.highlightsRows().rows.map(row => row.key);
  assert.deepEqual(keys(), [
    'paper:/papers/time.pdf',
    '/papers/time.pdf#a',
    '/papers/time.pdf#b',
    'paper:/papers/paxos.pdf',
    '/papers/paxos.pdf#c',
  ]);

  // The filter reads the passage, its comment and the paper.
  const [filter] = page.highlightsControls() as HTMLInputElement[];
  filter.value = 'key idea';
  filter.dispatchEvent(new window.Event('input'));
  assert.deepEqual(keys(), ['paper:/papers/time.pdf', '/papers/time.pdf#b']);
  filter.value = 'nothing like this';
  filter.dispatchEvent(new window.Event('input'));
  assert.deepEqual(keys(), []);
  assert.equal(page.highlightsRows().empty, 'Nothing matches.');
  filter.value = '';
  filter.dispatchEvent(new window.Event('input'));

  // A row opens its PDF at the page.
  page.highlightsRows().rows[1]?.activate?.(new window.MouseEvent('click'));
  assert.deepEqual(posted.at(-1), { channel: 'shell', kind: 'paper-open-page', path: '/papers/time.pdf', page: 2 });

  // Quoted with its citation when the paper is in the library, by title and page when not.
  const [first, second] = [
    highlight('time', 'a', 2, { entry, text: 'happened  before\n relation' }),
    highlight('time', 'b', 5),
  ];
  assert.equal(page.quotation(first, 'latex'), "``happened before relation'' \\cite[p.~2]{lamport78}");
  assert.equal(page.quotation(first, 'markdown'), '“happened before relation” [@lamport78, p. 2]');
  assert.equal(page.quotation(second, 'latex'), "``passage b'' (time, p.~5)");
  assert.equal(page.quotation(second, undefined), '“passage b” (time, p. 5)');

  page.highlightList({ highlights: [], truncated: false });
  assert.equal(page.highlightsRows().empty, 'Highlight text in a PDF and it gathers here.');
});
