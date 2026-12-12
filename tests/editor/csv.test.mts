import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorState, type ChangeSpec } from '@codemirror/state';
import {
  clipboardCells,
  deleteColumn,
  deleteRow,
  detectDelimiter,
  formatCell,
  insertColumn,
  insertRow,
  looksLikeHeader,
  parseCsv,
  pasteCells,
  setCell,
  sortRows,
  toMarkdown,
  type CsvTable,
} from '../../packages/editor/src/features/csv/model.ts';

const values = (table: CsvTable) => table.rows.map(row => row.cells.map(cell => cell.value));
const apply = (text: string, edit: (table: CsvTable) => ChangeSpec | ChangeSpec[] | null, delimiter = ',') => {
  const changes = edit(parseCsv(text, delimiter));
  return changes ? EditorState.create({ doc: text }).update({ changes }).state.doc.toString() : null;
};

test('CSV is read as RFC 4180 describes, quotes and line breaks in cells included', () => {
  const table = parseCsv('name,notes\n"Smith, J.","said ""hi""\nand left"\n,\nlast,', ',');
  assert.deepEqual(values(table), [
    ['name', 'notes'],
    ['Smith, J.', 'said "hi"\nand left'],
    ['', ''],
    ['last', ''],
  ]);
  assert.equal(table.columns, 2);
  assert.equal(table.finalNewline, false);
  assert.equal(table.unclosed, false);
  const cell = table.rows[1].cells[0];
  assert.equal(table.text.slice(cell.from, cell.to), '"Smith, J."');
  assert.deepEqual(values(parseCsv('a,b\n', ',')), [['a', 'b']]);
  assert.equal(parseCsv('a,"b\nc', ',').unclosed, true);
  assert.deepEqual(values(parseCsv('', ',')), []);
  assert.deepEqual(values(parseCsv('x\ty\n1\t2', '\t')), [
    ['x', 'y'],
    ['1', '2'],
  ]);
});

test('the delimiter comes from the extension or the most consistent split', () => {
  assert.equal(detectDelimiter('a,b', 'data.TSV'), '\t');
  assert.equal(detectDelimiter('a,b,c\n1,2,3\n4,5,6'), ',');
  assert.equal(detectDelimiter('a;b;c\n1,5;2;3\n4;5;6'), ';');
  assert.equal(detectDelimiter('a\tb\n1\t2'), '\t');
  assert.equal(detectDelimiter('"x, y"|b\n1|2'), '|');
  assert.equal(detectDelimiter('single column\nvalues'), ',');
});

test('cells are quoted only when they need it', () => {
  assert.equal(formatCell('plain', ','), 'plain');
  assert.equal(formatCell('a,b', ','), '"a,b"');
  assert.equal(formatCell('a,b', '\t'), 'a,b');
  assert.equal(formatCell('say "hi"', ','), '"say ""hi"""');
  assert.equal(formatCell('two\nlines', ','), '"two\nlines"');
  assert.equal(formatCell(' padded', ','), '" padded"');
});

test('setting a cell rewrites only that cell, padding a short row', () => {
  assert.equal(
    apply('a,b\n1,2\n', table => setCell(table, 1, 1, 'x, y')),
    'a,b\n1,"x, y"\n',
  );
  assert.equal(
    apply('a,"b"\n', table => setCell(table, 0, 1, 'b')),
    null,
  );
  assert.equal(
    apply('a,b,c\n1\n', table => setCell(table, 1, 2, '3')),
    'a,b,c\n1,,3\n',
  );
  assert.equal(
    apply('a\n', table => setCell(table, 0, 3, '')),
    null,
  );
});

test('rows go in and out with their line breaks, keeping the final newline as it was', () => {
  assert.equal(
    apply('a,b\n1,2\n', table => insertRow(table, 1)),
    'a,b\n,\n1,2\n',
  );
  assert.equal(
    apply('a,b\n1,2\n', table => insertRow(table, 2, ['3', '4'])),
    'a,b\n1,2\n3,4\n',
  );
  assert.equal(
    apply('a,b\n1,2', table => insertRow(table, 2)),
    'a,b\n1,2\n,',
  );
  assert.equal(
    apply('', table => insertRow(table, 0, ['h'])),
    'h\n',
  );
  assert.equal(
    apply('a,b\n1,2\n3,4\n', table => deleteRow(table, 1)),
    'a,b\n3,4\n',
  );
  assert.equal(
    apply('a,b\n1,2', table => deleteRow(table, 1)),
    'a,b',
  );
  assert.equal(
    apply('a,"b\nc"\n1,2\n', table => deleteRow(table, 0)),
    '1,2\n',
  );
});

test('columns go in and out of every row, short rows included', () => {
  assert.equal(
    apply('a,b\n1,2\n', table => insertColumn(table, 1, 'new')),
    'a,new,b\n1,,2\n',
  );
  assert.equal(
    apply('a,b\n1\n', table => insertColumn(table, 2)),
    'a,b,\n1,,\n',
  );
  assert.equal(
    apply('a,b,c\n1,2,3\n4\n', table => deleteColumn(table, 1)),
    'a,c\n1,3\n4\n',
  );
  assert.equal(
    apply('a,b\n1,2\n', table => deleteColumn(table, 1)),
    'a\n1\n',
  );
  assert.equal(
    apply('a,b\n1,2\n', table => deleteColumn(table, 0)),
    'b\n2\n',
  );
});

test('sorting reorders whole rows under the header, numbers as numbers and blanks last', () => {
  const text = 'name,score\nb,10\nA,9\nc,\nd,100\n';
  assert.equal(
    apply(text, table => sortRows(table, 1, false, true)),
    'name,score\nA,9\nb,10\nd,100\nc,\n',
  );
  assert.equal(
    apply(text, table => sortRows(table, 1, true, true)),
    'name,score\nd,100\nb,10\nA,9\nc,\n',
  );
  assert.equal(
    apply(text, table => sortRows(table, 0, false, true)),
    'name,score\nA,9\nb,10\nc,\nd,100\n',
  );
  // Quoted cells with line breaks move as a piece.
  assert.equal(
    apply('k\n"z\nz"\na\n', table => sortRows(table, 0, false, true)),
    'k\na\n"z\nz"\n',
  );
  assert.equal(
    apply('k\na\nb\n', table => sortRows(table, 0, false, true)),
    null,
  );
});

test('a header is recognised by labels over numbers, and the table copies as Markdown', () => {
  assert.equal(looksLikeHeader(parseCsv('year,value\n2020,1.5\n2021,2', ',')), true);
  assert.equal(looksLikeHeader(parseCsv('2020,1.5\n2021,2', ',')), false);
  assert.equal(looksLikeHeader(parseCsv('a,a\nb,c', ',')), false);
  assert.equal(looksLikeHeader(parseCsv('only one row', ',')), false);
  assert.equal(toMarkdown(parseCsv('a,b\n"x|y",2\n3', ',')), '| a | b |\n| --- | --- |\n| x\\|y | 2 |\n| 3 |  |');
});

test('cells copied from a spreadsheet paste as a block, growing short rows and the table', () => {
  assert.deepEqual(clipboardCells('plain value'), [['plain value']]);
  assert.deepEqual(clipboardCells('a\tb\r\nc\td\r\n'), [
    ['a', 'b'],
    ['c', 'd'],
  ]);
  const apply = (text: string, row: number, column: number, values: string[][]) =>
    EditorState.create({ doc: text })
      .update({ changes: pasteCells(parseCsv(text), row, column, values) })
      .state.doc.toString();
  assert.equal(apply('a,b,c\n1,2,3\n', 1, 1, [['x', 'y']]), 'a,b,c\n1,x,y\n');
  // A short row grows to reach the pasted cells, leaving the gap empty.
  assert.equal(apply('a,b,c\n1\n', 1, 2, [['z']]), 'a,b,c\n1,,z\n');
  // Rows past the end are added, padded to the table's width; quoting as needed.
  assert.equal(apply('a,b\n1,2', 1, 1, [['p'], ['q, r']]), 'a,b\n1,p\n,"q, r"');
  assert.equal(apply('', 0, 0, [['h1', 'h2']]), 'h1,h2\n');
  // Values that are already there make no change.
  assert.deepEqual(pasteCells(parseCsv('a,b\n'), 0, 0, [['a', 'b']]), []);
});

test('a table without a header copies as Markdown under the names given', () => {
  assert.equal(toMarkdown(parseCsv('1,2\n3\n'), ['A', 'B']), '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 |  |');
});
