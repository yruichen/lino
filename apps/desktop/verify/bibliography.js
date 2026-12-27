// `--verify` on a BibTeX file: drives the real window through the library: entries read
// into the table, search, sorting, the form's edits written to the source and undone one
// at a time, a taken key refused, new, duplicated and deleted entries, the switch to the
// source and back, saving, Add by DOI refusing a non-identifier through the host (no
// network), and Cite writing into a LaTeX document in another tab, whose
// own open paper.bib takes the cited entry and the @string it uses.
// Uses a copy of tests/fixtures/bibliography (refs.bib with knuth1984, lamport1986, and
// draft2020 with no journal; paper.tex reading paper.bib), launched on refs.bib; never
// run against personal documents.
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
  const rows = () => [...document.querySelectorAll('.ot-library-row')];
  const cells = column => rows().map(row => row.querySelector(`.ot-library-cell.${column}`).textContent);
  const field = name => document.querySelector(`.ot-library-detail [data-field="${name}"]`);
  // The source stays laid out behind the library, so its lines are the text.
  const source = () => [...document.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n');
  const button = name =>
    [...document.querySelectorAll('.ot-library-actions button')].find(item => item.getAttribute('aria-label') === name);
  const enter = target =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const choose = key =>
    rows()
      .find(row => row.querySelector('.key').textContent === key)
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  const commit = (name, value) => {
    const input = field(name);
    input.focus();
    input.value = value;
    enter(input);
  };
  try {
    await wait(() => window.lino && document.querySelector('.ot-library'));
    check('bib-opens-as-a-library', await wait(() => rows().length === 3));
    check('status-names-bibtex', document.querySelector('.status-mode')?.textContent === 'BibTeX');
    check(
      'toolbar-switches-library-and-source',
      await wait(() => document.querySelector('.view-switch .chosen')?.textContent === 'References'),
    );
    check(
      'table-reads-authors-titles-years',
      cells('authors').join('|') === 'Knuth|Lamport|Example et al.' &&
        cells('title')[0] === 'The TeXbook' &&
        cells('year').join() === '1984,1986,2020',
    );
    // The suite switches the interface to English after the library has drawn.
    check(
      'count-follows-the-language',
      await wait(() => document.querySelector('.ot-library-count').textContent === '3 entries'),
    );
    check('first-entry-is-chosen', await wait(() => field('@key')?.value === 'knuth1984'));

    // The tools and the table keep to their own column in the room the side panels leave,
    // and at any other width the pane can have; the tools share a line wherever they can.
    const pane = document.querySelector('.ot-bibliography');
    const fits = () => {
      const list = document.querySelector('.ot-library-list').getBoundingClientRect();
      const body = document.querySelector('.ot-library-rows');
      const parts = document.querySelectorAll('.ot-library-tools > *, .ot-library-header .ot-library-cell');
      const lines = new Set(
        [...document.querySelectorAll('.ot-library-tools > *')].map(tool => tool.getBoundingClientRect().top),
      );
      return (
        list.width > 0 &&
        (lines.size === 1 || list.width < 460) &&
        body.scrollWidth <= body.clientWidth &&
        [...parts].every(part => part.getBoundingClientRect().right <= list.right + 0.5)
      );
    };
    const alone = pane.getBoundingClientRect().width;
    window.shell.command('show-files');
    window.shell.command('show-outline');
    check(
      'library-fits-between-the-side-panels',
      (await wait(() => pane.getBoundingClientRect().width < alone - 300)) && (await wait(fits, 1500)),
    );
    const crowded = [];
    for (let width = 340; width <= 1100; width += 20) {
      pane.style.width = `${width}px`;
      if (!fits()) crowded.push(width);
    }
    pane.style.width = '';
    check(`library-fits-every-width${crowded.length ? `: not ${crowded.join()}` : ''}`, !crowded.length);
    window.shell.command('toggle-inspector');
    window.shell.command('toggle-sidebar');
    check('library-widens-when-they-close', await wait(() => Math.abs(pane.getBoundingClientRect().width - alone) < 1));

    // Every word of a search must match: an author's name and a journal from @string.
    const search = document.querySelector('.ot-library-search');
    search.focus();
    search.value = 'lamport tugboat';
    search.dispatchEvent(new Event('input'));
    check('search-matches-every-word', await wait(() => cells('key').join() === 'lamport1986'));
    check('search-chooses-a-shown-entry', await wait(() => field('@key')?.value === 'lamport1986'));
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('escape-clears-the-search', await wait(() => rows().length === 3));
    const year = document.querySelector('.ot-library-header .year');
    year.click();
    year.click();
    check('sorts-by-year', await wait(() => cells('year').join() === '2020,1986,1984'));
    document.body.focus();
    await window.lino.command('find');
    check('find-searches-the-library', document.activeElement === search);

    // Add by DOI goes through the host and back. Text that is no identifier is refused
    // before anything is sent, so the suite stays offline.
    document.querySelector('.ot-library-lookup-button').click();
    const lookupInput = document.querySelector('.ot-library-lookup-input');
    check('add-by-doi-opens-its-row', await wait(() => document.activeElement === lookupInput));
    lookupInput.value = 'not a doi';
    lookupInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    check(
      'a-non-identifier-is-refused-by-the-host',
      await wait(() => document.querySelector('.ot-library-lookup-failed')?.textContent.includes('not a DOI')),
    );
    lookupInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    check('escape-closes-add-by-doi', await wait(() => document.querySelector('.ot-library-lookup').hidden));

    // A missing required field is named, and filling it in writes it.
    choose('draft2020');
    check(
      'missing-fields-are-named',
      await wait(() => document.querySelector('.ot-library-messages .warning')?.textContent.includes('journal')),
    );
    commit('journal', 'Journal of Tests');
    check('a-required-field-is-added', await wait(() => source().includes('journal = {Journal of Tests}')));
    check('warning-clears-when-filled', await wait(() => !document.querySelector('.ot-library-messages .warning')));

    // Each edit is one step to undo.
    commit('title', 'A Finished Paper');
    check(
      'a-field-edit-writes-the-source',
      await wait(() => source().includes('title = {A Finished Paper}') && cells('title').includes('A Finished Paper')),
    );
    document.querySelector('.ot-library-rows').focus();
    await window.lino.command('undo');
    check(
      'undo-takes-back-one-edit',
      await wait(() => source().includes('{An Unfinished Paper}') && source().includes('Journal of Tests')),
    );

    // A key another entry has is refused; a free one is written.
    await wait(() => field('@key')?.value === 'draft2020');
    let key = field('@key');
    key.focus();
    key.value = 'knuth1984';
    enter(key);
    check(
      'a-taken-key-is-refused',
      await wait(() => document.querySelector('.ot-library-messages .error')?.textContent.includes('already')),
    );
    key.value = 'example2020';
    enter(key);
    check('renaming-writes-the-key', await wait(() => source().includes('@article{example2020,')));

    // A new entry asks for its key first.
    const create = document.querySelector('.ot-library-new');
    create.value = 'book';
    create.dispatchEvent(new Event('change'));
    check('a-new-entry-is-added', await wait(() => rows().length === 4 && source().includes('@book{newentry,')));
    check('a-new-entry-asks-for-its-key', await wait(() => document.activeElement === field('@key')));
    key = field('@key');
    key.value = 'new2024';
    enter(key);
    await wait(() => source().includes('@book{new2024,'));
    commit('title', 'A New Book');
    check('a-new-entry-takes-fields', await wait(() => /@book\{new2024,\n\s+title = \{A New Book\}/.test(source())));
    button('Duplicate').click();
    check(
      'duplicate-adds-a-copy-with-a-free-key',
      await wait(() => source().includes('@book{new2024b,') && rows().length === 5),
    );
    await wait(() => field('@key')?.value === 'new2024b');
    button('Delete').click();
    check('delete-removes-the-entry', await wait(() => !source().includes('new2024b') && rows().length === 4));

    // The source is a switch away, and what is typed there shows in the library.
    await window.lino.command('toggle-source');
    check(
      'toggle-shows-the-source',
      await wait(
        () =>
          document.querySelector('.ot-bibliography')?.dataset.view === 'source' &&
          document.querySelector('.view-switch .chosen')?.textContent === 'Source' &&
          status().includes('Ln '),
      ),
    );
    window.lino.navigateLine(2);
    document.execCommand('insertText', false, '@misc{typed, title = {Typed In Source}}\n');
    // Pressing Library is enough: the switch acts on the press, and the button pressed
    // stays through the redraws that follow, so no click is lost to them.
    const libraryButton = document.querySelector('.view-switch button');
    libraryButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    check(
      'pressing-library-shows-it',
      await wait(() => document.querySelector('.ot-bibliography')?.dataset.view === 'library'),
    );
    await sleep(200);
    check('a-held-library-button-survives-redraws', libraryButton.isConnected);
    libraryButton.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    libraryButton.click();
    check('source-edits-show-in-the-library', await wait(() => cells('key').includes('typed')));

    shell({ kind: 'menu', id: 'save' });
    check('bibliography-saves', await wait(() => status().includes('Saved'), 8000));

    // Cite writes into the LaTeX document last shown, which comes forward.
    const sidebarFile = name =>
      [...document.querySelectorAll('#sidebar .row')].find(row => row.querySelector('.label')?.textContent === name);
    // A new profile opens in the Focus layout; showing the folder brings the sidebar back.
    // The folder is itself a LaTeX project (paper.tex), listed closed while this
    // bibliography is in front; opening it lists its files.
    window.shell.command('show-files');
    await wait(() => document.querySelector('#sidebar .project-folder'));
    if (!sidebarFile('paper.tex')) document.querySelector('#sidebar .project-folder')?.click();
    check('project-opens-to-its-files', await wait(() => sidebarFile('paper.tex')));
    sidebarFile('paper.tex')?.click();
    check('latex-document-opens-beside', await wait(() => document.body.classList.contains('background'), 10000));
    await sleep(1500);
    // The paper's own bibliography, open too, takes the entry a Cite brings.
    sidebarFile('paper.bib')?.click();
    await sleep(1500);
    // Only the tab in view hears of strip changes, so the window's menu switches back.
    for (let step = 0; step < 3 && document.body.classList.contains('background'); step++) {
      shell({ kind: 'menu', id: 'previous-tab' });
      await wait(() => !document.body.classList.contains('background'), 1500);
    }
    check('bibliography-tab-returns', await wait(() => !document.body.classList.contains('background'), 6000));
    choose('lamport1986');
    await wait(() => field('@key')?.value === 'lamport1986');
    button('Cite').click();
    check('cite-brings-the-latex-tab-forward', await wait(() => document.body.classList.contains('background'), 6000));
    await sleep(1500);
  } catch (error) {
    failed.push(`exception: ${error}`);
  }
  shell({ kind: 'verify-report', suite: 'bibliography', passed, failed });
})();
