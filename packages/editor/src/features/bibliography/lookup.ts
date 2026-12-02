import type { EntryLookup } from '@lino/protocol/generated/EntryLookup';
import type { LookupFailure } from '@lino/protocol/generated/LookupFailure';
import { t } from '../../localization/index.ts';
import { icon } from './icons.ts';

// Adding an entry by DOI or arXiv identifier: a row under the library's heading where the
// identifier is typed, then a preview of what doi.org sent, tidied by the host, before
// anything is written. An entry the library already has (same DOI) is shown instead of
// added again. Only Look Up goes online.

export interface LookupHost {
  /** Asks the host to look the identifier up; resolves with what it found. */
  lookUp(input: string): Promise<EntryLookup>;
  /** The entry with this DOI already in the library, if any. */
  existing(doi: string): { key: string; from: number } | undefined;
  /** Adds the entry's text, under another key when the library already uses this one. */
  add(text: string, key: string): void;
  show(position: number): void;
  readOnly(): boolean;
}

const FAILURES: Record<LookupFailure, () => string> = {
  'not-an-identifier': () => t('bibliography.notIdentifier'),
  'not-found': () => t('bibliography.lookupNotFound'),
  unreachable: () => t('bibliography.lookupUnreachable'),
  unreadable: () => t('bibliography.lookupUnreadable'),
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class LookupPanel {
  /** The button beside New Entry that opens the row. */
  readonly button = element('button', 'ot-library-lookup-button');
  readonly element = element('div', 'ot-library-lookup');
  private readonly input = element('input', 'ot-library-lookup-input');
  private readonly go = element('button', 'ot-library-lookup-go');
  private readonly close = element('button', 'ot-library-lookup-close');
  private readonly note = element('p', 'ot-library-lookup-note');
  private readonly result = element('div', 'ot-library-lookup-result');
  private readonly host: LookupHost;
  /** Only the latest look-up may show its answer. */
  private asked = 0;

  constructor(host: LookupHost) {
    this.host = host;
    this.element.hidden = true;
    this.button.type = 'button';
    this.button.innerHTML = icon('link', 15);
    this.button.append(element('span'));
    this.button.addEventListener('click', () => this.open());
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void this.lookUp();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.hide();
      }
    });
    this.go.type = 'button';
    this.go.addEventListener('click', () => void this.lookUp());
    this.close.type = 'button';
    this.close.innerHTML = icon('close', 14);
    this.close.addEventListener('click', () => this.hide());
    // One field: the identifier, then Look Up and close inside its outline.
    const row = element('div', 'ot-library-lookup-row');
    const mark = element('span', 'ot-library-lookup-mark');
    mark.innerHTML = icon('link', 15);
    row.addEventListener('mousedown', event => {
      if (event.target === row || mark.contains(event.target as Node)) {
        event.preventDefault();
        this.input.focus();
      }
    });
    row.append(mark, this.input, this.go, this.close);
    this.element.append(row, this.note, this.result);
    this.label();
  }
  label(): void {
    this.button.querySelector('span')!.textContent = t('bibliography.addByDoi');
    this.input.placeholder = t('bibliography.lookupPlaceholder');
    this.input.setAttribute('aria-label', t('bibliography.addByDoi'));
    this.go.textContent = t('bibliography.lookUp');
    this.close.title = t('bibliography.lookupClose');
    this.close.setAttribute('aria-label', t('bibliography.lookupClose'));
    this.note.textContent = t('bibliography.lookupPrivacy');
  }
  open(): void {
    if (this.host.readOnly()) return;
    this.element.hidden = false;
    this.input.focus();
    this.input.select();
  }
  hide(): void {
    this.asked++;
    this.element.hidden = true;
    this.input.value = '';
    this.result.replaceChildren();
  }
  private async lookUp(): Promise<void> {
    const input = this.input.value.trim();
    if (!input) return;
    const asked = ++this.asked;
    this.go.disabled = true;
    this.result.replaceChildren(element('p', 'ot-library-lookup-busy', t('bibliography.lookingUp')));
    let found: EntryLookup;
    try {
      found = await this.host.lookUp(input);
    } catch {
      found = { status: 'failed', reason: 'unreachable' };
    }
    if (asked !== this.asked) return;
    this.go.disabled = false;
    this.show(found);
  }
  private show(found: EntryLookup): void {
    if (found.status === 'failed') {
      this.result.replaceChildren(element('p', 'ot-library-lookup-failed', FAILURES[found.reason]()));
      return;
    }
    const preview = element('div', 'ot-library-lookup-preview');
    preview.append(element('div', 'ot-library-lookup-title', found.title || found.key));
    const byline = [found.author, found.year, found.doi].filter(Boolean).join(' · ');
    preview.append(element('div', 'ot-library-lookup-byline', byline));
    const actions = element('div', 'ot-library-lookup-actions');
    const have = this.host.existing(found.doi);
    if (have) {
      actions.append(element('span', 'ot-library-lookup-have', t('bibliography.alreadyHave', { key: have.key })));
      const show = element('button', 'ot-library-lookup-secondary', t('bibliography.show'));
      show.type = 'button';
      show.addEventListener('click', () => {
        this.host.show(have.from);
        this.hide();
      });
      actions.append(show);
    } else {
      const add = element('button', 'ot-library-lookup-add', t('bibliography.addEntry'));
      add.type = 'button';
      add.addEventListener('click', () => {
        if (this.host.readOnly()) return;
        this.host.add(found.text, found.key);
        this.hide();
      });
      actions.append(add);
      queueMicrotask(() => add.focus());
    }
    preview.append(actions);
    this.result.replaceChildren(preview);
  }
}
