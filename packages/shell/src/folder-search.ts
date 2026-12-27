// Find in Folder: the sidebar page that searches the text of every file in the open folder.
// Typing searches after a short pause; the host walks the folder on a worker thread and
// answers with the matching lines, which are listed under their file. Choosing a line
// opens the file there. A newer search replaces the one before it.
import { searchBox } from './controls.ts';
import { t } from './i18n.ts';
import { fileIcon, icon } from './icons.ts';
import type { Row } from './rows.ts';
import { post, state } from './state.ts';

export interface FolderHit {
  /** Relative to the folder, with `/`. */
  path: string;
  line: number;
  preview: string;
}
export interface FolderResult {
  hits?: FolderHit[];
  truncated?: boolean;
  skipped?: number;
  /** "no-folder", or why the search failed, such as a pattern that is not valid. */
  error?: string;
}
export interface FolderSearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

let text = '';
const options: FolderSearchOptions = { caseSensitive: false, wholeWord: false, regex: false };
/** The request whose answer is awaited, or 0. */
let pending = 0;
let lastId = 0;
let result: FolderResult | null = null;
/** Files whose lines are folded away. */
const folded = new Set<string>();
let searchedRoot: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let rerender: () => void = () => {};

const field = document.createElement('input');
field.className = 'folder-search-field';
field.autocomplete = 'off';
const box = searchBox(field, 'sidebar-search');

/** Ids grow across windows and reloads, since the host drops an id it has seen. */
function nextId(): number {
  lastId = Math.max(lastId + 1, Date.now() * 1000);
  return lastId;
}

/** Starts a search now with what is typed; an empty field clears the results. */
export function runFolderSearch(): void {
  clearTimeout(timer);
  if (pending) post({ kind: 'find-in-folder-cancel', id: pending });
  folded.clear();
  searchedRoot = state.root;
  if (!text.trim() || !state.root) {
    pending = 0;
    result = null;
    if (sharedId) share();
    return rerender();
  }
  pending = nextId();
  post({ kind: 'find-in-folder', id: pending, text, ...options });
  rerender();
}

function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(runFolderSearch, 250);
}

/** The host's answer; one for an older request is dropped. */
export function folderResults(id: number, answer: FolderResult): void {
  if (id !== pending) return;
  pending = 0;
  result = answer;
  rerender();
  share();
}

/** A finished search. A line opens in a tab, which is a page of its own: the search goes
 * there through the host, so the other matches are still listed beside the file. */
export interface FolderSearchView {
  id: number;
  root: string | null;
  text: string;
  options: FolderSearchOptions;
  result: FolderResult | null;
  folded: string[];
}
let sharedId = 0;
function share(): void {
  sharedId = nextId();
  const value: FolderSearchView = {
    id: sharedId,
    root: state.root,
    text,
    options: { ...options },
    result,
    folded: [...folded],
  };
  post({ kind: 'sidebar-search', value });
}
/** Takes over the search another tab of this window finished. */
export function adoptFolderSearch(view: FolderSearchView): void {
  if (view.id === sharedId || view.root !== state.root) return;
  clearTimeout(timer);
  sharedId = view.id;
  pending = 0;
  text = view.text;
  Object.assign(options, view.options);
  result = view.result;
  searchedRoot = view.root;
  folded.clear();
  for (const path of view.folded) folded.add(path);
}

/** Puts the keyboard in the page's field, with what was typed before selected. */
export function focusFolderSearch(): void {
  requestAnimationFrame(() => {
    field.focus();
    field.select();
  });
}

/** The words that find the matches in a line, for showing them; null when they can't. */
export function matcher(query: string, choice: FolderSearchOptions): RegExp | null {
  if (!query) return null;
  const source = choice.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(choice.wholeWord ? `\\b(?:${source})\\b` : source, choice.caseSensitive ? 'gu' : 'giu');
  } catch {
    return null;
  }
}

/** Puts `line` into `element`, with each match in a <mark>. */
export function markMatches(element: HTMLElement, line: string, pattern: RegExp | null): void {
  element.replaceChildren();
  let at = 0;
  if (pattern) {
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      if (!match[0]) continue;
      if (match.index! > at) element.append(line.slice(at, match.index));
      const mark = document.createElement('mark');
      mark.textContent = match[0];
      element.append(mark);
      at = match.index! + match[0].length;
    }
  }
  if (at < line.length) element.append(line.slice(at));
}

/** A long line, shown from a little before its first match, so the narrow sidebar row
 * shows the match and not only the words ahead of it. */
export function nearMatch(line: string, pattern: RegExp | null, lead = 16): string {
  if (!pattern) return line;
  pattern.lastIndex = 0;
  const first = [...line.matchAll(pattern)].find(match => match[0])?.index ?? 0;
  pattern.lastIndex = 0;
  if (first <= lead + 8) return line;
  const start = line.lastIndexOf(' ', first - lead) + 1 || first - lead;
  return `…${line.slice(start)}`;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The field and the three ways of matching. */
export function folderSearchControls(again: () => void): HTMLElement[] {
  rerender = again;
  // A different folder makes the old results meaningless.
  if (searchedRoot !== state.root && text) runFolderSearch();
  field.placeholder = t('search.placeholder', 'Search in files');
  field.setAttribute('aria-label', t('search.findInFolder', 'Find in Folder…'));
  field.value = text;
  field.oninput = () => {
    text = field.value;
    schedule();
  };
  field.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') runFolderSearch();
    else if (event.key === 'Escape' && text) {
      event.preventDefault();
      text = field.value = '';
      runFolderSearch();
    }
  };
  const choices = document.createElement('div');
  choices.className = 'folder-search-options';
  const toggles: [keyof FolderSearchOptions, string, string][] = [
    ['caseSensitive', 'Aa', t('search.matchCase', 'Match Case')],
    ['wholeWord', 'ab', t('search.wholeWord', 'Whole Words')],
    ['regex', '.*', t('search.regex', 'Regular Expression')],
  ];
  for (const [key, label, title] of toggles) {
    const button = document.createElement('button');
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-pressed', String(options[key]));
    button.addEventListener('click', () => {
      options[key] = !options[key];
      runFolderSearch();
    });
    choices.append(button);
  }
  return [box, choices];
}

/** The rows to show, and what to say above or instead of them. */
export function folderSearchRows(): { rows: Row[]; notes: string[]; empty: string } {
  if (!state.root)
    return { rows: [], notes: [], empty: t('search.noFolder', 'Open a folder to search the files in it.') };
  if (!text.trim())
    return {
      rows: [],
      notes: [],
      empty: t('search.hint', 'Type to search the text of every file in this folder.'),
    };
  if (pending) return { rows: [], notes: [], empty: t('search.searching', 'Searching…') };
  if (!result) return { rows: [], notes: [], empty: '' };
  if (result.error)
    return {
      rows: [],
      notes: [],
      empty:
        result.error === 'no-folder'
          ? t('search.noFolder', 'Open a folder to search the files in it.')
          : options.regex
            ? t('search.badPattern', 'This is not a regular expression Lino can use.')
            : result.error,
    };
  const hits = result.hits ?? [];
  const groups = new Map<string, FolderHit[]>();
  for (const hit of hits) groups.set(hit.path, [...(groups.get(hit.path) ?? []), hit]);
  const pattern = matcher(text, options);
  const rows: Row[] = [];
  for (const [path, lines] of groups) {
    const open = !folded.has(path);
    rows.push({
      key: `file:${path}`,
      render(element) {
        element.classList.add('search-file');
        element.innerHTML = `${icon(open ? 'chevronDown' : 'chevronRight', 12)}${fileIcon(path)}<span class="label"></span><span class="search-folder"></span><span class="search-count"></span>`;
        element.querySelector('.label')!.textContent = baseName(path);
        element.querySelector('.search-folder')!.textContent = path.includes('/')
          ? path.slice(0, path.lastIndexOf('/'))
          : '';
        element.querySelector('.search-count')!.textContent = String(lines.length);
        element.title = path;
      },
      activate() {
        if (open) folded.add(path);
        else folded.delete(path);
        rerender();
        share();
      },
    });
    if (!open) continue;
    for (const hit of lines)
      rows.push({
        key: `hit:${path}:${hit.line}`,
        render(element) {
          element.classList.add('search-hit');
          element.innerHTML = '<span class="search-line"></span><span class="label"></span>';
          element.querySelector('.search-line')!.textContent = String(hit.line);
          const preview = hit.preview.trimStart();
          markMatches(element.querySelector<HTMLElement>('.label')!, nearMatch(preview, pattern), pattern);
          element.title = `${path}:${hit.line}\n${preview}`;
        },
        activate: () => post({ kind: 'open-hit', path, line: hit.line }),
      });
  }
  const notes: string[] = [];
  if (hits.length)
    notes.push(t('search.summary', '%@ lines in %@ files', hits.length.toLocaleString(), groups.size.toLocaleString()));
  if (result.truncated)
    notes.push(t('search.truncated', 'Showing the first matches only; narrow the search to see the rest.'));
  if (result.skipped)
    notes.push(t('search.skipped', '%@ files could not be read or are too large.', result.skipped.toLocaleString()));
  return { rows, notes, empty: t('search.none', 'No matches in this folder.') };
}
