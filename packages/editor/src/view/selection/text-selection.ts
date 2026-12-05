import { EditorSelection, type SelectionRange } from '@codemirror/state';
import { EditorView, RectangleMarker, layer } from '@codemirror/view';

// Selected text is drawn one line of text at a time, each band ending where that line's
// text ends, as in a word processor. CodeMirror's own selection layer instead fills the
// whole width between a selection's first and last line, which reads as a block over
// prose. `drawSelection` still draws the caret; its selection layer is hidden in the
// stylesheet. Work grows with the visual lines of the selection inside the viewport.

const className = 'cm-selectionBackground';

function lineBands(view: EditorView, range: SelectionRange, markers: RectangleMarker[]): void {
  const { doc } = view.state;
  for (const visible of view.visibleRanges) {
    let position = Math.max(range.from, visible.from);
    const to = Math.min(range.to, visible.to);
    while (position < to) {
      const line = doc.lineAt(position);
      // The end of the visual line this position starts, which a wrap may put before the
      // end of the document line.
      const boundary = view.moveToLineBoundary(EditorSelection.cursor(position, 1), true).head;
      const end = Math.min(to, boundary > position ? boundary : line.to);
      if (end > position)
        markers.push(...RectangleMarker.forRange(view, className, EditorSelection.range(position, end)));
      const next = end >= line.to ? line.to + 1 : end;
      position = next > position ? next : position + 1;
    }
  }
}

export const textSelection = layer({
  above: false,
  class: 'cm-textSelectionLayer',
  markers(view) {
    const markers: RectangleMarker[] = [];
    for (const range of view.state.selection.ranges) if (!range.empty) lineBands(view, range, markers);
    return markers;
  },
  update(update) {
    return update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged;
  },
});
