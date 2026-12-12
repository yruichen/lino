import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { mediaHost } from '../media/state.ts';

// Suggestions for a note link: after `[[`, the Markdown notes in the open folder (or the
// saved document's own folder). A note whose name is unique is inserted by name, which
// survives moving it to another folder; otherwise by its path from the folder, so the
// link names exactly the note chosen.

const FRESH_FOR = 20_000;
const lists = new WeakMap<EditorView, { at: number; notes: Promise<string[]> }>();

/** The host's notes for this editor, asked again after a short while so new notes show. */
function notes(view: EditorView): Promise<string[]> {
  const cached = lists.get(view);
  if (cached && Date.now() - cached.at < FRESH_FOR) return cached.notes;
  const host = mediaHost(view);
  const request = host
    ? host.assets.request('list-notes').then(
        answer => {
          const value: unknown = JSON.parse(answer ?? '[]');
          return Array.isArray(value) ? value.filter((note): note is string => typeof note === 'string') : [];
        },
        () => [],
      )
    : Promise.resolve([]);
  lists.set(view, { at: Date.now(), notes: request });
  return request;
}

/** One suggestion per note: its name, with its folder beside it. */
export function noteOptions(paths: readonly string[]): Completion[] {
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const counts = new Map<string, number>();
  for (const path of paths) counts.set(name(path).toLowerCase(), (counts.get(name(path).toLowerCase()) ?? 0) + 1);
  return paths.map(path => {
    const shown = name(path),
      folder = path.slice(0, Math.max(0, path.length - shown.length - 1));
    const insert = counts.get(shown.toLowerCase()) === 1 ? shown : path;
    return {
      label: path,
      displayLabel: shown,
      detail: folder || undefined,
      type: 'text',
      apply(view: EditorView, _completion: Completion, from: number, to: number) {
        const closed = view.state.sliceDoc(to, to + 2) === ']]';
        const text = closed ? insert : `${insert}]]`;
        view.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length + (closed ? 2 : 0) },
          userEvent: 'input.complete',
          scrollIntoView: true,
        });
      },
    };
  });
}

const LITERAL = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'InlineMath',
  'MathBlock',
  'HTMLBlock',
  'FrontMatter',
]);

export async function noteCompletionSource(context: CompletionContext): Promise<CompletionResult | null> {
  const typed = context.matchBefore(/\[\[[^[\]|#\n]*$/);
  if (!typed || !context.view) return null;
  for (
    let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(context.state).resolveInner(context.pos, -1);
    node;
    node = node.parent
  )
    if (LITERAL.has(node.name)) return null;
  const paths = await notes(context.view);
  if (context.aborted || !paths.length) return null;
  return { from: typed.from + 2, options: noteOptions(paths), validFor: /^[^[\]|#\n]*$/ };
}

// A language-data source rather than an `override`, which would turn off every other
// Markdown source (such as citation keys after `[@`).
export const noteCompletion: Extension = [
  EditorState.languageData.of(() => [{ autocomplete: noteCompletionSource }]),
  autocompletion({ icons: false }),
];
