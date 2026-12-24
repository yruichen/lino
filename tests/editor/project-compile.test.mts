import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { LatexProjectView } from '../../packages/protocol/src/generated/LatexProjectView.ts';
import type { Row } from '../../packages/shell/src/rows.ts';

// The Project page reaches the PDF pane, whose PDF.js worker is a bundler URL.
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
// The PDF pane watches its pages and its size.
for (const name of ['ResizeObserver', 'IntersectionObserver'])
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
for (const id of ['sidebar', 'editor', 'reader', 'note-divider', 'divider', 'preview', 'status', 'overlay'])
  document.body.append(Object.assign(document.createElement('div'), { id }));
const { state } = await import('../../packages/shell/src/state.ts');
const shell = '../../packages/shell/src/';
const { projectRows }: { projectRows(folderRows: () => Row[], rerender: () => void): Row[] } = await import(
  `${shell}project.ts`
);
// The PDF pane answers the page's Compile row as it does in the window.
await import(`${shell}preview.ts`);
after(() => fixture.dom.window.close());

const project: LatexProjectView = {
  main: 'main.tex',
  reason: 'found',
  candidates: [],
  current: 'chapters/intro.tex',
  files: [
    { path: 'main.tex', role: 'main', depth: 0, missing: false },
    { path: 'chapters/intro.tex', role: 'source', depth: 1, missing: false },
    { path: 'chapters/method.tex', role: 'source', depth: 1, missing: false },
  ],
  sections: [
    { file: 'chapters/intro.tex', line: 1, level: 1, title: 'Introduction' },
    { file: 'chapters/method.tex', line: 1, level: 1, title: 'Method' },
    { file: 'chapters/method.tex', line: 30, level: 2, title: 'Architecture' },
  ],
  labels: [],
  citations: [],
  cited: [],
  library: [],
  preamble: '',
  included: [],
};

function drawn(): { text: string; row: Row }[] {
  return projectRows(
    () => [],
    () => {},
  ).map(row => {
    const element = document.createElement('div');
    row.render(element);
    return { text: element.textContent!.trim(), row };
  });
}

test('the Project page opens with how the last compile went and the PDF it made', () => {
  state.document = { documentKind: 'latex', dirty: false, saving: false, hasFile: true, label: 'intro.tex' };
  state.project = project;
  state.compile = null;
  const texts = drawn().map(row => row.text);
  // Before a first compile there is no PDF to list, and one row says so.
  assert.deepEqual(texts.slice(0, 2), ['Not compiled', 'main.texMain File']);
  state.compile = {
    state: 'succeeded',
    engine: 'latexmk_lualatex',
    finished: Date.UTC(2026, 11, 13, 9, 5),
    pdf: 'compiled/1.pdf',
    diagnostics: [],
  };
  const [compiled, output] = drawn().map(row => row.text);
  assert.match(compiled!, /^Up to dateLuaLaTeX · Compiled at /);
  assert.equal(output, 'main.pdf');
  // After a failure the PDF is the last one that worked.
  state.compile = { ...state.compile, state: 'failed' };
  assert.equal(drawn()[1]!.text, 'main.pdfOut of date');
});

test('errors and warnings are grouped by file, named by chapter, and go to their lines', () => {
  state.project = project;
  state.compile = {
    state: 'failed',
    engine: 'latexmk_xelatex',
    file: 'chapters/intro.tex',
    diagnostics: [
      {
        file: './chapters/method.tex',
        line: 42,
        column: null,
        severity: 'warning',
        message: 'Reference fig:arch undefined',
      },
      { file: './chapters/intro.tex', line: 7, column: null, severity: 'error', message: 'Undefined control sequence' },
      { file: './chapters/method.tex', line: 3, column: null, severity: 'error', message: 'Missing $ inserted' },
      { file: null, line: null, column: null, severity: 'info', message: 'Output written' },
    ],
  };
  const rows = drawn();
  const texts = rows.map(row => row.text);
  assert.equal(texts[0], '2 errorsXeLaTeX');
  assert.deepEqual(texts.slice(1, 6), [
    'Introductionintro.tex',
    'Undefined control sequenceLine 7',
    'Methodmethod.tex',
    'Math outside $…$: a $ is missingLine 3',
    'Reference fig:arch undefinedArchitecture · Line 42',
  ]);
  posted.length = 0;
  rows[5]!.row.activate!(new window.MouseEvent('click'));
  assert.deepEqual(posted, [{ kind: 'open-project-file', path: 'chapters/method.tex', line: 42 }]);
});

test('a long list of problems stops at thirty and points to the log', () => {
  state.project = project;
  state.compile = {
    state: 'failed',
    diagnostics: Array.from({ length: 34 }, (_, index) => ({
      file: './main.tex',
      line: index + 1,
      column: null,
      severity: 'warning' as const,
      message: `Warning ${index + 1}`,
    })),
  };
  const texts = drawn().map(row => row.text);
  assert.equal(texts.filter(text => text.startsWith('Warning ')).length, 30);
  assert.ok(texts.includes('4 more in the compile log'));
});

test('clicking the compile row compiles', () => {
  state.project = project;
  state.compile = null;
  posted.length = 0;
  drawn()[0]!.row.activate!(new window.MouseEvent('click'));
  assert.deepEqual(posted.at(-1), { kind: 'menu', id: 'compile' });
});

test('the engine menu offers every engine and sets the one chosen for the project', () => {
  state.project = project;
  state.compile = { state: 'succeeded', stale: false, diagnostics: [], engine: 'latexmk_uplatex' } as never;
  posted.length = 0;
  drawn()[0]!.row.menu!(new window.MouseEvent('contextmenu', { clientX: 4, clientY: 4 }));
  const items = [...document.querySelectorAll('.context-menu button, .context-menu [role="menuitem"]')].map(
    item => item.textContent,
  );
  for (const name of ['XeLaTeX', 'pdfLaTeX', 'LaTeX + dvips', 'pLaTeX', 'XeTeX', 'Tectonic', 'ConTeXt'])
    assert.ok(items.includes(name), `${name} in ${items.join(', ')}`);
  assert.ok(items.includes('✓ upLaTeX'));
  const context = [
    ...document.querySelectorAll<HTMLElement>('.context-menu button, .context-menu [role="menuitem"]'),
  ].find(item => item.textContent === 'ConTeXt')!;
  context.click();
  assert.deepEqual(posted.at(-1), { kind: 'set-latex-program', engine: 'context' });
});

test('common TeX messages read in plain words, and others as TeX wrote them', async () => {
  const { plainMessage } = await import('../../packages/shell/src/compile-messages.ts');
  for (const [message, plain] of [
    ['Undefined control sequence \\thetaa', 'Unknown command \\thetaa'],
    ["LaTeX Error: File `figures/a.png' not found.", 'File “figures/a.png” not found'],
    [
      'LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{enumerate}.',
      '\\begin{itemize} is closed by \\end{enumerate}',
    ],
    ['Missing $ inserted.', 'Math outside $…$: a $ is missing'],
    ["Citation `gone' on page 1 undefined on input line 8", 'Citation “gone” is not in the bibliography'],
    ["Reference `fig:x' on page 2 undefined on input line 4", 'No \\label is named “fig:x”'],
    ['Overfull \\hbox (12.53pt too wide)', 'Text runs 12.5 pt past the margin'],
    ['Something TeX alone says', 'Something TeX alone says'],
  ] as const)
    assert.equal(plainMessage(message), plain);
});
