// `--verify`: drives the real window through the sidebar, typing, saving, tabs, Quick Open,
// the outline, Settings and the command palette, then reports to the host, which also
// checks the saved file on disk. Uses a fixture folder holding Writing.md (short enough to
// show whole, with a heading "Find your way back"), Ideas.md, paper.pdf (any small PDF) and
// archive.zip, launched on Writing.md; never run against personal documents. This script runs in the first tab's
// page, which stays on Writing.md; other tabs are other pages.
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
      await sleep(40);
    }
    return false;
  };
  const shell = message => window.ipc.postMessage(JSON.stringify({ ...message, channel: 'shell' }));
  const labels = selector => [...document.querySelectorAll(selector)].map(element => element.textContent.trim());
  const title = () => document.querySelector('.document-title .label')?.textContent ?? '';
  const tabs = () => labels('.tabs .tab-label').join(',');
  const shown = () => !document.body.classList.contains('background');
  const status = () => document.getElementById('status').textContent;
  const button = (selector, text) =>
    [...document.querySelectorAll(selector)].find(element => element.textContent.trim() === text);
  const type = async (key, options = {}) => {
    const input = document.activeElement;
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options }));
    await sleep(60);
  };
  try {
    await wait(() => window.lino && document.querySelector('.cm-content'));
    check(
      'sidebar-lists-documents-and-hides-other-files',
      (await wait(() => labels('#sidebar .row .label').includes('Ideas.md'))) &&
        !labels('#sidebar .row .label').includes('archive.zip'),
    );

    check('launch-file-opens', await wait(() => title() === 'Writing.md'));
    check(
      'markdown-mode-is-shown',
      document.querySelector('.status-mode')?.textContent === 'Markdown' &&
        !document.getElementById('panes').classList.contains('split'),
    );

    document.querySelector('.cm-content').focus();
    document.execCommand('insertText', false, 'verified-edit ');
    check('typing-marks-the-document-edited', await wait(() => status().includes('Edited')));
    shell({ kind: 'menu', id: 'save' });
    check('save-writes-and-clears-edited', await wait(() => status().includes('Saved')));

    // Every name the strip gives its tabs from here on, however briefly.
    const named = new Set();
    new MutationObserver(() => labels('.tabs .tab-label').forEach(name => named.add(name))).observe(
      document.getElementById('toolbar'),
      { childList: true, subtree: true, characterData: true },
    );

    // A file opened from the sidebar takes a new tab, which hides this one.
    [...document.querySelectorAll('#sidebar .row')].find(row => row.textContent.includes('Ideas.md'))?.click();
    check('sidebar-click-opens-a-new-tab', await wait(() => tabs() === 'Writing.md,Ideas.md' && !shown()));
    check('an-opening-file-goes-by-its-own-name', [...named].join(',') === 'Writing.md,Ideas.md');

    // Quick Open on a file that is already open shows its tab instead of adding one.
    window.shell.command('quick-open');
    const input = document.querySelector('.palette-input');
    input.value = 'Writ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    check('quick-open-finds-files', await wait(() => labels('.palette-item .label').includes('Writing.md')));
    const index = labels('.palette-item .label').indexOf('Writing.md');
    for (let step = 0; step < index; step++) await type('ArrowDown');
    await type('Enter');
    check('quick-open-shows-the-open-tab', await wait(() => shown() && tabs() === 'Writing.md,Ideas.md'));
    check('quick-open-closes', !document.querySelector('.palette'));

    // Closing the other tab leaves one document and the plain title.
    [...document.querySelectorAll('.tabs .tab')]
      .find(tab => tab.textContent.includes('Ideas.md'))
      ?.querySelector('.tab-close')
      ?.click();
    check(
      'closing-a-tab-leaves-the-other',
      await wait(() => !document.querySelector('.tabs') && title() === 'Writing.md' && shown()),
    );

    // The outline is the inspector's first tab, at the window's right edge.
    window.shell.command('show-outline');
    check('outline-lists-headings', await wait(() => labels('#inspector .row .label').includes('Find your way back')));
    [...document.querySelectorAll('#inspector .row')]
      .find(row => row.textContent.includes('Find your way back'))
      ?.click();
    check(
      'outline-click-moves-to-the-heading',
      await wait(() => document.querySelector('#inspector .row.selected')?.textContent.includes('Find your way back')),
    );
    window.shell.command('toggle-inspector');
    check('inspector-hides', await wait(() => !document.body.classList.contains('inspecting')));

    window.shell.command('settings:general');
    button('.settings-sheet .segmented button', 'Compact')?.click();
    check('settings-density-applies', await wait(() => document.documentElement.dataset.density === 'compact'));
    button('.settings-sheet .segmented button', 'Comfortable')?.click();
    check('settings-density-restores', await wait(() => document.documentElement.dataset.density === 'comfortable'));
    const statusShows = () => document.getElementById('status').getBoundingClientRect().height > 0;
    const statusSwitch = () => document.querySelector('.settings-sheet .switch[aria-label="Show the status bar"]');
    statusSwitch()?.click();
    check('settings-status-bar-hides', await wait(() => !statusShows()));
    statusSwitch()?.click();
    check('settings-status-bar-returns', await wait(statusShows));
    document.querySelector('.settings-close')?.click();
    check('settings-closes', !document.querySelector('.settings-sheet'));

    // A new profile opens in the Focus layout, with the sidebar hidden; showing a sidebar
    // page brings it back.
    window.shell.command('show-files');
    check('sidebar-shows', await wait(() => !document.body.classList.contains('collapsed')));
    window.shell.command('command-palette');
    const commands = document.querySelector('.palette-input');
    commands.value = '>toggle sidebar';
    commands.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(60);
    await type('Enter');
    check('command-palette-runs-a-command', await wait(() => document.body.classList.contains('collapsed')));
    window.shell.command('toggle-sidebar');
    check('sidebar-toggles-back', await wait(() => !document.body.classList.contains('collapsed')));

    window.dispatchEvent(
      new CustomEvent('lino:host-event', { detail: { kind: 'context-menu', context: 'table', x: 500, y: 300 } }),
    );
    check(
      'right-click-menu-shows-table-commands',
      labels('.context-menu .menu-item').some(label => label.startsWith('Add Row')),
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    check('right-click-menu-closes', !document.querySelector('.context-menu'));

    const sidebar = document.getElementById('sidebar');
    const edge = document.getElementById('resizer');
    // Start from the default width; a double-click on the edge restores it.
    edge.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await sleep(60);
    const before = sidebar.getBoundingClientRect().width;
    edge.dispatchEvent(new MouseEvent('mousedown', { clientX: before, bubbles: true }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: before + 60, bubbles: true }));
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: before + 60, bubbles: true }));
    check('sidebar-edge-resizes', await wait(() => sidebar.getBoundingClientRect().width > before + 40));

    window.shell.command('show-files');

    // The folder's right-click menus make, rename and copy items through the host, and
    // the listing read back from disk shows the result. The folder's files are listed
    // under the sidebar's Notes section, so no folder here is named after a section.
    const row = name =>
      [...document.querySelectorAll('#sidebar .row')].find(
        element => element.querySelector('.label')?.textContent === name,
      );
    const rightClick = target => {
      const box = target.getBoundingClientRect();
      target.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: box.left + 20,
          clientY: box.top + 8,
        }),
      );
    };
    const items = () => labels('.context-menu .menu-item');
    const choose = text => button('.context-menu .menu-item', text)?.click();
    const answer = async name => {
      await wait(() => document.querySelector('.name-prompt input'));
      const field = document.querySelector('.name-prompt input');
      field.value = name;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.name-prompt button[type="submit"]').click();
    };
    await wait(() => row('Ideas.md'));
    rightClick(document.querySelector('#sidebar .rows'));
    check(
      'files-blank-menu-offers-new-items',
      items().join(',') === 'New File…,New Folder…,New LaTeX Project…,Show in Finder',
    );
    choose('New Folder…');
    check(
      'new-folder-asks-for-a-name',
      await wait(() => document.querySelector('.name-prompt input')?.value === 'New Folder'),
    );
    await answer('Drafts');
    check('new-folder-is-listed', await wait(() => row('Drafts')));
    rightClick(row('Drafts'));
    check(
      'entry-menu-offers-file-actions',
      ['New File…', 'Rename…', 'Duplicate…', 'Show in Finder', 'Copy Path', 'Move to Trash'].every(text =>
        items().includes(text),
      ),
    );
    choose('Rename…');
    await answer('Chapters');
    check('rename-replaces-the-row', await wait(() => row('Chapters') && !row('Drafts')));
    rightClick(row('Ideas.md'));
    choose('Duplicate…');
    check(
      'duplicate-suggests-a-copy-name',
      await wait(() => document.querySelector('.name-prompt input')?.value === 'Ideas copy.md'),
    );
    await answer('Ideas copy.md');
    check('duplicate-is-listed', await wait(() => row('Ideas copy.md')));
    // A new file without an extension becomes a Markdown document in its folder and opens.
    rightClick(row('Chapters'));
    choose('New File…');
    named.clear();
    await answer('plan');
    check('new-file-opens-in-a-new-tab', await wait(() => tabs() === 'Writing.md,plan.md' && !shown()));
    check('a-new-file-goes-by-its-own-name', [...named].join(',') === 'Writing.md,plan.md');
    check('new-file-is-listed-in-its-folder', await wait(() => row('plan.md')));
    [...document.querySelectorAll('.tabs .tab')]
      .find(tab => tab.textContent.includes('plan.md'))
      ?.querySelector('.tab-close')
      ?.click();
    check('new-file-tab-closes', await wait(() => !document.querySelector('.tabs') && shown()));

    // Window ▸ Welcome to Lino… leaves a document with a file alone and opens a new tab.
    shell({ kind: 'menu', id: 'welcome' });
    check('welcome-menu-opens-a-new-tab', await wait(() => tabs().split(',').length === 2 && !shown()));
    [...document.querySelectorAll('.tabs .tab')]
      .find(tab => !tab.textContent.includes('Writing.md'))
      ?.querySelector('.tab-close')
      ?.click();
    check('welcome-tab-closes', await wait(() => !document.querySelector('.tabs') && shown()));
    // New tabs asked for in quick succession keep their order and the last is chosen at
    // once, in the strip of this page while it stays in view. Closing them, some while
    // their documents are still opening, leaves this tab.
    const strip = () => [...document.querySelectorAll('.tabs .tab')];
    for (let i = 0; i < 3; i++) shell({ kind: 'menu', id: 'new' });
    check(
      'quick-new-tabs-choose-the-last-at-once',
      await wait(() => strip().length === 4 && strip().at(-1).classList.contains('active')),
    );
    check(
      'new-tabs-are-numbered-from-the-start',
      new Set(strip().map(tab => tab.querySelector('.tab-label').textContent)).size === 4,
    );
    for (const tab of strip().slice(1)) tab.querySelector('.tab-close')?.click();
    check('quick-new-tabs-close-while-opening', await wait(() => !document.querySelector('.tabs') && shown()));
    // A PDF opened from the sidebar comes into view in a tab of its own: its pages draw
    // only in view, so the tab must not wait out of view for them. Closing it returns here.
    [...document.querySelectorAll('#sidebar .row')].find(row => row.textContent.includes('paper.pdf'))?.click();
    check('pdf-tab-comes-into-view', await wait(() => strip().length === 2 && !shown(), 10000));
    strip()
      .find(tab => tab.textContent.includes('paper.pdf'))
      ?.querySelector('.tab-close')
      ?.click();
    check('pdf-tab-closes', await wait(() => !document.querySelector('.tabs') && shown()));
    // The page as the host sends it: Start, then the recent files; New Document and
    // Escape both return to the document.
    const root = document.querySelector('#sidebar footer .folder')?.title ?? '';
    const welcome = {
      files: [{ path: `${root}/Ideas.md`, name: 'Ideas.md', folder: root }],
      folders: [],
      drafts: 0,
      defaultApp: null,
    };
    window.shell.welcome(welcome);
    check(
      'welcome-lists-start-and-recent',
      labels('.welcome-row .label').join(',') === 'New Document,New LaTeX Project…,Open File…,Open Folder…,Ideas.md',
    );
    check('welcome-takes-the-keyboard', document.activeElement?.classList.contains('welcome'));
    button('.welcome-row .label', 'New Document')?.click();
    check(
      'welcome-new-document-returns-to-the-editor',
      await wait(() => !document.querySelector('.welcome') && document.activeElement?.closest('.cm-editor')),
    );
    window.shell.welcome(welcome);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('welcome-escape-closes', await wait(() => !document.querySelector('.welcome')));

    shell({ kind: 'verify-touch' });
    check('another-app-change-is-noticed', await wait(() => document.querySelector('.status-action'), 8000));
    document.querySelector('.status-action')?.click();
    check(
      'reload-shows-the-other-apps-change',
      await wait(() => document.querySelector('.cm-content').textContent.includes('external-change'), 8000),
    );

    // A reload finishes in the editor before the next document command is taken.
    check('reload-clears-the-notice', await wait(() => !document.querySelector('.status-action')));
    await sleep(500);
    shell({ kind: 'menu', id: 'export-html' });
    check('html-export-finishes', await wait(() => status().includes('Exported'), 10000));
    await wait(() => !status().includes('Exported'), 6000);
    shell({ kind: 'menu', id: 'export-slides' });
    check('slides-export-finishes', await wait(() => status().includes('Exported'), 10000));
    await wait(() => !status().includes('Exported'), 6000);
    shell({ kind: 'menu', id: 'export-pdf' });
    check('pdf-export-finishes', await wait(() => status().includes('Exported'), 30000));

    // Unsaved typing is kept as a recovery draft, which the next launch offers to restore.
    document.querySelector('.cm-content').focus();
    document.execCommand('insertText', false, 'unsaved-draft ');
    await sleep(2500);

    shell({ kind: 'menu', id: 'new' });
    await sleep(2500);
  } catch (error) {
    failed.push(`exception: ${error}`);
  }
  shell({ kind: 'verify-report', passed, failed, file: 'Writing.md', text: 'verified-edit' });
})();
