// The status line: notices, a file changed elsewhere, the cursor, zoom, word count, save
// state and the document's kind; for a PDF being read, its page and zoom instead.
import { isBibliography, isLatex, isText } from './preview.ts';
import { lino, post, state, values, type DocumentInfo } from './state.ts';
import { t } from './i18n.ts';
import { readingPage, readingPages, readingProblem, readingShown, readingZoom } from './reading.ts';
import { documentKind, editorCommand } from './commands.ts';
import { wordCountItem } from './word-goal.ts';
import { sprintStatus } from './sprint-view.ts';

const status = document.getElementById('status')!;

function saveState(document: DocumentInfo): string {
  if (document.saving) return t('navigation.saving', 'Saving…');
  if (document.autosaveError) return t('status.autosavePaused', 'Autosave paused');
  if (document.recoveryState === 'error') return t('status.draftUnprotected', 'Draft not protected');
  if (document.dirty) return document.hasFile ? t('status.edited', 'Edited') : t('status.notSaved', 'Not saved');
  return document.hasFile ? t('status.saved', 'Saved') : '';
}

/** A text file's format as its name gives it, such as `PY` or `CSV`; `Text` without one. */
export function textFormat(label = state.document?.label ?? ''): string {
  const match = /\.([^./\\]+)$/.exec(label);
  return match ? match[1].toUpperCase() : 'Text';
}
export function renderStatus(): void {
  if (readingShown()) return renderReadingStatus();
  const items: (string | HTMLElement)[] = [];
  if (state.notice) items.push(state.notice);
  const sprint = sprintStatus();
  if (sprint) items.push(sprint);
  if (state.external === 'changed' || state.external === 'deleted') {
    const external = document.createElement('button');
    external.className = 'status-action';
    external.textContent =
      state.external === 'deleted'
        ? t('status.externalDeleted', 'Deleted by another app')
        : t('status.externalChanged', 'Changed by another app — Reload');
    if (state.external === 'changed') external.addEventListener('click', () => post({ kind: 'reload' }));
    items.push(external);
  }
  if (state.mode === 'source' && state.cursor)
    items.push(t('status.cursor', 'Ln %ld, Col %ld', state.cursor.line, state.cursor.column));
  // While the writing check is on, its count steps through the suggestions.
  if (state.suggestions !== null && !isLatex() && !isBibliography()) {
    const check = document.createElement('button');
    check.className = 'status-action status-suggestions';
    check.textContent = state.suggestions
      ? t('check.suggestions', '%ld suggestions', state.suggestions.toLocaleString())
      : t('check.noSuggestions', 'No suggestions');
    check.title = t('check.nextHint', 'Go to the next writing suggestion');
    check.disabled = !state.suggestions;
    check.addEventListener('click', () => {
      void lino()?.command('next-suggestion');
      lino()?.focusEditor();
    });
    items.push(check);
  }
  // While Show Changes is on, its count steps through the changes.
  if (state.changes !== null && !isLatex() && !isBibliography()) {
    const changes = document.createElement('button');
    changes.className = 'status-action status-changes';
    changes.textContent = state.changes
      ? t('compare.changes', '%ld changes', state.changes.toLocaleString())
      : t('compare.noChanges', 'No changes');
    changes.title = t('compare.nextHint', 'Go to the next change since you last saved');
    changes.disabled = !state.changes;
    changes.addEventListener('click', () => {
      void lino()?.command('next-unsaved-change');
      lino()?.focusEditor();
    });
    items.push(changes);
  }
  if (Math.abs(state.zoom - 1) > 0.001) items.push(`${Math.round(state.zoom * 100)}%`);
  // A bibliography counts entries in its library, not words.
  if (state.words !== null && !isBibliography() && values()?.show_word_count !== false)
    items.push(
      state.selection
        ? t('navigation.selectionWords', '%ld words selected', state.words.toLocaleString())
        : wordCountItem(
            state.words,
            state.wordGoal,
            documentKind() === 'markdown' ? editorCommand('set-word-goal') : null,
          ),
    );
  // Flashcards due in this note: a click starts the review.
  if (state.cardsDue > 0 && documentKind() === 'markdown') {
    const review = document.createElement('button');
    review.className = 'status-action';
    review.textContent = t('navigation.cardsDue', 'Flashcards: %ld due', state.cardsDue.toLocaleString());
    review.title = t('writing.reviewFlashcards', 'Review Flashcards');
    review.addEventListener('click', editorCommand('review-flashcards'));
    items.push(review);
  }
  // Suggest Edits changes what typing does, so it shows for as long as it is on.
  if (state.suggesting && documentKind() === 'markdown') {
    const suggesting = document.createElement('button');
    suggesting.className = 'status-action status-suggesting';
    suggesting.textContent = t('review.suggesting', 'Suggesting');
    suggesting.title = t('review.suggestingHint', 'Suggest Edits is on. Click to turn it off.');
    suggesting.addEventListener('click', () => void lino()?.command('suggest-edits'));
    items.push(suggesting);
  }
  // Open suggestions and comments, which a reviewer works through one by one.
  if (state.reviews > 0 && documentKind() === 'markdown') {
    const reviews = document.createElement('button');
    reviews.className = 'status-action';
    reviews.textContent = t('review.count', `${state.reviews} review marks`, state.reviews.toLocaleString());
    reviews.title = t('review.countHint', 'Go to the next suggestion or comment');
    reviews.addEventListener('click', () => void lino()?.command('next-change'));
    items.push(reviews);
  }
  if (state.document) {
    const saved = saveState(state.document);
    if (saved) items.push(saved);
  }
  // Which kind of document this is, so its tools never come as a surprise.
  const mode = document.createElement('span');
  mode.className = `status-mode ${documentKind()}`;
  mode.textContent = isLatex() ? 'LaTeX' : isBibliography() ? 'BibTeX' : isText() ? textFormat() : 'Markdown';
  status.replaceChildren(
    ...(state.document ? [mode] : []),
    ...items.map(text => {
      if (typeof text !== 'string') return text;
      const item = document.createElement('span');
      item.textContent = text;
      return item;
    }),
  );
}

/** A PDF being read: its kind, the page, the zoom, and whether its notes can be kept. */
function renderReadingStatus(): void {
  const mode = document.createElement('span');
  mode.className = 'status-mode reading';
  mode.textContent = 'PDF';
  const items = [mode];
  const text = (value: string) => {
    const item = document.createElement('span');
    item.textContent = value;
    items.push(item);
  };
  if (state.notice) text(state.notice);
  const sprint = sprintStatus();
  if (sprint) items.push(sprint);
  if (readingPages()) text(t('reading.pageOf', 'Page %@ of %@', String(readingPage() + 1), String(readingPages())));
  if (Math.abs(readingZoom() - 1) > 0.001) text(`${Math.round(readingZoom() * 100)}%`);
  if (readingProblem()) text(readingProblem());
  status.replaceChildren(...items);
}
