// A short line by the caret that says why a review command did nothing, or what it did.
import { StateEffect, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin, showTooltip, type ViewUpdate } from '@codemirror/view';

/** Shows a line by the caret that says why a review command did nothing, or what it did. */
export const reviewNotice = StateEffect.define<string | null>();
const noticeField = StateField.define<{ pos: number; text: string } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(reviewNotice))
        return effect.value ? { pos: tr.state.selection.main.head, text: effect.value } : null;
    return value && (tr.docChanged || tr.selection) ? null : value;
  },
  provide: field =>
    showTooltip.from(field, value =>
      value
        ? {
            pos: value.pos,
            above: true,
            create: () => {
              const dom = document.createElement('div');
              dom.className = 'ot-review-notice';
              dom.setAttribute('role', 'status');
              dom.setAttribute('aria-live', 'polite');
              dom.textContent = value.text;
              return { dom, offset: { x: 0, y: 6 } };
            },
          }
        : null,
    ),
});
const noticeTimer = ViewPlugin.fromClass(
  class {
    private timer?: ReturnType<typeof setTimeout>;
    private view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
    }
    update(update: ViewUpdate) {
      const notice = update.state.field(noticeField);
      if (notice === update.startState.field(noticeField)) return;
      clearTimeout(this.timer);
      if (notice)
        this.timer = setTimeout(() => {
          if (this.view.state.field(noticeField) === notice) this.view.dispatch({ effects: reviewNotice.of(null) });
        }, 2500);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);
export const notify = (view: EditorView, text: string) => view.dispatch({ effects: reviewNotice.of(text) });

export const reviewNoticeControls = [noticeField, noticeTimer];
