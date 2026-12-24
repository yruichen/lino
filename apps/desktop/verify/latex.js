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
  const tool = name => document.querySelector(`.preview-header button[aria-label="${name}"]`);
  const primary = navigator.platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true };
  const key = (name, target = document.activeElement) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, ...primary, bubbles: true, cancelable: true }));
  const succeeded = () => state().includes('ok') || state().includes('warned');
  const compiled = timeout => wait(() => succeeded() || state().includes('error'), timeout);
  const recompiled = async timeout => (await wait(() => state().includes('busy'), 8000)) && (await compiled(timeout));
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
    check(
      'palette-offers-compile',
      (await offered('compile')).some(text => text.includes('Compile LaTeX')),
    );
    check(
      'palette-offers-show-in-pdf',
      (await offered('line in pdf')).some(text => text.includes('Show Line in PDF')),
    );
    check('palette-hides-markdown-formatting', !(await offered('bold')).some(text => text.includes('Bold')));
    document
      .querySelector('.palette-input')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(100);

    // A LaTeX document's inspector shows its project: Structure takes Outline's place.
    const inspecting = document.body.classList.contains('inspecting');
    window.shell.command('show-outline');
    check('structure-replaces-outline', await wait(() => button('#inspector .inspector-tab', 'Structure')));
    check(
      'outline-lists-sections',
      await wait(() => ['One', 'Two', 'Three'].every(title => button('#inspector .row .label', title))),
    );
    [...document.querySelectorAll('#inspector .row')]
      .find(row => row.querySelector('.label')?.textContent === 'Three')
      ?.click();
    check('outline-click-moves-to-the-section', await wait(() => status().includes('Ln 9')));
    // The panes below are measured as the reader left them.
    if (!inspecting) window.shell.command('toggle-inspector');

    content().focus();
    key('b');
    check('command-b-starts-a-compile', await wait(() => state().includes('busy'), 4000));
    check('compile-succeeds', (await compiled(120000)) && succeeded());
    check('engine-is-shown', header().includes('XeLaTeX'));
    check('pdf-pages-are-drawn', await wait(drawn, 20000));
    check('pdf-has-every-page', pages().length === 3);

    // The unresolved reference is a warning, listed and marked on its line.
    const warning = document.querySelector('.preview-problem.warning');
    check('warning-is-listed', warning?.querySelector('.preview-line')?.textContent === 'Line 10');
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

    tool('Show the compile log')?.click();
    check(
      'log-is-shown',
      await wait(() => {
        const log = document.querySelector('.preview-log-full');
        return log && !log.hidden && log.textContent.includes('XeTeX');
      }),
    );
    tool('Show the PDF')?.click();
    check('pdf-comes-back-from-the-log', await wait(() => !document.querySelector('.pdf-pages').hidden));

    // An error is placed in the source; the last PDF stays, marked out of date.
    window.lino.navigateLine(7);
    document.execCommand('insertText', false, '\\undefinedverifycommand ');
    shell({ kind: 'menu', id: 'save' });
    check('save-compiles-again', await wait(() => state().includes('busy'), 8000));
    check('error-is-reported', (await compiled(120000)) && state().includes('error'));
    const problem = document.querySelector('.preview-problem.error');
    check('error-names-its-line', problem?.querySelector('.preview-line')?.textContent === 'Line 7');
    check('error-marks-its-line', await wait(() => document.querySelector('.cm-latex-error')));
    check(
      'failed-compile-keeps-the-last-pdf',
      drawn() && document.getElementById('preview').classList.contains('stale'),
    );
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
    const engine = () =>
      [...document.querySelectorAll('.settings-sheet select')].find(select =>
        [...select.options].some(option => option.value === 'pdflatex'),
      );
    const chooseEngine = name => {
      const select = engine();
      if (!select) return;
      select.value = name;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    chooseEngine('pdflatex');
    await sleep(300);
    content().focus();
    key('b');
    check('chosen-engine-compiles', (await recompiled(120000)) && succeeded() && header().includes('pdfLaTeX'));

    // With compiling after a pause on, typing alone compiles.
    window.shell.command('settings:latex');
    const pause = () =>
      document.querySelector('.settings-sheet input.switch[aria-label="Compile after a pause in typing"]');
    pause()?.click();
    await sleep(300);
    window.lino.navigateLine(4);
    content().focus();
    document.execCommand('insertText', false, 'Typed. ');
    check('a-pause-in-typing-compiles', (await recompiled(30000)) && succeeded());
    // Each change is sent with the values the host last confirmed, so wait between them.
    pause()?.click();
    check('pause-setting-turns-off', await wait(() => pause() && !pause().checked));
    await sleep(300);
    chooseEngine('xelatex');
    check('engine-setting-goes-back', await wait(() => engine()?.value === 'xelatex'));
    await sleep(300);
    document.querySelector('.settings-close')?.click();
    await window.lino.command('undo');
    shell({ kind: 'menu', id: 'save' });
    await recompiled(120000);

    shell({ kind: 'menu', id: 'export-pdf' });
    check('pdf-saves', await wait(() => status().includes('PDF saved'), 10000));

    // Dragging the divider: the pages take the new width on the next frame, keep the page
    // in view, and redraw sharp once the width settles.
    const viewer = () => document.querySelector('.pdf-pages');
    const pageInView = () => pages().findIndex(page => page.offsetTop + page.offsetHeight > viewer().scrollTop + 1);
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const fitsPane = () => Math.abs(pages()[0].offsetWidth - (viewer().clientWidth - 32)) <= 1;
    const sharp = index => {
      const page = pages()[index];
      const canvas = page?.querySelector('canvas');
      return !!canvas && Math.abs(canvas.width - page.offsetWidth * devicePixelRatio) <= 2;
    };
    // The width the reader chose stays theirs; this check puts it back.
    const chosenWidth = localStorage.getItem('preview.width');
    viewer().scrollTop = pages()[1].offsetTop + 40;
    await sleep(150);
    const reading = pageInView();
    const divider = document.getElementById('divider');
    const from = divider.getBoundingClientRect().left;
    // The source rewraps as its pane narrows; each line number must sit level with its
    // line in the very frame drawn, not catch up a frame later. Read at the start of the
    // next frame, before the editor's own measuring runs there.
    const numbersLevel = () => {
      const lines = [...content().querySelectorAll('.cm-line')];
      const numbers = [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter(
        item => item.offsetHeight > 0 && /^\d+$/.test(item.textContent),
      );
      return (
        numbers.length > 0 &&
        numbers.every((number, index) => {
          const line = lines[index]?.getBoundingClientRect();
          const box = number.getBoundingClientRect();
          return !!line && Math.abs(box.top - line.top) <= 1 && Math.abs(box.height - line.height) <= 1;
        })
      );
    };
    const asDrawn = read =>
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(read()))));
    divider.dispatchEvent(new MouseEvent('mousedown', { clientX: from, bubbles: true }));
    let followed = true;
    let kept = true;
    let level = true;
    for (const offset of [-40, -80, -160, -240, -320, -200, -60, 0, 60]) {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: from + offset, bubbles: true }));
      level &&= await asDrawn(numbersLevel);
      await frame();
      followed &&= fitsPane();
      kept &&= pageInView() === reading;
    }
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    check('line-numbers-keep-up-with-the-divider', level);
    // Zoom resizes the text without any other event; the numbers follow each step at once.
    let zoomLevel = true;
    for (const step of [
      'zoom-in',
      'zoom-in',
      'zoom-in',
      'zoom-out',
      'zoom-out',
      'zoom-out',
      'zoom-out',
      'zoom-reset',
    ]) {
      await window.lino.command(step);
      zoomLevel &&= await asDrawn(numbersLevel);
    }
    check('line-numbers-keep-up-with-zoom', zoomLevel);
    check('pdf-follows-the-divider-each-frame', followed);
    check('pdf-keeps-its-page-while-resizing', kept && reading === 1);
    check('pdf-redraws-sharp-after-resizing', await wait(() => sharp(reading), 4000));
    divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    try {
      localStorage.setItem('preview.width', chosenWidth ?? '0');
    } catch {}
    await wait(() => sharp(reading), 4000);

    // The PDF's panel button sits at the window's right edge and stays there either way.
    const split = () => document.getElementById('panes').classList.contains('split');
    const panel = name => document.querySelector(`#toolbar .toolbar-trailing button[aria-label="${name}"]`);
    const shownAt = panel('Hide PDF')?.getBoundingClientRect();
    panel('Hide PDF')?.click();
    check('pdf-pane-hides', await wait(() => !split()));
    const hiddenAt = panel('Show PDF')?.getBoundingClientRect();
    check(
      'pdf-button-stays-in-place',
      !!shownAt && !!hiddenAt && shownAt.left === hiddenAt.left && shownAt.top === hiddenAt.top,
    );
    panel('Show PDF')?.click();
    check('pdf-pane-comes-back', await wait(() => split() && drawn()));
    check('pdf-comes-back-at-the-same-page', await wait(() => pageInView() === reading));
    // Asking to compile shows a hidden PDF.
    panel('Hide PDF')?.click();
    await wait(() => !split());
    content().focus();
    key('b');
    check('command-b-shows-the-pdf', await wait(() => split()));
    await compiled(120000);

    // So does the sidebar's, just after the traffic lights.
    const sidebarButton = () =>
      document.body.classList.contains('collapsed')
        ? document.querySelector('#toolbar .toolbar-leading .icon-button')
        : document.querySelector('#sidebar .titlebar .icon-button');
    const openAt = sidebarButton()?.getBoundingClientRect();
    sidebarButton()?.click();
    await wait(() => document.body.classList.contains('collapsed'));
    const closedAt = sidebarButton()?.getBoundingClientRect();
    check(
      'sidebar-button-stays-in-place',
      !!openAt && !!closedAt && openAt.left === closedAt.left && openAt.top === closedAt.top,
    );
    sidebarButton()?.click();
    await wait(() => !document.body.classList.contains('collapsed'));
  } catch (error) {
    failed.push(`exception: ${error}`);
  }
  shell({ kind: 'verify-report', suite: 'latex', passed, failed });
})();
