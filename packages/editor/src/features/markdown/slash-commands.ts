import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { EditorCommand } from '@lino/protocol/editor-host';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type MessageKey } from '../../localization/index.ts';

// Blocks from the keyboard: `/` at the start of an empty line lists what can go there
// (headings, lists, a quote, code, a table, a formula, a diagram, an image, a footnote,
// contents, document information, a divider and today's date), each with the Markdown
// it writes beside it, so the menu teaches the syntax as it goes. Typing filters the
// list, in the interface's language or by the English name (`/h2`, `/table`, `/todo`).
// Choosing one removes the `/…` and runs the same command as the Format menu.

interface SlashItem {
  /** What it does: an editor command, or text to write. */
  command: EditorCommand | 'date';
  label: MessageKey;
  params?: Record<string, string>;
  /** The Markdown it writes, shown beside the name. */
  markdown: string;
  /** English names it also answers to, whatever the interface language. */
  aliases: string[];
}

export const SLASH_ITEMS: readonly SlashItem[] = [
  {
    command: 'heading-1',
    label: 'slash.heading',
    params: { level: '1' },
    markdown: '#',
    aliases: ['h1', 'heading1', 'title'],
  },
  {
    command: 'heading-2',
    label: 'slash.heading',
    params: { level: '2' },
    markdown: '##',
    aliases: ['h2', 'heading2', 'section'],
  },
  {
    command: 'heading-3',
    label: 'slash.heading',
    params: { level: '3' },
    markdown: '###',
    aliases: ['h3', 'heading3', 'subsection'],
  },
  { command: 'bullet-list', label: 'slash.bullets', markdown: '-', aliases: ['bullets', 'list', 'ul', 'unordered'] },
  { command: 'ordered-list', label: 'slash.numbered', markdown: '1.', aliases: ['numbered', 'ol', 'ordered', '1.'] },
  {
    command: 'task-list',
    label: 'slash.tasks',
    markdown: '- [ ]',
    aliases: ['todo', 'tasks', 'checkbox', 'checklist'],
  },
  { command: 'blockquote', label: 'slash.quote', markdown: '>', aliases: ['quote', 'blockquote'] },
  { command: 'code-block', label: 'slash.code', markdown: '```', aliases: ['code', 'codeblock', 'fence'] },
  { command: 'insert-table', label: 'slash.table', markdown: '| |', aliases: ['table', 'grid'] },
  { command: 'math-block', label: 'slash.math', markdown: '$$', aliases: ['math', 'formula', 'equation', 'latex'] },
  {
    command: 'insert-diagram',
    label: 'slash.diagram',
    markdown: '```mermaid',
    aliases: ['diagram', 'mermaid', 'chart', 'flowchart'],
  },
  { command: 'image-import', label: 'slash.image', markdown: '![]()', aliases: ['image', 'picture', 'img', 'photo'] },
  { command: 'insert-footnote', label: 'slash.footnote', markdown: '[^1]', aliases: ['footnote', 'note'] },
  { command: 'insert-toc', label: 'slash.toc', markdown: '[TOC]', aliases: ['toc', 'contents'] },
  {
    command: 'insert-frontmatter',
    label: 'slash.metadata',
    markdown: '---',
    aliases: ['frontmatter', 'metadata', 'yaml', 'info'],
  },
  {
    command: 'horizontal-rule',
    label: 'slash.rule',
    markdown: '***',
    aliases: ['divider', 'hr', 'rule', 'line', 'separator'],
  },
  { command: 'date', label: 'slash.date', markdown: '', aliases: ['date', 'today'] },
];

/** Today as written into a document: year-month-day, the same in every language. */
export function today(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const LITERAL = new Set([
  'FencedCode',
  'CodeBlock',
  'HTMLBlock',
  'FrontMatter',
  'MathBlock',
  'InlineMath',
  'InlineCode',
  'Table',
  'CommentBlock',
]);
const TYPED = /^(\s*)\/([^\s/]*)$/u;

/** The `/…` being typed at the start of an empty line, if any: where it starts and the query. */
export function slashQuery(state: EditorState, pos: number): { from: number; query: string } | null {
  const line = state.doc.lineAt(pos);
  if (line.text.slice(pos - line.from).trim()) return null;
  const match = TYPED.exec(line.text.slice(0, pos - line.from));
  if (!match) return null;
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(
      pos,
      -1,
    );
    node;
    node = node.parent
  )
    if (LITERAL.has(node.name)) return null;
  return { from: line.from + match[1].length, query: match[2].toLocaleLowerCase() };
}

/** The items that answer to a query: names starting with it first, then names holding it. */
export function matchingItems(query: string, label: (item: SlashItem) => string): SlashItem[] {
  if (!query) return [...SLASH_ITEMS];
  const starts: SlashItem[] = [],
    holds: SlashItem[] = [];
  for (const item of SLASH_ITEMS) {
    const name = label(item).toLocaleLowerCase();
    if (name.startsWith(query) || item.aliases.some(alias => alias.startsWith(query))) starts.push(item);
    else if (name.includes(query) || item.aliases.some(alias => alias.includes(query))) holds.push(item);
  }
  return [...starts, ...holds];
}

export function slashCompletionSource(run: (command: EditorCommand) => boolean) {
  return (context: CompletionContext): CompletionResult | null => {
    const typed = slashQuery(context.state, context.pos);
    if (!typed) return null;
    const locale = context.state.facet(localeFacet);
    const label = (item: SlashItem) => tFor(locale, item.label, item.params ?? {});
    const items = matchingItems(typed.query, label);
    if (!items.length) return null;
    return {
      from: typed.from,
      filter: false,
      options: items.map(
        (item, index): Completion => ({
          label: label(item),
          detail: item.command === 'date' ? today() : item.markdown,
          type: 'keyword',
          boost: -index,
          apply(view: EditorView, _completion: Completion, from: number, to: number) {
            if (item.command === 'date') {
              const date = today();
              view.dispatch({
                changes: { from, to, insert: date },
                selection: { anchor: from + date.length },
                userEvent: 'input.complete',
              });
              return;
            }
            view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: 'input.complete' });
            run(item.command);
          },
        }),
      ),
    };
  };
}

// A language-data source rather than an `override`, so citation and note suggestions
// still work beside it.
export function slashCommands(run: (command: EditorCommand) => boolean): Extension {
  // One source for the editor's life: autocompletion tells sources apart by identity, and
  // a new one on every lookup would restart forever without ever showing the menu.
  const source = slashCompletionSource(run);
  return [EditorState.languageData.of(() => [{ autocomplete: source }]), autocompletion({ icons: false })];
}
