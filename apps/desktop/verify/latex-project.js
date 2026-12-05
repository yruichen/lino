// `--verify` on a chapter of a LaTeX project: drives the real window through the project
// tools: the Project page's files by role, ⌘B in a chapter compiling the main file, the
// chapter's own warnings, SyncTeX from the chapter, the whole project's structure with
// labels and citations, references written from the sidebar, an undefined reference
// underlined before compiling, hover cards for a reference and a citation, ⌘-click to a
// citation's `.bib`, the filter, the structure following unsaved edits, saving the PDF
// under the main file's name, and opening a section of another chapter.
// Uses a copy of tests/fixtures/latex-project (Thesis/thesis.tex reads chapters/intro
// and chapters/method, cites from refs.bib with key knuth1984), launched on
// Thesis/chapters/method.tex (an unresolved \ref on line 2); never run against personal
// documents. Needs latexmk, XeLaTeX and BibTeX.
(async () => {
  const passed = [];
  const failed = [];
  const check = (name, ok) => (ok ? passed : failed).push(name);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async (condition, timeout = 6000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (condition()) return true;
      } catch {}
      await sleep(60);
    }
    return false;
  };
  const shell = message => window.ipc.postMessage(JSON.stringify({ ...message, channel: 'shell' }));
  const status = () => document.getElementById('status').textContent;
  const state = () => document.querySelector('.preview-state')?.className ?? '';
  const pages = () => [...document.querySelectorAll('.pdf-page')];
  const drawn = () => pages().length > 0 && !!pages()[0].querySelector('canvas');
  const content = () => document.querySelector('.cm-content');
  const action = text => [...document.querySelectorAll('#sidebar .action')].find(item => item.textContent === text);
  const labels = () => [...document.querySelectorAll('#sidebar .row .label')].map(item => item.textContent);
  const row = text =>
    [...document.querySelectorAll('#sidebar .row')].find(item => item.querySelector('.label')?.textContent === text);
  const primary = navigator.platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true };
  const key = (name, target = document.activeElement) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, ...primary, bubbles: true, cancelable: true }));
  const succeeded = () => state().includes('ok') || state().includes('warned');
  const compiled = timeout => wait(() => succeeded() || state().includes('error'), timeout);
  const line = number => content().querySelectorAll('.cm-line')[number - 1]?.textContent ?? '';
  const undefinedKeys = () => [...content().querySelectorAll('.cm-latex-undefined')].map(mark => mark.textContent);
  const card = () => document.querySelector('.cm-latex-card')?.textContent ?? '';
  /** Moves or presses the pointer over the middle of the first `text` in the editor. */
  const pointAt = (type, text, extra = {}) => {
    const walker = document.createTreeWalker(content(), NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode()); ) {
      const at = node.textContent.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + 1);
      range.setEnd(node, at + text.length - 1);
      const rect = range.getBoundingClientRect();
      const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
      const options = { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, ...extra };
      return document.elementFromPoint(x, y).dispatchEvent(new MouseEvent(type, options));
    }
    return false;
  };
  const tabNamed = prefix =>
    [...document.querySelectorAll('#toolbar .tab-label')].some(item => item.textContent.startsWith(prefix));
  try {
    await wait(() => window.lino && content());
    check('sidebar-offers-project-and-structure', await wait(() => action('Project') && action('Structure')));

    action('Project').click();
    check(
      'project-lists-files-by-role',
      await wait(
        () =>
          JSON.stringify(labels().slice(0, 7)) ===
          JSON.stringify([
            'Main File',
            'thesis.tex',
            'Included Files',
            'intro.tex',
            'method.tex',
            'Bibliography',
            'refs.bib',
          ]),
      ),
    );
    check('project-marks-this-file', row('method.tex')?.classList.contains('selected'));
    check(
      'project-is-named-after-its-main-file',
      document.querySelector('#sidebar .section')?.textContent === 'thesis.tex',
    );

    // ⌘B in a chapter typesets the main file, with every chapter in it.
    content().focus();
    key('b');
    check('command-b-in-a-chapter-compiles', await wait(() => state().includes('busy'), 4000));
    check('the-main-file-compiles', (await compiled(180000)) && succeeded());
    check('the-whole-project-is-in-the-pdf', await wait(drawn, 20000));
    // The unresolved reference in this chapter is its own warning, marked on its line and
    // counted against its file in the Project page.
    const warning = document.querySelector('.preview-problem.warning');
    check('chapter-warning-names-its-line', warning?.querySelector('.preview-line')?.textContent === '2');
    check(
      'chapter-warning-marks-its-line',
      await wait(() => document.querySelector('.cm-latex-warning')?.textContent.includes('verify:missing')),
    );
    check('project-counts-the-chapters-warnings', await wait(() => row('method.tex')?.querySelector('.issue.warning')));

    // SyncTeX from the chapter: ⌘J finds its line in the main file's PDF.
    window.lino.navigateLine(4);
    content().focus();
    key('j');
    check('show-in-pdf-works-from-a-chapter', await wait(() => document.querySelector('.pdf-highlight')));

    action('Structure').click();
    check(
      'structure-spans-the-project',
      await wait(() => ['Introduction', 'Method', 'Steps'].every(title => row(title))),
    );
    check('structure-names-the-other-file', row('Introduction')?.querySelector('.detail')?.textContent === 'intro.tex');
    row('Steps')?.click();
    check('structure-click-moves-within-this-file', await wait(() => status().includes('Ln 3')));
    check('structure-marks-the-cursors-section', await wait(() => row('Steps')?.classList.contains('selected')));
    check('structure-lists-labels', await wait(() => row('sec:intro') && row('sec:method')));
    check(
      'structure-lists-citations-with-titles',
      row('knuth1984')?.querySelector('.detail')?.textContent === 'The TeXbook',
    );
    check('a-cited-entry-is-not-dimmed', !row('knuth1984')?.classList.contains('uncited'));

    // Keys are checked against the project as it is read, before any compile is needed.
    check('only-the-undefined-reference-is-underlined', await wait(() => undefinedKeys().join() === 'verify:missing'));
    pointAt('mousemove', 'sec:intro');
    check('hovering-a-reference-says-where-it-is', await wait(() => card().includes('chapters/intro.tex'), 3000));

    // A label or citation clicked in the sidebar is written at the cursor.
    window.lino.navigateLine(4);
    row('sec:intro')?.click();
    check('clicking-a-label-writes-a-reference', await wait(() => line(4).startsWith('\\ref{sec:intro}The method')));
    await window.lino.command('undo');
    window.lino.navigateLine(4);
    row('knuth1984')?.click();
    check('clicking-a-citation-writes-it', await wait(() => line(4).startsWith('\\cite{knuth1984}The method')));
    window.lino.navigateLine(1);
    pointAt('mousemove', 'knuth1984');
    check(
      'hovering-a-citation-shows-its-entry',
      await wait(() => card().includes('The TeXbook') && card().includes('Knuth · 1984'), 3000),
    );
    // ⌘-click goes to the entry in its `.bib`, in a tab of its own.
    pointAt('mousedown', 'knuth1984', primary);
    check(
      'command-click-opens-the-entrys-bib',
      await wait(() => tabNamed('refs') && document.body.classList.contains('background'), 10000),
    );
    for (let step = 0; step < 3 && document.body.classList.contains('background'); step++) {
      shell({ kind: 'menu', id: 'previous-tab' });
      await wait(() => !document.body.classList.contains('background'), 1500);
    }
    await window.lino.command('undo');

    const filter = document.querySelector('#sidebar .sidebar-filter');
    filter?.focus();
    filter.value = 'meth';
    filter?.dispatchEvent(new Event('input', { bubbles: true }));
    check(
      'filter-narrows-the-structure',
      await wait(() => row('Method') && row('sec:method') && !row('Introduction') && !row('knuth1984')),
    );
    check('filter-keeps-the-keyboard', document.activeElement === filter);
    filter?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('escape-clears-the-filter', await wait(() => row('Introduction') && filter.value === ''));

    // The structure follows the source as it is typed, before any save.
    window.lino.navigateLine(4);
    document.execCommand('insertText', false, '\\subsection{Results}\n');
    check('structure-follows-unsaved-edits', await wait(() => row('Results'), 8000));
    await window.lino.command('undo');
    check('structure-drops-undone-sections', await wait(() => !row('Results'), 8000));

    shell({ kind: 'menu', id: 'export-pdf' });
    check('pdf-saves', await wait(() => status().includes('PDF saved'), 10000));

    // A section of another chapter opens that chapter in its own tab.
    row('Introduction')?.click();
    check(
      'another-chapters-section-opens-it',
      await wait(
        () =>
          [...document.querySelectorAll('#toolbar .tab-label')].some(item => item.textContent.startsWith('intro')) &&
          document.body.classList.contains('background'),
        10000,
      ),
    );
  } catch (error) {
    failed.push(`exception: ${error}`);
  }
  shell({ kind: 'verify-report', suite: 'latex-project', passed, failed });
})();
