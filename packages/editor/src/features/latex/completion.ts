import {
  autocompletion,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { getIndentUnit, indentString } from '@codemirror/language';
import { EditorSelection, type EditorState, type Extension, type SelectionRange } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import { t } from '../../localization/index.ts';
import { environmentBalance, openEnvironment } from './structure.ts';
import { MATH_SYMBOLS } from './math-commands.ts';
import { latexLiteral, latexSnippetKeys, latexSnippets, snippetSource, snippetsFor } from '../snippets/snippets.ts';

// Completion for LaTeX source: commands after `\`, environment names inside `\begin{}`,
// the open environment inside `\end{}`, label keys inside reference commands and
// citation keys inside citation commands. Labels and keys come from the document and,
// after a compile, from the whole project (its `.aux` and `.bib` files). Citations also
// offer My Library's entries the project lacks; choosing one has the host copy the entry
// into the project's `.bib`.

export interface LatexSymbols {
  labels: string[];
  citations: string[];
  /** My Library's entries whose keys the project does not define yet. */
  library?: { key: string; title: string | null }[];
  /** The project's `.bib` entries and labels, for a key's hover card and ⌘-click; keys
   * known only from a compile have none. Files are named from the main file's folder. */
  entries?: {
    key: string;
    title: string | null;
    author: string | null;
    year: string | null;
    file: string;
    line: number;
  }[];
  sites?: { name: string; file: string; line: number }[];
  /** This document, named as `entries` and `sites` name files. */
  current?: string;
  /** Whether the lists above are the whole project, so a key they lack is undefined: every
   * `.bib` it names was read, and its main file is known. */
  complete?: { citations: boolean; labels: boolean };
  /** The main file's preamble when this document is a file it reads in, for the macros
   * and theorem names defined there. */
  preamble?: string;
  /** The text of each file the main file reads in, when this document is the main file. */
  included?: { path: string; text: string }[];
  /** What each label printed as in the last compile, like `3.1`. */
  numbers?: Record<string, string>;
}

const COMMANDS: [string, string?][] = [
  ['section{${title}}', 'Section'],
  ['subsection{${title}}', 'Subsection'],
  ['subsubsection{${title}}', 'Subsubsection'],
  ['chapter{${title}}', 'Chapter'],
  ['paragraph{${title}}', 'Paragraph'],
  ['label{${key}}', 'Label'],
  ['ref{${key}}', 'Reference'],
  ['eqref{${key}}', 'Equation reference'],
  ['pageref{${key}}', 'Page reference'],
  ['autoref{${key}}', 'Reference with name'],
  ['cref{${key}}', 'Clever reference'],
  ['cite{${key}}', 'Citation'],
  ['citep{${key}}', 'Parenthetical citation'],
  ['citet{${key}}', 'Textual citation'],
  ['textbf{${text}}', 'Bold'],
  ['textit{${text}}', 'Italic'],
  ['emph{${text}}', 'Emphasis'],
  ['underline{${text}}', 'Underline'],
  ['texttt{${text}}', 'Monospace'],
  ['textsc{${text}}', 'Small caps'],
  ['textcolor{${colour}}{${text}}', 'Coloured text'],
  ['footnote{${text}}', 'Footnote'],
  ['url{${address}}', 'Link'],
  ['href{${address}}{${text}}', 'Link with text'],
  ['includegraphics[width=${0.8}\\linewidth]{${file}}', 'Image'],
  ['input{${file}}', 'Input file'],
  ['include{${file}}', 'Include file'],
  ['usepackage{${package}}', 'Package'],
  ['documentclass{${article}}', 'Document class'],
  ['caption{${text}}', 'Caption'],
  ['item ${}', 'List item'],
  ['frac{${numerator}}{${denominator}}', 'Fraction'],
  ['sqrt{${x}}', 'Square root'],
  ['sum_{${i=1}}^{${n}}', 'Sum'],
  ['int_{${a}}^{${b}}', 'Integral'],
  ['lim_{${x \\to \\infty}}', 'Limit'],
  ['mathbb{${R}}', 'Blackboard bold'],
  ['mathrm{${text}}', 'Upright maths'],
  ['mathbf{${x}}', 'Bold maths'],
  ['left( ${} \\right)', 'Sized parentheses'],
  ['text{${text}}', 'Text in maths'],
  ['maketitle', 'Title'],
  ['tableofcontents', 'Contents'],
  ['newpage', 'New page'],
  ['centering', 'Centre'],
  ['hline', 'Table rule'],
  ['toprule', 'Top rule'],
  ['midrule', 'Middle rule'],
  ['bottomrule', 'Bottom rule'],
  ['noindent', 'No indent'],
  ['vspace{${1em}}', 'Vertical space'],
  ['hspace{${1em}}', 'Horizontal space'],
  ['newcommand{\\${name}}{${definition}}', 'New command'],
  ['bibliography{${file}}', 'Bibliography'],
  ['bibliographystyle{${plain}}', 'Bibliography style'],
  ['printbibliography', 'Bibliography'],
  ['today', 'Today'],
  ['LaTeX', 'LaTeX logo'],
];
const ENVIRONMENTS = [
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'multline',
  'itemize',
  'enumerate',
  'description',
  'figure',
  'table',
  'tabular',
  'center',
  'quote',
  'abstract',
  'theorem',
  'lemma',
  'proof',
  'definition',
  'verbatim',
  'minipage',
  'cases',
  'matrix',
  'pmatrix',
  'bmatrix',
  'document',
  'frame',
  'thebibliography',
  'lstlisting',
];
const REFERENCE = /\\(?:ref|eqref|pageref|autoref|nameref|vref|cref|Cref|labelcref)\{([^}]*)$/;
const CITATION =
  /\\(?:no)?(?:cite|citep|citet|citealp|citeauthor|citeyear|parencite|textcite|autocite|footcite|fullcite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)$/;

const commandOptions: Completion[] = [
  ...COMMANDS.map(([template, detail]) =>
    snippetCompletion(`\\${template}`, { label: `\\${template.split(/[{[ ]/)[0]}`, detail, type: 'function' }),
  ),
  ...MATH_SYMBOLS.map(([name, glyph]) => ({ label: `\\${name}`, detail: glyph, type: 'constant' })),
  snippetCompletion('\\begin{${environment}}\n\t${}\n\\end{${environment}}', {
    label: '\\begin',
    detail: 'Environment',
    type: 'keyword',
  }),
];

/** Keys used in the document itself: `\label{…}` and `\bibitem{…}`. */
function documentKeys(text: string, command: 'label' | 'bibitem'): string[] {
  const pattern = command === 'label' ? /\\label\{([^}]+)\}/g : /\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g;
  return [...text.matchAll(pattern)].map(match => match[1]);
}

/** Where the key being typed starts, in a list such as `\cite{one, tw|`. */
function keyStart(inside: string, position: number): number {
  const typed = inside.split(',').at(-1)!;
  return position - typed.trimStart().length;
}

/** Puts a label (`ref`) or citation key (`cite`) at the cursor: inside the braces of a
 * matching command it completes the key being typed; elsewhere it writes the whole
 * command over the selection. */
export function referenceInsertion(
  state: EditorState,
  kind: 'ref' | 'cite',
  key: string,
): { changes: { from: number; to: number; insert: string }; selection: SelectionRange } {
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const open = from === to && (kind === 'ref' ? REFERENCE : CITATION).exec(line.text.slice(0, from - line.from));
  if (open) {
    // The rest of the key under the cursor goes too, up to the list's next separator.
    const rest = line.text.slice(from - line.from);
    const after = /^[^,}\s]*/.exec(rest)![0].length;
    const start = keyStart(open[1], from);
    const insert = /^\s*[,}]/.test(rest.slice(after)) ? key : `${key}}`;
    return {
      changes: { from: start, to: from + after, insert },
      selection: EditorSelection.cursor(start + insert.length),
    };
  }
  const insert = `\\${kind}{${key}}`;
  return { changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length) };
}

const unit = (state: EditorState) => indentString(state, getIndentUnit(state));

export function latexCompletion(symbols: () => LatexSymbols, fromLibrary: (key: string) => void = () => {}): Extension {
  return [
    autocompletion({
      override: [
        latexCompletionSource(symbols, fromLibrary),
        snippetSource(snippetsFor('latex', latexSnippets), latexLiteral),
      ],
      icons: false,
      activateOnTyping: true,
    }),
    keymap.of([{ key: 'Enter', run: closeEnvironment }]),
    latexSnippetKeys(),
  ];
}

export function latexCompletionSource(symbols: () => LatexSymbols, fromLibrary: (key: string) => void = () => {}) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const reference = REFERENCE.exec(before);
    const citation = reference ? null : CITATION.exec(before);
    if (reference || citation) {
      const start = keyStart((reference ?? citation)![1], context.pos);
      const text = context.state.doc.toString();
      const keys = new Set(
        reference
          ? [...documentKeys(text, 'label'), ...symbols().labels]
          : [...documentKeys(text, 'bibitem'), ...symbols().citations],
      );
      // A key alone rarely says which paper it is: show who wrote it and when. (A title card
      // beside the list has no room next to the PDF and would cover the other keys.)
      const entries = new Map((citation ? (symbols().entries ?? []) : []).map(entry => [entry.key, entry]));
      const options: Completion[] = [...keys].map(key => {
        const entry = entries.get(key);
        const detail = [entry?.author, entry?.year].filter(Boolean).join(' ');
        return {
          label: key,
          type: reference ? 'variable' : 'text',
          apply: keyApply(key),
          ...(detail ? { detail } : {}),
        };
      });
      if (citation) {
        const known = new Set([...keys].map(key => key.toLowerCase()));
        const section = { name: t('bibliography.myLibrary'), rank: 1 };
        for (const entry of symbols().library ?? []) {
          if (known.has(entry.key.toLowerCase())) continue;
          options.push({
            label: entry.key,
            detail: entry.title ?? undefined,
            type: 'text',
            section,
            apply: (view, completion, from, to) => {
              keyApply(entry.key)(view, completion, from, to);
              fromLibrary(entry.key);
            },
          });
        }
      }
      return { from: start, options, validFor: /^[^,}\s]*$/ };
    }
    const environment = /\\(begin|end)\{([^}]*)$/.exec(before);
    if (environment) {
      const from = context.pos - environment[2].length;
      if (environment[1] === 'end') {
        const open = openEnvironment(context.state, context.pos - environment[0].length);
        return open ? { from, options: [{ label: open, apply: `${open}}`, type: 'keyword' }] } : null;
      }
      return {
        from,
        options: ENVIRONMENTS.map(name => ({ label: name, type: 'keyword', apply: environmentApply(name) })),
        validFor: /^[\w*]*$/,
      };
    }
    const command = context.matchBefore(/\\[a-zA-Z]*$/);
    return command ? { from: command.from, options: commandOptions, validFor: /^\\[a-zA-Z]*$/ } : null;
  };
}

/** Choosing a key replaces the one under the cursor and, when its braces were left open
 * (`\cite{vas|` at the end of a sentence), closes them, so the words typed next don't
 * land inside the citation. */
function keyApply(key: string) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const line = view.state.doc.lineAt(to);
    const rest = view.state.doc.sliceString(to, line.to);
    const end = to + /^[^,}\s]*/.exec(rest)![0].length;
    const open = !/^\s*[,}]/.test(view.state.doc.sliceString(end, line.to));
    const insert = open ? `${key}}` : key;
    view.dispatch({
      changes: { from, to: end, insert },
      selection: EditorSelection.cursor(from + insert.length),
      userEvent: 'input.complete',
    });
  };
}

/** Choosing an environment in `\begin{` writes its `\end` too, with the cursor inside. */
function environmentApply(name: string) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const line = view.state.doc.lineAt(from);
    const indent = /^\s*/.exec(line.text)![0];
    const close = view.state.doc.sliceString(to, line.to).startsWith('}') ? 1 : 0;
    // An `\end` already waiting below (more ends than begins) belongs to this one.
    const needsEnd = environmentBalance(view.state.doc, name) >= 0;
    const inner = `${indent}${unit(view.state)}`;
    const insert = `${name}}${needsEnd ? `\n${inner}\n${indent}\\end{${name}}` : ''}`;
    view.dispatch({
      changes: { from, to: to + close, insert },
      selection: EditorSelection.cursor(from + name.length + 1 + (needsEnd ? 1 + inner.length : 0)),
      userEvent: 'input.complete',
    });
  };
}

/** Enter at the end of a `\begin{name}` line that has no `\end` yet opens the environment. */
function closeEnvironment(view: EditorView): boolean {
  const { state } = view;
  const selection = state.selection.main;
  if (!selection.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(selection.head);
  if (selection.head !== line.to) return false;
  const match = /^(\s*).*\\begin\{([^}]+)\}(?:\[[^\]]*\]|\{[^}]*\})*\s*$/.exec(line.text);
  if (!match || environmentBalance(state.doc, match[2]) <= 0) return false;
  const indent = match[1];
  const inner = `${indent}${unit(state)}`;
  view.dispatch({
    changes: { from: line.to, insert: `\n${inner}\n${indent}\\end{${match[2]}}` },
    selection: EditorSelection.cursor(line.to + 1 + inner.length),
    userEvent: 'input',
    scrollIntoView: true,
  });
  return true;
}
