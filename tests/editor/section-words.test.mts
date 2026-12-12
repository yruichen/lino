import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Text } from '@codemirror/state';
import { setupDOM } from './dom.mts';
import { sectionWords } from '../../packages/editor/src/features/analysis/model.ts';
import { LatexEditor } from '../../packages/editor/src/profiles/latex.ts';
import type { EditorHostEvent } from '../../packages/protocol/src/client/editor-host.ts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

test('a section counts the words under its heading, its subsections and their titles included', () => {
  const lines = [
    '# Introduction', // 1
    'One two three.', // 2
    '## Background', // 3
    'Four five.', // 4
    '', // 5
    '## Aims', // 6
    '六七', // 7: each Han ideograph is a word
    '# Method', // 8
    '# Empty', // 9
  ];
  const doc = Text.of(lines);
  const at = (line: number, level: number) => ({ from: doc.line(line).from, level });
  const entries = [at(1, 1), at(3, 2), at(6, 2), at(8, 1), at(9, 1)];
  assert.deepEqual(sectionWords(doc, entries), [9, 2, 2, 0, 0]);
  // Counted again after an edit, from the lines that changed.
  const edited = doc.replace(doc.line(4).from, doc.line(4).to, Text.of(['Four five six seven.']));
  const moved = entries.map(entry => ({ ...entry, from: entry.from + (entry.from > doc.line(4).from ? 10 : 0) }));
  assert.deepEqual(sectionWords(edited, moved), [11, 4, 2, 0, 0]);
  // Another way of reading the text counts each section's text whole.
  const seen: string[] = [];
  const counted = sectionWords(doc, [at(6, 2), at(8, 1)], text => (seen.push(text), text.length));
  assert.deepEqual(counted, [2, 7]);
  assert.deepEqual(seen, ['六七', '# Empty']);
  assert.deepEqual(sectionWords(doc, []), []);
});

test('the LaTeX outline counts the prose under each section, as the status bar counts it', () => {
  const mount = fixture.mount();
  const events: EditorHostEvent[] = [];
  const source = [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\section{Introduction}',
    'Some \\emph{plain} text. % not counted',
    '\\subsection{Details}',
    '\\begin{itemize}',
    '  \\item One',
    '\\end{itemize}',
    '\\section{Results}',
    'More.',
    '\\end{document}',
  ].join('\n');
  const editor = new LatexEditor(mount, source, event => events.push(event));
  try {
    editor.setOutlineVisible(true, '1');
    const outline = events.filter(event => event.kind === 'outline').at(-1);
    assert.ok(outline?.kind === 'outline');
    assert.deepEqual(
      outline.entries?.map(entry => [entry.title, entry.words]),
      [
        ['Introduction', 5],
        ['Details', 1],
        ['Results', 1],
      ],
    );
  } finally {
    editor.destroy();
    mount.remove();
  }
});
