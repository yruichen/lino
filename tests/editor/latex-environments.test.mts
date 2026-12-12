import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');
const { environmentPairs } = await import('../../packages/editor/src/features/latex/environments.ts');
const { Text } = await import('@codemirror/state');
after(() => fixture.dom.window.close());

const source = [
  '\\begin{document}',
  '\\begin{equation}',
  '  \\begin{aligned} a &= b \\end{aligned}',
  '\\end{equation}',
  '% \\end{equation} in a comment does not count',
  '\\end{document}',
].join('\n');

function open(raw = source) {
  const mount = fixture.mount();
  const editor = new LatexEditor(mount, raw, () => {});
  const text = () => editor.view.state.doc.toString();
  const type = (from: number, to: number, insert: string, userEvent = 'input.type') =>
    editor.view.dispatch({ changes: { from, to, insert }, userEvent });
  return { mount, editor, text, type };
}

test('environments pair up innermost first, skipping comments', () => {
  const pairs = environmentPairs(Text.of(source.split('\n')));
  assert.deepEqual(
    pairs.map(pair => `${pair.begin.name}:${pair.end.name}`),
    ['document:document', 'equation:equation', 'aligned:aligned'],
  );
});

test('renaming a \\begin renames its \\end as you type, and undo puts both back', () => {
  const { editor, text, type } = open();
  try {
    const name = source.indexOf('equation');
    // Replace the whole name, then type into it letter by letter, then delete it all.
    type(name, name + 'equation'.length, 'align');
    assert.match(text(), /\\begin\{align\}\n[^]*\n\\end\{align\}\n% \\end\{equation\}/);
    type(name + 5, name + 5, '*');
    assert.match(text(), /\\begin\{align\*\}\n[^]*\n\\end\{align\*\}/);
    type(name, name + 6, '', 'delete.backward');
    assert.match(text(), /\\begin\{\}\n[^]*\n\\end\{\}/);
    type(name, name, 'gather');
    assert.match(text(), /\\begin\{gather\}\n[^]*\n\\end\{gather\}/);
    // An edit and its copy undo together, so every step back leaves a matching pair.
    while (editor.command('undo')) {
      const [, begin, end] = text().match(/^\\begin\{document\}\n\\begin\{([^}]*)\}[^]*?\n\\end\{([^}]*)\}\n%/)!;
      assert.equal(begin, end);
    }
    assert.equal(text(), source);
  } finally {
    editor.destroy();
  }
});

test('renaming an \\end renames its \\begin; other edits are left alone', () => {
  const { editor, text, type } = open();
  try {
    const end = source.indexOf('\\end{aligned}') + '\\end{'.length;
    type(end, end + 'aligned'.length, 'split');
    assert(text().includes('\\begin{split} a &= b \\end{split}'));
    // Text typed outside the braces, or a change that isn't typing, doesn't rename.
    const after = text().indexOf('\\end{split}') + '\\end{split}'.length;
    type(after, after, ' x');
    assert(text().includes('\\begin{split} a &= b \\end{split} x'));
    const doc = text().indexOf('{document}') + 1;
    editor.view.dispatch({ changes: { from: doc, to: doc + 8, insert: 'other' } });
    assert(text().startsWith('\\begin{other}') && text().endsWith('\\end{document}'));
  } finally {
    editor.destroy();
  }
});

test('toggling the star and selecting an environment', async () => {
  const { editor, text, mount } = open();
  try {
    const inside = source.indexOf('a &= b');
    editor.view.dispatch({ selection: { anchor: inside } });
    assert(editor.command('latex-toggle-star'));
    assert(text().includes('\\begin{aligned*} a &= b \\end{aligned*}'));
    assert(editor.command('latex-toggle-star'));
    assert.equal(text(), source);
    const selected = () => {
      const { from, to } = editor.view.state.selection.main;
      return text().slice(from, to);
    };
    assert(editor.command('latex-select-environment'));
    assert.equal(selected(), '\\begin{aligned} a &= b \\end{aligned}');
    assert(editor.command('latex-select-environment'));
    assert(selected().startsWith('\\begin{equation}') && selected().endsWith('\\end{equation}'));
    assert(editor.command('latex-select-environment'));
    assert(selected().startsWith('\\begin{document}'));
    assert.equal(editor.command('latex-select-environment'), false);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-notice')?.textContent, 'There is no environment around the cursor.');
  } finally {
    editor.destroy();
  }
});
