import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM, settleDOM } from './dom.mts';
import { CsvEditor, isTableFile } from '../../packages/editor/src/profiles/csv.ts';
import { columnLetter, columnWidths } from '../../packages/editor/src/features/csv/grid.ts';
import { parseCsv } from '../../packages/editor/src/features/csv/model.ts';
import type { EditorHostEvent } from '../../packages/protocol/src/client/editor-host.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

const open = async (raw: string, name = 'data.csv') => {
  const mount = fixture.mount(),
    events: EditorHostEvent[] = [];
  const editor = new CsvEditor(mount, raw, name, event => events.push(event));
  await settleDOM();
  return { mount, editor, events };
};
const cells = (mount: HTMLElement) =>
  [...mount.querySelectorAll<HTMLElement>('.ot-csv-rows .ot-csv-row')].map(row =>
    [...row.querySelectorAll('.ot-csv-cell')].map(cell => cell.textContent),
  );
const press = (target: Element, key: string, options: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));

test('table files are told by their names, and columns are lettered and sized', () => {
  assert.equal(isTableFile('scores.CSV'), true);
  assert.equal(isTableFile('/work/genes.tsv'), true);
  assert.equal(isTableFile('notes.txt'), false);
  assert.equal(isTableFile(null), false);
  assert.deepEqual([0, 1, 25, 26, 27, 701, 702].map(columnLetter), ['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  const widths = columnWidths(parseCsv('id,a long description of the sample\n1,x\n'));
  assert.equal(widths[0], 64);
  assert(widths[1] > 200 && widths[1] <= 360);
});

test('a CSV file opens as a table with its header, and its bytes stay as written', async () => {
  const raw = 'name,score\r\nAda,91\r\n"Lovelace, A.",88\r\n';
  const { mount, editor, events } = await open(raw);
  try {
    assert.equal(editor.status().mode, 'visual');
    assert.equal(editor.showingTable(), true);
    const heading = [...mount.querySelectorAll('.ot-csv-head .ot-csv-heading')].map(cell => cell.textContent);
    assert.deepEqual(heading, ['name', 'score']);
    // The data rows, then the blank row where typing adds one.
    assert.deepEqual(cells(mount), [
      ['Ada', '91'],
      ['Lovelace, A.', '88'],
      ['', ''],
    ]);
    assert.match(mount.querySelector('.ot-csv-summary')!.textContent!, /Rows: 2 · Columns: 2/);
    assert.equal(editor.read(), raw);
    assert(events.some(event => event.kind === 'status' && event.status.mode === 'visual'));

    // Without a header, columns are lettered and the first row is data.
    (mount.querySelector('.ot-csv-header-toggle') as HTMLButtonElement).click();
    await settleDOM();
    assert.deepEqual(
      [...mount.querySelectorAll('.ot-csv-head .ot-csv-heading')].map(cell => cell.textContent),
      ['A', 'B'],
    );
    assert.equal(cells(mount)[0][0], 'name');
  } finally {
    editor.destroy();
  }
});

test('typing in a cell changes only that cell, as one step to undo', async () => {
  const raw = 'name,score\nAda,91\n"Lovelace, A.",  88\n';
  const { mount, editor } = await open(raw);
  try {
    const body = mount.querySelector('.ot-csv-body')!;
    const first = mount.querySelector<HTMLElement>('.ot-csv-cell[data-row="1"][data-column="1"]')!;
    first.dispatchEvent(new fixture.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await settleDOM();
    press(body, '9');
    const input = mount.querySelector<HTMLTextAreaElement>('.ot-csv-input')!;
    assert.equal(input.value, '9');
    input.value = '95';
    press(input, 'Enter');
    await settleDOM();
    assert.equal(editor.read(), 'name,score\nAda,95\n"Lovelace, A.",  88\n');
    // Return moved down a row.
    assert(mount.querySelector('.ot-csv-cell.ot-csv-active[data-row="2"][data-column="1"]'));

    // A value that needs quoting is quoted; the rest of the row is untouched.
    press(body, 'Enter');
    const second = mount.querySelector<HTMLTextAreaElement>('.ot-csv-input')!;
    assert.equal(second.value, '  88');
    second.value = 'eighty, eight';
    press(second, 'Tab');
    await settleDOM();
    assert.equal(editor.read(), 'name,score\nAda,95\n"Lovelace, A.","eighty, eight"\n');

    // Escape leaves the cell as it was.
    press(body, 'Enter');
    const third = mount.querySelector<HTMLTextAreaElement>('.ot-csv-input')!;
    third.value = 'lost';
    press(third, 'Escape');
    await settleDOM();
    assert.equal(mount.querySelector('.ot-csv-input'), null);
    assert.equal(editor.read(), 'name,score\nAda,95\n"Lovelace, A.","eighty, eight"\n');

    assert.equal(editor.command('undo'), true);
    assert.equal(editor.read(), 'name,score\nAda,95\n"Lovelace, A.",  88\n');
    assert.equal(editor.command('undo'), true);
    assert.equal(editor.read(), raw);
  } finally {
    editor.destroy();
  }
});

test('the blank row adds a row, Delete clears a cell, and pasted cells fill the table', async () => {
  const { mount, editor } = await open('a,b\n1,2\n');
  try {
    const body = mount.querySelector<HTMLElement>('.ot-csv-body')!;
    const blank = mount.querySelector<HTMLElement>('.ot-csv-blank .ot-csv-cell[data-column="1"]')!;
    blank.dispatchEvent(new fixture.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    press(body, 'x');
    press(mount.querySelector('.ot-csv-input')!, 'Enter');
    await settleDOM();
    assert.equal(editor.read(), 'a,b\n1,2\n,x\n');

    mount
      .querySelector<HTMLElement>('.ot-csv-cell[data-row="1"][data-column="0"]')!
      .dispatchEvent(new fixture.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    press(body, 'Delete');
    await settleDOM();
    assert.equal(editor.read(), 'a,b\n,2\n,x\n');
    // Select All keeps the window's text unselected, and changes nothing.
    assert.equal(press(body, 'a', { ctrlKey: true }), false);
    assert.equal(editor.read(), 'a,b\n,2\n,x\n');

    const paste = new fixture.dom.window.Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '7\t8\t9\r\n10\t11\t12\r\n' } });
    body.dispatchEvent(paste);
    await settleDOM();
    assert.equal(editor.read(), 'a,b\n7,8,9\n10,11,12\n');
  } finally {
    editor.destroy();
  }
});

test('the filter narrows the rows, and says when none match', async () => {
  const { mount, editor } = await open('fruit,colour\napple,red\nbanana,yellow\ncherry,red\n');
  try {
    assert.equal(editor.command('find'), true);
    const filter = mount.querySelector<HTMLInputElement>('.ot-csv-filter')!;
    assert.equal(fixture.dom.window.document.activeElement, filter);
    filter.value = 'RED';
    filter.dispatchEvent(new Event('input'));
    await settleDOM();
    assert.deepEqual(cells(mount), [
      ['apple', 'red'],
      ['cherry', 'red'],
    ]);
    assert.match(mount.querySelector('.ot-csv-summary')!.textContent!, /^Showing 2 · Rows: 3/);
    filter.value = 'plum';
    filter.dispatchEvent(new Event('input'));
    await settleDOM();
    assert.equal(cells(mount).length, 0);
    assert.equal(mount.querySelector('.ot-csv-empty')!.textContent, 'No rows contain “plum”.');
    press(filter, 'Escape');
    await settleDOM();
    assert.equal(cells(mount).length, 4);
  } finally {
    editor.destroy();
  }
});

test('⌘/ shows the source at the chosen cell, and back at the cursor', async () => {
  const { mount, editor } = await open('a\tb\n1\t2\n3\t4\n', 'grid.tsv');
  try {
    mount
      .querySelector<HTMLElement>('.ot-csv-cell[data-row="2"][data-column="1"]')!
      .dispatchEvent(new fixture.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await settleDOM();
    (mount.querySelector('.ot-csv-source') as HTMLButtonElement).click();
    assert.equal(editor.status().mode, 'source');
    assert.equal(mount.querySelector<HTMLElement>('.ot-csv-frame')!.dataset.view, 'source');
    assert.equal(editor.view.state.selection.main.head, 'a\tb\n1\t2\n3\t'.length);
    editor.view.dispatch({ selection: { anchor: 'a\tb\n'.length } });
    assert.equal(editor.command('toggle-source'), true);
    await settleDOM();
    assert.equal(editor.status().mode, 'visual');
    assert(mount.querySelector('.ot-csv-cell.ot-csv-active[data-row="1"][data-column="0"]'));
    // Commands the table has no use for still reach the source's.
    assert.equal(editor.command('bold'), false);
  } finally {
    editor.destroy();
  }
});

test('an empty file invites the first cell, a read-only one is not edited, and an open quote is flagged', async () => {
  const empty = await open('');
  try {
    assert.match(empty.mount.querySelector('.ot-csv-summary')!.textContent!, /Rows: 0/);
    press(empty.mount.querySelector('.ot-csv-body')!, 'h');
    press(empty.mount.querySelector('.ot-csv-input')!, 'Enter');
    await settleDOM();
    assert.equal(empty.editor.read(), 'h\n');
  } finally {
    empty.editor.destroy();
  }
  const locked = await open('a,b\n1,2\n');
  try {
    locked.editor.setDocumentReadOnly(true);
    await settleDOM();
    press(locked.mount.querySelector('.ot-csv-body')!, 'z');
    assert.equal(locked.mount.querySelector('.ot-csv-input'), null);
    assert.equal(locked.mount.querySelector('.ot-csv-blank'), null);
  } finally {
    locked.editor.destroy();
  }
  const open_quote = await open('a,b\n"never closed,2\n3,4\n');
  try {
    const notice = open_quote.mount.querySelector<HTMLElement>('.ot-csv-notice')!;
    assert.equal(notice.hidden, false);
    notice.querySelector('button')!.click();
    assert.equal(open_quote.editor.status().mode, 'source');
    assert.equal(open_quote.editor.view.state.selection.main.head, 4);
  } finally {
    open_quote.editor.destroy();
  }
});

test('rows and columns go in and out around the chosen cell, and a column sorts', async () => {
  const mount = fixture.mount(),
    events: EditorHostEvent[] = [],
    copied: string[] = [];
  const editor = new CsvEditor(
    mount,
    'name,score\nAda,91\nGrace,100\nAlan,\n',
    'scores.csv',
    event => events.push(event),
    undefined,
    text => copied.push(text),
  );
  await settleDOM();
  try {
    const choose = (row: number, column: number) =>
      mount
        .querySelector<HTMLElement>(`.ot-csv-cell[data-row="${row}"][data-column="${column}"]`)!
        .dispatchEvent(new fixture.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    choose(1, 1);
    assert.equal(editor.command('sort-descending'), true);
    assert.equal(editor.read(), 'name,score\nGrace,100\nAda,91\nAlan,\n');
    assert.equal(editor.command('sort-ascending'), true);
    assert.equal(editor.read(), 'name,score\nAda,91\nGrace,100\nAlan,\n');
    // Sorting again says so instead of doing nothing silently.
    assert.equal(editor.command('sort-ascending'), true);
    assert.equal(mount.querySelector('.ot-csv-summary')!.textContent, 'Already in that order');

    // A row added above the header goes below it; one below the chosen row follows it.
    choose(0, 0);
    assert.equal(editor.command('add-row-above'), true);
    assert.equal(editor.read(), 'name,score\n,\nAda,91\nGrace,100\nAlan,\n');
    assert.equal(editor.command('delete-row'), true);
    choose(2, 0);
    assert.equal(editor.command('add-row'), true);
    assert.equal(editor.read(), 'name,score\nAda,91\nGrace,100\n,\nAlan,\n');
    await settleDOM();
    assert(mount.querySelector('.ot-csv-cell.ot-csv-active[data-row="3"]'));
    assert.equal(editor.command('delete-row'), true);

    // A new column opens its header for a name.
    choose(1, 0);
    assert.equal(editor.command('add-column'), true);
    assert.equal(editor.read(), 'name,,score\nAda,,91\nGrace,,100\nAlan,,\n');
    const input = mount.querySelector<HTMLTextAreaElement>('.ot-csv-input')!;
    assert.equal(input.parentElement!.dataset.row, '0');
    input.value = 'born';
    press(input, 'Enter');
    assert.equal(editor.read(), 'name,born,score\nAda,,91\nGrace,,100\nAlan,,\n');
    choose(1, 1);
    assert.equal(editor.command('delete-column'), true);
    assert.equal(editor.read(), 'name,score\nAda,91\nGrace,100\nAlan,\n');

    // Copy as Markdown copies the rows the filter shows.
    editor.command('find');
    const filter = mount.querySelector<HTMLInputElement>('.ot-csv-filter')!;
    filter.value = 'a';
    filter.dispatchEvent(new Event('input'));
    filter.value = 'Gra';
    filter.dispatchEvent(new Event('input'));
    assert.equal(editor.command('copy-as-markdown'), true);
    assert.deepEqual(copied, ['| name | score |\n| --- | --- |\n| Grace | 100 |']);
    assert.equal(mount.querySelector('.ot-csv-summary')!.textContent, 'Copied 1 rows as a Markdown table');

    // Each action is its own step to undo.
    assert.equal(editor.command('undo'), true);
    assert.equal(editor.read(), 'name,born,score\nAda,,91\nGrace,,100\nAlan,,\n');
  } finally {
    editor.destroy();
  }
});

test('a right-click or the toolbar opens the table actions, and actions from source act on the cursor cell', async () => {
  const { mount, editor, events } = await open('a,b\n1,2\n3,4\n');
  try {
    const cell = mount.querySelector<HTMLElement>('.ot-csv-cell[data-row="2"][data-column="1"]')!;
    cell.dispatchEvent(
      new fixture.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }),
    );
    const menu = events.filter(event => event.kind === 'context-menu');
    assert.deepEqual(menu.at(-1), { kind: 'context-menu', context: 'csv', x: 40, y: 60 });
    await settleDOM();
    assert(mount.querySelector('.ot-csv-cell.ot-csv-active[data-row="2"][data-column="1"]'));
    (mount.querySelector('.ot-csv-actions') as HTMLButtonElement).click();
    assert.equal(events.filter(event => event.kind === 'context-menu').length, 2);

    editor.command('toggle-source');
    editor.view.dispatch({ selection: { anchor: 'a,b\n'.length } });
    assert.equal(editor.command('delete-row'), true);
    assert.equal(editor.status().mode, 'visual');
    assert.equal(editor.read(), 'a,b\n3,4\n');

    editor.setDocumentReadOnly(true);
    assert.equal(editor.command('delete-row'), false);
    assert.equal(editor.read(), 'a,b\n3,4\n');
  } finally {
    editor.destroy();
  }
});
