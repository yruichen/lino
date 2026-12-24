// `--verify` on a PDF: drives the real window through reading. The PDF opens in a tab of
// its own; the inspector lists the PDF's contents and an entry leads to its page;
// ⌘D bookmarks the page in view under its section's name; zoom follows the menu; Save does
// nothing. The host then checks the place and bookmark were kept beside the PDF and the PDF
// itself is unchanged. Run it again on the same copy: the PDF reopens where reading stopped.
// Uses a PDF with sections Introduction, Method and Results (a copy, never personal files):
// paper.pdf from tests/fixtures/reading/paper.tex typeset twice with pdfLaTeX, in a folder
// that also holds Preprints/ with preprint.pdf from preprint.tex; My Library (the
// `library_path` setting) is a copy of tests/fixtures/reading/library.bib.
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
  const indicator = () => document.querySelector('.page-indicator')?.textContent ?? '';
  const pageInView = () => Number(indicator().split('/')[0]);
  const marked = () => document.querySelector('#toolbar .icon-button.marked') !== null;
  // The PDF's contents, bookmarks and highlights are the inspector's first tab.
  const rows = () => [...document.querySelectorAll('#inspector .row')];
  const paper = () => document.querySelector('.reader-paper:not([hidden])')?.textContent ?? '';
  const paperButton = name =>
    [...document.querySelectorAll('.reader-paper button')].find(button => button.textContent === name);
  const row = label => rows().find(item => item.querySelector('.label')?.textContent === label);
  let resumed = false;
  try {
    check(
      'pdf-opens-in-a-tab',
      await wait(
        () => document.body.classList.contains('reading') && document.querySelectorAll('#reader .pdf-page').length > 1,
      ),
    );
    await wait(() => indicator() !== '');
    resumed = pageInView() > 1;
    if (resumed) {
      // The second run: the place and the bookmark kept by the first.
      check('reopens-where-reading-stopped', pageInView() > 1);
      check('reopened-page-shows-its-bookmark', marked());
      check('reopened-pdf-shows-its-highlight', document.querySelectorAll('#reader .pdf-mark').length > 0);
      check(
        'paper-shows-its-library-entry',
        await wait(() => paper().includes('test2024b') && paper().includes('A Synthetic Paper') && paperButton('Cite')),
      );
      check(
        'note-reopens-beside-the-pdf',
        await wait(() => document.body.classList.contains('note-beside') && document.querySelector('#editor .cm-line')),
      );
      // The folder's Papers page: this PDF (in My Library, read, with a note and a
      // highlight) and a preprint in a subfolder that names only its arXiv identifier.
      window.shell.command('show-papers');
      const paperRows = () => [...document.querySelectorAll('#sidebar .row.paper-row')];
      const paperRow = text => paperRows().find(row => row.querySelector('.label')?.textContent.includes(text));
      check('papers-lists-the-folders-pdfs', await wait(() => paperRows().length === 2));
      // Rows are listed by file name first; each takes its entry's title once identified.
      const read = () => paperRow('A Synthetic Paper');
      check(
        'papers-shows-entry-place-note-and-highlights',
        await wait(
          () =>
            read().querySelector('.paper-who')?.textContent === 'Test 2024' &&
            /p\. \d+/.test(read().querySelector('.paper-marks')?.textContent ?? '') &&
            read().querySelector('.paper-highlights') !== null &&
            read().querySelector('.paper-marks svg') !== null,
          10000,
        ),
      );
      check(
        'papers-identifies-the-unread-pdf',
        await wait(() => paperRow('preprint')?.title.includes('arXiv:2101.00001 — not in My Library'), 10000),
      );
      const choose = filter => document.querySelector(`.paper-filters button[data-filter="${filter}"]`)?.click();
      const shown = () => paperRows().map(row => row.querySelector('.label')?.textContent ?? '');
      choose('missing');
      check('papers-filter-not-in-library', await wait(() => shown().join() === 'preprint'));
      choose('notes');
      check('papers-filter-notes', await wait(() => shown().join() === 'A Synthetic Paper'));
      choose('all');
      await wait(() => paperRows().length === 2);
      paperRow('preprint').click();
      check(
        'papers-row-opens-the-pdf',
        await wait(() => document.querySelector('.tabs')?.textContent.includes('preprint.pdf') ?? false, 6000),
      );
    } else {
      check('status-shows-the-page', status().includes('PDF') && status().includes('Page 1 of'));
      // The PDF names its DOI; My Library lacks it. Adding goes online only when pressed,
      // so the suite hands the host the entry a look-up would have previewed.
      check(
        'paper-is-identified-by-its-doi',
        await wait(() => paper().includes('10.5555/lino.reading.2024') && paper().includes('Not in library.bib'), 8000),
      );
      check('paper-offers-adding', Boolean(paperButton('Add to My Library…')));
      shell({
        kind: 'paper-add',
        key: 'test2024',
        entry:
          '@article{test2024,\n  author = {Test, Ada},\n  title = {A Synthetic Paper},\n  year = {2024},\n  doi = {10.5555/lino.reading.2024},\n}\n',
      });
      check(
        'added-paper-shows-its-entry',
        await wait(() => paper().includes('test2024b') && paper().includes('A Synthetic Paper')),
      );
      window.shell.command('show-outline');
      check(
        'contents-are-listed',
        await wait(() => ['Introduction', 'Method', 'Results', 'Main results'].every(label => row(label))),
      );
      row('Method').click();
      check('contents-lead-to-their-page', await wait(() => pageInView() > 1));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true }));
      check('bookmark-marks-the-page', await wait(() => marked()));
      check(
        'bookmark-is-listed-under-its-section',
        await wait(
          () =>
            rows().some(item => item.classList.contains('row-group') && item.textContent === 'Bookmarks') &&
            rows().some(item => item.querySelector('svg') && item.textContent.includes('Method')),
        ),
      );
      shell({ kind: 'menu', id: 'zoom-in' });
      check('zoom-follows-the-menu', await wait(() => status().includes('120%')));
      shell({ kind: 'menu', id: 'zoom-reset' });
      await wait(() => !status().includes('%'));
      // Save has nothing to save in a PDF: no dialog, no change.
      shell({ kind: 'menu', id: 'save' });

      // Highlights: select words on the page in view, as a drag would.
      const layer = () => document.querySelectorAll('#reader .pdf-page')[pageInView() - 1]?.querySelector('.textLayer');
      const select = (from, count) => {
        const spans = [...layer().querySelectorAll('span')].filter(span => span.textContent.trim().length > 3);
        const range = document.createRange();
        range.setStart(spans[from].firstChild, 0);
        range.setEnd(spans[from + count].firstChild, spans[from + count].textContent.length);
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(range);
        document
          .querySelector('#reader .pdf-pages')
          .dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
        return range.toString();
      };
      const menuButton = () => document.querySelector('.reader-selection-menu:not([hidden]) button');
      const marks = () => document.querySelectorAll('#reader .pdf-mark').length;
      // The note is the PDF's name with `.md`, beside it.
      const noteButton = () =>
        document.querySelector('#toolbar [aria-label^="Show Note ("], #toolbar [aria-label^="Hide Note ("]');
      const label = noteButton()?.getAttribute('aria-label') ?? '';
      const noteName = label.match(/\((.+\.md)\)$/)?.[1] ?? '';
      const quoted = `Quoted in ${noteName}.`;
      const beside = () => document.body.classList.contains('note-beside');
      const noteText = () =>
        [...document.querySelectorAll('#editor .cm-line')].map(line => line.textContent).join('\n');
      const quotesInNote = () =>
        noteText()
          .split('\n')
          .filter(line => /\(p\. \d+\)|\[p\. \d+\]/.test(line)).length;
      check('note-is-named-after-the-pdf', noteName !== '' && !beside());
      check('page-text-can-be-selected', await wait(() => layer()?.querySelectorAll('span').length > 20));
      select(2, 3);
      check('selection-offers-highlight', await wait(() => menuButton()));
      menuButton().click();
      check('highlight-marks-the-text', await wait(() => marks() > 0));
      check(
        'highlight-is-listed',
        await wait(() =>
          rows().some(item => item.classList.contains('row-group') && item.textContent === 'Highlights'),
        ),
      );
      check('highlight-is-quoted-in-the-note', await wait(() => status().includes(quoted)));
      // The note comes beside the PDF, in this tab, with the quote in it.
      check('note-comes-beside-the-pdf', await wait(() => beside() && quotesInNote() === 1, 8000));
      const reader = document.getElementById('reader').getBoundingClientRect();
      const editor = document.getElementById('editor').getBoundingClientRect();
      check('pdf-left-note-right', reader.width > 200 && editor.width > 200 && editor.left >= reader.right - 1);
      // With the note here, the next quote is an edit in it, to save or undo.
      const before = marks();
      select(8, 1);
      await wait(() => menuButton());
      window.shell.readingCommand('highlight');
      check(
        'note-beside-takes-the-quote',
        await wait(() => status().includes(quoted) && marks() > before && quotesInNote() === 2),
      );
      // A quote's page link, ⌘-clicked in the note, takes the PDF beside it to that page.
      const linkPage = pageInView();
      window.shell.goToPage(0);
      await wait(() => pageInView() === 1);
      const link = (() => {
        const walker = document.createTreeWalker(document.querySelector('#editor .cm-content'), NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.nodeValue.indexOf(`p. ${linkPage}`);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + 2);
          return range.getBoundingClientRect();
        }
      })();
      if (link)
        document.querySelector('#editor .cm-content').dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            metaKey: true,
            clientX: link.left + link.width / 2,
            clientY: link.top + link.height / 2,
          }),
        );
      check('page-link-in-the-note-turns-the-pdf', Boolean(link) && (await wait(() => pageInView() === linkPage)));
      // The Note button puts the note away and brings it back.
      noteButton().click();
      const hidden = await wait(() => !beside());
      noteButton().click();
      check('note-can-be-hidden-and-shown', hidden && (await wait(() => beside())));
      // A highlight comes off the page from its menu; its quote stays in the note.
      const last = [...document.querySelectorAll('#reader .pdf-mark')].pop().getBoundingClientRect();
      document.querySelector('#reader .pdf-pages').dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: last.left + 2,
          clientY: last.top + last.height / 2,
        }),
      );
      const remove = await wait(() =>
        [...document.querySelectorAll('.context-menu .menu-item')].some(
          item => item.textContent === 'Remove Highlight',
        ),
      );
      [...document.querySelectorAll('.context-menu .menu-item')]
        .find(item => item.textContent === 'Remove Highlight')
        ?.click();
      check('highlight-can-be-removed', remove && (await wait(() => marks() === before)));
      // The place and marks are kept once scrolling pauses.
      await sleep(1200);
    }
  } catch (error) {
    failed.push(`exception: ${error}`);
  }
  shell({ kind: 'verify-report', suite: 'reading', resumed, page: pageInView(), passed, failed });
})();
