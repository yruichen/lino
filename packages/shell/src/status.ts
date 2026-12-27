// The status line: notices, a file changed elsewhere, the cursor, zoom, word count, save
// state and the document's kind; for a PDF being read, its page and zoom instead, and for a
// picture its size.
import { pictureBytes, pictureFormat, pictureShown, pictureSize, pictureZoom } from './picture.ts';
import { isBibliography, isLatex, isText } from './preview.ts';
import { lino, post, state, values, type DocumentInfo } from './state.ts';
import { t, wordCount } from './i18n.ts';
import { readingPage, readingPages, readingProblem, readingShown, readingZoom } from './reading.ts';
import { documentKind } from './commands.ts';

const status = document.getElementById('status')!;

/** A save shorter than this goes from "Edited" to "Saved" without a flicker of "Saving…". */
const SAVING_SHOWS = 400;
let savingSince: number | null = null;
let savingTimer: ReturnType<typeof setTimeout> | undefined;

function savingShows(document: DocumentInfo): boolean {
  if (!document.saving) {
    savingSince = null;
    clearTimeout(savingTimer);
    return false;
  }
  if (savingSince === null) {
    savingSince = Date.now();
    clearTimeout(savingTimer);
    savingTimer = setTimeout(renderStatus, SAVING_SHOWS);
  }
  return Date.now() - savingSince >= SAVING_SHOWS;
}

function saveState(document: DocumentInfo): string {
  if (savingShows(document)) return t('navigation.saving', 'Saving…');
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
/** Whether the line has something to say that must not be missed: a notice, a file changed
 * elsewhere, or work that is not being kept. */
function pressing(): boolean {
  return Boolean(
    state.notice ||
      state.external === 'changed' ||
      state.external === 'deleted' ||
      state.document?.autosaveError ||
      state.document?.recoveryState === 'error' ||
      (readingShown() && readingProblem()),
  );
}

/** A downloaded update, offered quietly in every window until Lino restarts. */
function updateReady(): HTMLElement[] {
  if (state.updates?.phase !== 'ready') return [];
  const restart = document.createElement('button');
  restart.className = 'status-update';
  restart.textContent = t('updates.restart', 'Restart to Update');
  restart.title = t(
    'updates.readyToInstall',
    'Version %@ is ready. It installs the next time Lino quits, or restart now.',
    state.updates.version ?? '',
  );
  restart.addEventListener('click', () => post({ kind: 'updates', action: 'restart' }));
  return [restart];
}

export function renderStatus(): void {
  // Hidden by choice, it still comes for as long as something is wrong.
  status.hidden = values()?.show_status_bar === false && !pressing();
  if (readingShown()) return renderReadingStatus();
  if (pictureShown())
    return renderPlainStatus(pictureFormat(), [
      state.notice,
      pictureSize(),
      pictureBytes(),
      pictureSize() && `${Math.round(pictureZoom() * 100)}%`,
    ]);
  if (state.library) return renderPlainStatus('', [state.notice]);
  const items: (string | HTMLElement)[] = [...updateReady()];
  if (state.notice) items.push(state.notice);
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
      ? state.changes === 1
        ? t('compare.changeOne', '1 change')
        : t('compare.changes', '%ld changes', state.changes.toLocaleString())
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
  if (state.document && state.words !== null && !isBibliography() && values()?.show_word_count !== false) {
    if (state.selection)
      items.push(
        state.words === 1
          ? t('navigation.selectionWordOne', '1 word selected')
          : t('navigation.selectionWords', '%ld words selected', state.words.toLocaleString()),
      );
    else if (state.projectWords) {
      const words = document.createElement('span');
      words.textContent = t('navigation.projectWords', '%ld words in project', state.words.toLocaleString());
      words.title = t('navigation.projectWordsHint', 'Counted across the main file and the files it reads in');
      items.push(words);
    } else items.push(wordCount(state.words));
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
  renderPlainStatus('PDF', [
    state.notice,
    readingPages() ? t('reading.pageOf', 'Page %@ of %@', String(readingPage() + 1), String(readingPages())) : '',
    Math.abs(readingZoom() - 1) > 0.001 ? `${Math.round(readingZoom() * 100)}%` : '',
    readingProblem(),
  ]);
}

/** A tab without a document: what it shows, and what there is to say about it. */
function renderPlainStatus(kind: string, said: string[]): void {
  const span = (value: string, className = '') => {
    const item = document.createElement('span');
    if (className) item.className = className;
    item.textContent = value;
    return item;
  };
  status.replaceChildren(
    ...(kind ? [span(kind, 'status-mode reading')] : []),
    ...updateReady(),
    ...said.filter(Boolean).map(value => span(value)),
  );
}
