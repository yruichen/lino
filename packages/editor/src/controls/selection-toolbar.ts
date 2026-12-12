import { showTooltip, type EditorView, type TooltipView } from '@codemirror/view';
import { compositionState } from '../features/source-mode/state.ts';
import { applyFormat, type FormatCommand } from '../features/markdown/commands.ts';
import { localeFacet } from '../localization/editor.ts';
import { tFor, type Locale } from '../localization/index.ts';
import { addComment } from '../features/review/commands.ts';

type ToolbarLabel =
  | 'format.bold'
  | 'format.italic'
  | 'format.strikethrough'
  | 'format.inlineCode'
  | 'format.highlight'
  | 'format.link'
  | 'format.clearInline';
// Line icons drawn in the text's colour, the same weight as the window's own icons.
type ToolbarAction = { command: FormatCommand; label: ToolbarLabel; paths: string };
const actions: ToolbarAction[] = [
  {
    command: 'bold',
    label: 'format.bold',
    paths: '<path d="M7 5h5.5a3.5 3.5 0 0 1 0 7H7zM7 12h6.5a3.5 3.5 0 0 1 0 7H7z"/>',
  },
  { command: 'italic', label: 'format.italic', paths: '<path d="M18 5h-7M13 19H6M14.5 5l-5 14"/>' },
  {
    command: 'strikethrough',
    label: 'format.strikethrough',
    paths:
      '<path d="M16 7.5C15.4 5.9 13.9 5 12 5c-2.4 0-4 1.3-4 3.2 0 1.4.9 2.3 2.6 2.8M5 12h14M8.2 16.4C8.8 18 10.3 19 12.2 19c2.5 0 4.1-1.3 4.1-3.3 0-.6-.1-1.1-.4-1.5"/>',
  },
  { command: 'inline-code', label: 'format.inlineCode', paths: '<path d="m15.5 17 5-5-5-5M8.5 7l-5 5 5 5"/>' },
  {
    command: 'highlight',
    label: 'format.highlight',
    paths: '<path d="m14.5 5.5 4 4L11 17H7v-4z"/><path d="M4 20h16"/>',
  },
  {
    command: 'link',
    label: 'format.link',
    paths:
      '<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.6-5.6l-1.4 1.4"/><path d="M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.6 5.6l1.4-1.4"/>',
  },
  {
    command: 'clear-formatting',
    label: 'format.clearInline',
    paths: '<path d="M5 7V5h12v2M11 5l-3 14M6 19h5M15 14l5 5M20 14l-5 5"/>',
  },
];
const icon = (paths: string) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

function createToolbar(view: EditorView, locale: Locale): TooltipView {
  const dom = document.createElement('div');
  const translateToolbar = (key: ToolbarLabel) => tFor(locale, key as 'format.bold');
  dom.className = 'ot-selection-toolbar';
  dom.setAttribute('role', 'toolbar');
  dom.setAttribute('aria-label', tFor(locale, 'format.selectionToolbar'));
  for (const action of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `ot-format-${action.command}`;
    button.innerHTML = icon(action.paths);
    button.title = translateToolbar(action.label);
    button.setAttribute('aria-label', translateToolbar(action.label));
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      applyFormat(view, action.command);
      view.focus();
    });
    dom.append(button);
  }
  // A comment is a note to whoever reads the draft next, kept apart from the formatting.
  const comment = document.createElement('button');
  comment.type = 'button';
  comment.className = 'ot-review-add-comment';
  comment.innerHTML = icon(
    '<path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4 4v-4h0.5A2.5 2.5 0 0 1 5 12.5z"/>',
  );
  comment.title = tFor(locale, 'review.addComment');
  comment.setAttribute('aria-label', tFor(locale, 'review.addComment'));
  comment.addEventListener('mousedown', event => event.preventDefault());
  comment.addEventListener('click', () => {
    addComment(view);
    view.focus();
  });
  dom.append(comment);
  return {
    dom,
    offset: { x: 0, y: 8 },
    getCoords: () => {
      const selection = view.state.selection.main;
      const start = view.coordsAtPos(selection.from);
      const end = view.coordsAtPos(selection.to);
      const fallback = view.scrollDOM.getBoundingClientRect();
      return {
        left: Math.min(start?.left ?? fallback.left, end?.left ?? fallback.left),
        right: Math.max(start?.right ?? fallback.right, end?.right ?? fallback.right),
        top: Math.min(start?.top ?? fallback.top, end?.top ?? fallback.top),
        bottom: Math.max(start?.bottom ?? fallback.bottom, end?.bottom ?? fallback.bottom),
      };
    },
  };
}

export const selectionToolbar = showTooltip.compute(['selection', localeFacet, compositionState], state => {
  const selection = state.selection.main;
  if (selection.empty || state.readOnly || state.field(compositionState)) return null;
  const locale = state.facet(localeFacet);
  return { pos: selection.from, above: true, create: view => createToolbar(view, locale) };
});
