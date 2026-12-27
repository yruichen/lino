import { icon } from './icons.ts';
import { rowHeight, RowList, type Row } from './rows.ts';
import { changed, lino, state, type InspectorTab } from './state.ts';
import { showMenu } from './context.ts';
import { t, wordCount } from './i18n.ts';
import { backlinkRows, requestBacklinks } from './links.ts';
import { panelArrives } from './motion.ts';
import { KeptParts, placeChildren } from './place.ts';
import { savePresentation } from './presentation.ts';
import {
  projectComing,
  projectShown,
  structureEmpty,
  structureFilter,
  structureMoved,
  structureRows,
} from './project.ts';
import {
  goToHighlight,
  goToPage,
  highlightMenu,
  readingBookmarks,
  readingContents,
  readingHighlights,
  readingPage,
  readingShown,
  removeBookmark,
} from './reading.ts';

// The inspector, at the window's right edge: what is in the document and, in Markdown,
// its open suggestions and comments. Outline lists a note's headings and the notes that
// link to it, a LaTeX project's sections, labels and citations, or a PDF's bookmarks,
// highlights and contents. It shows beside the document, never in place of it, and
// remembers whether it shows and which tab, as the sidebar does.
const element = document.getElementById('inspector')!;
/** What each tab lists, which keeps its own place: the outline, a project's structure, a
 * PDF's marks and contents, and the review marks. */
const lists = { outline: new RowList(), structure: new RowList(), reading: new RowList(), review: new RowList() };
const parts = new KeptParts();

/** Whether the inspector is in view: chosen, and with a document or PDF to inspect. */
export const inspectorShown = (): boolean => state.inspector && (state.document !== null || readingShown());
/** Review marks belong to Markdown documents. */
const reviewsApply = (): boolean => state.document?.documentKind === 'markdown' && !readingShown();
/** The tab in view: Review falls back to Outline where there are no review marks. */
const shownTab = (): InspectorTab => (reviewsApply() ? state.inspectorTab : 'outline');

export function showInspector(tab: InspectorTab): void {
  const hidden = !state.inspector;
  state.inspector = true;
  state.inspectorTab = tab;
  changed();
  if (hidden) panelArrives(element, 'right');
  savePresentation();
}
export function toggleInspector(): void {
  state.inspector = !state.inspector;
  changed();
  if (state.inspector) panelArrives(element, 'right');
  savePresentation();
}

function note(text: string): HTMLElement {
  const element = document.createElement('p');
  element.className = 'note';
  element.textContent = text;
  return element;
}

/** A PDF's bookmarks, then its own table of contents. */
function readingRows(): Row[] {
  const group = (key: string, title: string): Row => ({
    key,
    render(element) {
      element.classList.add('row-group');
      element.textContent = title;
    },
  });
  const pageRow = (key: string, title: string, index: number, level: number, marked: boolean): Row => ({
    key,
    render(element) {
      element.classList.toggle('selected', index === readingPage());
      element.style.paddingLeft = `calc(var(--edge) + ${level * 14}px)`;
      element.innerHTML = `${marked ? icon('bookmark', 13) : ''}<span class="label"></span><span class="page-number"></span>`;
      element.querySelector('.label')!.textContent = title;
      element.querySelector('.page-number')!.textContent = String(index + 1);
      element.title = title;
    },
    activate: () => goToPage(index),
    menu: marked
      ? event =>
          showMenu(
            [{ label: t('reading.removeBookmark', 'Remove Bookmark'), run: () => removeBookmark(index + 1) }],
            event.clientX,
            event.clientY,
          )
      : undefined,
  });
  const rows: Row[] = [];
  const marks = readingBookmarks();
  if (marks.length) {
    rows.push(group('bookmarks', t('reading.bookmarks', 'Bookmarks')));
    for (const mark of marks)
      rows.push(
        pageRow(
          `bookmark-${mark.page}`,
          mark.label || t('reading.page', 'Page %@', String(mark.page)),
          mark.page - 1,
          0,
          true,
        ),
      );
  }
  const highlights = [...readingHighlights()].sort(
    (a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0),
  );
  if (highlights.length) {
    rows.push(group('highlights', t('reading.highlights', 'Highlights')));
    for (const mark of highlights)
      rows.push({
        key: `highlight-${mark.id}`,
        render(element) {
          element.classList.add('highlight-row');
          element.innerHTML =
            '<span class="swatch"></span><span class="label"></span><span class="page-number"></span>';
          const excerpt = mark.text.split(/\s+/).join(' ').trim();
          const label = element.querySelector('.label')!;
          label.textContent = excerpt;
          // What the reader wrote leads the row, the passage follows it, muted.
          if (mark.comment) {
            const comment = document.createElement('span');
            comment.className = 'highlight-comment';
            comment.textContent = mark.comment.split(/\s+/).join(' ');
            const passage = document.createElement('span');
            passage.className = 'highlight-passage';
            passage.textContent = excerpt;
            label.replaceChildren(comment, ' ', passage);
          }
          element.classList.toggle('commented', !!mark.comment);
          element.querySelector('.page-number')!.textContent = String(mark.page);
          element.title = mark.comment ? `${excerpt}\n\n${mark.comment}` : excerpt;
        },
        activate: () => goToHighlight(mark),
        menu: event => highlightMenu(mark, event.clientX, event.clientY),
      });
  }
  const contents = readingContents();
  if (contents.length) {
    rows.push(group('contents', t('reading.contents', 'Contents')));
    contents.forEach((entry, at) =>
      rows.push(pageRow(`contents-${at}`, entry.title || '—', entry.index, entry.level, false)),
    );
  }
  return rows;
}

function outlineRows(): Row[] {
  const top = Math.min(...state.headings.map(heading => heading.level));
  return state.headings.map(heading => ({
    key: heading.id,
    render(element) {
      element.classList.toggle('selected', heading.from === state.currentHeading);
      element.classList.toggle('heading-top', heading.level === top);
      element.style.paddingLeft = `calc(var(--edge) + ${(heading.level - top) * 14}px)`;
      element.innerHTML = '<span class="label"></span>';
      const title = heading.title || t('analysis.untitled', 'Untitled heading');
      element.querySelector('.label')!.textContent = title;
      element.title = heading.title;
      // Each section's length at a glance, for word limits on an abstract or a chapter.
      if (heading.words !== undefined) {
        const words = document.createElement('span');
        words.className = 'section-words';
        words.textContent = heading.words.toLocaleString();
        element.append(words);
        element.title = `${title}\n${wordCount(heading.words)}`;
      }
    },
    activate() {
      lino()?.navigateHeading(heading.from, state.headingToken);
      lino()?.focusEditor();
    },
    // The section's own tools, run with the caret on its heading.
    menu(event) {
      const run = (command: string) => () => {
        if (!lino()?.navigateHeading(heading.from, state.headingToken)) return;
        void lino()?.command(command);
        lino()?.focusEditor();
      };
      showMenu(
        [
          { label: t('sections.toggleFold', 'Fold or Unfold Section'), run: run('toggle-fold') },
          { label: t('sections.moveUp', 'Move Section Up'), run: run('move-section-up'), rule: true },
          { label: t('sections.moveDown', 'Move Section Down'), run: run('move-section-down') },
          { label: t('sections.promote', 'Promote Section'), run: run('promote-section') },
          { label: t('sections.demote', 'Demote Section'), run: run('demote-section') },
          { label: t('sections.foldAll', 'Fold All Sections'), run: run('fold-all'), rule: true },
          { label: t('sections.unfoldAll', 'Unfold All Sections'), run: run('unfold-all') },
        ],
        event.clientX,
        event.clientY,
      );
    },
  }));
}

/** The document's open suggestions and comments, in document order. */
function reviewRows(): Row[] {
  const owner = state.document?.sessionId;
  return state.reviewItems.map(item => ({
    key: `review-${item.from}`,
    render(element) {
      element.classList.add('review-row', item.kind);
      element.innerHTML = '<span class="dot"></span><span class="label"></span>';
      const label = element.querySelector('.label')!;
      // A comment leads with what was written; an edit with the text it changes.
      if (item.kind === 'comment' && item.note) {
        const comment = document.createElement('span');
        comment.className = 'review-note';
        comment.textContent = item.note;
        const passage = document.createElement('span');
        passage.className = 'review-passage';
        passage.textContent = item.text;
        label.replaceChildren(comment, ' ', passage);
      } else label.textContent = item.text || item.label;
      element.title = [item.label, item.text, item.note].filter(Boolean).join('\n');
    },
    activate() {
      if (owner) lino()?.goToReview?.(owner, item.from);
    },
  }));
}

function tabButton(tab: InspectorTab, label: string, count: number | null): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'inspector-tab';
  const chosen = shownTab() === tab;
  button.classList.toggle('chosen', chosen);
  button.setAttribute('aria-pressed', String(chosen));
  button.textContent = label;
  if (count) {
    const badge = document.createElement('span');
    badge.className = 'count';
    badge.textContent = count.toLocaleString();
    button.append(badge);
  }
  button.addEventListener('click', () => showInspector(tab));
  return button;
}

export function renderInspector(): void {
  const shown = inspectorShown();
  document.body.classList.toggle('inspecting', shown);
  if (!shown) {
    element.replaceChildren();
    return;
  }
  const again = () => renderInspector();
  const header = document.createElement('header');
  header.className = 'inspector-header';
  const outline = readingShown()
    ? t('reading.bookmarks', 'Bookmarks')
    : projectShown() || projectComing()
      ? t('latex.structure', 'Structure')
      : t('writing.outline', 'Outline');
  header.append(tabButton('outline', outline, null));
  if (reviewsApply()) header.append(tabButton('review', t('review.menu', 'Review'), state.reviews));
  const close = document.createElement('button');
  close.className = 'icon-button';
  close.title = t('inspector.hide', 'Hide Inspector (%@)', '⌥⌘I');
  close.setAttribute('aria-label', close.title);
  close.innerHTML = icon('close', 14);
  close.addEventListener('click', toggleInspector);
  header.append(close);
  const body: HTMLElement[] = [parts.part('header', header)];
  /** A row to bring into view, when the reader has moved to another one. */
  let arrived: [RowList, number] | undefined;
  if (shownTab() === 'review') {
    const rows = reviewRows();
    lists.review.set(rows, rowHeight());
    body.push(
      rows.length
        ? lists.review.element
        : note(t('inspector.noReviews', 'No suggestions or comments in this document.')),
    );
  } else if (readingShown()) {
    const rows = readingRows();
    lists.reading.set(rows, rowHeight());
    body.push(
      rows.length
        ? lists.reading.element
        : note(
            t(
              'reading.empty',
              'No bookmarks or highlights yet. Press ⌘D to bookmark the page in view, or select text to highlight it.',
            ),
          ),
    );
  } else if (projectShown()) {
    body.push(structureFilter(again));
    const moved = structureMoved();
    const { rows, current } = structureRows();
    lists.structure.set(rows, rowHeight());
    body.push(rows.length ? lists.structure.element : note(structureEmpty()));
    if (moved && current >= 0) arrived = [lists.structure, current];
  } else {
    // The note's headings, then the notes that link to it.
    requestBacklinks();
    const links = backlinkRows();
    lists.outline.set([...outlineRows(), ...links], rowHeight());
    // Only once the editor has read them: a page just opened does not say it has none.
    if (!state.headings.length && state.headingToken)
      body.push(note(t('analysis.empty', 'No headings in this document.')));
    if (state.headings.length || links.length) body.push(lists.outline.element);
  }
  const away = Object.values(lists).filter(list => !list.element.isConnected);
  placeChildren(element, body);
  for (const list of away) list.returned();
  arrived?.[0].scrollToRow(arrived[1]);
}

/** Whether the editor should publish its headings: the Outline tab shows them. */
export const outlineWanted = (): boolean => inspectorShown() && shownTab() === 'outline' && !readingShown();

/** The cursor moved: the Structure tab marks the section it is now in. */
export function cursorMoved(): void {
  if (!inspectorShown() || shownTab() !== 'outline' || !projectShown() || !structureMoved()) return;
  const { rows, current } = structureRows();
  lists.structure.set(rows, rowHeight());
  if (current >= 0) lists.structure.scrollToRow(current);
}

/** The heading the outline last went to. Typing moves headings along without leaving the
 * section, and an outline scrolled elsewhere then stays there. */
let followed: string | undefined;
export function scrollToCurrentHeading(): void {
  if (!outlineWanted()) return;
  const index = state.headings.findIndex(heading => heading.from === state.currentHeading);
  const heading = state.headings[index]?.id;
  if (!heading || heading === followed) return;
  followed = heading;
  lists.outline.scrollToRow(index);
}
