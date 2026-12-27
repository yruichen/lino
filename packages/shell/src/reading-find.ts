import { findInPages, type FoundMatch, type PageText } from './pdf-find.ts';
import { searchBox } from './controls.ts';
import { t } from './i18n.ts';
import { icon, type IconName } from './icons.ts';

// Find in a PDF: a bar above the pages with the words to find, how many there are and
// which one is in view. Every page is searched, drawn or not; matches are framed on the
// pages and the view moves to each in turn.
const LIMIT = 2000;
const DELAY = 120;

/** What a search needs of the PDF view: its text, and where to draw and show matches. */
export interface FindTarget {
  pageTexts(): Promise<PageText[]>;
  setFound(found: FoundMatch[], current?: number): void;
  revealFound(match: FoundMatch): void;
}

export interface ReadingFind {
  readonly element: HTMLElement;
  /** Shows the bar with its words selected, starting from `selected` when given. */
  open(selected?: string): void;
  close(): void;
  /** Steps to the next match, or back. False when there is none to step to. */
  step(back: boolean): boolean;
  /** Searches again, for a new PDF in the same tab. */
  refresh(): void;
  readonly shown: boolean;
}

/**
 * @param pdf the view searched, or none while a PDF is loading.
 * @param page the page in view (from 0), where a new search starts.
 * @param closed returns the keyboard to the pages.
 */
export function readingFind(pdf: () => FindTarget | undefined, page: () => number, closed: () => void): ReadingFind {
  const element = document.createElement('div');
  element.className = 'reader-find';
  element.hidden = true;
  element.setAttribute('role', 'search');
  const input = document.createElement('input');
  const box = searchBox(input);
  input.placeholder = t('reading.find', 'Find in PDF');
  input.setAttribute('aria-label', input.placeholder);
  const count = document.createElement('output');
  count.setAttribute('aria-live', 'polite');
  const button = (label: string, glyph: IconName, run: () => void) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'icon-button';
    node.innerHTML = icon(glyph, 14);
    node.title = label;
    node.setAttribute('aria-label', label);
    // The words keep the keyboard while a button is pressed.
    node.addEventListener('mousedown', event => event.preventDefault());
    node.addEventListener('click', run);
    return node;
  };
  const previous = button(`${t('reading.findPrevious', 'Previous Match')} (⇧↩)`, 'chevronLeft', () => step(true));
  const next = button(`${t('reading.findNext', 'Next Match')} (↩)`, 'chevronRight', () => step(false));
  const close = button(t('reading.findClose', 'Close'), 'close', () => hide());
  element.append(box, count, previous, next, close);

  let matches: FoundMatch[] = [];
  let current = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the words changed since they were last searched. */
  let pending = false;
  /** The search under way; a newer one makes an older one's answer stale. */
  let generation = 0;

  const show = (state: 'idle' | 'searching' | 'done' | 'no-text') => {
    const query = input.value.trim();
    const none = state === 'done' && query && !matches.length;
    input.toggleAttribute('aria-invalid', !!none || state === 'no-text');
    previous.disabled = next.disabled = matches.length < 2;
    count.textContent =
      state === 'searching'
        ? t('reading.findSearching', 'Searching…')
        : state === 'no-text'
          ? t('reading.findNoText', 'This PDF has no text to search')
          : none
            ? t('reading.findNone', 'No matches')
            : matches.length
              ? matches.length >= LIMIT
                ? t('reading.findCountMore', '%d of more than %d', current + 1, LIMIT)
                : t('reading.findCount', '%d of %d', current + 1, matches.length)
              : '';
  };
  const draw = (reveal: boolean) => {
    const view = pdf();
    view?.setFound(matches, current);
    if (reveal && view && matches[current]) view.revealFound(matches[current]);
  };

  async function search(): Promise<void> {
    clearTimeout(timer);
    pending = false;
    const mine = ++generation;
    const view = pdf();
    const query = input.value.trim();
    if (!view || !query) {
      matches = [];
      current = -1;
      draw(false);
      show('idle');
      return;
    }
    show('searching');
    const pages = await view.pageTexts();
    if (mine !== generation) return;
    matches = findInPages(pages, query, LIMIT);
    // The first match from the page in view on, so the search starts where the reader is.
    const from = page();
    current = matches.length
      ? Math.max(
          0,
          matches.findIndex(match => match.index >= from),
        )
      : -1;
    draw(true);
    show(pages.length && pages.every(text => !text.text.trim()) ? 'no-text' : 'done');
  }

  function step(back: boolean): boolean {
    if (!matches.length) return false;
    current = (current + (back ? -1 : 1) + matches.length) % matches.length;
    draw(true);
    show('done');
    return true;
  }

  function hide(): void {
    if (element.hidden) return;
    element.hidden = true;
    generation++;
    clearTimeout(timer);
    matches = [];
    current = -1;
    pdf()?.setFound([]);
    closed();
  }

  input.addEventListener('input', () => {
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(() => void search(), DELAY);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(timer);
      // Enter on words typed but not yet searched searches them; after that it steps.
      if (pending) void search();
      else step(event.shiftKey);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      hide();
    }
  });

  return {
    element,
    open(selected) {
      const wasHidden = element.hidden;
      element.hidden = false;
      if (selected && selected.length <= 200 && !selected.includes('\n')) {
        input.value = selected.trim();
        void search();
      } else if (wasHidden && input.value.trim()) void search();
      input.focus();
      input.select();
    },
    close: hide,
    step,
    refresh() {
      if (!element.hidden) void search();
    },
    get shown() {
      return !element.hidden;
    },
  };
}
