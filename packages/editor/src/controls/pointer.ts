import { StateEffect, StateField, type EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { compositionState, modeState } from '../features/source-mode/state.ts';

const holdPresentation = StateEffect.define<boolean>();
const heldSelection = StateField.define<EditorSelection | null>({
  create: () => null,
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.state.field(compositionState) ||
      tr.startState.field(modeState) !== tr.state.field(modeState)
    )
      return null;
    for (const effect of tr.effects)
      if (effect.is(holdPresentation)) value = effect.value ? tr.startState.selection : null;
    return value;
  },
});
/** A read-only display snapshot during a mouse gesture. Actual selection,
 * dragging, word/line selection and history continue to belong to CodeMirror.
 * Revealing markup mid-gesture can rewrap the clicked line, or collapse an old
 * media source above it, changing the coordinates under the same pointer. */
/** A document opens with a cursor nobody placed: until the first selection change or
 * edit, it reveals no source, so a file starting with HTML or a heading opens rendered. */
const openedAtRest = StateField.define<boolean>({
  create: () => true,
  update: (value, tr) => value && tr.selection === undefined && !tr.docChanged,
});
function presentationSelection(state: EditorState): EditorSelection {
  return state.field(heldSelection, false) ?? state.selection;
}
/** Whether the cursor or selection shown to the user touches `from`–`to`, so its source shows. */
export function revealsSource(state: EditorState, from: number, to: number): boolean {
  return (
    !state.field(openedAtRest, false) &&
    presentationSelection(state).ranges.some(range => range.from <= to && range.to >= from)
  );
}
export function presentationSelectionChanged(before: EditorState, after: EditorState): boolean {
  return (
    before.field(openedAtRest, false) !== after.field(openedAtRest, false) ||
    !presentationSelection(before).eq(presentationSelection(after))
  );
}
export const pointerPresentation = [
  openedAtRest,
  heldSelection,
  ViewPlugin.fromClass(
    class {
      private disposed = false;
      private generation = 0;
      private readonly view: EditorView;
      private readonly release = () => {
        const expected = this.generation;
        // Native mouseup must finish resolving its selection against the old DOM
        // before selection-dependent Markdown is revealed.
        queueMicrotask(() => {
          if (!this.disposed && expected === this.generation && this.view.state.field(heldSelection))
            this.view.dispatch({ effects: [holdPresentation.of(false), this.view.scrollSnapshot()] });
        });
      };
      constructor(view: EditorView) {
        this.view = view;
        view.contentDOM.ownerDocument.addEventListener('mouseup', this.release);
        view.contentDOM.ownerDocument.defaultView?.addEventListener('blur', this.release);
      }
      start(event: MouseEvent): boolean {
        if (
          event.button !== 0 ||
          this.view.composing ||
          this.view.state.field(compositionState) ||
          this.view.state.field(modeState) !== 'visual'
        )
          return false;
        const target = event.target as Element;
        if (!this.view.contentDOM.contains(target) || target.closest('button, input, .ot-preview, .markdown-table'))
          return false;
        this.generation++;
        this.view.dispatch({ effects: holdPresentation.of(true) });
        return false;
      }
      destroy() {
        this.disposed = true;
        this.view.contentDOM.ownerDocument.removeEventListener('mouseup', this.release);
        this.view.contentDOM.ownerDocument.defaultView?.removeEventListener('blur', this.release);
      }
    },
    {
      eventHandlers: {
        mousedown(event) {
          return this.start(event);
        },
      },
    },
  ),
];
