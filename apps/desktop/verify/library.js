// The Papers window's part of `--verify` on a PDF: runs in that window's own page once
// it has drawn, and hands its results to the reading suite (reading.js), which opened it.
// The folder holds paper.pdf (in My References, read, with a note and a highlight) and
// Preprints/preprint.pdf, which names only its arXiv identifier.
(async () => {
  const passed = [];
  const failed = [];
  const check = (name, ok) => (ok ? passed : failed).push(name);
  const wait = async (condition, timeout = 6000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (condition()) return true;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    return false;
  };
  const shell = message => window.ipc.postMessage(JSON.stringify({ ...message, channel: 'shell' }));
  const rows = () => [...document.querySelectorAll('#library .row.library-item')];
  const cell = (row, name) => row?.querySelector(`.cell.${name}`)?.textContent ?? '';
  const paper = title => rows().find(row => cell(row, 'title') === title);
  const details = () => document.querySelector('.library-detail')?.textContent ?? '';
  const collection = view => document.querySelector(`.library-collection[data-view="${view}"]`);
  const press = (element, detail) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  try {
    check('library-lists-the-folders-pdfs', await wait(() => rows().length === 2));
    // Rows carry the file's name until each PDF is identified.
    check(
      'library-shows-author-year-and-place',
      await wait(() => {
        const row = paper('A Synthetic Paper');
        return cell(row, 'author') === 'Test' && cell(row, 'year') === '2024' && /Page \d+/.test(cell(row, 'progress'));
      }, 10000),
    );
    check('library-identifies-the-unread-pdf', await wait(() => collection('missing').textContent.endsWith('1'), 10000));
    press(paper('preprint'), 1);
    check(
      'selecting-shows-the-details',
      await wait(() => details().includes('arXiv:2101.00001 — not in My References') && details().includes('Preprints/')),
    );
    press(paper('A Synthetic Paper'), 1);
    check(
      'details-hold-the-highlights',
      await wait(() => details().includes('test2024b') && document.querySelectorAll('.library-passage').length === 1),
    );
    collection('missing').click();
    check('collection-not-in-library', await wait(() => rows().length === 1 && paper('preprint')));
    collection('highlights').click();
    check('collection-highlights', await wait(() => rows().length === 1 && document.querySelector('.library-heading')));
    // The sidebar, the toolbar and the editor belong to documents.
    check(
      'library-has-no-document-parts',
      ['sidebar', 'workspace'].every(id => document.getElementById(id).getBoundingClientRect().width === 0),
    );
    collection('all').click();
    await wait(() => rows().length === 2);
    press(paper('preprint'), 1);
    await wait(() => paper('preprint').classList.contains('selected'));
    press(paper('preprint'), 2);
  } catch (error) {
    failed.push(`library exception: ${error}`);
  }
  shell({ kind: 'verify-library', passed, failed });
})();
