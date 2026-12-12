import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { PaperList } from '../../packages/protocol/src/generated/PaperList.ts';
import type { PaperRow } from '../../packages/protocol/src/generated/PaperRow.ts';
import type { ReadingStatus } from '../../packages/protocol/src/generated/ReadingStatus.ts';
import type { Row } from '../../packages/shell/src/rows.ts';

// The Papers page reads PDFs with PDF.js, which this test never calls: its worker,
// imported as a bundler URL, stands in as an empty one.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const dom = setupDOM();
after(() => dom.dom.window.close());

interface PapersPage {
  papersDrawn(again: () => void): void;
  paperList(list: PaperList): void;
  papersControls(): HTMLElement[];
  papersRows(): { rows: Row[] };
  setPaperStatus(paper: PaperRow, status: ReadingStatus | null): void;
}

const paper = (name: string, more: Partial<PaperRow> = {}): PaperRow => ({
  path: `/papers/${name}.pdf`,
  name: `${name}.pdf`,
  folder: '',
  page: null,
  bookmarks: 0,
  highlights: 0,
  note: false,
  read: null,
  identified: true,
  identifier: null,
  entry: null,
  status: null,
  ...more,
});

test('the Papers page lists the reading list and finished papers, and changes them from the menu', async () => {
  const posted: { channel?: string; kind: string; path?: string; status?: string | null }[] = [];
  (window as unknown as { ipc: unknown }).ipc = { postMessage: (text: string) => posted.push(JSON.parse(text)) };
  const { state } = await import('../../packages/shell/src/state.ts');
  // Named in a variable so the editor's type check stays out of PDF.js's bundler imports.
  const page = '../../packages/shell/src/papers.ts';
  const papers: PapersPage = await import(page);
  state.page = 'papers';
  state.collapsed = false;
  papers.papersDrawn(() => {});
  papers.paperList({
    papers: [
      paper('later', { status: 'to-read' }),
      paper('halfway', { page: 4 }),
      paper('done', { page: 12, status: 'finished' }),
      paper('untouched'),
    ],
    truncated: false,
    library: null,
  });
  const shown = () => papers.papersRows().rows.map(row => row.key.replace(/^\/papers\/|\.pdf$/g, ''));
  const choose = (label: string) => {
    const [, filters] = papers.papersControls();
    const button = [...filters.querySelectorAll('button')].find(button => button.textContent === label)!;
    button.click();
  };
  assert.deepEqual(shown().sort(), ['done', 'halfway', 'later', 'untouched']);
  choose('To Read');
  assert.deepEqual(shown(), ['later']);
  // Reading is what is under way: a finished paper is not.
  choose('Reading');
  assert.deepEqual(shown(), ['halfway']);
  choose('Finished');
  assert.deepEqual(shown(), ['done']);

  // The row says so, and its menu offers only what changes something.
  choose('All');
  const element = document.createElement('div');
  const later = papers.papersRows().rows.find(row => row.key.includes('later'))!;
  later.render(element);
  assert.match(element.querySelector('.paper-status')!.textContent!, /To Read/);
  document.body.append(Object.assign(document.createElement('div'), { id: 'overlay' }));
  later.menu!(new window.MouseEvent('contextmenu', { clientX: 1, clientY: 1 }));
  const items = [...document.querySelectorAll('.context-menu [role=menuitem]')].map(item => item.textContent);
  assert.ok(!items.includes('Add to Reading List'));
  assert.ok(items.includes('Mark as Finished'));
  assert.ok(items.includes('Remove from Reading List'));

  // Marking it finished shows at once and asks the host to keep it.
  const row = paper('untouched');
  papers.paperList({ papers: [row], truncated: false, library: null });
  papers.setPaperStatus(row, 'to-read');
  assert.deepEqual(posted.at(-1), {
    channel: 'shell',
    kind: 'paper-status',
    path: '/papers/untouched.pdf',
    status: 'to-read',
  });
  choose('To Read');
  assert.deepEqual(shown(), ['untouched']);
});
