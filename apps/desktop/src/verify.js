// `--verify`: drives the real window through the sidebar, typing, saving, Quick Open,
// the outline, Settings and the command palette, then reports to the host, which also
// checks the saved file on disk. Uses a fixture folder holding Writing.md, Ideas.md and
// archive.zip; never run against personal documents.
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
  const title = () => document.querySelector('.document-title')?.firstChild?.textContent ?? '';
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

    [...document.querySelectorAll('#sidebar .row')].find(row => row.textContent.includes('Ideas.md'))?.click();
    check('sidebar-click-opens-the-file', await wait(() => title() === 'Ideas.md'));

    document.querySelector('.cm-content').focus();
    document.execCommand('insertText', false, 'verified-edit ');
    check('typing-marks-the-document-edited', await wait(() => status().includes('Edited')));
    shell({ kind: 'menu', id: 'save' });
    check('save-writes-and-clears-edited', await wait(() => status().includes('Saved')));

    window.shell.command('quick-open');
    const input = document.querySelector('.palette-input');
    input.value = 'Writ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    check('quick-open-finds-files', await wait(() => labels('.palette-item .label').includes('Writing.md')));
    const index = labels('.palette-item .label').indexOf('Writing.md');
    for (let step = 0; step < index; step++) await type('ArrowDown');
    await type('Enter');
    check('quick-open-opens-the-chosen-file', await wait(() => title() === 'Writing.md'));
    check('quick-open-closes', !document.querySelector('.palette'));

    button('#sidebar .action', 'Outline')?.click();
    check(
      'outline-lists-headings',
      await wait(() => labels('#sidebar .row .label').includes('Find your way back')),
    );
    [...document.querySelectorAll('#sidebar .row')].find(row => row.textContent.includes('Find your way back'))?.click();
    check(
      'outline-click-moves-to-the-heading',
      await wait(() => document.querySelector('#sidebar .row.selected')?.textContent.includes('Find your way back')),
    );

    window.shell.command('settings:general');
    button('.settings .segmented button', 'Compact')?.click();
    check('settings-density-applies', await wait(() => document.documentElement.dataset.density === 'compact'));
    button('.settings .segmented button', 'Comfortable')?.click();
    check('settings-density-restores', await wait(() => document.documentElement.dataset.density === 'comfortable'));
    document.querySelector('.settings-close')?.click();
    check('settings-closes', !document.querySelector('.settings'));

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
    check('right-click-menu-shows-table-commands', labels('.context-menu .menu-item').some(label => label.startsWith('Add Row')));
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

    button('#sidebar .action', 'Files')?.click();
    await wait(() => labels('#sidebar .row .label').includes('Ideas.md'));
    [...document.querySelectorAll('#sidebar .row')].find(row => row.textContent.includes('Ideas.md'))?.click();
    await wait(() => title() === 'Ideas.md');
    shell({ kind: 'verify-touch' });
    check('another-app-change-is-noticed', await wait(() => document.querySelector('.status-action'), 8000));
    document.querySelector('.status-action')?.click();
    check(
      'reload-shows-the-other-apps-change',
      await wait(() => document.querySelector('.cm-content').textContent.includes('external-change'), 8000),
    );

    // A reload finishes in the editor before the next document command is taken.
    await wait(() => !document.querySelector('.status-action'));
    await sleep(500);
    shell({ kind: 'menu', id: 'export-html' });
    check('html-export-finishes', await wait(() => status().includes('Exported'), 10000));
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
  shell({ kind: 'verify-report', passed, failed, file: 'Ideas.md', text: 'verified-edit' });
})();
