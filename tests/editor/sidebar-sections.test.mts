import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { settleDOM, setupDOM } from './dom.mts';
import type { PaperList } from '../../packages/protocol/src/generated/PaperList.ts';
import type { Entry, SidebarPage } from '../../packages/shell/src/state.ts';

// The Library section lists PDFs it never opens: PDF.js's worker, imported as a
// bundler URL, stands in as an empty one.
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
// The row list draws only the rows in view; give it a tall view and something to watch it with.
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: class {
    observe() {}
    disconnect() {}
  },
});
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 2000 });
// The window's parts, as the shell's page has them.
for (const id of ['sidebar', 'editor', 'reader', 'note-divider', 'divider', 'preview', 'status', 'overlay'])
  document.body.append(Object.assign(document.createElement('div'), { id }));
const { state } = await import('../../packages/shell/src/state.ts');
// The sidebar reaches PDF.js, whose bundler-only import the type check cannot follow,
// so it is loaded by a path the checker does not read.
interface Sidebar {
  renderSidebar(actions: { setPage(page: SidebarPage): void; quickOpen(): void }): void;
  sidebarHost: { listing(relative: string, entries: Entry[], truncated: boolean): void };
}
const shell = '../../packages/shell/src/';
const { renderSidebar, sidebarHost }: Sidebar = await import(`${shell}sidebar.ts`);
const { paperList }: { paperList(list: PaperList): void } = await import(`${shell}papers.ts`);
after(() => fixture.dom.window.close());

const pages: string[] = [];
const actions = {
  setPage(page: SidebarPage) {
    pages.push(page);
    state.page = page;
    renderSidebar(actions);
  },
  quickOpen() {},
};

const file = (path: string) => ({ path, name: path.split('/').at(-1)!, directory: false });
const folder = (path: string) => ({ path, name: path.split('/').at(-1)!, directory: true });
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('#sidebar .row')]
    .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
    .map(row => row.textContent!.trim());
const row = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('#sidebar .row')].find(row => row.textContent!.trim() === text)!;
const paper = (path: string, status: 'to-read' | 'finished' | null, page: number | null = null) => ({
  path,
  name: path,
  folder: '',
  identified: true,
  identifier: null,
  entry: null,
  page,
  bookmarks: 0,
  highlights: 0,
  note: false,
  read: null,
  status,
});

test('the folder shows as its LaTeX projects, its notes and its library', async () => {
  state.root = '/research';
  state.page = 'files';
  renderSidebar(actions);
  assert.ok(posted.some(message => message.kind === 'list' && message.path === ''));
  assert.ok(posted.some(message => message.kind === 'paper-list'));

  sidebarHost.listing(
    '',
    [folder('survey'), folder('thesis'), folder('journal'), file('ideas.md'), file('paper.pdf')],
    false,
  );
  // Each folder at the top is read to see whether it is a project.
  for (const path of ['survey', 'thesis', 'journal'])
    assert.ok(posted.some(message => message.kind === 'list' && message.path === path));
  sidebarHost.listing('survey', [file('survey/main.tex'), file('survey/refs.bib')], false);
  sidebarHost.listing('thesis', [folder('thesis/chapters'), file('thesis/thesis.tex')], false);
  sidebarHost.listing('journal', [file('journal/monday.md')], false);
  paperList({
    papers: [paper('paper.pdf', 'to-read'), paper('b.pdf', null, 4), paper('c.pdf', 'finished')],
    truncated: false,
    library: null,
  });
  await settleDOM();

  // Projects are closed until opened; notes leave out projects and PDFs.
  assert.deepEqual(rows(), [
    'Projects',
    'surveyLaTeX',
    'thesisLaTeX',
    'Notes',
    'journal',
    'ideas.md',
    'Library',
    'All Papers3',
    'Reading1',
    'To Read1',
    'Finished1',
    'Highlights',
    'Review',
  ]);

  row('surveyLaTeX').click();
  assert.deepEqual(rows().slice(0, 5), ['Projects', 'surveyLaTeX', 'main.tex', 'refs.bib', 'thesisLaTeX']);

  // A section closes to its heading.
  row('Notes').click();
  assert.deepEqual(rows().slice(-8), [
    'Notes',
    'Library',
    'All Papers3',
    'Reading1',
    'To Read1',
    'Finished1',
    'Highlights',
    'Review',
  ]);
});

test('a library row opens its papers, and the heading leads back to the folder', () => {
  row('To Read1').click();
  assert.equal(pages.at(-1), 'papers');
  const back = document.querySelector<HTMLButtonElement>('#sidebar button.section')!;
  assert.equal(back.textContent, 'Library');
  assert.ok(document.querySelector('#sidebar input'), 'the papers page is drawn');
  back.click();
  assert.equal(pages.at(-1), 'files');
  assert.equal(document.querySelector('#sidebar button.section'), null);
});

test('a folder that has a TeX file at its top is itself the one project', async () => {
  state.root = '/paper';
  renderSidebar(actions);
  sidebarHost.listing('', [file('main.tex'), folder('figures')], false);
  paperList({ papers: [], truncated: false, library: null });
  await settleDOM();
  assert.deepEqual(rows(), [
    'Projects',
    'paperLaTeX',
    'Library',
    'All Papers',
    'Reading',
    'To Read',
    'Finished',
    'Highlights',
    'Review',
  ]);
  // A section after the first is set off from the rows above it by more than a row.
  const top = (text: string) => Number(row(text).style.transform.match(/translateY\((\d+)px\)/)![1]);
  const step = top('paperLaTeX') - top('Projects');
  assert.ok(top('Library') - top('paperLaTeX') > step);
  assert.equal(top('All Papers') - top('Library'), step);
});

test("the open document's project starts open, with its files by role", () => {
  state.root = '/research';
  state.page = 'files';
  renderSidebar(actions);
  sidebarHost.listing('', [folder('survey'), file('ideas.md')], false);
  sidebarHost.listing('survey', [file('survey/main.tex'), file('survey/refs.bib')], false);
  state.document = { documentKind: 'latex' } as typeof state.document;
  state.current = 'survey/main.tex';
  state.project = {
    main: 'main.tex',
    reason: 'itself',
    candidates: [],
    current: 'main.tex',
    files: [
      { path: 'main.tex', role: 'main', depth: 0, missing: false },
      { path: 'refs.bib', role: 'bibliography', depth: 1, missing: false },
    ],
    sections: [],
    labels: [],
    citations: [],
    cited: [],
    library: [],
    preamble: '',
    included: [],
  } as unknown as typeof state.project;
  renderSidebar(actions);
  assert.deepEqual(rows().slice(0, 6), [
    'Projects',
    'surveyLaTeX',
    'Not compiled',
    'main.texMain File',
    'refs.bib',
    'All Files',
  ]);
  assert.ok(row('surveyLaTeX').classList.contains('current'));
  state.document = null;
  state.project = null;
  state.current = null;
});

test('the gear opens Settings', () => {
  posted.length = 0;
  document.querySelector<HTMLButtonElement>('#sidebar footer .settings')!.click();
  assert.deepEqual(posted.at(-1), { kind: 'menu', id: 'settings' });
});

test('a chapter opened on its own shows its whole paper, with no folder or another one open', () => {
  state.page = 'files';
  state.document = { documentKind: 'latex', dirty: false, saving: false, hasFile: true, label: 'method.tex' };
  state.project = {
    main: 'main.tex',
    reason: 'found',
    candidates: [],
    current: 'sections/method.tex',
    files: [
      { path: 'main.tex', role: 'main', depth: 0, missing: false },
      { path: 'sections/method.tex', role: 'source', depth: 1, missing: false },
      { path: 'refs.bib', role: 'bibliography', depth: 0, missing: false },
    ],
    sections: [],
    labels: [],
    citations: [],
    cited: [],
    library: [],
    preamble: '',
    included: [],
  };
  const paper = ['Project', 'Not compiled', 'main.texMain File', 'method.texsections', 'refs.bib'];
  // No folder is open: the paper is all there is, and no folder's files are offered.
  state.root = null;
  state.current = null;
  renderSidebar(actions);
  assert.deepEqual(rows(), paper);
  posted.length = 0;
  row('refs.bib').click();
  assert.deepEqual(posted, [{ kind: 'open-project-file', path: 'refs.bib' }]);
  // Another folder is open: the paper comes above that folder's own sections.
  state.root = '/elsewhere';
  renderSidebar(actions);
  assert.deepEqual(rows().slice(0, paper.length + 1), [...paper, 'Notes']);
});
