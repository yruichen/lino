// The selected paper beside the list: what can be done with it, its details, which are edited
// where they stand, its tags and collections, and its highlights. A detail is kept when the
// keyboard leaves it or Return is pressed; Escape puts back what was there. The host decides
// whether it is kept, and the list it sends back shows what is.
import type { HighlightRow } from '@lino/protocol/generated/HighlightRow';
import type { PaperRow } from '@lino/protocol/generated/PaperRow';
import type { ReadingStatus } from '@lino/protocol/generated/ReadingStatus';
import { showMenu } from './context.ts';
import { textButton } from './controls.ts';
import { dragsQuotation, highlightMenu, highlightsOf, openHighlight, passage } from './highlights.ts';
import { t } from './i18n.ts';
import { icon } from './icons.ts';
import {
  attachPdf,
  citePaper,
  copyPaperKey,
  listedCollections,
  lookupFailure,
  lookupOf,
  lookUpPaper,
  noteLabel,
  openPaper,
  openPaperNote,
  openPaperPage,
  paperOf,
  paperTitle,
  placePaper,
  removePaper,
  setPaperStatus,
  tagPaper,
} from './papers.ts';
import { KeptParts, placeChildren } from './place.ts';
import { post, values } from './state.ts';

export function text(tag: string, className: string, content: string): HTMLElement {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.textContent = content;
  return made;
}

/** A day in the interface language, with its year when that is another. */
export function dayOf(seconds: number | null): string {
  if (!seconds) return '';
  const day = new Date(seconds * 1000);
  const year = day.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  const language = values()?.language;
  return day.toLocaleDateString(language && language !== 'system' ? language : undefined, {
    month: 'short',
    day: 'numeric',
    year,
  });
}

/** The details that are edited, as they read. A paper without a title goes by its key. */
const details = {
  title: paperTitle,
  authors: (paper: PaperRow) => paper.authors,
  year: (paper: PaperRow) => paper.year,
  source: (paper: PaperRow) => paper.source,
  identifier: (paper: PaperRow) => paper.identifier,
  key: (paper: PaperRow) => paper.key,
};

/** The page of one paper, whose parts stay in place from one redraw to the next. */
class PaperPage {
  readonly element = document.createElement('div');
  private readonly parts = new KeptParts();
  private readonly tags = document.createElement('div');
  private readonly collections = document.createElement('div');
  private readonly tagField = document.createElement('input');
  readonly id: number;
  private readonly collectWith: (paper: number) => void;

  /** `collectWith` names a new collection to put the paper in. */
  constructor(id: number, collectWith: (paper: number) => void) {
    this.id = id;
    this.collectWith = collectWith;
    this.element.className = 'library-detail';
    this.tags.className = this.collections.className = 'library-chips';
    this.tagField.className = 'library-tag-field';
    this.tagField.spellcheck = false;
    const add = () => {
      const tag = this.tagField.value.normalize('NFC').trim();
      this.tagField.value = '';
      const tags = paperOf(this.id)?.tags;
      if (tag && tags && !tags.includes(tag)) tagPaper(this.id, [...tags, tag]);
    };
    this.tagField.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === ',') {
        event.preventDefault();
        add();
      } else if (event.key === 'Escape') {
        this.tagField.value = '';
        this.tagField.blur();
      } else if (event.key === 'Backspace' && !this.tagField.value)
        tagPaper(this.id, (paperOf(this.id)?.tags ?? []).slice(0, -1));
    });
    this.tagField.addEventListener('blur', add);
  }

  draw(paper: PaperRow): HTMLElement {
    const part = (name: string, made: HTMLElement) => this.parts.part(name, made);
    const row = (name: string, label: string, value: HTMLElement) => {
      const made = document.createElement('div');
      made.className = 'library-field';
      made.append(text('span', 'name', label), value);
      return part(name, made);
    };
    this.drawTags(paper);
    this.drawCollections(paper);
    const marked = highlightsOf(paper.id);
    placeChildren(this.element, [
      part('title', this.field('title', t('library.columnTitle', 'Title'), 'h2')),
      part('actions', this.actions(paper)),
      ...(paper.path ? [row('status', t('library.columnStatus', 'Status'), statusChoice(paper))] : []),
      row('authors', t('library.authors', 'Authors'), this.authors()),
      row('year', t('library.columnYear', 'Year'), this.field('year', t('library.columnYear', 'Year'))),
      row(
        'source',
        t('library.publishedIn', 'Published In'),
        this.field('source', t('library.publishedIn', 'Published In')),
      ),
      row('identifier', t('library.identifier', 'DOI or arXiv'), this.identifier(paper)),
      row('key', t('library.columnKey', 'Key'), this.key(paper)),
      this.lasting('tags', t('library.tags', 'Tags'), this.tags),
      this.lasting('collections', t('library.collections', 'Collections'), this.collections),
      ...(paper.read ? [row('read', t('library.lastRead', 'Last Read'), text('span', 'value', reached(paper)))] : []),
      row('added', t('library.columnAdded', 'Added'), text('span', 'value', dayOf(paper.added))),
      ...(marked.length ? [part('marked', text('h3', '', t('library.highlights', 'Highlights')))] : []),
      ...marked.map(mark => part(`mark-${mark.id}`, markedPassage(mark))),
      part('remove', removal(this.id)),
    ]);
    return this.element;
  }

  /** A row whose value redraws itself. */
  private lasting(name: string, label: string, value: HTMLElement): HTMLElement {
    const made = value.parentElement ?? document.createElement('div');
    if (!value.parentElement) {
      made.className = 'library-field';
      made.dataset.field = name;
      made.append(text('span', 'name', ''), value);
    }
    made.querySelector('.name')!.textContent = label;
    return made;
  }

  private actions(paper: PaperRow): HTMLElement {
    const { id, path, key } = paper;
    const row = document.createElement('div');
    row.className = 'library-actions';
    // What the buttons act on, so they are made again when it changes.
    row.dataset.paper = `${key} ${path ?? ''}`;
    row.append(
      ...(path
        ? [
            textButton(t('reading.open', 'Open'), () => openPaper(paper)),
            textButton(noteLabel(paper), () => openPaperNote(path)),
          ]
        : [textButton(t('library.addPdf', 'Add PDF…'), () => attachPdf(id))]),
      textButton(t('reading.cite', 'Cite'), () => citePaper(key)),
    );
    return row;
  }

  /** A detail, edited where it stands. An empty one invites its value. */
  private field(detail: keyof typeof details, label: string, tag = 'span'): HTMLElement {
    const field = document.createElement(tag);
    field.className = 'value editable';
    field.setAttribute('contenteditable', 'plaintext-only');
    field.setAttribute('role', 'textbox');
    field.setAttribute('aria-label', label);
    field.dataset.detail = detail;
    field.dataset.hint = t('navigation.add', 'Add');
    field.spellcheck = false;
    // Asked for each time: the field outlasts the redraw after an edit.
    const kept = () => {
      const paper = paperOf(this.id);
      return (paper && details[detail](paper)) ?? '';
    };
    field.textContent = kept();
    field.addEventListener('keydown', event => {
      // Return ends typing Chinese or Japanese characters before it ends the field.
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') field.textContent = kept();
      field.blur();
    });
    field.addEventListener('blur', () => {
      const now = (field.textContent ?? '').replace(/\s+/g, ' ').trim().normalize('NFC');
      field.scrollLeft = 0;
      if (now !== kept()) post({ kind: 'paper-edit', id: this.id, detail, value: now });
      // An emptied field may keep a line break, and would then not show its hint.
      if (field.textContent !== now) field.textContent = now;
    });
    return field;
  }

  private authors(): HTMLElement {
    const field = this.field('authors', t('library.authors', 'Authors'));
    field.title = t(
      'library.authorsHint',
      'Family name first, with a semicolon between authors: Knuth, Donald; Lamport, Leslie',
    );
    return field;
  }

  private identifier(paper: PaperRow): HTMLElement {
    const { id, identifier } = paper;
    const value = document.createElement('div');
    value.append(this.field('identifier', t('library.identifier', 'DOI or arXiv')));
    if (!identifier) return value;
    const state = lookupOf(id);
    const links = document.createElement('div');
    links.className = 'library-links';
    links.append(
      link(t('library.openPage', 'Open in Browser'), () => openPaperPage(identifier)),
      state === 'waiting'
        ? text('span', 'said', t('library.lookingUp', 'Looking up…'))
        : link(t('library.lookUp', 'Look Up Details'), () => lookUpPaper(id)),
    );
    if (state && state !== 'waiting') links.append(text('span', 'said', lookupFailure(state)));
    value.append(links);
    return value;
  }

  private key(paper: PaperRow): HTMLElement {
    const { key } = paper;
    const value = document.createElement('div');
    const links = document.createElement('div');
    links.className = 'library-links';
    links.append(link(t('reading.copyKey', 'Copy Key'), () => copyPaperKey(key)));
    value.append(this.field('key', t('library.columnKey', 'Key')), links);
    return value;
  }

  private drawTags(paper: PaperRow): void {
    this.tagField.placeholder = t('library.addTag', 'Add Tag');
    this.tagField.setAttribute('aria-label', this.tagField.placeholder);
    placeChildren(this.tags, [
      ...paper.tags.map(tag =>
        this.parts.part(
          `tag-${tag}`,
          chip(tag, () =>
            tagPaper(
              this.id,
              (paperOf(this.id)?.tags ?? []).filter(other => other !== tag),
            ),
          ),
        ),
      ),
      this.tagField,
    ]);
  }

  private drawCollections(paper: PaperRow): void {
    const inside = listedCollections().filter(collection => paper.collections.includes(collection.id));
    const add = link(t('library.addToCollection', 'Add to Collection'), () => {
      const now = paperOf(this.id)?.collections ?? [];
      const others = listedCollections().filter(collection => !now.includes(collection.id));
      const { left, bottom } = this.collections.lastElementChild!.getBoundingClientRect();
      showMenu(
        [
          ...others.map(({ id, name }) => ({ label: name, run: () => placePaper(this.id, id, true) })),
          { label: t('library.newCollection', 'New Collection…'), run: () => this.collectWith(this.id), rule: true },
        ],
        left,
        bottom + 4,
      );
    });
    placeChildren(this.collections, [
      ...inside.map(({ id, name }) =>
        this.parts.part(
          `in-${id}`,
          chip(name, () => placePaper(this.id, id, false)),
        ),
      ),
      this.parts.part('collect', add),
    ]);
  }
}

let page: PaperPage | undefined;
export function paperDetails(paper: PaperRow, collectWith: (paper: number) => void): HTMLElement {
  if (page?.id !== paper.id) page = new PaperPage(paper.id, collectWith);
  return page.draw(paper);
}

function link(label: string, run: () => void): HTMLButtonElement {
  const made = document.createElement('button');
  made.className = 'link-button';
  made.textContent = label;
  made.addEventListener('click', run);
  return made;
}

/** A word the paper is filed under, and the button that takes it away. */
function chip(name: string, remove: () => void): HTMLElement {
  const made = text('span', 'library-chip', '');
  const button = document.createElement('button');
  const label = t('library.takeOut', 'Remove %@', name);
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon('close', 11);
  button.addEventListener('click', remove);
  made.append(text('span', 'label', name), button);
  return made;
}

/** When it was last read, and where reading stopped. */
const reached = (paper: PaperRow): string =>
  [dayOf(paper.read), paper.page === null ? '' : t('reading.page', 'Page %@', paper.page)].filter(Boolean).join(', ');

/** To Read and Finished, as two buttons that press in; pressing one again clears it. */
function statusChoice(paper: PaperRow): HTMLElement {
  const choice = document.createElement('div');
  choice.className = 'library-status';
  for (const [status, label] of [
    ['to-read', t('reading.toRead', 'To Read')],
    ['finished', t('reading.finished', 'Finished')],
  ] as [ReadingStatus, string][]) {
    const chosen = paper.status === status;
    const option = textButton(label, () => setPaperStatus(paper.id, chosen ? null : status), 'small');
    option.dataset.status = status;
    option.setAttribute('aria-pressed', String(chosen));
    choice.append(option);
  }
  return choice;
}

/** A highlight under its paper's details: a click opens the PDF there. */
function markedPassage(row: HighlightRow): HTMLElement {
  const made = document.createElement('button');
  made.className = 'library-passage';
  made.addEventListener('click', () => openHighlight(row));
  made.append(text('span', 'passage', passage(row)), text('span', 'count', t('reading.page', 'Page %@', row.page)));
  if (row.comment) made.append(text('span', 'comment', row.comment));
  dragsQuotation(made, row);
  made.addEventListener('contextmenu', event => {
    event.preventDefault();
    showMenu(highlightMenu(row), event.clientX, event.clientY);
  });
  return made;
}

function removal(id: number): HTMLElement {
  const made = document.createElement('div');
  made.className = 'library-removal';
  made.append(
    link(t('library.removePaper', 'Remove from Library…'), () => {
      const paper = paperOf(id);
      if (paper) removePaper(paper);
    }),
  );
  return made;
}
