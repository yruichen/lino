import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { visualDecorations, visualItems } = await import('../../packages/editor/src/features/latex/visual.ts');

const source = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section[Short]{Method and \\emph{scope}}',
  'We follow \\citet[p.~3]{smith2020, lee2021} as in Figure~\\ref{fig:arch}. % check this',
  'The cost is $O(n^2)$, written \\verb|\\emph{x}| and \\textbf{bold \\texttt{code}}.',
  '\\begin{equation}',
  'E = mc^2 \\label{eq:energy}',
  '\\end{equation}',
  '\\begin{verbatim}',
  '\\section{not a heading}',
  '\\end{verbatim}',
  '\\unknownmacro{kept} and \\emph{unclosed',
  '',
  'next paragraph',
  '\\end{document}',
].join('\n');
const doc = Text.of(source.split('\n'));
const at = (text: string, offset = 0) => source.indexOf(text) + offset;

test('the Document view finds headings, styles, citations, references, formulas, comments and other commands', () => {
  const items = visualItems(doc);
  const kinds = items.map(item => `${item.kind}:${source.slice(item.from, item.to)}`);
  assert.deepEqual(
    kinds.filter(kind => !kind.startsWith('command:')),
    [
      'heading:\\section[Short]{Method and \\emph{scope}}',
      'style:\\emph{scope}',
      'cite:\\citet[p.~3]{smith2020, lee2021}',
      'ref:\\ref{fig:arch}',
      'comment:% check this',
      'math:$O(n^2)$',
      'style:\\textbf{bold \\texttt{code}}',
      'style:\\texttt{code}',
      'math:\\begin{equation}\nE = mc^2 \\label{eq:energy}\n\\end{equation}',
    ],
  );
  const cite = items.find(item => item.kind === 'cite');
  assert.deepEqual(cite?.kind === 'cite' && cite.keys, ['smith2020', 'lee2021']);
  const commands = items.filter(item => item.kind === 'command').map(item => source.slice(item.from, item.to));
  // \verb and verbatim stay whole, as code; an unknown command and an unclosed one are left as code.
  assert(commands.includes('\\verb|\\emph{x}|'));
  assert(commands.includes('\\begin{verbatim}\n\\section{not a heading}\n\\end{verbatim}'));
  assert(commands.includes('\\unknownmacro'));
  assert(commands.includes('\\emph'));
  assert(commands.includes('\\begin{document}'));
  assert(!items.some(item => item.kind === 'heading' && source.slice(item.from, item.to).includes('not a heading')));
});

const hiddenRanges = (state: EditorState) => {
  const ranges: string[] = [];
  visualDecorations(state).between(0, state.doc.length, (from, to, decoration) => {
    if (decoration.spec.widget || (to > from && !decoration.spec.class && !decoration.spec.attributes))
      ranges.push(state.doc.sliceString(from, to));
  });
  return ranges;
};

test('markup is hidden away from the cursor and shows again where the cursor is', () => {
  const far = EditorState.create({ doc: source, selection: EditorSelection.cursor(doc.length) });
  const hidden = hiddenRanges(far);
  assert(hidden.includes('\\section[Short]{'));
  assert(hidden.includes('\\citet[p.~3]{smith2020, lee2021}'));
  assert(hidden.includes('\\ref{fig:arch}'));
  assert(hidden.includes('$O(n^2)$'));
  assert(hidden.includes('\\begin{equation}\nE = mc^2 \\label{eq:energy}\n\\end{equation}'));
  // The cursor in the heading's title and on the citation shows their source.
  const near = EditorState.create({
    doc: source,
    extensions: EditorState.allowMultipleSelections.of(true),
    selection: EditorSelection.create([EditorSelection.cursor(at('Method')), EditorSelection.cursor(at('smith2020'))]),
  });
  const shown = hiddenRanges(near);
  assert(!shown.includes('\\section[Short]{'));
  assert(!shown.includes('\\citet[p.~3]{smith2020, lee2021}'));
  assert(shown.includes('\\ref{fig:arch}'));
  // The text itself is never changed.
  assert.equal(near.doc.toString(), source);
});
