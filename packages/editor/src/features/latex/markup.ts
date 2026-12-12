import { EditorSelection, type TransactionSpec } from '@codemirror/state';
import { indentLess, indentMore } from '@codemirror/commands';
import { getIndentUnit, indentString } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { latexMarkupCommands } from '@lino/protocol/editor-host';
import { chooseSnippet } from '../snippets/snippets.ts';

// The Format menu in a LaTeX document writes TeX markup instead of Markdown. A command
// wraps the selection, or places the cursor inside new empty markup; running it again on
// text it already wraps takes the markup off. Each change is one undo step.

export { latexMarkupCommands };

const SECTIONS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const SECTION_LINE = /^(\s*)\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\{(.*)\}\s*$/;

function apply(view: EditorView, spec: TransactionSpec): boolean {
  view.dispatch(view.state.update({ ...spec, scrollIntoView: true, userEvent: 'input.format' }));
  return true;
}

/** `before` and `after` around each selection, or off it when they are already there. */
function wrap(view: EditorView, before: string, after: string): boolean {
  const { doc } = view.state;
  return apply(
    view,
    view.state.changeByRange(range => {
      const outerFrom = range.from - before.length,
        outerTo = range.to + after.length;
      if (
        outerFrom >= 0 &&
        outerTo <= doc.length &&
        doc.sliceString(outerFrom, range.from) === before &&
        doc.sliceString(range.to, outerTo) === after
      ) {
        return {
          changes: [
            { from: outerFrom, to: range.from },
            { from: range.to, to: outerTo },
          ],
          range: EditorSelection.range(outerFrom, range.to - before.length),
        };
      }
      return {
        changes: [
          { from: range.from, insert: before },
          { from: range.to, insert: after },
        ],
        range: EditorSelection.range(range.from + before.length, range.to + before.length),
      };
    }),
  );
}

/** Makes the selected lines a section at `level` (1 is `\section`); the same level again
 * turns them back into plain text. An empty line gets empty braces to type in. */
function heading(view: EditorView, level: number): boolean {
  const { state } = view;
  const name = SECTIONS[level - 1];
  const first = state.doc.lineAt(state.selection.main.from).number,
    last = state.doc.lineAt(state.selection.main.to).number;
  const changes = [];
  let cursor: number | undefined;
  for (let number = first; number <= last; number++) {
    const line = state.doc.line(number);
    const match = SECTION_LINE.exec(line.text);
    const indent = /^\s*/.exec(line.text)![0];
    let text: string;
    if (match) text = match[2] === name ? match[1] + match[3] : `${match[1]}\\${name}{${match[3]}}`;
    else if (line.text.trim() || first === last) text = `${indent}\\${name}{${line.text.trim()}}`;
    else continue;
    changes.push({ from: line.from, to: line.to, insert: text });
    // A single empty heading leaves the cursor between its braces.
    if (first === last && !line.text.trim()) cursor = line.from + text.length - 1;
  }
  return apply(view, { changes, ...(cursor === undefined ? {} : { selection: { anchor: cursor } }) });
}

/** Puts the selected lines in an environment; list environments start each line with
 * `\item`. With nothing selected on an empty line, an empty one is placed to type in. */
function environment(view: EditorView, name: string, item = false): boolean {
  const { state } = view;
  const range = state.selection.main;
  const first = state.doc.lineAt(range.from),
    last = state.doc.lineAt(range.to);
  const indent = /^\s*/.exec(first.text)![0];
  const unit = name === 'verbatim' ? '' : indentString(state, getIndentUnit(state));
  const begin = `${indent}\\begin{${name}}\n`,
    end = `\n${indent}\\end{${name}}`;
  if (range.empty && !first.text.trim()) {
    const lead = `${indent}${unit}${item ? '\\item ' : ''}`;
    return apply(view, {
      changes: { from: first.from, to: first.to, insert: begin + lead + end },
      selection: { anchor: first.from + begin.length + lead.length },
    });
  }
  const body = state.doc
    .sliceString(first.from, last.to)
    .split('\n')
    .map(line => {
      if (!line.trim() || name === 'verbatim') return line;
      const text = line.slice(indent.length);
      return indent + unit + (item && !/^\s*\\item\b/.test(text) ? '\\item ' : '') + text;
    })
    .join('\n');
  const insert = begin + body + end;
  return apply(view, {
    changes: { from: first.from, to: last.to, insert },
    selection: { anchor: first.from + insert.length },
  });
}

/** `text` on a line of its own: this line when it is empty, else a new line after it.
 * `at` places the cursor that far into the text. */
function block(view: EditorView, text: string, at = text.length): boolean {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const indent = /^\s*/.exec(line.text)![0];
  const lines = text
    .split('\n')
    .map(part => indent + part)
    .join('\n');
  const offset = at + indent.length * text.slice(0, at).split('\n').length;
  if (!line.text.trim())
    return apply(view, {
      changes: { from: line.from, to: line.to, insert: lines },
      selection: { anchor: line.from + offset },
    });
  return apply(view, {
    changes: { from: line.to, insert: `\n${lines}` },
    selection: { anchor: line.to + 1 + offset },
  });
}

/** `\href{}{text}` with the cursor in the address; a selected address becomes `\url{}`. */
function link(view: EditorView): boolean {
  const range = view.state.selection.main;
  const selected = view.state.sliceDoc(range.from, range.to);
  if (/^(https?|mailto):\S+$/i.test(selected)) return wrap(view, '\\url{', '}');
  const insert = `\\href{}{${selected}}`;
  return apply(view, {
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: range.from + '\\href{'.length },
  });
}

const TABLE = '\\begin{tabular}{ll}\n  & \\\\\n  & \\\\\n\\end{tabular}';

/** Keyed by `latexMarkupCommands`; a test keeps the two the same. */
export const latexMarkup: Record<string, (view: EditorView) => boolean> = {
  bold: view => wrap(view, '\\textbf{', '}'),
  italic: view => wrap(view, '\\textit{', '}'),
  'inline-code': view => wrap(view, '\\texttt{', '}'),
  superscript: view => wrap(view, '\\textsuperscript{', '}'),
  subscript: view => wrap(view, '\\textsubscript{', '}'),
  link,
  'heading-1': view => heading(view, 1),
  'heading-2': view => heading(view, 2),
  'heading-3': view => heading(view, 3),
  'heading-4': view => heading(view, 4),
  'heading-5': view => heading(view, 5),
  'bullet-list': view => environment(view, 'itemize', true),
  'ordered-list': view => environment(view, 'enumerate', true),
  blockquote: view => environment(view, 'quote'),
  'code-block': view => environment(view, 'verbatim'),
  indent: indentMore,
  outdent: indentLess,
  'insert-table': view => block(view, TABLE, '\\begin{tabular}{ll}\n  '.length),
  'math-inline': view => wrap(view, '$', '$'),
  'math-block': view => environment(view, 'equation'),
  'horizontal-rule': view => block(view, '\\noindent\\rule{\\linewidth}{0.4pt}'),
  'insert-footnote': view => wrap(view, '\\footnote{', '}'),
  'insert-toc': view => block(view, '\\tableofcontents'),
  'insert-snippet': view => chooseSnippet(view),
};
