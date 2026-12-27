// The Papers tab's part of `--verify` on a PDF: runs in that tab's own page once it has
// drawn, and hands its results to the reading suite (reading.js), which opened it. The
// library holds test2024, from an earlier references file and without a PDF, and test2024b,
// read, with a note and a highlight. Preprints/preprint.pdf, dropped here as from the
// Finder, names only its arXiv identifier, which the run's stand-in for doi.org cannot reach.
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
  const view = name => document.querySelector(`.library-collection[data-view="${name}"]`);
  const viewNamed = label =>
    [...document.querySelectorAll('.library-collection')].find(
      item => item.querySelector('.label').textContent === label,
    );
  const count = item => item?.querySelector('.count').textContent ?? '';
  const press = (element, detail) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  const type = (field, key) =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  try {
    check('library-lists-its-papers', await wait(() => rows().length === 2));
    check(
      'library-shows-author-year-and-place',
      await wait(() => {
        const row = paper('A Synthetic Paper');
        return cell(row, 'author') === 'Test' && cell(row, 'year') === '2024' && /Page \d+/.test(cell(row, 'progress'));
      }),
    );
    check('a-reference-without-its-pdf-says-so', cell(paper('A Different Book'), 'progress') === 'No PDF');
    // The files stay where they were: the Papers tab is one of the window's.
    check(
      'library-keeps-the-sidebar-and-tabs',
      document.getElementById('sidebar').getBoundingClientRect().width > 0 &&
        document.querySelectorAll('.tabs .tab').length === 2,
    );
    press(paper('A Synthetic Paper'), 1);
    check(
      'details-hold-the-highlights',
      await wait(() => details().includes('test2024b') && document.querySelectorAll('.library-passage').length === 1),
    );

    // A new collection, open when the PDF is dropped, takes it in.
    document.querySelector('.library-nav h2 .icon-button').click();
    const name = document.querySelector('.library-name');
    name.value = 'Methods';
    type(name, 'Enter');
    check('collection-is-made', await wait(() => viewNamed('Methods')));
    viewNamed('Methods').click();
    check(
      'new-collection-is-empty',
      await wait(() => document.querySelector('.library-empty').textContent !== '' && !rows().length),
    );
    shell({ kind: 'verify-drop', name: 'Preprints/preprint.pdf' });
    check('dropped-pdf-joins-the-open-collection', await wait(() => rows().length === 1 && paper('preprint'), 10000));
    check('dropped-pdf-is-selected-and-identified', await wait(() => details().includes('arXiv:2101.00001'), 10000));

    // Its details are edited where they stand.
    const title = document.querySelector('.library-detail [data-detail="title"]');
    title.focus();
    title.textContent = 'A Named Preprint';
    type(title, 'Enter');
    check('edited-title-is-kept', await wait(() => paper('A Named Preprint')));
    const tag = document.querySelector('.library-tag-field');
    tag.focus();
    tag.value = 'draft';
    type(tag, 'Enter');
    check('tag-is-listed-with-its-paper', await wait(() => count(view('tag:draft')) === '1'));

    view('highlights').click();
    check(
      'highlights-are-gathered',
      await wait(() => rows().length === 1 && document.querySelector('.library-heading')),
    );
    view('all').click();
    check('all-papers-holds-the-new-one', await wait(() => rows().length === 3));
    press(paper('A Named Preprint'), 1);
    await wait(() => paper('A Named Preprint').classList.contains('selected'));
    press(paper('A Named Preprint'), 2);
    check('paper-comes-into-view', await wait(() => document.body.classList.contains('background'), 10000));
  } catch (error) {
    failed.push(`library exception: ${error}`);
  }
  shell({ kind: 'verify-library', passed, failed });
})();
