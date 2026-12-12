// Reviewing a document's flashcards: one card at a time over the editor, the answer on
// Space, a rating on 1–4. Each rating writes the card's next review into the document.
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type Locale } from '../../localization/index.ts';
import { compositionState } from '../source-mode/state.ts';
import {
  daysBetween,
  flashcards,
  isDue,
  localDate,
  rate,
  ratings,
  reviewQueue,
  scheduleChange,
  type Flashcard,
  type Rating,
} from './model.ts';

interface Review {
  /** The cards to review, by where their source starts and which direction. */
  queue: readonly { from: number; side: number }[];
  index: number;
  revealed: boolean;
  reviewed: number;
  today: string;
}
const setReview = StateEffect.define<Review | null>();
const reviewState = StateField.define<Review | null>({
  create: () => null,
  update(review, transaction) {
    for (const effect of transaction.effects) if (effect.is(setReview)) review = effect.value;
    if (!review || !transaction.docChanged) return review;
    // Positions in an effect refer to the document before the transaction's own changes.
    return {
      ...review,
      queue: review.queue.map(item => ({ ...item, from: transaction.changes.mapPos(item.from, -1) })),
    };
  },
});

/** How many cards a document has and how many are due, kept per document version. */
const summaries = new WeakMap<object, { today: string; total: number; due: number }>();
export function flashcardSummary(state: EditorState, today = localDate()): { total: number; due: number } {
  const cached = summaries.get(state.doc);
  if (cached?.today === today) return cached;
  const cards = flashcards(state);
  const summary = { today, total: cards.length, due: cards.filter(card => isDue(card, today)).length };
  summaries.set(state.doc, summary);
  return summary;
}

function busy(view: EditorView): boolean {
  return view.composing || view.state.field(compositionState, false) === true;
}

function current(state: EditorState, review: Review): Flashcard | null {
  const item = review.queue[review.index];
  if (!item) return null;
  return flashcards(state).find(card => card.from === item.from && card.side === item.side) ?? null;
}

/** Starts a review of the document's due cards. With none due, says so and how to write one. */
export function reviewFlashcards(view: EditorView, today = localDate()): boolean {
  if (busy(view)) return false;
  const queue = view.state.readOnly ? [] : reviewQueue(flashcards(view.state), today);
  view.dispatch({
    effects: setReview.of({
      queue: queue.map(card => ({ from: card.from, side: card.side })),
      index: 0,
      revealed: false,
      reviewed: 0,
      today,
    }),
  });
  return true;
}

function closeReview(view: EditorView, select?: Flashcard): void {
  view.dispatch({
    effects: [setReview.of(null), ...(select ? [EditorView.scrollIntoView(select.from, { y: 'center' })] : [])],
    ...(select ? { selection: { anchor: select.from } } : {}),
  });
  view.focus();
}

function reveal(view: EditorView): void {
  const review = view.state.field(reviewState);
  if (review && current(view.state, review)) view.dispatch({ effects: setReview.of({ ...review, revealed: true }) });
}

/** Rates the card being reviewed and moves on; the document keeps when it comes back. */
export function rateCard(view: EditorView, rating: Rating): boolean {
  const review = view.state.field(reviewState);
  if (!review?.revealed || busy(view) || view.state.readOnly) return false;
  const card = current(view.state, review);
  if (!card) return false;
  const schedule = rate(card.schedule, rating, review.today);
  view.dispatch({
    changes: scheduleChange(card, schedule, review.today),
    effects: setReview.of({ ...review, index: review.index + 1, revealed: false, reviewed: review.reviewed + 1 }),
    userEvent: 'input.flashcard',
  });
  skipMissing(view);
  return true;
}

// A card edited away during the review is passed over rather than shown stale.
function skipMissing(view: EditorView): void {
  let review = view.state.field(reviewState);
  while (review && review.index < review.queue.length && !current(view.state, review))
    review = { ...review, index: review.index + 1 };
  if (review !== view.state.field(reviewState)) view.dispatch({ effects: setReview.of(review) });
}

/** When a rating would bring the card back, in the reader's language: "tomorrow", "in 3 days". */
export function whenLabel(locale: Locale, days: number): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (days < 30) return format.format(days, 'day');
  if (days < 365) return format.format(Math.round(days / 30), 'month');
  return format.format(Math.round(days / 365), 'year');
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A card's text with the given ranges marked: a cloze card's blank, or its answer. */
function cardText(className: string, text: string, marks: readonly (readonly [number, number])[] = []): HTMLElement {
  const node = element('div', className);
  let at = 0;
  for (const [from, to] of marks) {
    node.append(text.slice(at, from), element('mark', 'ot-review-cloze', text.slice(from, to)));
    at = to;
  }
  node.append(text.slice(at));
  return node;
}

function button(className: string, text: string, run: () => void): HTMLButtonElement {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', run);
  return node;
}

class ReviewOverlay {
  dom: HTMLElement | null = null;
  private drawn: Review | null = null;
  private locale: Locale | null = null;
  private readonly view: EditorView;
  constructor(view: EditorView) {
    this.view = view;
    this.sync();
  }
  update(update: ViewUpdate) {
    if (
      update.state.field(reviewState) !== update.startState.field(reviewState) ||
      update.state.facet(localeFacet) !== update.startState.facet(localeFacet)
    )
      this.sync();
  }
  destroy() {
    this.dom?.remove();
  }
  private sync() {
    const review = this.view.state.field(reviewState),
      locale = this.view.state.facet(localeFacet);
    if (review === this.drawn && locale === this.locale) return;
    this.drawn = review;
    this.locale = locale;
    if (!review) {
      this.dom?.remove();
      this.dom = null;
      return;
    }
    const opening = !this.dom;
    if (!this.dom) {
      this.dom = element('div', 'ot-review');
      this.dom.tabIndex = -1;
      this.dom.setAttribute('role', 'dialog');
      this.dom.setAttribute('aria-modal', 'true');
      this.dom.addEventListener('keydown', event => this.key(event));
      this.view.dom.appendChild(this.dom);
    }
    this.dom.setAttribute('aria-label', tFor(locale, 'review.title'));
    this.dom.replaceChildren(this.render(review, locale));
    if (opening || this.dom.contains(document.activeElement) || document.activeElement === document.body)
      (this.dom.querySelector<HTMLElement>('[data-default]') ?? this.dom).focus({ preventScroll: true });
  }
  private render(review: Review, locale: Locale): HTMLElement {
    const view = this.view,
      card = current(view.state, review),
      panel = element('div', 'ot-review-card');
    panel.append(button('ot-review-close', '×', () => closeReview(view)));
    panel.lastElementChild!.setAttribute('aria-label', tFor(locale, 'review.close'));
    if (!card) return this.renderDone(panel, review, locale);
    panel.append(
      element(
        'div',
        'ot-review-progress',
        tFor(locale, 'review.progress', { current: review.index + 1, total: review.queue.length }),
      ),
      // A cloze card's answer is its question filled in, so it takes the question's place.
      card.cloze && review.revealed
        ? cardText('ot-review-front', card.back, card.cloze.back)
        : cardText('ot-review-front', card.front, card.cloze?.front),
    );
    const actions = element('div', 'ot-review-actions');
    if (!review.revealed) {
      const show = button('ot-review-show', tFor(locale, 'review.show'), () => reveal(view));
      show.dataset.default = '';
      show.append(element('kbd', '', tFor(locale, 'review.space')));
      actions.append(show);
    } else {
      if (!card.cloze) panel.append(element('hr', 'ot-review-rule'), element('div', 'ot-review-back', card.back));
      ratings.forEach((rating, index) => {
        const next = rate(card.schedule, rating, review.today);
        const choice = button(`ot-review-rate ${rating}`, '', () => rateCard(view, rating));
        if (rating === 'good') choice.dataset.default = '';
        choice.append(
          element('span', 'ot-review-rating', tFor(locale, `review.${rating}`)),
          element('span', 'ot-review-when', whenLabel(locale, next.interval)),
          element('kbd', '', String(index + 1)),
        );
        actions.append(choice);
      });
    }
    panel.append(
      actions,
      button('ot-review-edit', tFor(locale, 'review.edit'), () => closeReview(view, card)),
    );
    return panel;
  }
  private renderDone(panel: HTMLElement, review: Review, locale: Locale): HTMLElement {
    const cards = flashcards(this.view.state);
    const locked = !review.reviewed && this.view.state.readOnly && cards.some(card => isDue(card, review.today));
    const title = !cards.length
      ? 'review.empty'
      : locked
        ? 'review.readOnly'
        : review.reviewed
          ? 'review.done'
          : 'review.none';
    panel.classList.add('done');
    panel.append(element('div', 'ot-review-title', tFor(locale, title)));
    if (review.reviewed)
      panel.append(element('p', 'ot-review-note', tFor(locale, 'review.count', { count: review.reviewed })));
    const next = cards
      .map(card => card.schedule?.due)
      .filter((due): due is string => !!due && due > review.today)
      .sort()[0];
    if (!cards.length) panel.append(element('p', 'ot-review-note', tFor(locale, 'review.emptyHint')));
    else if (locked) panel.append(element('p', 'ot-review-note', tFor(locale, 'review.readOnlyHint')));
    else if (next)
      panel.append(
        element(
          'p',
          'ot-review-note',
          tFor(locale, 'review.next', { when: whenLabel(locale, daysBetween(review.today, next)) }),
        ),
      );
    const done = button('ot-review-show', tFor(locale, 'review.close'), () => closeReview(this.view));
    done.dataset.default = '';
    const actions = element('div', 'ot-review-actions');
    actions.append(done);
    panel.append(actions);
    return panel;
  }
  private key(event: KeyboardEvent) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const review = this.view.state.field(reviewState);
    if (!review) return;
    if (event.key === 'Escape') closeReview(this.view);
    else if (!review.revealed && (event.key === ' ' || event.key === 'Enter') && current(this.view.state, review))
      reveal(this.view);
    else if (review.revealed && /^[1-4]$/.test(event.key)) rateCard(this.view, ratings[Number(event.key) - 1]);
    else if (review.revealed && (event.key === ' ' || event.key === 'Enter') && event.target === this.dom)
      rateCard(this.view, 'good');
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
}

export const flashcardReview = [reviewState, ViewPlugin.fromClass(ReviewOverlay)];

/** Whether a review is showing, for tests and for keeping other shortcuts out of its way. */
export function reviewing(state: EditorState): boolean {
  return !!state.field(reviewState, false);
}
