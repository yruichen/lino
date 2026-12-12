// Export rendering of Pandoc citations: author–year text linked to a reference list, in
// the manner of Chicago author–date. No style engine: the common case only, and a
// document meant for a journal's style still goes through Pandoc.
import { citationKeys } from './syntax.ts';
import type { CitationEntry } from './citations.ts';

export interface CitationItem {
  prefix: string;
  key: string;
  /** `-@key`: the year alone, the author being named in the sentence. */
  suppress: boolean;
  suffix: string;
}

/** The items of a citation's text between its brackets, split on `;`. */
export function citationItems(text: string): CitationItem[] {
  const items: CitationItem[] = [];
  for (const part of text.split(';')) {
    const [found] = citationKeys(part);
    if (!found) continue;
    let prefix = part.slice(0, found.from);
    const suppress = prefix.endsWith('-');
    if (suppress) prefix = prefix.slice(0, -1);
    const suffix = part.slice(found.to).trim().replace(/^,\s*/, '');
    items.push({ prefix: prefix.trim(), key: found.key, suppress, suffix });
  }
  return items;
}

export interface References {
  /** The cited entries, in reference list order. */
  entries: CitationEntry[];
  /** Each cited key's author and year as the text shows them, `2020a` when two share both. */
  labels: Map<string, { author: string; year: string }>;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** The reference list of the keys cited, sorted by author, year and title. */
export function references(entries: readonly CitationEntry[], cited: Iterable<string>): References {
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  const used = new Map<string, CitationEntry>();
  for (const key of cited) {
    const entry = byKey.get(key);
    if (entry) used.set(key, entry);
  }
  const sortName = (entry: CitationEntry) => entry.names ?? entry.author ?? entry.title ?? entry.key;
  const list = [...used.values()].sort(
    (a, b) =>
      collator.compare(sortName(a), sortName(b)) ||
      collator.compare(a.year ?? '', b.year ?? '') ||
      collator.compare(a.title ?? '', b.title ?? '') ||
      collator.compare(a.key, b.key),
  );
  const labels = new Map<string, { author: string; year: string }>();
  // Works with the same author and year get letters, in list order.
  const groups = new Map<string, CitationEntry[]>();
  for (const entry of list) {
    const group = `${entry.author ?? entry.title ?? entry.key}\u0000${entry.year ?? ''}`;
    groups.set(group, [...(groups.get(group) ?? []), entry]);
  }
  for (const group of groups.values())
    group.forEach((entry, index) => {
      const letter = group.length > 1 && index < 26 ? String.fromCharCode(97 + index) : '';
      labels.set(entry.key, {
        author: entry.author ?? entry.title ?? entry.key,
        year: (entry.year ?? 'n.d.') + letter,
      });
    });
  return { entries: list, labels };
}

const escape = (value: string) =>
  value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** The id a reference list item carries, and a citation links to. */
export const referenceId = (key: string) => `ref-${key}`;

/** What a cross-reference key names, and where it links: `Figure 2`, `#fig:sun`. */
export type CrossLookup = (key: string) => { text: string; id: string } | undefined;

/**
 * A citation as export shows it: `(see Doe 2020, p. 4; Roe 2021)`. Keys with no entry
 * keep their key; a citation none of whose keys has one is left as written (null).
 * Cross-references in it read as what they name, and one made only of them takes no
 * parentheses: `Figure 1, Figure 2`.
 */
export function citationHTML(text: string, labels: References['labels'], cross?: CrossLookup): string | null {
  const items = citationItems(text);
  const named = items.map(item => cross?.(item.key));
  if (!items.some((item, index) => labels.has(item.key) || named[index])) return null;
  const parts = items.map((item, index) => {
    const label = labels.get(item.key),
      target = named[index];
    const cited = target
      ? `<a class="cross-reference" href="#${escape(target.id)}">${escape(target.text)}</a>`
      : label
        ? `<a class="citation" href="#${escape(referenceId(item.key))}">${escape(item.suppress ? label.year : `${label.author} ${label.year}`)}</a>`
        : `<span class="citation-missing">${escape(item.key)}?</span>`;
    return (
      [item.prefix && escape(item.prefix), cited].filter(Boolean).join(' ') +
      (item.suffix ? `, ${escape(item.suffix)}` : '')
    );
  });
  return named.every(Boolean) ? parts.join(', ') : `(${parts.join('; ')})`;
}

const end = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The reference list's items: `Doe, John, and Jane Roe. 2020. “On Things.” <em>J. X</em>.` */
export function referencesHTML(list: References): string {
  const items = list.entries.map(entry => {
    const label = list.labels.get(entry.key)!;
    const parts = [
      entry.names ?? entry.author,
      label.year,
      entry.title && `“${end(entry.title)}”`,
      entry.source && `<em>${escape(entry.source)}</em>`,
    ].filter((part): part is string => !!part);
    const html = parts
      .map((part, index) => {
        if (part.startsWith('<em>')) return `${part}.`;
        const text = index < 2 ? end(part) : part;
        return escape(text);
      })
      .join(' ');
    return `<li id="${escape(referenceId(entry.key))}">${html}</li>`;
  });
  return `<ul class="references">${items.join('')}</ul>`;
}
