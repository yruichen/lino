// `--verify` on a LaTeX file: drives the real window through the LaTeX tools: the mode
// shown, the commands offered, compiling with ⌘B and on save, the PDF beside the source,
// the outline, errors and warnings placed in the source, SyncTeX both ways, completion
// with the compile's citation keys, the log, the engine chosen in Settings, compiling
// after a pause, a kept position across recompiles and saving the PDF.
// Uses a fixture folder holding Paper.tex (three pages, an unresolved \ref on line 10)
// and refs.bib (key knuth1984), launched on Paper.tex; never run against personal
// documents. Needs latexmk, XeLaTeX and pdfLaTeX.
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
  const header = () => document.querySelector('.preview-header')?.textContent ?? '';
  const pages = () => [...document.querySelectorAll('.pdf-page')];
  const drawn = () => pages().length > 0 && !!pages()[0].querySelector('canvas');
  const content = () => document.querySelector('.cm-content');
  const button = (selector, text) => [...document.querySelectorAll(selector)].find(item => item.textContent === text);
  const primary = navigator.platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true };
  const key = (name, target = document.activeElement) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, ...primary, bubbles: true, cancelable: true }));
  const succeeded = () => state().includes('ok') || state().includes('warned');
  const compiled = timeout => wait(() => succeeded() || state().includes('error'), timeout);
  const recompiled = async timeout =>
    (await wait(() => state().includes('busy'), 8000)) && (await compiled(timeout));
  try {
    await wait(() => window.lino && content());
    check('latex-mode-is-shown', await wait(() => document.querySelector('.status-mode')?.textContent === 'LaTeX'));
    check('pdf-pane-sits-beside-the-source', document.getElementById('panes').classList.contains('split'));

    window.shell.command('command-palette');
    const input = document.querySelector('.palette-input');
    const offered = async query => {
      input.value = `>${query}`;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(80);
      return [...document.querySelectorAll('.palette-item')].map(item => item.textContent);
    };
    check('palette-offers-compile', (await offered('compile')).some(text => text.includes('Compile LaTeX')));
    check('palette-offers-show-in-pdf', (await offered('line in pdf')).some(text => text.includes('Show Line in PDF')));
    check('palette-hides-markdown-formatting', !(await offered('bold')).some(text => text.includes('Bold')));
    document.querySelector('.palette-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(100);

    button('#sidebar .action', 'Outline')?.click();
    check(
      'outline-lists-sections',
      await wait(() =>
        ['One', 'Two', 'Three'].every(title => button('#sidebar .row .label', title)),
      ),
    );
    [...document.querySelectorAll('#sidebar .row')].find(row => row.textContent === 'Three')?.click();
    check('outline-click-moves-to-the-section', await wait(() => status().includes('Ln 9')));

    content().focus();
    key('b');
    check('command-b-starts-a-compile', await wait(() => state().includes('busy'), 4000));
    check('compile-succeeds', (await compiled(120000)) && succeeded());
    check('engine-is-shown', header().includes('XeLaTeX'));
    check('pdf-pages-are-drawn', await wait(drawn, 20000));
    check('pdf-has-every-page', pages().length === 3);

    // The unresolved reference is a warning, listed and marked on its line.
    const warning = document.querySelector('.preview-problem.warning');
    check('warning-is-listed', warning?.querySelector('.preview-line')?.textContent === '10');
    check(
      'warning-marks-its-line',
      await wait(() => document.querySelector('.cm-latex-warning')?.textContent.includes('The third page')),
    );

    // SyncTeX: ⌘J shows the cursor's line in the PDF; a double-click there comes back.
    window.lino.navigateLine(7);
    content().focus();
    key('j');
    check('show-in-pdf-marks-the-line', await wait(() => pages()[1]?.querySelector('.pdf-highlight')));
    const mark = pages()[1]?.querySelector('.pdf-highlight')?.getBoundingClientRect();
    window.lino.navigateLine(1);
    if (mark)
      pages()[1]
        .querySelector('canvas')
        .dispatchEvent(
          new MouseEvent('dblclick', {
            clientX: mark.left + 12,
            clientY: mark.top + mark.height / 2,
            bubbles: true,
          }),
        );
    check('double-click-in-pdf-goes-to-the-source', await wait(() => status().includes('Ln 7')));

    // Completion offers citation keys the compile found in refs.bib, which the source never names.
    window.lino.navigateLine(4);
    content().focus();
    document.execCommand('insertText', false, '\\cite{knu');
    check(
      'completion-offers-the-projects-citations',
      await wait(() => document.querySelector('.cm-tooltip-autocomplete')?.textContent.includes('knuth1984')),
    );
    content().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await window.lino.command('undo');

    button('.preview-header .preview-action', 'Log')?.click();
    check(
      'log-is-shown',
      await wait(() => {
        const log = document.querySelector('.preview-log-full');
        return log && !log.hidden && log.textContent.includes('XeTeX');
      }),
    );
    button('.preview-header .preview-action', 'PDF')?.click();
    check('pdf-comes-back-from-the-log', await wait(() => !document.querySelector('.pdf-pages').hidden));

    // An error is placed in the source; the last PDF stays, marked out of date.
    window.lino.navigateLine(7);
    document.execCommand('insertText', false, '\\undefinedverifycommand ');
    shell({ kind: 'menu', id: 'save' });
    check('save-compiles-again', await wait(() => state().includes('busy'), 8000));
    check('error-is-reported', (await compiled(120000)) && state().includes('error'));
    const problem = document.querySelector('.preview-problem.error');
    check('error-names-its-line', problem?.querySelector('.preview-line')?.textContent === '7');
    check('error-marks-its-line', await wait(() => document.querySelector('.cm-latex-error')));
    check('failed-compile-keeps-the-last-pdf', drawn() && document.getElementById('preview').classList.contains('stale'));
    window.lino.navigateLine(1);
    problem?.click();
    check('clicking-an-error-goes-to-its-line', await wait(() => status().includes('Ln 7')));

    await window.lino.command('undo');
    // A recompile keeps the page in view instead of jumping to the top.
    const view = document.querySelector('.pdf-pages');
    view.scrollTop = pages()[1].offsetTop;
    const before = view.scrollTop;
    const old = pages()[0];
    shell({ kind: 'menu', id: 'save' });
    check('fixing-the-error-compiles-cleanly', await wait(() => succeeded(), 120000));
    check('fixed-error-leaves-its-line', await wait(() => !document.querySelector('.cm-latex-error')));
    check('the-new-pdf-replaces-the-old', await wait(() => pages()[0] !== old && drawn(), 20000));
    check('recompile-keeps-the-page-in-view', Math.abs(view.scrollTop - before) < 24);

    // The engine is the reader's choice in Settings.
    window.shell.command('settings:latex');
    button('.settings .segmented button', 'pdfLaTeX')?.click();
    await sleep(300);
    content().focus();
    key('b');
    check('chosen-engine-compiles', (await recompiled(120000)) && succeeded() && header().includes('pdfLaTeX'));

    // With compiling after a pause on, typing alone compiles.
    window.shell.command('settings:latex');
    document.querySelector('.settings .toggle input')?.click();
    await sleep(300);
    window.lino.navigateLine(4);
    content().focus();
    document.execCommand('insertText', false, 'Typed. ');
    check('a-pause-in-typing-compiles', (await recompiled(30000)) && succeeded());
    // Each change is sent with the values the host last confirmed, so wait between them.
    document.querySelector('.settings .toggle input')?.click();
    check('pause-setting-turns-off', await wait(() => !document.querySelector('.settings .toggle input')?.checked));
    await sleep(300);
    button('.settings .segmented button', 'XeLaTeX')?.click();
    check(
      'engine-setting-goes-back',
      await wait(() => button('.settings .segmented button', 'XeLaTeX')?.classList.contains('chosen')),
    );
    await sleep(300);
    document.querySelector('.settings-close')?.click();
    await window.lino.command('undo');
    shell({ kind: 'menu', id: 'save' });
    await recompiled(120000);

    shell({ kind: 'menu', id: 'export-pdf' });
    check('pdf-saves', await wait(() => status().includes('PDF saved'), 10000));

    document.querySelector('.preview-header .icon-button')?.click();
    check('pdf-pane-hides', await wait(() => !document.getElementById('panes').classList.contains('split')));
    [...document.querySelectorAll('.status-action')].find(item => item.textContent === 'Show PDF')?.click();
    check('pdf-pane-comes-back', await wait(() => document.getElementById('panes').classList.contains('split') && drawn()));
  } catch (error) {
    failed.push(`exception: ${error}`);
  }
  shell({ kind: 'verify-report', suite: 'latex', passed, failed });
})();
