import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import { undo } from '@codemirror/commands';
import { LatexEditor } from '../../packages/editor/src/profiles/latex.ts';
import { columnSpec, escapeCell, parseGrid, pasteTable } from '../../packages/editor/src/features/latex/paste-table.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

function withEditor(raw: string, run: (editor: LatexEditor) => void): void {
  const editor = new LatexEditor(fixture.mount(), raw, () => {});
  try {
    run(editor);
  } finally {
    editor.destroy();
  }
}
test('spreadsheet cells read as a grid; quoted cells keep tabs, line breaks and quotes', () => {
  assert.deepEqual(parseGrid('Name\tScore\nAda\t9\nBo\t7\n'), [
    ['Name', 'Score'],
    ['Ada', '9'],
    ['Bo', '7'],
  ]);
  assert.deepEqual(parseGrid('A\tB\r\n"two\nlines"\t"say ""hi"""\r\n'), [
    ['A', 'B'],
    ['two\nlines', 'say "hi"'],
  ]);
  assert.equal(parseGrid('just one line'), null);
  assert.equal(parseGrid('one\trow only'), null);
  assert.equal(parseGrid('a\tb\nc'), null, 'ragged rows are not a table');
  assert.equal(parseGrid('a\nb'), null);
});

test('cells are escaped for LaTeX, and number columns are right-aligned', () => {
  assert.equal(
    escapeCell('R&D 50% $3 #1 a_b {x} ~ ^ \\'),
    'R\\&D 50\\% \\$3 \\#1 a\\_b \\{x\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}',
  );
  assert.equal(
    columnSpec([
      ['Item', 'Cost', 'Note'],
      ['Pen', '1,20', 'blue'],
      ['Ink', '', 'black'],
      ['Pad', '−3.5%', ''],
    ]),
    'lrl',
  );
});

test('pasting cells outside a table writes a table float with the caption ready to type', () => {
  withEditor('\\usepackage{booktabs}\nText\n', editor => {
    const view = editor.view;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    assert.ok(pasteTable(view, 'Name\tScore\nAda\t9\n'));
    const text = view.state.doc.toString();
    assert.equal(
      text,
      '\\usepackage{booktabs}\nText\n\\begin{table}[htbp]\n  \\centering\n  \\begin{tabular}{lr}\n    \\toprule\n    Name & Score \\\\\n    \\midrule\n    Ada & 9 \\\\\n    \\bottomrule\n  \\end{tabular}\n  \\caption{}\n  \\label{tab:}\n\\end{table}',
    );
    const cursor = view.state.selection.main.head;
    assert.equal(text.slice(cursor - 9, cursor + 1), '\\caption{}');
    // One Undo gives back the cells as they were copied, a second removes them.
    undo(view);
    assert.equal(view.state.doc.toString(), '\\usepackage{booktabs}\nText\nName\tScore\nAda\t9\n');
    undo(view);
    assert.equal(view.state.doc.toString(), '\\usepackage{booktabs}\nText\n');
  });
});

test('without booktabs the rules are \\hline; inside a tabular only the rows are written', () => {
  withEditor('\\begin{tabular}{ll}\n  \n\\end{tabular}', editor => {
    const view = editor.view;
    view.dispatch({ selection: { anchor: '\\begin{tabular}{ll}\n  '.length } });
    assert.ok(pasteTable(view, 'a\tb\nc & d\te\n'));
    assert.equal(view.state.doc.toString(), '\\begin{tabular}{ll}\n  a & b \\\\\n  c \\& d & e \\\\\n\\end{tabular}');
  });
  withEditor('', editor => {
    assert.ok(pasteTable(editor.view, 'x\ty\n1\t2'));
    assert.match(editor.view.state.doc.toString(), /\\hline\n {4}x & y \\\\\n {4}\\hline/);
    assert.doesNotMatch(editor.view.state.doc.toString(), /toprule/);
  });
});

test('text that is not a grid pastes as usual', () => {
  withEditor('', editor => {
    assert.equal(pasteTable(editor.view, 'Some prose\twith a tab'), false);
    assert.equal(editor.view.state.doc.toString(), '');
  });
});
