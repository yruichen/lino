import { icon, type IconName } from './icons.ts';
import { RowList, type Row } from './rows.ts';
import { baseName, changed, lino, post, state, type Entry, type SidebarPage } from './state.ts';
import { showMenu } from './context.ts';
import { entryMenu, newItems } from './entries.ts';
import {
  projectNotes,
  projectRows,
  projectShown,
  projectTitle,
  structureEmpty,
  structureFilter,
  structureMoved,
  structureRows,
} from './project.ts';
import { t } from './i18n.ts';
import { backlinkRows, requestBacklinks } from './links.ts';
import { papersControls, papersDrawn, papersRows } from './papers.ts';
import { folderSearchControls, folderSearchRows } from './folder-search.ts';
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

// The sidebar: New, Search, Files and Outline, then the folder tree or the
// document's headings, and the current folder at the foot. A LaTeX document's project
// takes their place as Project and Structure.
interface Folder {
  entries: Entry[];
  truncated: boolean;
}
const folders = new Map<string, Folder>();
const expanded = new Set<string>();
const requested = new Set<string>();
const list = new RowList();
let menuOpen = false;
let shownRoot: string | null = null;

/** Open folders and scroll position, shared through the host with the window's other tabs. */
export interface SidebarView {
  expanded: string[];
  scroll: number;
}
let pendingScroll: number | null = null;
let shareTimer: ReturnType<typeof setTimeout> | undefined;
function shareView(): void {
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => {
    const value: SidebarView = { expanded: [...expanded], scroll: list.element.scrollTop };
    post({ kind: 'sidebar-view', value });
  }, 150);
}
list.element.addEventListener('scroll', () => {
  if (state.page === 'files' && !projectShown()) shareView();
});
// A right click below the files makes something new at the top of the folder.
list.element.addEventListener('contextmenu', event => {
  if (state.page !== 'files' || !state.root || (event.target as HTMLElement).closest('[data-index]')) return;
  event.preventDefault();
  showMenu(
    [
      ...newItems('', event.clientX, event.clientY, expand),
      { label: t('workspace.reveal', 'Show in Finder'), run: () => post({ kind: 'reveal-folder' }), rule: true },
    ],
    event.clientX,
    event.clientY,
  );
});

export interface SidebarActions {
  quickOpen(): void;
  setPage(page: SidebarPage): void;
}

/** The distance between list rows, which the stylesheet sets for each density. */
const rowHeight = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-step')) || 34;

function action(symbol: IconName, label: string, hint: string, chosen: boolean, run: () => void): HTMLElement {
  const button = document.createElement('button');
  button.className = 'action';
  button.classList.toggle('chosen', chosen);
  button.innerHTML = `${icon(symbol)}<span class="label"></span><kbd></kbd>`;
  button.querySelector('.label')!.textContent = label;
  button.querySelector('kbd')!.textContent = hint;
  button.addEventListener('click', run);
  return button;
}

function request(relative: string): void {
  if (folders.has(relative) || requested.has(relative)) return;
  requested.add(relative);
  post({ kind: 'list', path: relative });
}

/** Opens `folder` in the tree, so what is made in it shows. */
function expand(folder: string): void {
  if (!folder || expanded.has(folder)) return;
  expanded.add(folder);
  request(folder);
  renderSidebar(actions);
  shareView();
}

function fileRows(): Row[] {
  const rows: Row[] = [];
  // A LaTeX project can take any of the folder's TeX files as its main file.
  const menu = (entry: Entry) => (event: MouseEvent) =>
    entryMenu(
      entry,
      event,
      projectShown() && !entry.directory && entry.name.endsWith('.tex')
        ? [
            {
              label: t('latex.setMain', 'Set as Main File'),
              run: () => post({ kind: 'choose-main', entry: entry.path }),
            },
          ]
        : [],
      expand,
    );
  const visit = (relative: string, depth: number) => {
    const folder = folders.get(relative);
    if (!folder) return;
    const opens = folder.entries.some(entry => entry.directory);
    for (const entry of folder.entries) {
      const open = entry.directory && expanded.has(entry.path);
      rows.push({
        key: entry.path,
        render(element) {
          element.classList.toggle('selected', entry.path === state.current);
          element.style.paddingLeft = `calc(var(--edge) + ${depth * 14}px)`;
          const chevron = entry.directory ? icon(open ? 'chevronDown' : 'chevronRight', 12) : '';
          element.innerHTML = `${opens ? `<i class="chevron">${chevron}</i>` : ''}<span class="label"></span>`;
          const shown =
            entry.directory || state.navigation?.values.show_extensions !== false
              ? entry.name
              : entry.name.replace(/\.[^.]+$/, '');
          element.querySelector('.label')!.textContent = shown;
          element.title = entry.path;
        },
        activate() {
          if (!entry.directory) return post({ kind: 'open-entry', path: entry.path });
          if (open) expanded.delete(entry.path);
          else {
            expanded.add(entry.path);
            request(entry.path);
          }
          renderSidebar(actions);
          shareView();
        },
        menu: menu(entry),
      });
      if (open) visit(entry.path, depth + 1);
    }
  };
  visit('', 0);
  return rows;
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
        element.title = `${title}\n${t('navigation.words', '%ld words', heading.words.toLocaleString())}`;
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

function folderMenu(): HTMLElement {
  const menu = document.createElement('div');
  menu.className = 'menu';
  for (const folder of state.navigation?.values.locations ?? []) {
    const item = document.createElement('button');
    item.className = 'menu-item';
    item.classList.toggle('chosen', folder === state.root);
    item.textContent = baseName(folder);
    item.title = folder;
    item.addEventListener('click', () => post({ kind: 'switch-folder', root: folder }));
    menu.append(item);
  }
  if (state.navigation?.values.locations.length)
    menu.append(Object.assign(document.createElement('hr'), { className: 'menu-rule' }));
  for (const [label, kind] of [
    [t('workspace.openFolder', 'Open Folder…'), 'choose-folder'],
    [t('workspace.reveal', 'Show in Finder'), 'reveal-folder'],
  ] as const) {
    if (kind === 'reveal-folder' && !state.root) continue;
    const item = document.createElement('button');
    item.className = 'menu-item';
    item.textContent = label;
    item.addEventListener('click', () => post({ kind }));
    menu.append(item);
  }
  menu.append(Object.assign(document.createElement('hr'), { className: 'menu-rule' }));
  const settings = document.createElement('button');
  settings.className = 'menu-item';
  settings.textContent = t('menu.settings', 'Settings…');
  settings.addEventListener('click', () => post({ kind: 'menu', id: 'settings' }));
  menu.append(settings);
  return menu;
}

function note(text: string): HTMLElement {
  const element = document.createElement('p');
  element.className = 'note';
  element.textContent = text;
  return element;
}

/** A note that says why the page is empty, with Open Folder… to fill it. */
function openFolderNote(text: string): HTMLElement {
  const empty = note(text);
  const open = document.createElement('button');
  open.className = 'pill';
  open.textContent = t('workspace.openFolder', 'Open Folder…');
  open.addEventListener('click', () => post({ kind: 'choose-folder' }));
  empty.append(open);
  return empty;
}

let actions: SidebarActions;
const element = document.getElementById('sidebar')!;

export function renderSidebar(next: SidebarActions): void {
  actions = next;
  if (state.root !== shownRoot) {
    shownRoot = state.root;
    folders.clear();
    requested.clear();
    expanded.clear();
    menuOpen = false;
  }
  const header = document.createElement('header');
  header.className = 'titlebar';
  header.dataset.drag = '';
  const toggle = document.createElement('button');
  toggle.className = 'icon-button';
  toggle.title = t('sidebar.hide', 'Hide sidebar (%@)', '⌘\\');
  toggle.innerHTML = icon('sidebar', 17);
  toggle.addEventListener('click', () => {
    state.collapsed = true;
    changed();
  });
  header.append(toggle);
  const latex = projectShown();
  const nav = document.createElement('nav');
  nav.className = 'actions';
  nav.append(
    action('plus', t('menu.new', 'New'), '', false, () => post({ kind: 'menu', id: 'new' })),
    action('search', t('workspace.quickSearch', 'Search'), '⌘P', false, () => actions.quickOpen()),
    action(
      'folder',
      latex ? t('latex.project', 'Project') : t('navigation.files', 'Files'),
      '',
      state.page === 'files',
      () => actions.setPage('files'),
    ),
    action(
      'outline',
      latex ? t('latex.structure', 'Structure') : t('writing.outline', 'Outline'),
      '',
      state.page === 'outline',
      () => actions.setPage('outline'),
    ),
  );
  // A LaTeX project's sidebar keeps to the project.
  if (!latex)
    nav.append(
      action('library', t('reading.papers', 'Papers'), '', state.page === 'papers', () => actions.setPage('papers')),
    );
  // Find in Folder searches a LaTeX project's folder too.
  nav.append(
    action('findText', t('search.inFiles', 'Find in Folder'), '⇧⌘F', state.page === 'search', () =>
      actions.setPage('search'),
    ),
  );
  const section = document.createElement('div');
  section.className = 'section';
  section.textContent = latex
    ? projectTitle()
    : state.page === 'outline'
      ? t('navigation.onThisPage', 'On this page')
      : state.page === 'papers' && state.root
        ? t('reading.papersIn', 'PDFs in %@', baseName(state.root))
        : state.page === 'search' && state.root
          ? t('search.in', 'Search in %@', baseName(state.root))
          : state.root
            ? baseName(state.root)
            : '';
  const body: HTMLElement[] = [header, nav, section];
  const again = () => renderSidebar(actions);
  if (state.page === 'search') {
    body.push(...folderSearchControls(again));
    const { rows, notes, empty } = folderSearchRows();
    body.push(...notes.map(text => note(text)));
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : state.root ? note(empty) : openFolderNote(empty));
  } else if (latex && state.page === 'outline') {
    body.push(structureFilter(again));
    const { rows, current } = structureRows();
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : note(structureEmpty()));
    if (current >= 0) list.scrollToRow(current);
  } else if (latex) {
    if (state.root) request('');
    list.set(projectRows(fileRows, again), rowHeight());
    body.push(...projectNotes(), list.element);
  } else if (state.page === 'outline' && readingShown()) {
    const rows = readingRows();
    list.set(rows, rowHeight());
    body.push(
      rows.length
        ? list.element
        : note(
            t(
              'reading.empty',
              'No bookmarks or highlights yet. Press ⌘D to bookmark the page in view, or select text to highlight it.',
            ),
          ),
    );
  } else if (state.page === 'papers' && state.root) {
    papersDrawn(again);
    const { rows, empty, notes } = papersRows();
    body.push(...papersControls(), ...notes.map(text => note(text)));
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : note(empty));
  } else if (state.page === 'outline') {
    // The note's headings, then the notes that link to it.
    requestBacklinks();
    const links = backlinkRows();
    list.set([...outlineRows(), ...links], rowHeight());
    if (!state.headings.length) body.push(note(t('analysis.empty', 'No headings in this document.')));
    if (state.headings.length || links.length) body.push(list.element);
  } else if (state.root) {
    request('');
    list.set(fileRows(), rowHeight());
    body.push(list.element);
  } else {
    body.push(openFolderNote(t('navigation.empty', 'Open a folder to see its documents here.')));
  }
  const footer = document.createElement('footer');
  const folder = document.createElement('button');
  folder.className = 'folder';
  const title = state.root ? baseName(state.root) : t('sidebar.noFolder', 'No folder');
  folder.innerHTML = `<span class="badge"></span><span class="label"></span>${icon('chevronDown', 12)}`;
  folder.querySelector('.badge')!.textContent = title.slice(0, 1).toUpperCase();
  folder.querySelector('.label')!.textContent = title;
  folder.title = state.root ?? '';
  folder.addEventListener('click', event => {
    event.stopPropagation();
    menuOpen = !menuOpen;
    renderSidebar(actions);
  });
  footer.append(folder);
  if (menuOpen) footer.append(folderMenu());
  body.push(footer);
  // A field being typed in, such as the structure's filter, keeps the keyboard.
  const focused = document.activeElement;
  element.replaceChildren(...body);
  if (focused instanceof HTMLInputElement && focused !== document.activeElement && element.contains(focused))
    focused.focus();
  if (pendingScroll !== null && state.page === 'files' && !latex) {
    list.element.scrollTop = pendingScroll;
    pendingScroll = null;
  }
}

/** The cursor moved: the Structure page marks the section it is now in. */
export function cursorMoved(): void {
  if (state.collapsed || state.page !== 'outline' || !projectShown() || !structureMoved()) return;
  const { rows, current } = structureRows();
  list.set(rows, rowHeight());
  if (current >= 0) list.scrollToRow(current);
}

export function scrollToCurrentHeading(): void {
  if (state.page !== 'outline') return;
  const index = state.headings.findIndex(heading => heading.from === state.currentHeading);
  if (index >= 0) list.scrollToRow(index);
}

document.addEventListener('click', () => {
  if (!menuOpen) return;
  menuOpen = false;
  renderSidebar(actions);
});

export const sidebarHost = {
  /** Takes the open folders and scroll position another tab of this window left. */
  applyView(view: SidebarView): void {
    if (state.root !== shownRoot) renderSidebar(actions);
    expanded.clear();
    for (const path of view.expanded) {
      expanded.add(path);
      request(path);
    }
    pendingScroll = view.scroll;
  },
  listing(relative: string, entries: Entry[], truncated: boolean): void {
    requested.delete(relative);
    folders.set(relative, { entries, truncated });
    if (state.page === 'files') renderSidebar(actions);
  },
  /** Folder contents changed on disk: forget cached listings and ask again for what is shown. */
  refresh(): void {
    folders.clear();
    requested.clear();
    for (const path of ['', ...expanded]) request(path);
    if (state.page === 'outline' && !state.collapsed) requestBacklinks(true);
  },
};
