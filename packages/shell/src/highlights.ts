// The Library's Highlights page: every passage marked in the folder's PDFs, gathered in one
// list, paper by paper and page by page. A row opens its PDF at the page; dragged into a
// document, it goes in as a quotation with its citation, written for that kind of document.
import type { HighlightList } from '@lino/protocol/generated/HighlightList';
import type { HighlightRow } from '@lino/protocol/generated/HighlightRow';
import { showMenu } from './context.ts';
import { t } from './i18n.ts';
import type { Row } from './rows.ts';
import { post, state } from './state.ts';

/** Undefined until the host has gathered them; null when there is no folder. */
let list: HighlightList | null | undefined;
let listedRoot: string | null | undefined;
let requested = false;
let query = '';
let rerender: () => void = () => {};

const filterInput = document.createElement('input');
filterInput.className = 'sidebar-filter';
filterInput.type = 'search';

/** The page is drawn: gathers the highlights when they have not been, or the folder changed. */
export function highlightsDrawn(again: () => void): void {
  rerender = again;
  if (listedRoot !== state.root) {
    listedRoot = state.root;
    list = undefined;
    requested = false;
  }
  if (!requested && state.root) {
    requested = true;
    post({ kind: 'paper-highlights' });
  }
}

/** Gathers them again the next time the page is drawn: when it is chosen. */
export function relistHighlights(): void {
  requested = false;
}

export function highlightList(next: HighlightList | null): void {
  list = next;
  rerender();
}

function paperTitle(row: HighlightRow): string {
  return row.entry?.title || row.name.replace(/\.pdf$/i, '');
}

/** The highlight as a quotation for the open document, cited when the paper is in My Library. */
export function quotation(row: HighlightRow, kind: string | undefined): string {
  const text = row.text.replace(/\s+/g, ' ').trim();
  const key = row.entry?.key;
  if (kind === 'latex')
    return key ? `\`\`${text}'' \\cite[p.~${row.page}]{${key}}` : `\`\`${text}'' (${paperTitle(row)}, p.~${row.page})`;
  return key ? `“${text}” [@${key}, p. ${row.page}]` : `“${text}” (${paperTitle(row)}, p. ${row.page})`;
}

function matches(row: HighlightRow): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [row.text, row.comment, row.name, row.entry?.title, row.entry?.author, row.entry?.year, row.entry?.key]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.every(word => text.includes(word));
}

const open = (row: HighlightRow) => post({ kind: 'paper-open-page', path: row.path, page: row.page });

function highlightRow(row: HighlightRow): Row {
  return {
    key: `${row.path}#${row.id}`,
    render(element) {
      element.classList.add('highlight-row');
      element.innerHTML = '<span class="swatch"></span><span class="label"></span><span class="detail"></span>';
      element.querySelector('.label')!.textContent = row.text.replace(/\s+/g, ' ').trim();
      element.querySelector('.detail')!.textContent = `p. ${row.page}`;
      element.title = [row.text.trim(), row.comment ? `— ${row.comment}` : '', `${paperTitle(row)}, p. ${row.page}`]
        .filter(Boolean)
        .join('\n');
      element.draggable = true;
      element.ondragstart = event => {
        event.dataTransfer?.setData('text/plain', quotation(row, state.document?.documentKind));
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      };
    },
    activate: () => open(row),
    menu: event =>
      showMenu(
        [
          { label: t('reading.open', 'Open'), run: () => open(row) },
          {
            label: t('reading.copyHighlight', 'Copy Text'),
            run: () => void navigator.clipboard?.writeText(row.text),
          },
          {
            label: t('library.copyQuotation', 'Copy as Quotation'),
            run: () => void navigator.clipboard?.writeText(quotation(row, state.document?.documentKind)),
          },
        ],
        event.clientX,
        event.clientY,
      ),
  };
}

/** A heading row for each paper, above its highlights. */
function paperRow(row: HighlightRow, count: number): Row {
  return {
    key: `paper:${row.path}`,
    render(element) {
      element.classList.add('row-group', 'highlight-paper');
      element.innerHTML = '<span class="label"></span><span class="detail"></span>';
      element.querySelector('.label')!.textContent = paperTitle(row);
      element.querySelector('.detail')!.textContent = count.toLocaleString();
      element.title = row.name;
    },
    activate: () => post({ kind: 'open-file', path: row.path }),
  };
}

export function highlightsControls(): HTMLElement[] {
  filterInput.placeholder = t('latex.filter', 'Filter');
  filterInput.value = query;
  filterInput.oninput = () => {
    query = filterInput.value;
    rerender();
  };
  filterInput.onkeydown = event => {
    if (event.key !== 'Escape') return;
    filterInput.value = query = '';
    rerender();
  };
  return [filterInput];
}

/** The rows to show, and what to say above or instead of them. */
export function highlightsRows(): { rows: Row[]; empty: string; notes: string[] } {
  if (list === undefined) return { rows: [], empty: t('library.gathering', 'Gathering highlights…'), notes: [] };
  if (list === null)
    return { rows: [], empty: t('navigation.empty', 'Open a folder to see its documents here.'), notes: [] };
  const shown = list.highlights.filter(matches);
  const rows: Row[] = [];
  for (const [index, row] of shown.entries()) {
    if (shown[index - 1]?.path !== row.path)
      rows.push(paperRow(row, shown.filter(other => other.path === row.path).length));
    rows.push(highlightRow(row));
  }
  const notes = list.truncated ? [t('reading.truncated', 'Some PDFs in this folder are not listed.')] : [];
  const empty = list.highlights.length
    ? t('latex.noMatch', 'Nothing matches.')
    : t('library.noHighlights', 'Highlight text in a PDF and it gathers here.');
  return { rows, empty, notes };
}

/** How many highlights the Library section's row counts; null until gathered. */
export function highlightCount(): number | null {
  return list ? list.highlights.length : null;
}
