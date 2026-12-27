// `--verify` on a PDF: drives the real window through reading. The PDF opens in a tab of
// its own; the inspector lists the PDF's contents and an entry leads to its page;
// ⌘D bookmarks the page in view under its section's name; zoom follows the menu; Save does
// nothing. The host then checks the place and bookmark were kept beside the PDF and the PDF
// itself is unchanged. Adding the paper to the library moves the tab to the library's copy,
// so the second run is launched with that one, `<data>/Library/Papers/paper/paper.pdf`: it
// reopens where reading stopped, and the Papers tab is checked too (library.js).
// Uses a PDF with sections Introduction, Method and Results (a copy, never personal files):
// paper.pdf from tests/fixtures/reading/paper.tex typeset twice with pdfLaTeX, in a folder
// that also holds Preprints/ with preprint.pdf from preprint.tex and nothing else, and the
// run's data folder. Its `library_path` setting, the references file of earlier versions,
// is a copy of tests/fixtures/reading/library.bib.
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
      // Papers opens in a tab of this window, whose page runs library.js and hands its
      // results over. The last thing it does is open the preprint, in one more tab.
      [...document.querySelectorAll('#sidebar .action')].find(item => item.textContent.trim() === 'Papers').click();
      check('library-opens-in-a-tab', await wait(() => window.verifiedLibrary, 40000));
      passed.push(...(window.verifiedLibrary?.passed ?? []));
      failed.push(...(window.verifiedLibrary?.failed ?? []));
      // Choosing this tab again brings the note beside the PDF back for the host's checks of
      // the menus. Only the page in view is told which tabs there are.
      [...document.querySelectorAll('.tabs .tab')]
        .find(tab => tab.textContent.includes('paper.pdf'))
        ?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      check(
        'one-window-holds-the-library-and-both-papers',
        await wait(() => {
          const names = [...document.querySelectorAll('.tabs .tab')].map(tab => tab.textContent);
          return (
            names.length === 3 && ['paper.pdf', 'Papers', 'preprint.pdf'].every((name, at) => names[at].includes(name))
          );
        }),
      );
    } else {
      check('status-shows-the-page', status().includes('PDF') && status().includes('Page 1 of'));
      // The PDF names its DOI, which the library lacks. Adding copies the PDF there and
      // looks its details up; a run like this has them from the host, never from doi.org.
      check(
        'paper-is-identified-by-its-doi',
        await wait(
          () => paper().includes('10.5555/lino.reading.2024') && paper().includes('Not in your library'),
          8000,
        ),
      );
      check('paper-offers-adding', Boolean(paperButton('Add to Library')));
      const pages = document.querySelector('#reader .pdf-pages');
      paperButton('Add to Library')?.click();
      check(
        'added-paper-shows-its-entry',
        await wait(() => paper().includes('test2024b') && paper().includes('A Synthetic Paper'), 10000),
      );
      // The tab goes on in the library's copy without drawing it anew.
      check(
        'reading-goes-on-in-the-copy',
        pages === document.querySelector('#reader .pdf-pages') && pageInView() === 1,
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
