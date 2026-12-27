// Every passage marked in the folder's PDFs, which the Papers window gathers in one list,
// paper by paper and page by page. Copied or dragged into a document, a highlight goes in
// as a quotation with its citation, written for that kind of document.
import type { HighlightList } from '@lino/protocol/generated/HighlightList';
import type { HighlightRow } from '@lino/protocol/generated/HighlightRow';
import type { MenuItem } from './context.ts';
import { t } from './i18n.ts';
import { found, paperTitle } from './papers.ts';
import { post, state } from './state.ts';

/** Undefined until the host has gathered them; null when there is no folder. */
let list: HighlightList | null | undefined;
let listedRoot: string | null | undefined;
let requested = false;
let redraw: () => void = () => {};

/** The window is drawn: gathers the highlights when they have not been, or the folder changed. */
export function highlightsDrawn(again: () => void): void {
  redraw = again;
  if (listedRoot !== state.root) {
    listedRoot = state.root;
    list = undefined;
    requested = false;
  }
  if (!requested) {
    requested = true;
    post({ kind: 'paper-highlights' });
  }
}

/** Gathers them again the next time the window is drawn. */
export function relistHighlights(): void {
  requested = false;
}

export function highlightList(next: HighlightList | null): void {
  list = next;
  redraw();
}

export const listedHighlights = (): HighlightList | null | undefined => list;

/** The highlights that match `query`: in the passage, its comment or its paper. */
export const highlightsMatching = (query: string): HighlightRow[] =>
  (list?.highlights ?? []).filter(row =>
    found(query, [
      row.text,
      row.comment,
      row.name,
      row.entry?.title,
      row.entry?.author,
      row.entry?.year,
      row.entry?.key,
    ]),
  );

export const highlightsOf = (path: string): HighlightRow[] => (list?.highlights ?? []).filter(row => row.path === path);

export const passage = (row: HighlightRow): string => row.text.replace(/\s+/g, ' ').trim();

/** The highlight as a quotation for a kind of document, cited when the paper is in My References. */
export function quotation(row: HighlightRow, kind: string | undefined): string {
  const text = passage(row);
  const key = row.entry?.key;
  if (kind === 'latex')
    return key ? `\`\`${text}'' \\cite[p.~${row.page}]{${key}}` : `\`\`${text}'' (${paperTitle(row)}, p.~${row.page})`;
  return key ? `“${text}” [@${key}, p. ${row.page}]` : `“${text}” (${paperTitle(row)}, p. ${row.page})`;
}

export const openHighlight = (row: HighlightRow): void =>
  post({ kind: 'paper-open-page', path: row.path, page: row.page });

/** Copying a highlight: its words alone, or as a quotation for the document last worked on. */
export const highlightCopies = (row: HighlightRow): MenuItem[] => [
  { label: t('reading.copyHighlight', 'Copy Text'), run: () => void navigator.clipboard?.writeText(row.text) },
  {
    label: t('library.copyQuotation', 'Copy as Quotation'),
    run: () => void navigator.clipboard?.writeText(quotation(row, state.citing)),
  },
];

export const highlightMenu = (row: HighlightRow): MenuItem[] => [
  { label: t('reading.open', 'Open'), run: () => openHighlight(row) },
  ...highlightCopies(row),
];

/** Lets `element` be dragged into a document as the highlight's quotation. */
export function dragsQuotation(element: HTMLElement, row: HighlightRow): void {
  element.draggable = true;
  element.ondragstart = event => {
    event.dataTransfer?.setData('text/plain', quotation(row, state.citing));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
  };
}
