// Images dropped into a LaTeX document become figures. An image from elsewhere is copied
// into the project's figures/ folder first; one dragged from the project's own Figures
// list is used where it is. Each goes in as a whole figure environment on lines of its
// own, labelled from its file name, with the caret in its caption.
import { StateEffect, StateField, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { mediaHost } from '../media/state.ts';

/** What the sidebar's Figures list puts on a drag: the path `\includegraphics` reads. */
export const FIGURE_TYPE = 'application/x-lino-figure';

const setAnchor = StateEffect.define<number | null>();
/** Where a drop from outside the page will go while its images are copied. */
const dropAnchor = StateField.define<number | null>({
  create: () => null,
  update(anchor, transaction) {
    for (const effect of transaction.effects) if (effect.is(setAnchor)) anchor = effect.value;
    return anchor === null ? null : transaction.changes.mapPos(anchor, 1);
  },
});

/** A label for a figure of `path`, as `fig:system-architecture`, that no label in the
 * document or in `taken` already is. */
export function figureLabel(doc: Text | string, path: string, taken: readonly string[] = []): string {
  const stem = (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '');
  const slug =
    stem
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'figure';
  const text = doc.toString();
  const used = (label: string) => taken.includes(label) || text.includes(`\\label{${label}}`);
  let label = `fig:${slug}`;
  for (let number = 2; used(label); number++) label = `fig:${slug}-${number}`;
  return label;
}

/** A figure environment for `path`, and where its caption's text goes, from its start. */
export function figureEnvironment(path: string, label: string): { text: string; caption: number } {
  const head = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${path}}\n  \\caption{`;
  return { text: `${head}}\n  \\label{${label}}\n\\end{figure}`, caption: head.length };
}

/** Writes figures for `paths` on lines of their own at the line of `position`: on it when
 * it is blank, else after it. The caret goes into the first caption. */
export function insertFigures(
  view: EditorView,
  position: number,
  paths: readonly string[],
  taken: readonly string[] = [],
) {
  if (!paths.length) return;
  const { doc } = view.state;
  const line = doc.lineAt(Math.min(Math.max(0, position), doc.length));
  const blank = !line.text.trim();
  const from = blank ? line.from : line.to;
  const to = line.to;
  const labels: string[] = [];
  const figures = paths.map(path => {
    const label = figureLabel(doc, path, [...taken, ...labels]);
    labels.push(label);
    return figureEnvironment(path, label);
  });
  const before = blank ? '' : '\n\n';
  const after = doc.sliceString(to, to + 1) === '\n' ? '' : '\n';
  const insert = before + figures.map(figure => figure.text).join('\n\n') + after;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + before.length + figures[0]!.caption },
    scrollIntoView: true,
    userEvent: 'input.drop',
  });
  view.focus();
}

/** The extension: keeps a drop's place while its images are copied, and takes figures
 * dragged from the sidebar's Figures list. */
export function figureDrop(taken: () => readonly string[]) {
  return [
    dropAnchor,
    EditorView.domEventHandlers({
      dragover(event) {
        if (!event.dataTransfer?.types.includes(FIGURE_TYPE)) return false;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        return true;
      },
      drop(event, view) {
        const path = event.dataTransfer?.getData(FIGURE_TYPE);
        if (!path || view.state.readOnly) return false;
        event.preventDefault();
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
        insertFigures(view, position, [path], taken());
        return true;
      },
    }),
  ];
}

/** Holds the place of a drop from outside the page; false when nothing can go there. */
export function prepareFigureDrop(view: EditorView, x: number, y: number): boolean {
  if (view.state.readOnly || view.composing || !mediaHost(view)) return false;
  const position = view.posAtCoords({ x, y });
  if (position === null) return false;
  view.dispatch({ effects: setAnchor.of(position) });
  return true;
}

export function cancelFigureDrop(view: EditorView): void {
  if (view.state.field(dropAnchor, false) !== null) view.dispatch({ effects: setAnchor.of(null) });
}

/** Copies the dropped images into the project and writes their figures at the drop. */
export async function commitFigureDrop(view: EditorView, paths: readonly string[], taken: readonly string[] = []) {
  const host = mediaHost(view);
  try {
    if (!host) throw new Error('No image host');
    const figures: string[] = [];
    for (const path of paths) {
      const figure = await host.assets.request('import-figure', path);
      if (figure) figures.push(figure);
    }
    const position = view.state.field(dropAnchor, false);
    if (figures.length && position !== null && position !== undefined && view.dom.isConnected)
      insertFigures(view, position, figures, taken);
  } finally {
    if (view.dom.isConnected) cancelFigureDrop(view);
  }
}
