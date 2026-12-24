import { fileIcon, icon, type IconName } from './icons.ts';
import { RowList, type Row } from './rows.ts';
import { baseName, changed, lino, post, state, type Entry, type SidebarPage } from './state.ts';
import { showMenu } from './context.ts';
import { entryMenu, newItems } from './entries.ts';
import { projectNotes, projectRows, projectShown } from './project.ts';
import { keys, revealLabel, t } from './i18n.ts';
import { choosePaperFilter, paperCounts, papersControls, papersCounted, papersDrawn, papersRows } from './papers.ts';
import { folderSearchControls, folderSearchRows } from './folder-search.ts';
import { highlightCount, highlightsControls, highlightsDrawn, highlightsRows } from './highlights.ts';
import { cardsDueCount, reviewDrawn, reviewRows } from './review.ts';

// The sidebar: New, Search and Find in Folder, then the open folder in three
// sections. Projects are its LaTeX projects, each a folder with a .tex file; the one the
// document belongs to opens to its main file, chapters, bibliographies and figures.
// Notes are the folder's other files, and Library counts its PDFs by where reading
// stands, each count opening the papers it stands for, and gathers their highlights.
// The folder is at the foot.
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
  if (state.page === 'files') shareView();
});
// A right click below the files makes something new at the top of the folder.
list.element.addEventListener('contextmenu', event => {
  if (state.page !== 'files' || !state.root || (event.target as HTMLElement).closest('[data-index]')) return;
  event.preventDefault();
  showMenu(
    [
      ...newItems('', event.clientX, event.clientY, expand),
      { label: revealLabel(), run: () => post({ kind: 'reveal-folder' }), rule: true },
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
  button.querySelector('kbd')!.textContent = keys(hint);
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

/** How far each level sits in: the width of a row's leading icon and its gap, so a
 * folder's files line up under its name. */
const STEP = 22;

const none = () => false;
const isTex = (entry: Entry) => !entry.directory && /\.tex$/i.test(entry.name);
const isPdf = (entry: Entry) => !entry.directory && /\.pdf$/i.test(entry.name);

/**
 * The rows of `relative`'s entries, and of each open folder's within them, indented by
 * `depth`. `skip` leaves out entries of `relative` itself and PDFs below it.
 */
function treeRows(relative = '', depth = 0, skip: (entry: Entry) => boolean = none): Row[] {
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
  const visit = (relative: string, depth: number, top: boolean) => {
    const folder = folders.get(relative);
    if (!folder) return;
    for (const entry of folder.entries) {
      if (top ? skip(entry) : skip !== none && isPdf(entry)) continue;
      const open = entry.directory && expanded.has(entry.path);
      rows.push({
        key: entry.path,
        render(element) {
          element.classList.toggle('selected', entry.path === state.current);
          element.style.paddingLeft = `calc(var(--edge) + ${depth * STEP}px)`;
          const symbol = entry.directory
            ? icon(open ? 'chevronDown' : 'chevronRight', 12)
            : icon(fileIcon(entry.name), 15);
          element.innerHTML = `<i class="lead">${symbol}</i><span class="label"></span>`;
          const shown =
            entry.directory || state.navigation?.values.show_extensions !== false
              ? entry.name
              : entry.name.replace(/\.[^.]+$/, '');
          element.querySelector('.label')!.textContent = shown;
          element.title = entry.path === shown ? '' : entry.path;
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
      if (open) visit(entry.path, depth + 1, false);
    }
  };
  if (relative) request(relative);
  visit(relative, depth, true);
  return rows;
}

/** Folders whose listings are read to find the LaTeX projects among them. */
const PROJECT_SCAN = 60;

/**
 * The folder's LaTeX projects, by path from it: the folder itself when it has a .tex
 * file at its top, else each folder at its top that has one at its own.
 */
function projectFolders(): string[] {
  const top = folders.get('');
  if (!top) return [];
  if (top.entries.some(isTex)) return [''];
  const found: string[] = [];
  for (const entry of top.entries.filter(entry => entry.directory).slice(0, PROJECT_SCAN)) {
    request(entry.path);
    if (folders.get(entry.path)?.entries.some(isTex)) found.push(entry.path);
  }
  return found;
}

/** The folder of the open LaTeX document's main file, by path from the open folder. */
function activeProject(): string | null {
  const project = state.project;
  if (!projectShown() || !project || !state.current?.endsWith(project.current)) return null;
  return state.current.slice(0, state.current.length - project.current.length).replace(/\/$/, '');
}

/** Sections and projects the reader closed or opened, against how they start. */
const closedSections = new Set<string>();
const projectsOpen = new Map<string, boolean>();

function indented(rows: Row[], steps: number): Row[] {
  return rows.map(row => ({
    ...row,
    render(element) {
      row.render(element);
      element.style.paddingLeft = `calc(${element.style.paddingLeft || 'var(--edge)'} + ${steps * STEP}px)`;
    },
  }));
}

function sectionRow(key: string, title: string): Row {
  const open = !closedSections.has(key);
  return {
    key: `section:${key}`,
    opens: true,
    render(element) {
      element.classList.add('row-group', 'toggles', 'sidebar-section');
      element.style.paddingLeft = 'var(--edge)';
      element.classList.toggle('closed', !open);
      element.innerHTML = `<span class="label"></span><i class="chevron">${icon(open ? 'chevronDown' : 'chevronRight', 12)}</i>`;
      element.querySelector('.label')!.textContent = title;
    },
    activate() {
      if (open) closedSections.add(key);
      else closedSections.delete(key);
      renderSidebar(actions);
    },
  };
}

function projectRow(folder: string, open: boolean, active: boolean): Row {
  const name = folder ? folder : state.root ? baseName(state.root) : '';
  return {
    key: `project:${folder}`,
    render(element) {
      element.classList.add('project-folder');
      element.classList.toggle('current', active);
      element.style.paddingLeft = 'var(--edge)';
      element.innerHTML = `<i class="lead">${icon(open ? 'chevronDown' : 'chevronRight', 12)}</i><span class="label"></span><span class="tag">LaTeX</span>`;
      element.querySelector('.label')!.textContent = name;
      // Where the project is, when its name alone doesn't say: a tooltip that only
      // repeats the row's own name covers the row below it.
      const where = folder || state.root || '';
      element.title = where === name ? '' : where;
    },
    activate() {
      projectsOpen.set(folder, !open);
      renderSidebar(actions);
    },
  };
}

function libraryRow(
  kind: 'all' | 'reading' | 'to-read' | 'finished' | 'highlights' | 'review',
  title: string,
  count: number | null,
): Row {
  return {
    key: `library:${kind}`,
    render(element) {
      element.classList.add('library-row', kind);
      element.style.paddingLeft = 'var(--edge)';
      const symbol =
        kind === 'all'
          ? icon('library', 15)
          : kind === 'highlights'
            ? icon('pen', 15)
            : kind === 'review'
              ? icon('cards', 15)
              : '<span class="dot"></span>';
      element.innerHTML = `<i class="lead">${symbol}</i><span class="label"></span><span class="detail"></span>`;
      element.querySelector('.label')!.textContent = title;
      // A count says something is there; an empty list says so by having none.
      element.querySelector('.detail')!.textContent = count ? count.toLocaleString() : '';
    },
    activate() {
      if (kind === 'highlights' || kind === 'review') return actions.setPage(kind);
      choosePaperFilter(kind);
      actions.setPage('papers');
    },
  };
}

/** The open document's project when no folder is open, or one that doesn't hold it: a
 * chapter opened on its own still shows the paper it belongs to. */
function looseProjectRows(again: () => void): Row[] {
  const rows = [sectionRow('project', t('latex.project', 'Project'))];
  if (!closedSections.has('project')) rows.push(...projectRows(null, again));
  return rows;
}

/** The open folder in three sections: Projects, Notes and Library. */
function folderRows(again: () => void): Row[] {
  request('');
  const active = activeProject();
  const rows: Row[] = active === null && projectShown() ? looseProjectRows(again) : [];
  const projects = projectFolders();
  if (active !== null && !projects.includes(active)) projects.unshift(active);
  if (projects.length) {
    rows.push(sectionRow('projects', t('sidebar.projects', 'Projects')));
    if (!closedSections.has('projects'))
      for (const folder of projects) {
        const open = projectsOpen.get(folder) ?? folder === active;
        rows.push(projectRow(folder, open, folder === active));
        if (!open) continue;
        if (folder === active)
          rows.push(
            ...indented(
              projectRows(() => treeRows(folder, 0), again),
              1,
            ),
          );
        else rows.push(...indented(treeRows(folder, 0), 1));
      }
  }
  // When the folder is itself a project, its files are the project's.
  if (!projects.includes('')) {
    // A folder of papers alone belongs to the Library, which lists its PDFs.
    const papersOnly = (entry: Entry) => {
      request(entry.path);
      const folder = folders.get(entry.path);
      return Boolean(folder?.entries.length) && folder!.entries.every(item => !item.directory && isPdf(item));
    };
    const skip = (entry: Entry) =>
      isPdf(entry) || (entry.directory && (projects.includes(entry.path) || papersOnly(entry)));
    rows.push(sectionRow('notes', t('sidebar.notes', 'Notes')));
    if (!closedSections.has('notes')) rows.push(...treeRows('', 0, skip));
  }
  papersCounted(again);
  reviewDrawn(again);
  const counts = paperCounts();
  rows.push(sectionRow('library', t('sidebar.library', 'Library')));
  if (!closedSections.has('library'))
    rows.push(
      libraryRow('all', t('sidebar.allPapers', 'All Papers'), counts?.all ?? null),
      libraryRow('reading', t('reading.filterReading', 'Reading'), counts?.reading ?? null),
      libraryRow('to-read', t('reading.toRead', 'To Read'), counts?.['to-read'] ?? null),
      libraryRow('finished', t('reading.finished', 'Finished'), counts?.finished ?? null),
      libraryRow('highlights', t('library.highlights', 'Highlights'), highlightCount()),
      libraryRow('review', t('library.review', 'Review'), cardsDueCount() || null),
    );
  return rows;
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
    [revealLabel(), 'reveal-folder'],
  ] as const) {
    if (kind === 'reveal-folder' && !state.root) continue;
    const item = document.createElement('button');
    item.className = 'menu-item';
    item.textContent = label;
    item.addEventListener('click', () => post({ kind }));
    menu.append(item);
  }
  return menu;
}

function note(text: string): HTMLElement {
  const element = document.createElement('p');
  element.className = 'note';
  element.textContent = text;
  return element;
}

/** A line above a page's list, like a count of the matches: it keeps its own height, so
 * the list under it has the rest of the sidebar. */
function headNote(text: string): HTMLElement {
  const element = note(text);
  element.classList.add('head');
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
    projectsOpen.clear();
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
  // Find in Folder is a page of its own; choosing it again comes back.
  const page = (which: SidebarPage) => () => actions.setPage(state.page === which ? 'files' : which);
  nav.append(
    action('plus', t('menu.new', 'New'), '', false, () => post({ kind: 'menu', id: 'new' })),
    action('search', t('workspace.quickSearch', 'Search'), '⌘P', false, () => actions.quickOpen()),
    action('findText', t('search.inFiles', 'Find in Folder'), '⇧⌘F', state.page === 'search', page('search')),
  );
  // Away from the folder's sections, the heading leads back to them.
  const section = document.createElement('button');
  section.className = 'section back';
  const heading =
    state.page === 'papers' || state.page === 'highlights' || state.page === 'review'
      ? t('sidebar.library', 'Library')
      : state.page === 'search' && state.root
        ? t('search.in', 'Search in %@', baseName(state.root))
        : '';
  section.innerHTML = `${icon('chevronLeft', 13)}<span class="label"></span>`;
  section.querySelector('.label')!.textContent = heading;
  section.title = t('sidebar.back', 'Back to the folder');
  section.addEventListener('click', () => actions.setPage('files'));
  // The folder's own page needs no heading: its name is at the foot, where it is switched.
  const body: HTMLElement[] = state.page === 'files' ? [header, nav] : [header, nav, section];
  const again = () => renderSidebar(actions);
  if (state.page === 'search') {
    body.push(...folderSearchControls(again));
    const { rows, notes, empty } = folderSearchRows();
    body.push(...notes.map(text => headNote(text)));
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : state.root ? note(empty) : openFolderNote(empty));
  } else if (state.page === 'papers' && state.root) {
    papersDrawn(again);
    const { rows, empty, notes } = papersRows();
    body.push(...papersControls(), ...notes.map(text => headNote(text)));
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : note(empty));
  } else if (state.page === 'highlights' && state.root) {
    highlightsDrawn(again);
    const { rows, empty, notes } = highlightsRows();
    body.push(...highlightsControls(), ...notes.map(text => headNote(text)));
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : note(empty));
  } else if (state.page === 'review' && state.root) {
    reviewDrawn(again);
    const { rows, empty, notes } = reviewRows();
    body.push(...notes.map(text => headNote(text)));
    list.set(rows, rowHeight());
    body.push(rows.length ? list.element : note(empty));
  } else if (state.root) {
    if (latex) body.push(...projectNotes());
    list.set(folderRows(again), rowHeight());
    body.push(list.element);
  } else if (latex) {
    body.push(...projectNotes());
    list.set(looseProjectRows(again), rowHeight());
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
  const settings = document.createElement('button');
  settings.className = 'icon-button settings';
  settings.title = t('menu.settings', 'Settings…');
  settings.setAttribute('aria-label', settings.title);
  settings.innerHTML = icon('settings', 17);
  settings.addEventListener('click', () => post({ kind: 'menu', id: 'settings' }));
  footer.append(folder, settings);
  if (menuOpen) footer.append(folderMenu());
  body.push(footer);
  // A field being typed in, such as the structure's filter, keeps the keyboard.
  const focused = document.activeElement;
  element.replaceChildren(...body);
  if (focused instanceof HTMLInputElement && focused !== document.activeElement && element.contains(focused))
    focused.focus();
  if (pendingScroll !== null && state.page === 'files') {
    list.element.scrollTop = pendingScroll;
    pendingScroll = null;
  }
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
  },
};
