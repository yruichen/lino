import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { ensureSyntaxTree } = await import('@codemirror/language');
const { focusTableCell, restoreCellFocus } = await import('../../packages/editor/src/features/tables/state.ts');
const { formatTable } = await import('../../packages/editor/src/features/tables/structure.ts');
const { tablesIn, displayWidth } = await import('../../packages/editor/src/features/tables/model.ts');
after(() => fixture.dom.window.close());

type Editor = InstanceType<typeof MarkdownEditor>;
const key = (target: Element, name: string, extra: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }));
const cell = (mount: Element, row: number, column: number) =>
  mount.querySelector<HTMLTextAreaElement>(`textarea[data-row="${row}"][data-column="${column}"]`);
const bigTable = (rows: number) =>
  [
    '| id | name | note |',
    '| --- | :---: | ---: |',
    ...Array.from({ length: rows }, (_, index) => `| ${index + 1} | row ${index + 1} | **n** |`),
  ].join('\n');
function open(raw: string): { mount: HTMLElement; editor: Editor; close(): void } {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  ensureSyntaxTree(editor.view.state, editor.view.state.doc.length, 5000);
  editor.view.dispatch({});
  return {
    mount,
    editor,
    close() {
      editor.destroy();
      mount.remove();
    },
  };
}

test('a very large table renders a bounded window of rows and still edits, reveals and appends rows', async () => {
  const raw = `intro\n\n${bigTable(5000)}\n\nafter`,
    { mount, editor, close } = open(raw);
  try {
    const table = mount.querySelector('.markdown-table')!;
    assert(table.classList.contains('is-large'));
    const rendered = () => mount.querySelectorAll('tbody tr:not(.table-spacer)').length;
    assert(rendered() > 0 && rendered() < 100, `rendered ${rendered()} rows`);
    assert.match(mount.querySelector('.markdown-table-summary')!.textContent!, /5,000/);

    // Typing elsewhere keeps the table DOM and does not re-render its rows.
    const first = cell(mount, 1, 1)!;
    editor.view.dispatch({ changes: { from: 0, insert: 'x' } });
    assert.equal(cell(mount, 1, 1), first);

    // Focus restoration reaches a row that is not rendered yet.
    const tableFrom = Number((table as HTMLElement).dataset.tableFrom);
    editor.view.dispatch({ effects: focusTableCell.of({ tableFrom, row: 4000, column: 1 }) });
    restoreCellFocus(editor.view, { tableFrom, row: 4000, column: 1 });
    await settleDOM();
    const target = cell(mount, 4000, 1)!;
    assert.equal(document.activeElement, target);
    assert.equal(target.value, 'row 4000');
    assert(rendered() < 100, 'revealing a row keeps the window bounded');
    target.value = 'edited';
    target.dispatchEvent(new Event('input', { bubbles: true }));
    assert(editor.read().includes('| 4000 | edited | **n** |'));

    // Tab from the final cell appends exactly one row and focuses it.
    editor.view.dispatch({ effects: focusTableCell.of({ tableFrom, row: 5000, column: 2 }) });
    restoreCellFocus(editor.view, { tableFrom, row: 5000, column: 2 });
    await settleDOM();
    key(cell(mount, 5000, 2)!, 'Tab');
    await settleDOM();
    assert.equal(document.activeElement, cell(mount, 5001, 0));
    assert(editor.read().endsWith('| **n** |\n|   |   |   |\n\nafter'));
  } finally {
    close();
  }
});

test('ordinary tables update only the edited row and keep other cell elements', async () => {
  const { mount, editor, close } = open('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
  try {
    assert(!mount.querySelector('.markdown-table')!.classList.contains('is-large'));
    const untouched = mount.querySelector('tbody tr:nth-child(2) .table-cell-preview')!;
    const editorCell = cell(mount, 1, 0)!;
    editorCell.focus();
    editorCell.value = 'one';
    editorCell.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(editor.read(), '| a | b |\n| --- | --- |\n| one | 2 |\n| 3 | 4 |');
    assert.equal(mount.querySelector('tbody tr:nth-child(2) .table-cell-preview'), untouched);
    // A pasted line break stays inside the one-line Markdown cell.
    editorCell.value = 'two\nlines';
    editorCell.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(editor.read(), '| a | b |\n| --- | --- |\n| two lines | 2 |\n| 3 | 4 |');
  } finally {
    close();
  }
});

test('arrow keys, Enter and Escape move between cells and out of the table without editing it', async () => {
  const raw = 'above\n| a | b |\n| --- | --- |\n| 1 | 2 |',
    { mount, editor, close } = open(raw);
  try {
    editor.select(2);
    editor.view.focus();
    key(editor.view.contentDOM, 'ArrowDown');
    await settleDOM();
    assert.equal(document.activeElement, cell(mount, 0, 0), 'ArrowDown from the line above enters the header');
    key(cell(mount, 0, 0)!, 'Enter');
    assert.equal(document.activeElement, cell(mount, 1, 0));
    const one = cell(mount, 1, 0)!;
    one.setSelectionRange(1, 1);
    key(one, 'ArrowRight');
    assert.equal(document.activeElement, cell(mount, 1, 1), 'Right at the end of a cell moves on');
    const two = cell(mount, 1, 1)!;
    two.setSelectionRange(0, 0);
    key(two, 'ArrowLeft');
    assert.equal(document.activeElement, one);
    assert.equal(one.selectionStart, 1, 'Left lands at the end of the previous cell');
    key(one, 'Enter', { shiftKey: true });
    assert.equal(document.activeElement, cell(mount, 0, 0));
    key(cell(mount, 0, 0)!, 'ArrowUp');
    assert.equal(editor.view.state.selection.main.head, 5, 'ArrowUp from the header leaves above');
    assert.equal(editor.read(), raw);
    // Escape at the end of the document opens a line below the table to keep writing.
    cell(mount, 1, 1)!.focus();
    key(cell(mount, 1, 1)!, 'Escape');
    assert.equal(editor.read(), raw + '\n');
    assert.equal(editor.view.state.selection.main.head, raw.length + 1);
    assert(editor.command('undo'));
    assert.equal(editor.read(), raw);
  } finally {
    close();
  }
});

test('formatting aligns pipes by display width, keeps alignment, escapes and extra cells, and is one undo step', () => {
  const raw = '| 名称 | Qty | Note |\n|:-|-:|:-:|\n| 苹果🍎 | 3 | a \\| b |\n| x | 12 | c | extra |\n| short |';
  const [table] = tablesIn(raw);
  const formatted = formatTable(table) as { insert: string };
  assert.equal(
    formatted.insert,
    [
      '| 名称   | Qty |  Note  |',
      '| :----- | --: | :----: |',
      '| 苹果🍎 |   3 | a \\| b |',
      '| x      |  12 |   c    | extra |',
      '| short  |     |        |',
    ].join('\n'),
  );
  assert.equal(displayWidth('苹果🍎'), 6);
  assert.equal(displayWidth('👩🏽‍💻'), 2);
  assert.equal(formatTable(tablesIn(formatted.insert)[0]), undefined, 'formatting is idempotent');
  assert.throws(() => formatTable(tablesIn('> | a |\n> | - |')[0]), /nested|Use source mode/i);

  const { editor, close } = open(`text\n\n${raw}\n`);
  try {
    editor.select(8);
    assert(editor.command('format-table'));
    assert(editor.read().includes('| :----- | --: | :----: |'));
    assert(editor.command('undo'));
    assert.equal(editor.read(), `text\n\n${raw}\n`);
  } finally {
    close();
  }
});
