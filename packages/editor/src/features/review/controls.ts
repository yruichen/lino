// The review card that opens on a mark under the caret, a short notice for commands that
// found nothing to do, the right-click menu on a mark, and the review commands themselves.
import { StateField, type EditorState } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip, type TooltipView } from '@codemirror/view';
import { notify, reviewNoticeControls } from './notice.ts';
import { suggestEdits, suggesting, toggleSuggesting } from './suggest.ts';
import type { ReviewCommand } from '@lino/protocol/editor-host';
import { localeFacet } from '../../localization/editor.ts';
import { t, tFor, type Locale } from '../../localization/index.ts';
import { compositionState } from '../source-mode/state.ts';
import { componentMenu } from '../../controls/components.ts';
import {
  addComment,
  adjacentChange,
  changeAt,
  goToChange,
  isEdit,
  noteOf,
  reviewChanges,
  selectedChanges,
  settle,
  type ReviewChange,
} from './commands.ts';

const kindLabel = {
  CriticAddition: 'review.insertion',
  CriticDeletion: 'review.deletion',
  CriticSubstitution: 'review.replacement',
  CriticHighlight: 'review.highlight',
  CriticComment: 'review.comment',
} as const;

function createCard(
  view: EditorView,
  change: ReviewChange,
  note: string,
  locale: Locale,
  readOnly: boolean,
): TooltipView {
  const dom = document.createElement('div');
  dom.className = `ot-review-card ot-review-${change.kind.slice(6).toLowerCase()}`;
  dom.setAttribute('role', 'group');
  dom.setAttribute('aria-label', tFor(locale, 'review.card'));
  const kind = document.createElement('div');
  kind.className = 'ot-review-kind';
  kind.textContent = tFor(locale, kindLabel[change.kind]);
  dom.append(kind);
  if (change.kind === 'CriticComment') {
    const text = document.createElement('p');
    text.className = note ? 'ot-review-note' : 'ot-review-note ot-review-empty';
    text.textContent = note || tFor(locale, 'review.emptyComment');
    dom.append(text);
  }
  if (!readOnly) {
    const actions = document.createElement('div');
    actions.className = 'ot-review-actions';
    const button = (label: string, accept: boolean, name: string) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = name;
      element.textContent = label;
      element.addEventListener('mousedown', event => event.preventDefault());
      element.addEventListener('click', () => {
        // Act on the mark under the caret now, which edits since the card opened may have moved.
        const current = changeAt(view.state, view.state.selection.main.head);
        if (current) settle(view, [current], accept);
        view.focus();
      });
      actions.append(element);
    };
    if (isEdit(change)) {
      button(tFor(locale, 'review.accept'), true, 'ot-review-accept');
      button(tFor(locale, 'review.reject'), false, 'ot-review-reject');
    } else
      button(
        tFor(locale, change.kind === 'CriticComment' ? 'review.resolve' : 'review.removeHighlight'),
        true,
        'ot-review-accept',
      );
    dom.append(actions);
  }
  return { dom, offset: { x: 0, y: 6 } };
}

function cardFor(state: EditorState, previous: Tooltip | null): Tooltip | null {
  const selection = state.selection.main;
  if (!selection.empty || state.field(compositionState, false)) return null;
  const change = changeAt(state, selection.head);
  // The card opens with the caret inside a mark, not at its edges, so typing next to one stays quiet.
  if (!change || selection.head === change.from || selection.head === change.to) return null;
  const note = noteOf(state, change),
    locale = state.facet(localeFacet),
    readOnly = state.readOnly,
    key = `${change.kind}|${change.from}|${note}|${locale}|${readOnly}`;
  if (previous && (previous as Tooltip & { key?: string }).key === key) return previous;
  return Object.assign(
    { pos: change.from, above: true, create: (view: EditorView) => createCard(view, change, note, locale, readOnly) },
    { key },
  );
}
const cardField = StateField.define<Tooltip | null>({
  create: state => cardFor(state, null),
  update: (value, tr) => {
    // While Suggest Edits writes a suggestion, its card waits until the caret moves on its own.
    if (tr.docChanged && tr.state.field(suggesting, false) && (tr.isUserEvent('input') || tr.isUserEvent('delete')))
      return null;
    return tr.docChanged || tr.selection || tr.reconfigured || tr.effects.length ? cardFor(tr.state, value) : value;
  },
  provide: field => showTooltip.from(field),
});

const menu = EditorView.domEventHandlers({
  contextmenu: (event, view) => {
    const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (position === null) return false;
    const change = changeAt(view.state, position);
    if (!change) return false;
    const inside = Math.min(Math.max(position, change.from + 1), change.to - 1);
    view.dispatch({ selection: { anchor: inside } });
    view.focus();
    componentMenu(view, 'review', event);
    return event.defaultPrevented;
  },
});

export const reviewControls = [reviewNoticeControls, cardField, menu, suggestEdits];

export function runReviewCommand(view: EditorView, command: ReviewCommand): boolean {
  if (view.composing || view.state.field(compositionState, false)) return false;
  if (command === 'next-change' || command === 'previous-change') {
    const change = adjacentChange(view.state, command === 'next-change');
    if (!change) notify(view, t('review.noMarks'));
    else goToChange(view, change);
    view.focus();
    return true;
  }
  if (view.state.readOnly) return false;
  view.focus();
  if (command === 'add-comment') return addComment(view);
  if (command === 'suggest-edits') return toggleSuggesting(view);
  const accept = command === 'accept-change' || command === 'accept-all-changes';
  if (command === 'accept-all-changes' || command === 'reject-all-changes') {
    const edits = reviewChanges(view.state, 0, view.state.doc.length, true).filter(isEdit);
    if (!edits.length) notify(view, t('review.noEdits'));
    else {
      settle(view, edits, accept, false);
      notify(view, t(accept ? 'review.accepted' : 'review.rejected', { count: edits.length }));
    }
    return true;
  }
  const changes = selectedChanges(view.state);
  if (!changes.length) notify(view, t('review.noneHere'));
  else settle(view, changes, accept);
  return true;
}
