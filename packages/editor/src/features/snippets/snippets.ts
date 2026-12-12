import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import {
  autocompletion,
  snippet,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type MessageKey } from '../../localization/index.ts';

// Snippets: type ; and a short name, then Tab (or pick it from the list that opens), and
// the name becomes a piece of text with fields to fill in: a table, a code block, a LaTeX
// figure, today's date. Tab moves to the next field. The ; keeps names out of prose:
// a semicolon in a sentence follows a word, never starts one.

type SnippetKey = Extract<MessageKey, `snippet.${string}`>;
export interface Snippet {
  name: string;
  /** CodeMirror snippet text: ${1:placeholder} is a field, ${} where the cursor ends. */
  template: string | (() => string);
  /** The message that says what it inserts, or the words themselves for the user's own. */
  detail: SnippetKey | { text: string };
}

const pad = (value: number) => String(value).padStart(2, '0');
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};
const clock = () => {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
};
/** Literal text in a template: braces and the field marks it would otherwise take. */
const literal = (text: string) => text.replace(/[{}]/g, brace => `\\${brace}`);

const dates: Snippet[] = [
  { name: 'date', template: () => literal(today()), detail: 'snippet.date' },
  { name: 'time', template: () => literal(clock()), detail: 'snippet.time' },
  { name: 'now', template: () => literal(`${today()} ${clock()}`), detail: 'snippet.now' },
];

export const markdownSnippets: readonly Snippet[] = [
  ...dates,
  {
    name: 'table',
    template: '| ${1:Column} | ${2:Column} |\n| --- | --- |\n| ${3} | ${4} |\n${}',
    detail: 'snippet.table',
  },
  { name: 'code', template: '```${1:language}\n${2}\n```\n${}', detail: 'snippet.code' },
  { name: 'link', template: '[${1:text}](${2:https://})${}', detail: 'snippet.link' },
  { name: 'image', template: '![${1:description}](${2:path})${}', detail: 'snippet.image' },
  { name: 'todo', template: '- [ ] ${1}', detail: 'snippet.todo' },
  { name: 'quote', template: '> ${1}', detail: 'snippet.quote' },
  { name: 'math', template: '$$\n${1}\n$$\n${}', detail: 'snippet.math' },
  {
    name: 'details',
    template: '<details>\n<summary>${1:Summary}</summary>\n\n${2}\n\n</details>\n${}',
    detail: 'snippet.details',
  },
];

export const latexSnippets: readonly Snippet[] = [
  ...dates,
  {
    name: 'fig',
    template:
      '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=${1:0.8}\\linewidth]{${2:file}}\n  \\caption{${3:Caption}}\n  \\label{fig:${4:label}}\n\\end{figure}\n${}',
    detail: 'snippet.figure',
  },
  {
    name: 'tab',
    template:
      '\\begin{table}[htbp]\n  \\centering\n  \\begin{tabular}{${1:ll}}\n    ${2:A} & ${3:B} \\\\\\\\\n  \\end{tabular}\n  \\caption{${4:Caption}}\n  \\label{tab:${5:label}}\n\\end{table}\n${}',
    detail: 'snippet.latexTable',
  },
  {
    name: 'eq',
    template: '\\begin{equation}\n  ${1}\n  \\label{eq:${2:label}}\n\\end{equation}\n${}',
    detail: 'snippet.equation',
  },
  { name: 'align', template: '\\begin{align}\n  ${1} &= ${2}\n\\end{align}\n${}', detail: 'snippet.align' },
  { name: 'item', template: '\\begin{itemize}\n  \\item ${1}\n\\end{itemize}\n${}', detail: 'snippet.itemize' },
  { name: 'enum', template: '\\begin{enumerate}\n  \\item ${1}\n\\end{enumerate}\n${}', detail: 'snippet.enumerate' },
  { name: 'frac', template: '\\frac{${1}}{${2}}${}', detail: 'snippet.fraction' },
  { name: 'sec', template: '\\section{${1:Title}}\n\\label{sec:${2:label}}\n${}', detail: 'snippet.section' },
];

/** The snippets on offer, which a profile may extend with the user's own. */
export type SnippetList = () => readonly Snippet[];

/** Where a name is not a snippet: code, maths and other text Lino keeps as written. */
const LITERAL = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'InlineMath',
  'MathBlock',
  'FrontMatter',
  'HTMLBlock',
  'CommentBlock',
  'URL',
]);
function literalAt(state: EditorState, position: number): boolean {
  for (
    let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(position, -1);
    node;
    node = node.parent
  )
    if (LITERAL.has(node.name)) return true;
  return false;
}

/** The ;name before the cursor, when it starts a word. */
function typed(state: EditorState, position: number): { from: number; name: string } | null {
  const line = state.doc.lineAt(position);
  const before = line.text.slice(0, position - line.from);
  const match = /(^|[\s([{])(;[a-z0-9-]*)$/i.exec(before);
  if (!match) return null;
  return { from: position - match[2].length, name: match[2].slice(1) };
}

function detailOf(state: EditorState, item: Snippet): string {
  return typeof item.detail === 'string' ? tFor(state.facet(localeFacet), item.detail) : item.detail.text;
}
const templateOf = (item: Snippet) => (typeof item.template === 'string' ? item.template : item.template());

function option(state: EditorState, item: Snippet): Completion {
  return {
    label: `;${item.name}`,
    detail: detailOf(state, item),
    type: 'text',
    apply: (view, completion, from, to) => snippet(templateOf(item))(view, completion, from, to),
  };
}

export function snippetSource(list: SnippetList, literal = literalAt) {
  return (context: CompletionContext): CompletionResult | null => {
    const found = typed(context.state, context.pos);
    if (!found || literal(context.state, found.from)) return null;
    const options = list().map(item => option(context.state, item));
    if (!options.length) return null;
    return { from: found.from, options, validFor: /^;[a-z0-9-]*$/i };
  };
}

/** Tab after a whole ;name puts the snippet in; otherwise Tab does what it did. */
export function expandSnippet(view: EditorView, list: SnippetList, literal = literalAt): boolean {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty || state.selection.ranges.length > 1 || state.readOnly) return false;
  const found = typed(state, range.head);
  if (!found || !found.name || literal(state, found.from)) return false;
  const item = list().find(candidate => candidate.name.toLowerCase() === found.name.toLowerCase());
  if (!item) return false;
  snippet(templateOf(item))(view, option(state, item), found.from, range.head);
  return true;
}

/** Insert ▸ Snippet…: types the ; and opens the list. */
export function chooseSnippet(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { from, to } = view.state.selection.main;
  const before = view.state.sliceDoc(Math.max(0, from - 1), from);
  const insert = before && !/[\s([{]/.test(before) ? ' ;' : ';';
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input' });
  view.focus();
  startCompletion(view);
  return true;
}

/** Snippets in Markdown: a language-data source beside the others (citations, notes,
 * maths), the list, and Tab. */
export function markdownSnippetExtension(list: SnippetList = () => markdownSnippets): Extension {
  return [
    EditorState.languageData.of(() => [{ autocomplete: snippetSource(list) }]),
    autocompletion({ icons: false }),
    Prec.high(keymap.of([{ key: 'Tab', run: view => expandSnippet(view, list) }])),
  ];
}

/** LaTeX source has no Markdown syntax tree to consult; a % comment is its literal text. */
export const latexLiteral = (state: EditorState, position: number): boolean => {
  const line = state.doc.lineAt(position);
  return /(^|[^\\])%/.test(line.text.slice(0, position - line.from));
};
export const latexSnippetKeys = (list: SnippetList = () => latexSnippets): Extension =>
  Prec.high(keymap.of([{ key: 'Tab', run: view => expandSnippet(view, list, latexLiteral) }]));
