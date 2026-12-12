import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { setupDOM } from './dom.mts';
import { sourceDocument } from '../../packages/editor/src/transactions/line-endings.ts';
import { compositionState } from '../../packages/editor/src/features/source-mode/state.ts';
import { formattingTransaction, type FormatCommand } from '../../packages/editor/src/features/markdown/commands.ts';
import { selectAllOccurrences, splitIntoLines } from '../../packages/editor/src/features/selection/cursors.ts';
import { selectionCommands } from '../../packages/protocol/src/client/editor-host.ts';

const dom = setupDOM();
after(() => dom.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');

function fixture(raw: string, ranges: [number, number][]) {
  const source = sourceDocument(raw);
  let state = EditorState.create({
    doc: source.doc,
    selection: EditorSelection.create(ranges.map(([from, to]) => EditorSelection.range(from, to))),
    extensions: [
      source.extension,
      markdown({ base: markdownLanguage }),
      history(),
      compositionState,
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  const target = {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction | TransactionSpec) {
      state = transaction instanceof Transaction ? transaction.state : state.update(transaction).state;
    },
  };
  return {
    target,
    read: () => source.read(state),
    format(command: FormatCommand) {
      const transaction = formattingTransaction(state, command);
      if (transaction) target.dispatch(transaction);
      return !!transaction;
    },
  };
}
const mac = /Mac/.test(navigator.platform);
const spans = (selection: EditorSelection) => selection.ranges.map(range => [range.from, range.to]);

test('select all occurrences takes the word at the cursor, or the selected text, everywhere', () => {
  const raw = 'cat dog cat\ncatalog cat';
  const at = (from: number, to = from) =>
    EditorState.create({
      doc: raw,
      selection: EditorSelection.single(from, to),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
  // Whole words only for a word at the cursor: "catalog" stays out.
  assert.deepEqual(spans(selectAllOccurrences(at(1))!), [
    [0, 3],
    [8, 11],
    [20, 23],
  ]);
  assert.deepEqual(spans(selectAllOccurrences(at(4, 7))!), [[4, 7]]);
  const punctuation = EditorState.create({ doc: 'a , b', selection: EditorSelection.single(2) });
  assert.equal(selectAllOccurrences(punctuation), undefined);
});

test('split into lines gives each selected line its own selection and leaves single lines alone', () => {
  const raw = 'alpha\nbeta\n\ngamma';
  const state = (from: number, to: number) =>
    EditorState.create({
      doc: raw,
      selection: EditorSelection.single(from, to),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
  assert.deepEqual(spans(splitIntoLines(state(2, 17))!), [
    [2, 5],
    [6, 10],
    [11, 11],
    [12, 17],
  ]);
  // Ending at the start of a line leaves that line out.
  assert.deepEqual(spans(splitIntoLines(state(0, 11))!), [
    [0, 5],
    [6, 10],
  ]);
  assert.equal(splitIntoLines(state(1, 4)), undefined);
});

test('inline formatting wraps every selection at once and undoes in one step', () => {
  const raw = 'one 中文 two 中文 three';
  const editor = fixture(raw, [
    [4, 6],
    [11, 13],
  ]);
  assert(editor.format('bold'));
  assert.equal(editor.read(), 'one **中文** two **中文** three');
  assert.deepEqual(spans(editor.target.state.selection), [
    [4, 10],
    [15, 21],
  ]);
  assert(editor.format('bold'));
  assert.equal(editor.read(), raw);
  assert(editor.format('italic'));
  assert(undo(editor.target));
  assert.equal(editor.read(), raw);
});

test('block formatting counts cursors on the same line once and keeps every cursor', () => {
  const editor = fixture('title here\nsecond', [
    [0, 0],
    [6, 6],
    [12, 12],
  ]);
  assert(editor.format('heading-2'));
  assert.equal(editor.read(), '## title here\n## second');
  assert.equal(editor.target.state.selection.ranges.length, 3);
  const list = fixture('a\nb\nc', [
    [0, 0],
    [4, 4],
  ]);
  assert(list.format('bullet-list'));
  assert.equal(list.read(), '- a\nb\n- c');
});

test('the editors put a cursor at each match and type at all of them', () => {
  const mount = dom.mount();
  const editor = new MarkdownEditor(mount, 'note one, note two, note three', () => {});
  try {
    editor.select(1);
    assert(editor.command('select-next-occurrence'));
    assert(editor.command('select-next-occurrence'));
    assert.equal(editor.view.state.selection.ranges.length, 2);
    editor.view.dispatch(editor.view.state.replaceSelection('memo'));
    assert.equal(editor.read(), 'memo one, memo two, note three');
    assert(editor.command('select-all-occurrences'));
    assert.equal(editor.view.state.selection.ranges.length, 2);
    // ⇧⌘D from the keyboard selects them all, as the menu does.
    editor.select(26);
    editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'D',
        keyCode: 68,
        metaKey: mac,
        ctrlKey: !mac,
        shiftKey: true,
        bubbles: true,
      }),
    );
    assert.equal(editor.view.state.selection.ranges.length, 1);
    assert.equal(
      editor.view.state.sliceDoc(editor.view.state.selection.main.from, editor.view.state.selection.main.to),
      'three',
    );
  } finally {
    editor.destroy();
    mount.remove();
  }
  const latexMount = dom.mount();
  const latex = new LatexEditor(latexMount, '\\item a\n\\item b\n\\item c', () => {});
  try {
    // Moving up and down needs layout, which the test DOM lacks; splitting does not.
    latex.view.dispatch({ selection: EditorSelection.single(0, latex.view.state.doc.length) });
    assert(latex.command('split-selection-lines'));
    assert.equal(latex.view.state.selection.ranges.length, 3);
    latex.view.dispatch(
      latex.view.state.changeByRange(range => ({
        changes: { from: range.from, insert: '% ' },
        range: EditorSelection.cursor(range.from + 2),
      })),
    );
    assert.equal(latex.view.state.doc.toString(), '% \\item a\n% \\item b\n% \\item c');
    for (const command of selectionCommands) assert.equal(typeof latex.command(command), 'boolean');
  } finally {
    latex.destroy();
    latexMount.remove();
  }
});
