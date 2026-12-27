import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { settleDOM, setupDOM } from './dom.mts';
import type { Entry, SidebarPage } from '../../packages/shell/src/state.ts';

// The sidebar's modules reach PDF.js, which this test never calls: its worker, imported
// as a bundler URL, stands in as an empty one.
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
  sidebarHost: { listing(relative: string, entries: Entry[], truncated: boolean): void; refresh(): void };
}
const shell = '../../packages/shell/src/';
const { renderSidebar, sidebarHost }: Sidebar = await import(`${shell}sidebar.ts`);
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

test('the folder shows as its LaTeX projects and its notes', async () => {
  state.root = '/research';
  state.page = 'files';
  renderSidebar(actions);
  assert.ok(posted.some(message => message.kind === 'list' && message.path === ''));
  assert.ok(!posted.some(message => message.kind === 'paper-list'), 'papers are listed only in the Library');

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
  await settleDOM();

  // Projects are closed until opened; the files are all the rest, PDFs among them.
  // A section after the first is set off from the rows above it by more than a row.
  const top = (text: string) => Number(row(text).style.transform.match(/translateY\((\d+)px\)/)![1]);
  const step = top('surveyLaTeX') - top('Projects');
  assert.ok(top('Files') - top('thesisLaTeX') > step);
  assert.equal(top('journal') - top('Files'), step);
  assert.deepEqual(rows(), ['Projects', 'surveyLaTeX', 'thesisLaTeX', 'Files', 'journal', 'ideas.md', 'paper.pdf']);

  row('surveyLaTeX').click();
  assert.deepEqual(rows().slice(0, 5), ['Projects', 'surveyLaTeX', 'main.tex', 'refs.bib', 'thesisLaTeX']);

  // A section closes to its heading, and opens again.
  row('Files').click();
  assert.equal(rows().at(-1), 'Files');
  row('Files').click();
  assert.equal(rows().at(-1), 'paper.pdf');
});

test('the list stays where it is scrolled to, in this tab and in the one a file opens in', async () => {
  const list = document.querySelector<HTMLElement>('#sidebar .rows')!;
  Object.assign(state, { tab: 1, activeTab: 1 });
  list.scrollTop = 40;
  list.dispatchEvent(new window.Event('scroll'));
  // A press may open a tab: where the list is reaches the host before the tab does.
  posted.length = 0;
  row('ideas.md').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  row('ideas.md').click();
  assert.deepEqual(
    posted.map(message => message.kind),
    ['sidebar-view', 'open-entry'],
  );
  assert.equal((posted[0].value as { scroll: number }).scroll, 40);
  // The document is another one now: the same list is in the page, where it was.
  state.current = 'ideas.md';
  renderSidebar(actions);
  assert.equal(document.querySelector('#sidebar .rows'), list);
  assert.equal(list.scrollTop, 40);
  assert.ok(row('ideas.md').classList.contains('selected'));
  state.current = null;
  renderSidebar(actions);
});

test('Papers opens in a tab and leaves the sidebar on the folder', () => {
  const shown = rows();
  posted.length = 0;
  [...document.querySelectorAll<HTMLElement>('#sidebar .action')]
    .find(button => button.textContent!.trim() === 'Papers')!
    .click();
  assert.deepEqual(posted, [{ kind: 'open-library', view: 'all' }]);
  assert.deepEqual(rows(), shown);
});

test('a folder that has a TeX file at its top is itself the one project', async () => {
  state.root = '/paper';
  renderSidebar(actions);
  sidebarHost.listing('', [file('main.tex'), folder('figures')], false);
  await settleDOM();
  assert.deepEqual(rows(), ['Projects', 'paperLaTeX']);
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

test('a folder read again keeps its rows until the new ones are in', () => {
  state.root = '/reread';
  state.page = 'files';
  renderSidebar(actions);
  sidebarHost.listing('', [folder('drafts'), file('ideas.md')], false);
  sidebarHost.listing('drafts', [file('drafts/one.md')], false);
  row('drafts').click();
  const before = rows();
  assert.deepEqual(before, ['Files', 'drafts', 'one.md', 'ideas.md']);

  // A file was made: nothing leaves the list while the folders are read once more.
  posted.length = 0;
  sidebarHost.refresh();
  assert.deepEqual(
    posted.filter(message => message.kind === 'list').map(message => message.path),
    ['', 'drafts'],
  );
  renderSidebar(actions);
  assert.deepEqual(rows(), before);
  sidebarHost.listing('', [folder('drafts'), file('ideas.md'), file('plan.md')], false);
  assert.deepEqual(rows(), [...before, 'plan.md']);
  sidebarHost.listing('drafts', [file('drafts/one.md')], false);
  assert.deepEqual(rows(), [...before, 'plan.md']);

  // Saving a file changes the folder but not its list, whose rows stay the same elements.
  const kept = row('plan.md');
  sidebarHost.refresh();
  sidebarHost.listing('drafts', [file('drafts/one.md')], false);
  const drawn = row('plan.md');
  sidebarHost.listing('', [folder('drafts'), file('ideas.md'), file('plan.md')], false);
  assert.equal(row('plan.md'), drawn);
  assert.ok(kept);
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
  assert.deepEqual(rows(), paper, 'the sections wait until the folder is listed');
  sidebarHost.listing('', [file('ideas.md')], false);
  assert.deepEqual(rows(), [...paper, 'Files', 'ideas.md']);
});
