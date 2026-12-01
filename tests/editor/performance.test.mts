import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ensureSyntaxTree } from '@codemirror/language';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

// Order-of-magnitude guards for large documents in jsdom, roughly five times the
// measured cost so slower CI machines do not flake. They catch regressions such
// as rendering every table cell; WebKit timing needs separate measurement.
// Long-document typing is currently linear: the reference index and preview discovery
// rescan the whole document per change (about 90 ms/key for 20000 lines in jsdom).
const budget = { tableOpen: 1500, tableTypingOutside: 120, tableTypingInCell: 400, proseOpen: 2500, proseTyping: 300 };
const report = process.env.LINO_PERF_REPORT ? (line: string) => console.log(line) : () => {};
function open(raw: string) {
  const mount = fixture.mount(),
    started = performance.now(),
    editor = new MarkdownEditor(mount, raw, () => {});
  ensureSyntaxTree(editor.view.state, editor.view.state.doc.length, 20000);
  editor.view.dispatch({});
  return {
    mount,
    editor,
    opened: performance.now() - started,
    close() {
      editor.destroy();
      mount.remove();
    },
  };
}
function average(times: number, action: (index: number) => void): number {
  const started = performance.now();
  for (let index = 0; index < times; index++) action(index);
  return (performance.now() - started) / times;
}

test('a 5000-row table opens and edits within budget', () => {
  const rows = Array.from(
    { length: 5000 },
    (_, i) => `| r${i} | **bold** ${i} | text with some words | ${i * 3} | \`code\` | last |`,
  );
  const { mount, editor, opened, close } = open(
    ['intro', '', '| a | b | c | d | e | f |', '|---|---|---|---|---|---|', ...rows, '', 'after'].join('\n'),
  );
  try {
    const outside = average(10, () => editor.view.dispatch({ changes: { from: 0, insert: 'x' } }));
    const cell = mount.querySelector<HTMLTextAreaElement>('textarea[data-row="1"][data-column="1"]')!;
    cell.focus();
    const inCell = average(10, () => {
      cell.value += 'y';
      cell.dispatchEvent(new Event('input', { bubbles: true }));
    });
    report(
      `table: open ${opened.toFixed(0)} ms, typing outside ${outside.toFixed(1)} ms, in cell ${inCell.toFixed(1)} ms`,
    );
    assert(opened < budget.tableOpen, `open took ${opened.toFixed(0)} ms`);
    assert(outside < budget.tableTypingOutside, `typing outside took ${outside.toFixed(1)} ms/key`);
    assert(inCell < budget.tableTypingInCell, `typing in a cell took ${inCell.toFixed(1)} ms/key`);
  } finally {
    close();
  }
});

test('a 20000-line document opens and edits within budget', () => {
  const lines = Array.from({ length: 20000 }, (_, i) =>
    i % 40 === 0
      ? `## Section ${i / 40}`
      : i % 7 === 0
        ? ''
        : `Line ${i} with **bold**, *emphasis*, \`code\` and a [link](https://example.com/${i}).`,
  );
  const { editor, opened, close } = open(lines.join('\n'));
  try {
    const middle = Math.floor(editor.view.state.doc.length / 2);
    const typing = average(20, index => editor.view.dispatch({ changes: { from: middle + index, insert: 'x' } }));
    report(`prose: open ${opened.toFixed(0)} ms, typing ${typing.toFixed(1)} ms`);
    assert(opened < budget.proseOpen, `open took ${opened.toFixed(0)} ms`);
    assert(typing < budget.proseTyping, `typing took ${typing.toFixed(1)} ms/key`);
  } finally {
    close();
  }
});
