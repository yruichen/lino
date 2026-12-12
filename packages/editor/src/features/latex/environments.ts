// Environments as pairs: `\begin{name}` and its `\end{name}`. Renaming one renames the
// other as you type, so `equation` becomes `align` in one edit and never leaves a
// mismatched pair behind; commands toggle the starred form and select a whole
// environment. A line scan like the rest of the LaTeX tools, so it never waits for a compile.
import { Annotation, EditorSelection, EditorState, type ChangeSpec, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';
import { showNotice } from '../notice/notice.ts';
import { code } from './structure.ts';

export interface EnvironmentToken {
  kind: 'begin' | 'end';
  /** The backslash, and just after the closing brace. */
  from: number;
  to: number;
  /** The name inside the braces, which may be empty while it is being retyped. */
  nameFrom: number;
  nameTo: number;
  name: string;
}
export interface Environment {
  begin: EnvironmentToken;
  end: EnvironmentToken;
}

const TOKEN = /\\(begin|end)(\s*)\{([A-Za-z@*]*)\}/g;
const NAME = /^[A-Za-z@*]*$/;

function tokens(doc: Text): EnvironmentToken[] {
  const found: EnvironmentToken[] = [];
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    if (!line.text.includes('\\')) continue;
    for (const match of code(line.text).matchAll(TOKEN)) {
      const from = line.from + match.index;
      const nameFrom = from + 1 + match[1].length + match[2].length + 1;
      found.push({
        kind: match[1] as 'begin' | 'end',
        from,
        to: from + match[0].length,
        nameFrom,
        nameTo: nameFrom + match[3].length,
        name: match[3],
      });
    }
  }
  return found;
}

const cache = new WeakMap<Text, Environment[]>();

/** Every environment whose `\begin` and `\end` pair up, innermost pairs matched first. */
export function environmentPairs(doc: Text): Environment[] {
  const cached = cache.get(doc);
  if (cached) return cached;
  const open: EnvironmentToken[] = [];
  const pairs: Environment[] = [];
  for (const token of tokens(doc)) {
    if (token.kind === 'begin') open.push(token);
    else {
      const index = open.map(entry => entry.name).lastIndexOf(token.name);
      if (index >= 0) pairs.push({ begin: open.splice(index, 1)[0], end: token });
    }
  }
  pairs.sort((a, b) => a.begin.from - b.begin.from);
  cache.set(doc, pairs);
  return pairs;
}

/** The innermost environment holding `from`–`to`, its `\begin` and `\end` included. */
export function environmentAround(state: EditorState, from: number, to = from): Environment | null {
  let best: Environment | null = null;
  for (const pair of environmentPairs(state.doc))
    if (pair.begin.from <= from && to <= pair.end.to && (!best || pair.begin.from >= best.begin.from)) best = pair;
  return best;
}

const mirrored = Annotation.define<boolean>();

/** Edits inside one name of a pair are copied to the other name. */
export const environmentSync = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || tr.annotation(mirrored) || !(tr.isUserEvent('input') || tr.isUserEvent('delete'))) return tr;
  const ranges: { from: number; to: number }[] = [];
  tr.changes.iterChangedRanges((from, to) => ranges.push({ from, to }));
  // Only a change on a line with \begin or \end can rename one.
  const doc = tr.startState.doc;
  if (
    !ranges.some(range => /\\(begin|end)/.test(doc.sliceString(doc.lineAt(range.from).from, doc.lineAt(range.to).to)))
  )
    return tr;
  const touches = (token: EnvironmentToken, range: { from: number; to: number }) =>
    range.to >= token.nameFrom && range.from <= token.nameTo;
  const mirrors: ChangeSpec[] = [];
  for (const pair of environmentPairs(doc)) {
    for (const [token, partner] of [
      [pair.begin, pair.end],
      [pair.end, pair.begin],
    ]) {
      const inside = ranges.filter(range => touches(token, range));
      if (!inside.length) continue;
      if (inside.some(range => range.from < token.nameFrom || range.to > token.nameTo)) continue;
      if (ranges.some(range => touches(partner, range))) continue;
      const from = tr.changes.mapPos(token.nameFrom, -1),
        to = tr.changes.mapPos(token.nameTo, 1);
      const name = tr.newDoc.sliceString(from, to);
      if (!NAME.test(name) || name === partner.name) continue;
      if (tr.newDoc.sliceString(from - 1, from) !== '{' || tr.newDoc.sliceString(to, to + 1) !== '}') continue;
      mirrors.push({
        from: tr.changes.mapPos(partner.nameFrom, 1),
        to: tr.changes.mapPos(partner.nameTo, -1),
        insert: name,
      });
    }
  }
  if (!mirrors.length) return tr;
  return [tr, { changes: mirrors, sequential: true, annotations: mirrored.of(true) }];
});

function noEnvironment(view: EditorView): false {
  showNotice(view, tFor(view.state.facet(localeFacet), 'latex.noEnvironment'));
  return false;
}

/** `equation` ↔ `equation*`, on both ends of the environment around the caret. */
export function toggleStarredEnvironment(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const pair = environmentAround(view.state, view.state.selection.main.head);
  if (!pair) return noEnvironment(view);
  const starred = pair.begin.name.endsWith('*');
  const name = starred ? pair.begin.name.slice(0, -1) : `${pair.begin.name}*`;
  view.dispatch({
    changes: [pair.begin, pair.end].map(token => ({ from: token.nameFrom, to: token.nameTo, insert: name })),
    annotations: mirrored.of(true),
    userEvent: 'input.format',
  });
  return true;
}

/** Selects the environment around the selection; again, the one around that. */
export function selectEnvironment(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  let pair = environmentAround(view.state, from, to);
  // A selection that is already a whole environment grows to the next one out.
  if (pair && pair.begin.from === from && pair.end.to === to)
    pair =
      environmentPairs(view.state.doc)
        .filter(other => other !== pair && other.begin.from <= from && to <= other.end.to)
        .at(-1) ?? null;
  if (!pair) return noEnvironment(view);
  view.dispatch({ selection: EditorSelection.range(pair.begin.from, pair.end.to), scrollIntoView: true });
  return true;
}
