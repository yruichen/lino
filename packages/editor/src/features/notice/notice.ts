// A short note by the caret that says what a command did when nothing else on the page
// would show it, such as "No changes since you last saved". It fades after a moment and
// goes at the next edit. Screen readers hear it as a status message.
import { StateEffect, StateField } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';

const setNotice = StateEffect.define<{ pos: number; text: string } | null>();

const noticeField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(setNotice)) {
        const notice = effect.value;
        value = notice && {
          pos: Math.min(notice.pos, tr.state.doc.length),
          above: true,
          create: () => {
            const dom = document.createElement('div');
            dom.className = 'ot-notice';
            dom.setAttribute('role', 'status');
            dom.textContent = notice.text;
            return { dom };
          },
        };
      }
    return value && tr.docChanged ? null : value;
  },
  provide: field => showTooltip.from(field),
});

const timers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

/** Shows `text` by `pos` (the caret by default) for a few seconds. */
export function showNotice(view: EditorView, text: string, pos = view.state.selection.main.head): void {
  view.dispatch({ effects: setNotice.of({ pos, text }) });
  clearTimeout(timers.get(view));
  timers.set(
    view,
    setTimeout(() => {
      if (view.dom.isConnected) view.dispatch({ effects: setNotice.of(null) });
    }, 2500),
  );
}

export const notices = noticeField;
