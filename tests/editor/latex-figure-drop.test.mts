import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import { LatexEditor } from '../../packages/editor/src/profiles/latex.ts';
import { figureEnvironment, figureLabel } from '../../packages/editor/src/features/latex/figure-drop.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

function editorWith(
  raw: string,
  imported: (path: string) => string | null = path => `figures/${path.split('/').pop()}`,
) {
  const requests: string[] = [];
  const assets = {
    request: async (operation: string, payload: string) => {
      requests.push(`${operation} ${payload}`);
      return imported(payload);
    },
  };
  const editor = new LatexEditor(
    fixture.mount(),
    raw,
    () => {},
    () => {},
    {
      assets: assets as never,
      copy: async () => {},
    },
  );
  return { editor, requests, view: (editor as unknown as { view: import('@codemirror/view').EditorView }).view };
}

test('a figure is labelled from its file name, and never with a label already taken', () => {
  assert.equal(figureLabel('', 'figures/System Architecture.png'), 'fig:system-architecture');
  assert.equal(figureLabel('', 'Résumé_plot (2).jpeg'), 'fig:resume-plot-2');
  assert.equal(figureLabel('', '图.png'), 'fig:figure');
  assert.equal(figureLabel('see \\label{fig:arch}', 'arch.png'), 'fig:arch-2');
  assert.equal(figureLabel('\\label{fig:arch} \\label{fig:arch-2}', 'arch.png', ['fig:arch-3']), 'fig:arch-4');
});

test('a figure environment centres its image and leaves its caption to fill', () => {
  const figure = figureEnvironment('figures/arch.png', 'fig:arch');
  assert.equal(
    figure.text,
    '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{figures/arch.png}\n  \\caption{}\n  \\label{fig:arch}\n\\end{figure}',
  );
  assert.equal(figure.text.slice(figure.caption, figure.caption + 1), '}');
});

test('an image dropped into the text is imported and goes in as a figure after its line', async () => {
  const { editor, requests, view } = editorWith('Intro text.\n\nMore.\n');
  try {
    const at = view.state.doc.line(1).from + 3;
    view.posAtCoords = () => at;
    assert.equal(editor.prepareImageDrop(10, 10), true);
    await editor.commitImageDrop(['/home/me/Pictures/Arch Diagram.png']);
    assert.deepEqual(requests, ['import-figure /home/me/Pictures/Arch Diagram.png']);
    const text = view.state.doc.toString();
    assert.ok(text.startsWith('Intro text.\n\n\\begin{figure}[htbp]\n'), text);
    assert.ok(text.includes('{figures/Arch Diagram.png}'));
    assert.ok(text.includes('\\label{fig:arch-diagram}\n\\end{figure}\n\nMore.\n'), text);
    const head = view.state.selection.main.head;
    assert.equal(view.state.sliceDoc(head - '\\caption{'.length, head + 1), '\\caption{}');
  } finally {
    editor.destroy();
  }
});

test('two images dropped on a blank line become two figures with their own labels', async () => {
  const { editor, view } = editorWith('A\n\nB\n', () => 'figures/plot.png');
  try {
    view.posAtCoords = () => view.state.doc.line(2).from;
    assert.equal(editor.prepareImageDrop(0, 0), true);
    await editor.commitImageDrop(['/a/plot.png', '/b/plot.png']);
    const text = view.state.doc.toString();
    assert.ok(text.includes('\\label{fig:plot}'));
    assert.ok(text.includes('\\label{fig:plot-2}'));
    assert.ok(text.startsWith('A\n\\begin{figure}'), text);
    assert.ok(text.endsWith('\\end{figure}\nB\n'), text);
  } finally {
    editor.destroy();
  }
});

test('an image the project cannot take leaves the text as it was', async () => {
  const { editor, view } = editorWith('A\n', () => {
    throw new Error('LaTeX includes PNG and JPEG images');
  });
  try {
    view.posAtCoords = () => 0;
    assert.equal(editor.prepareImageDrop(0, 0), true);
    await assert.rejects(editor.commitImageDrop(['/a/clip.gif']), /PNG and JPEG/);
    assert.equal(view.state.doc.toString(), 'A\n');
  } finally {
    editor.destroy();
  }
});

test('a drop goes nowhere without an image host, and a project figure inserts without one', () => {
  const editor = new LatexEditor(fixture.mount(), 'Text\n', () => {});
  try {
    assert.equal(editor.prepareImageDrop(0, 0), false);
    assert.equal(editor.insertFigure('figures/arch.pdf'), true);
    const text = (editor as unknown as { view: import('@codemirror/view').EditorView }).view.state.doc.toString();
    assert.ok(text.includes('\\includegraphics[width=0.8\\linewidth]{figures/arch.pdf}'));
    assert.ok(text.includes('\\label{fig:arch}'));
  } finally {
    editor.destroy();
  }
});
