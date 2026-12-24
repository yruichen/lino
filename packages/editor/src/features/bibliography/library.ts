import { onLocaleChange, t } from '../../localization/index.ts';
import {
  authorLine,
  fieldOf,
  parseBibliography,
  plainValue,
  doiOf,
  normalDoi,
  sameWorks,
  searchable,
  yearOf,
  type BibEntry,
  type BibFile,
} from './parse.ts';
import {
  balanced,
  entryText,
  insertEntry,
  removeEntry,
  removeField,
  renameKey,
  setField,
  setType,
  uniqueKey,
  withKey,
  type Change,
} from './edits.ts';
import { NEW_ENTRY_TYPES, addableFields, missingRequired } from './types.ts';
import { fieldIcon, icon, type IconName } from './icons.ts';
import { LookupPanel } from './lookup.ts';
import type { EntryLookup } from '@lino/protocol/generated/EntryLookup';

/** What the library reads from and does to the document it shows. */
export interface LibraryHost {
  text(): string;
  readOnly(): boolean;
  /** The source's cursor: the entry around it, or the next one, is the one shown. */
  head(): number;
  select(position: number): void;
  /** One undoable edit of the source, optionally moving the cursor. */
  edit(changes: Change, select?: number): void;
  cite(key: string): void;
  showSource(position: number): void;
  /** Looks a DOI or arXiv identifier up through the host; without it there is no Add by DOI. */
  lookUp?(input: string): Promise<EntryLookup>;
}

type Column = 'key' | 'authors' | 'title' | 'year' | 'type';
const COLUMNS: Column[] = ['key', 'authors', 'title', 'year', 'type'];
const COLUMN_ICONS: Record<Column, IconName> = {
  key: 'key',
  authors: 'person',
  title: 'text',
  year: 'calendar',
  type: 'select',
};

interface Row {
  entry: BibEntry;
  index: number;
  key: string;
  authors: string;
  title: string;
  year: string;
  type: string;
  haystack: string;
}

/** Characters BibTeX ends a key at, or treats specially in one. */
const KEY = /^[^\s,{}"#%'()=\\]+$/;
const FIELD = /^[A-Za-z][\w:.-]*$/;
const ROW_HEIGHT = 34;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A value grows to show all its lines instead of scrolling inside the form. */
function fitHeight(value: HTMLTextAreaElement): void {
  value.style.height = 'auto';
  value.style.height = `${value.scrollHeight}px`;
}

function typeTag(type: string): HTMLElement {
  const tag = element('span', 'ot-library-tag', type);
  tag.dataset.type = type;
  return tag;
}

/** The entry around `position`, else the next one, else the last. */
function entryAt(entries: BibEntry[], position: number): BibEntry | undefined {
  return entries.find(entry => entry.to > position) ?? entries.at(-1);
}

/**
 * A BibTeX file as a library: entries in a table to search and sort, and the chosen
 * one's fields in a form. The form edits the source through the host, each change one
 * step to undo, so the file stays the one record and the source view shows it as is.
 */
export class Library {
  readonly element = element('div', 'ot-library');
  private readonly name = element('h1', 'ot-library-name');
  private readonly search = element('input', 'ot-library-search');
  private readonly count = element('span', 'ot-library-count');
  private readonly newButton = this.newEntryButton('ot-library-new-button', 'ot-library-new');
  private readonly newRow = this.newEntryButton('ot-library-new-row', 'ot-library-new-menu');
  private readonly notice = element('div', 'ot-library-notice');
  private readonly lookup: LookupPanel | undefined;
  private readonly header = element('div', 'ot-library-header');
  private readonly body = element('div', 'ot-library-rows');
  private readonly spacer = element('div', 'ot-library-spacer');
  private readonly empty = element('p', 'ot-library-empty');
  private readonly detail = element('section', 'ot-library-detail');
  private readonly table = element('div', 'ot-library-table');
  private readonly host: LibraryHost;
  private readonly stopLocale: () => void;
  private text: string | undefined;
  private file: BibFile = { entries: [], strings: new Map(), problems: [] };
  private rows: Row[] = [];
  private shown: Row[] = [];
  /** How many entries use each key, compared without case as BibTeX does. */
  private keys = new Map<string, number>();
  /** An entry that looks like the same work as another: same DOI, or same title. */
  private twins = new Map<BibEntry, BibEntry>();
  private sort: { column: Column; descending: boolean } | null = null;
  private terms: string[] = [];
  private selected: BibEntry | undefined;
  /** The entry the form shows, found again by its place and key after the text changes:
   * a field loses focus to commit after a click has already chosen another entry. */
  private formIndex = -1;
  private formKey = '';
  /** The form's entry text, key count and editability when it was drawn. */
  private drawn = '';
  /** Fields chosen to add that have no value yet. */
  private adding: string[] = [];
  private addingFor = -1;
  private focusAfter: string | undefined;
  /** Each field's value as the source has it, to tell when typing has changed it. */
  private originals = new WeakMap<HTMLElement, string>();
  private frame = 0;
  private reveal = false;
  private scale = 1;
  private visible = true;

  constructor(parent: HTMLElement, host: LibraryHost) {
    this.host = host;
    // A page heading and its tools over the table, as a database page reads.
    const top = element('div', 'ot-library-top');
    const heading = element('div', 'ot-library-heading');
    heading.append(this.name, this.count);
    const find = element('label', 'ot-library-find');
    find.innerHTML = icon('search', 15);
    find.append(this.search);
    const tools = element('div', 'ot-library-tools');
    const lookUp = host.lookUp?.bind(host);
    this.lookup = lookUp
      ? new LookupPanel({
          lookUp,
          existing: doi => this.withDoi(doi),
          add: (text, key) => this.addLookedUp(text, key),
          show: position => host.select(position),
          readOnly: () => host.readOnly(),
        })
      : undefined;
    tools.append(find, ...(this.lookup ? [this.lookup.button] : []), this.newButton);
    top.append(heading, tools);
    this.search.type = 'search';
    this.search.addEventListener('input', () => this.filter(this.search.value));
    this.search.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'Enter') {
        event.preventDefault();
        this.body.focus();
      } else if (event.key === 'Escape' && this.search.value) {
        event.preventDefault();
        this.search.value = '';
        this.filter('');
      }
    });

    const table = this.table;
    table.setAttribute('role', 'grid');
    this.header.setAttribute('role', 'row');
    this.body.tabIndex = 0;
    this.body.setAttribute('role', 'rowgroup');
    this.body.append(this.spacer, this.newRow, this.empty);
    this.body.addEventListener('scroll', () => this.schedule());
    this.body.addEventListener('keydown', event => this.tableKey(event));
    this.spacer.addEventListener('mousedown', event => {
      const row = this.rowOf(event.target);
      if (row) host.select(row.entry.from);
    });
    this.spacer.addEventListener('dblclick', event => {
      const row = this.rowOf(event.target);
      if (row) host.cite(row.key);
    });
    table.append(this.header, this.body);

    // The menus' undo and redo reach the editor from the form, which decides whether
    // they act on the field or on the document.
    this.detail.dataset.menuCommands = 'editor';
    this.notice.hidden = true;
    const list = element('div', 'ot-library-list');
    list.append(...(this.lookup ? [this.lookup.element] : []), this.notice, table);
    // The page is laid out by the pane's width, which the side panels change.
    const page = element('div', 'ot-library-page');
    page.append(top, list, this.detail);
    this.element.append(page);
    parent.append(this.element);
    new ResizeObserver(() => this.schedule()).observe(this.body);
    this.label();
    // A new interface language relabels the controls and draws the rest again.
    this.stopLocale = onLocaleChange(() => {
      this.label();
      this.drawn = '';
      this.schedule();
    });
  }
  private label(): void {
    this.lookup?.label();
    this.name.textContent = t('bibliography.library');
    this.search.placeholder = t('bibliography.search');
    this.search.setAttribute('aria-label', t('bibliography.search'));
    for (const button of [this.newButton, this.newRow]) {
      button.querySelector('span')!.textContent = t('bibliography.newEntry');
      const menu = button.querySelector('select')!;
      menu.options[0].text = t('bibliography.newEntry');
      menu.setAttribute('aria-label', t('bibliography.newEntry'));
    }
    this.table.setAttribute('aria-label', t('bibliography.library'));
  }
  /** A button that opens the list of entry types; choosing one adds an entry of it. The
   * list is the system's own menu, laid invisibly over the button. */
  private newEntryButton(className: string, menuClass: string): HTMLElement {
    const button = element('div', className);
    button.innerHTML = icon('plus', 15);
    button.append(element('span'));
    const menu = element('select', menuClass);
    menu.append(new Option('', '', true, true));
    menu.options[0].disabled = true;
    for (const type of NEW_ENTRY_TYPES) menu.append(new Option(type, type));
    menu.addEventListener('change', () => {
      const type = menu.value;
      menu.selectedIndex = 0;
      if (type) this.newEntry(type);
    });
    button.append(menu);
    return button;
  }
  destroy(): void {
    this.stopLocale();
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** The source changed; the next drawing reads it again. */
  changed(): void {
    this.text = undefined;
    this.schedule();
  }
  /** Draws on the next frame; `reveal` scrolls the chosen entry into view. */
  schedule(reveal = false): void {
    this.reveal ||= reveal;
    if (!this.frame && this.visible) this.frame = requestAnimationFrame(() => this.render());
  }
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.element.hidden = !visible;
    if (visible) this.schedule(true);
  }
  setScale(scale: number): void {
    this.scale = scale;
    this.element.style.setProperty('--ot-library-scale', String(scale));
    this.schedule(true);
  }
  focus(): void {
    if (this.frame) this.render();
    (this.shown.length ? this.body : this.search).focus();
  }
  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }
  /** Commits a field being typed in, before the text is saved or compiled. */
  settle(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.detail.contains(active)) this.commit(active);
  }
  /** Whether a field has typing not yet committed, which undo takes back first. */
  editingField(): boolean {
    const active = document.activeElement;
    return (
      (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
      this.originals.has(active) &&
      active.value !== this.originals.get(active)
    );
  }

  private read(): void {
    if (this.text !== undefined) return;
    this.text = this.host.text();
    this.file = parseBibliography(this.text);
    this.keys = new Map();
    for (const entry of this.file.entries) {
      const key = entry.key.toLowerCase();
      this.keys.set(key, (this.keys.get(key) ?? 0) + 1);
    }
    this.twins = sameWorks(this.file);
    this.rows = this.file.entries.map((entry, index) => {
      const field = (name: string) => plainValue(fieldOf(entry, name), this.file.strings);
      const row = {
        entry,
        index,
        key: entry.key,
        authors: authorLine(entry, this.file.strings),
        title: field('title'),
        year: yearOf(entry, this.file.strings),
        type: entry.type,
      };
      const words = [row.key, field('author') || field('editor'), row.title, row.year, row.type];
      words.push(field('journal'), field('booktitle'), field('publisher'), field('doi'), field('keywords'));
      return { ...row, haystack: searchable(words.join(' ')) };
    });
    this.arrange();
  }
  /** The rows that match the search, in the chosen order. */
  private arrange(): void {
    this.shown = this.rows.filter(row => this.terms.every(term => row.haystack.includes(term)));
    const sort = this.sort;
    if (sort) {
      const sign = sort.descending ? -1 : 1;
      this.shown.sort((a, b) => sign * collator.compare(a[sort.column], b[sort.column]) || a.index - b.index);
    }
  }
  private filter(query: string): void {
    this.terms = searchable(query).split(/\s+/).filter(Boolean);
    this.read();
    this.arrange();
    // The form follows the search: an entry it hides gives way to the first it shows.
    const selected = this.selected;
    if (this.shown.length && !this.shown.some(row => row.entry === selected))
      this.host.select(this.shown[0].entry.from);
    this.body.scrollTop = 0;
    this.schedule();
  }
  private sortBy(column: Column): void {
    this.sort =
      this.sort?.column === column ? { column, descending: !this.sort.descending } : { column, descending: false };
    this.arrange();
    this.schedule(true);
  }

  private render(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.visible) return;
    this.read();
    this.selected = entryAt(this.file.entries, this.host.head());
    this.newButton.hidden = this.newRow.hidden = this.host.readOnly();
    this.renderNotice();
    this.renderHeader();
    this.renderRows();
    this.renderDetail();
  }
  private renderNotice(): void {
    const total = this.rows.length;
    this.count.textContent =
      this.shown.length !== total
        ? t('bibliography.shown', { shown: this.shown.length, count: total })
        : total === 1
          ? t('bibliography.oneEntry')
          : t('bibliography.entries', { count: total });
    const problem = this.file.problems[0];
    this.notice.hidden = !problem;
    if (!problem) return;
    const show = element('button', '', t('bibliography.show'));
    show.addEventListener('click', () => this.host.showSource(problem.from));
    this.notice.innerHTML = icon('alert', 15);
    this.notice.append(element('span', '', t('bibliography.unreadable', { line: problem.line })), show);
  }
  private renderHeader(): void {
    this.header.replaceChildren(
      ...COLUMNS.map(column => {
        const cell = element('button', `ot-library-cell ${column}`);
        cell.innerHTML = icon(COLUMN_ICONS[column], 14);
        cell.append(element('span', '', t(`bibliography.${column}`)));
        cell.setAttribute('role', 'columnheader');
        const sorted = this.sort?.column === column;
        cell.setAttribute('aria-sort', !sorted ? 'none' : this.sort!.descending ? 'descending' : 'ascending');
        if (sorted) cell.dataset.sort = this.sort!.descending ? 'descending' : 'ascending';
        cell.addEventListener('click', () => this.sortBy(column));
        return cell;
      }),
    );
  }
  /** Only the rows in view and a few around them exist, so a long file stays quick. */
  private renderRows(): void {
    const height = Math.round(ROW_HEIGHT * this.scale);
    const index = this.shown.findIndex(row => row.entry === this.selected);
    if (this.reveal && index >= 0) {
      const top = index * height;
      const room = this.body.clientHeight - height;
      if (top < this.body.scrollTop) this.body.scrollTop = top;
      else if (top > this.body.scrollTop + room) this.body.scrollTop = top - Math.max(0, room);
    }
    this.reveal = false;
    this.spacer.style.height = `${this.shown.length * height}px`;
    this.empty.hidden = this.shown.length > 0;
    this.empty.textContent = this.rows.length ? t('bibliography.noMatch') : t('bibliography.empty');
    const first = Math.max(0, Math.floor(this.body.scrollTop / height) - 8);
    const last = Math.min(this.shown.length, Math.ceil((this.body.scrollTop + this.body.clientHeight) / height) + 8);
    const items: HTMLElement[] = [];
    for (let at = first; at < last; at++) {
      const row = this.shown[at];
      const item = element('div', 'ot-library-row');
      item.setAttribute('role', 'row');
      item.dataset.index = String(at);
      item.style.top = `${at * height}px`;
      item.style.height = `${height}px`;
      const chosen = row.entry === this.selected;
      item.classList.toggle('selected', chosen);
      item.setAttribute('aria-selected', String(chosen));
      if (chosen) item.id = 'ot-library-selected';
      for (const column of COLUMNS) {
        const cell = element('div', `ot-library-cell ${column}`, column === 'type' ? undefined : row[column]);
        cell.setAttribute('role', 'gridcell');
        if (column === 'key' && (this.keys.get(row.key.toLowerCase()) ?? 0) > 1) cell.classList.add('repeated');
        if (column === 'title' && this.twins.has(row.entry)) cell.classList.add('twin');
        // A type reads as a tag in its own colour, so kinds of work stand apart at a glance.
        if (column === 'type') cell.append(typeTag(row.type));
        item.append(cell);
      }
      items.push(item);
    }
    this.spacer.replaceChildren(...items);
    if (index >= first && index < last) this.body.setAttribute('aria-activedescendant', 'ot-library-selected');
    else this.body.removeAttribute('aria-activedescendant');
  }
  private rowOf(target: EventTarget | null): Row | undefined {
    const item = target instanceof Element ? target.closest<HTMLElement>('.ot-library-row') : null;
    return item ? this.shown[Number(item.dataset.index)] : undefined;
  }
  private tableKey(event: KeyboardEvent): void {
    const index = this.shown.findIndex(row => row.entry === this.selected);
    const page = Math.max(1, Math.floor(this.body.clientHeight / Math.round(ROW_HEIGHT * this.scale)) - 1);
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + page,
      PageUp: index - page,
      Home: 0,
      End: this.shown.length - 1,
    };
    if (event.key in moves && this.shown.length) {
      event.preventDefault();
      const next = this.shown[Math.max(0, Math.min(this.shown.length - 1, moves[event.key]))];
      this.host.select(next.entry.from);
      this.schedule(true);
    } else if (event.key === 'Enter' && this.selected) {
      event.preventDefault();
      this.host.cite(this.selected.key);
    } else if (
      // ⌘⌫ on a Mac; Ctrl+Backspace or Delete elsewhere.
      ((event.key === 'Backspace' && (event.metaKey || event.ctrlKey)) || event.key === 'Delete') &&
      this.selected &&
      !this.host.readOnly()
    ) {
      event.preventDefault();
      this.removeEntry(this.selected);
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      // Typing in the table starts a search.
      this.search.focus();
    }
  }

  /** The form for the chosen entry; drawn again only when that entry changes. */
  private renderDetail(): void {
    const entry = this.selected;
    const readOnly = this.host.readOnly();
    if (entry && this.addingFor !== entry.from) {
      this.adding = [];
      this.addingFor = entry.from;
    }
    const drawn = entry
      ? `${entry.from}\n${readOnly}\n${this.keys.get(entry.key.toLowerCase())}\n${this.twins.get(entry)?.from}\n${this.adding}\n${this.text!.slice(entry.from, entry.to)}`
      : `${readOnly}\n${this.rows.length}`;
    if (drawn === this.drawn && !this.focusAfter) return;
    this.drawn = drawn;
    // Focus and the caret stay in the field being edited while the form is replaced.
    const active = document.activeElement;
    const focused =
      this.focusAfter ??
      (active instanceof HTMLElement && this.detail.contains(active) ? active.dataset.field : undefined);
    const caret =
      active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
        ? [active.selectionStart ?? 0, active.selectionEnd ?? 0]
        : undefined;
    const selectAll = this.focusAfter !== undefined;
    this.focusAfter = undefined;
    this.formIndex = entry ? this.file.entries.indexOf(entry) : -1;
    this.formKey = entry?.key ?? '';
    if (!entry) {
      this.detail.replaceChildren(element('p', 'ot-library-placeholder', t('bibliography.noSelection')));
      return;
    }
    this.detail.replaceChildren(...this.form(entry, readOnly));
    for (const value of this.detail.querySelectorAll('textarea')) fitHeight(value);
    const target = focused ? this.detail.querySelector<HTMLElement>(`[data-field="${CSS.escape(focused)}"]`) : null;
    if (!target) return;
    target.focus();
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      if (selectAll) target.select();
      else if (caret) target.setSelectionRange(caret[0], caret[1]);
    }
  }
  private form(entry: BibEntry, readOnly: boolean): HTMLElement[] {
    // Actions sit quietly at the top, with Cite the one coloured button.
    const actions = element('div', 'ot-library-actions');
    const action = (name: IconName, label: string, run: (current: BibEntry) => void, writes = true) => {
      const button = element('button', 'ot-library-icon');
      button.innerHTML = icon(name, 16);
      button.title = label;
      button.setAttribute('aria-label', label);
      button.disabled = writes && readOnly;
      button.addEventListener('click', () => this.withForm(run));
      return button;
    };
    const cite = action('quote', t('bibliography.cite'), current => this.host.cite(current.key), false);
    cite.className = 'ot-library-cite';
    cite.title = t('bibliography.citeHint');
    cite.append(element('span', '', t('bibliography.cite')));
    actions.append(
      action('code', t('bibliography.showSource'), current => this.host.showSource(current.from), false),
      action('copy', t('bibliography.duplicate'), current => this.duplicate(current)),
      action('trash', t('bibliography.delete'), current => this.removeEntry(current)),
      cite,
    );

    // The entry as a reader knows it: its title, then who and when.
    const title = plainValue(fieldOf(entry, 'title'), this.file.strings);
    const heading = element('h2', 'ot-library-title', title || entry.key);
    const byline = element(
      'p',
      'ot-library-byline',
      [authorLine(entry, this.file.strings), yearOf(entry, this.file.strings)].filter(Boolean).join(' · '),
    );

    const messages = element('div', 'ot-library-messages');
    const callout = (className: string, text: string) => {
      const item = element('p', className);
      item.innerHTML = icon('alert', 15);
      item.append(element('span', '', text));
      return item;
    };
    const missing = missingRequired(entry);
    if (missing.length) messages.append(callout('warning', t('bibliography.missing', { fields: missing.join(', ') })));
    if ((this.keys.get(entry.key.toLowerCase()) ?? 0) > 1)
      messages.append(callout('warning', t('bibliography.keyRepeated')));
    const twin = this.twins.get(entry);
    if (twin) {
      const note = callout('warning', t('bibliography.sameWork', { key: twin.key }));
      const show = element('button', 'ot-library-link', t('bibliography.show'));
      show.addEventListener('click', () => this.host.select(twin.from));
      note.append(show);
      messages.append(note);
    }
    const error = callout('error', '');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    messages.append(error);

    // Properties, one a row: a name with its icon, then the value, which looks like text
    // until it is pointed at or edited.
    const fields = element('div', 'ot-library-fields');
    const property = (iconName: IconName, name: string, value: HTMLElement, remove?: HTMLElement) => {
      const row = element('div', 'ot-library-property');
      const label = element('label');
      label.innerHTML = icon(iconName, 15);
      label.append(element('span', '', name));
      if (value.id) label.htmlFor = value.id;
      row.append(label, value, remove ?? element('span'));
      fields.append(row);
    };
    const key = element('input', 'ot-library-key');
    key.id = 'ot-library-field-key';
    key.value = entry.key;
    key.dataset.field = '@key';
    key.readOnly = readOnly;
    key.spellcheck = false;
    this.editable(key, entry.key);
    property('key', t('bibliography.key'), key);
    const type = element('select', 'ot-library-type');
    type.id = 'ot-library-field-type';
    type.dataset.field = '@type';
    type.dataset.type = entry.type;
    type.disabled = readOnly;
    for (const name of new Set([entry.type, ...NEW_ENTRY_TYPES]))
      type.append(new Option(name, name, false, name === entry.type));
    type.addEventListener('change', () => this.withForm(current => this.host.edit(setType(current, type.value))));
    const typeCell = element('div', 'ot-library-type-cell');
    typeCell.append(type);
    property('select', t('bibliography.type'), typeCell);
    const names = [
      ...entry.fields.map(field => field.name),
      ...missing.map(requirement => requirement.split('/')[0]),
      ...this.adding,
    ];
    for (const name of new Set(names)) {
      const field = fieldOf(entry, name);
      const value = element('textarea');
      value.id = `ot-library-field-${name}`;
      value.dataset.field = name;
      value.value = field?.raw ?? '';
      value.readOnly = readOnly;
      value.spellcheck = false;
      value.rows = 1;
      if (!field) value.placeholder = t('bibliography.required');
      value.addEventListener('input', () => fitHeight(value));
      this.editable(value, field?.raw ?? '');
      const remove = element('button', 'ot-library-remove');
      remove.innerHTML = icon('close', 14);
      remove.title = t('bibliography.removeField', { field: name });
      remove.setAttribute('aria-label', remove.title);
      remove.disabled = readOnly;
      remove.addEventListener('click', () =>
        this.withForm(current => {
          const present = fieldOf(current, name);
          if (present) this.host.edit(removeField(this.text!, present));
          else {
            this.adding = this.adding.filter(item => item !== name);
            this.drawn = '';
            this.schedule();
          }
        }),
      );
      if (!field && !this.adding.includes(name)) remove.style.visibility = 'hidden';
      property(fieldIcon(name), name, value, remove);
    }

    const add = element('label', 'ot-library-add');
    add.innerHTML = icon('plus', 15);
    add.hidden = readOnly;
    const input = element('input');
    input.placeholder = t('bibliography.addField');
    input.setAttribute('aria-label', t('bibliography.addField'));
    input.readOnly = readOnly;
    input.spellcheck = false;
    const choices = element('datalist');
    choices.id = 'ot-library-addable';
    for (const name of addableFields(entry)) choices.append(new Option(name));
    input.setAttribute('list', choices.id);
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      const name = input.value.trim().toLowerCase();
      if (!FIELD.test(name)) return;
      if (!fieldOf(entry, name) && !this.adding.includes(name)) this.adding.push(name);
      this.focusAfter = name;
      this.drawn = '';
      this.schedule();
    });
    add.append(input, choices);
    return [actions, heading, byline, messages, fields, add];
  }
  /** Commits a key or value on Enter or when it loses focus, and Escape puts it back. */
  private editable(input: HTMLInputElement | HTMLTextAreaElement, original: string): void {
    this.originals.set(input, original);
    (input as HTMLElement).addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        input.value = original;
        this.showError(undefined);
      } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        this.commit(input);
      }
    });
    input.addEventListener('blur', () => {
      if (input.isConnected) this.commit(input);
    });
  }
  /** Runs `action` on the form's entry as the source now has it. */
  private withForm(action: (entry: BibEntry) => void): void {
    this.read();
    const at = this.file.entries[this.formIndex];
    const entry = at?.key === this.formKey ? at : this.file.entries.find(item => item.key === this.formKey);
    if (entry) action(entry);
  }
  private commit(input: HTMLElement): void {
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
    const name = input.dataset.field;
    if (!name || input.readOnly) return;
    this.withForm(entry => this.commitValue(entry, name, input));
  }
  private commitValue(entry: BibEntry, name: string, input: HTMLInputElement | HTMLTextAreaElement): void {
    const value = input.value;
    if (name === '@key') {
      if (value === entry.key) return this.showError(undefined);
      if (!KEY.test(value)) return this.showError(t('bibliography.keyInvalid'), input);
      const lower = value.toLowerCase();
      if (lower !== entry.key.toLowerCase() && this.keys.has(lower))
        return this.showError(t('bibliography.keyTaken'), input);
      this.showError(undefined);
      this.formKey = value;
      this.host.edit(renameKey(entry, value));
      return;
    }
    const field = fieldOf(entry, name);
    if (value === (field?.raw ?? '')) return this.showError(undefined);
    if (!balanced(value)) return this.showError(t('bibliography.unbalanced'), input);
    this.showError(undefined);
    this.adding = this.adding.filter(item => item !== name);
    this.host.edit(setField(this.text!, entry, name, value, new Set(this.file.strings.keys())));
  }
  private showError(message: string | undefined, input?: HTMLElement): void {
    const error = this.detail.querySelector<HTMLElement>('.ot-library-messages .error');
    for (const invalid of this.detail.querySelectorAll('[aria-invalid]')) invalid.removeAttribute('aria-invalid');
    if (!error) return;
    error.hidden = !message;
    error.querySelector('span')!.textContent = message ?? '';
    input?.setAttribute('aria-invalid', 'true');
  }

  /** Opens Add by DOI, when the host can look entries up. */
  openLookup(): boolean {
    if (!this.lookup || this.host.readOnly()) return false;
    this.lookup.open();
    return true;
  }
  /** The entry that has this DOI, compared as `doiOf` does. */
  private withDoi(doi: string): BibEntry | undefined {
    this.read();
    const wanted = normalDoi(doi);
    return this.file.entries.find(entry => doiOf(entry, this.file.strings) === wanted);
  }
  /** An entry found by DOI, added at the end under a key no other entry uses. */
  private addLookedUp(text: string, key: string): void {
    if (this.host.readOnly()) return;
    this.read();
    const taken = new Set(this.file.entries.map(entry => entry.key.toLowerCase()));
    const unique = uniqueKey(key.toLowerCase(), taken);
    const entry = unique === key ? text : text.replace(`{${key},`, `{${unique},`);
    const { change, at } = insertEntry(this.text!, entry);
    this.clearSearch();
    this.host.edit(change, at);
    this.schedule(true);
  }
  private taken(): Set<string> {
    return new Set(this.file.entries.map(entry => entry.key));
  }
  private newEntry(type: string): void {
    if (this.host.readOnly()) return;
    this.read();
    const key = uniqueKey('newentry', this.taken());
    const { change, at } = insertEntry(this.text!, entryText(type, key, []));
    this.clearSearch();
    this.focusAfter = '@key';
    this.host.edit(change, at);
    this.schedule(true);
  }
  private duplicate(entry: BibEntry): void {
    this.read();
    const key = uniqueKey(entry.key, this.taken());
    const { change, at } = insertEntry(this.text!, withKey(this.text!, entry, key), entry.to);
    this.clearSearch();
    this.focusAfter = '@key';
    this.host.edit(change, at);
    this.schedule(true);
  }
  private removeEntry(entry: BibEntry): void {
    this.read();
    this.host.edit(removeEntry(this.text!, entry));
    this.body.focus();
    this.schedule(true);
  }
  private clearSearch(): void {
    if (!this.terms.length) return;
    this.search.value = '';
    this.terms = [];
  }
}
