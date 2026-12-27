import { fileIcon, icon, kindMark } from './icons.ts';
import { menuArrives } from './motion.ts';
import { rowHeight, RowList, type Row } from './rows.ts';
import { baseName, changed, lino, post, state, type Entry, type SidebarPage } from './state.ts';
import { showMenu } from './context.ts';
import { entryMenu, newItems } from './entries.ts';
import { projectNotes, projectRows, projectShown } from './project.ts';
import { keys, revealLabel, t } from './i18n.ts';
import { folderSearchControls, folderSearchRows } from './folder-search.ts';
import { textButton } from './controls.ts';
import { folderFoot } from './folder-foot.ts';

// The sidebar: New, Search, Find in Folder and Papers, then the open folder in two
// sections. Projects are its LaTeX projects, each a folder with a .tex file; the one the
// document belongs to opens to its main file, chapters, bibliographies and figures.
// Notes are the folder's other files. Its PDFs are in Papers, a window of its own
// (library.ts). The folder is at the foot.
interface Folder {
  entries: Entry[];
  truncated: boolean;
}
const folders = new Map<string, Folder>();
const expanded = new Set<string>();
const requested = new Set<string>();
/** Listings read before the folder last changed: they stay in view until read again. */
const stale = new Set<string>();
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

function action(symbol: string, label: string, hint: string, chosen: boolean, run: () => void): HTMLElement {
  const button = document.createElement('button');
  button.className = 'action';
  button.classList.toggle('chosen', chosen);
  button.innerHTML = `<i class="lead">${symbol}</i><span class="label"></span><kbd></kbd>`;
  button.querySelector('.label')!.textContent = label;
  button.querySelector('kbd')!.textContent = keys(hint);
  button.addEventListener('click', run);
  return button;
}

function request(relative: string): void {
  if ((folders.has(relative) && !stale.has(relative)) || requested.has(relative)) return;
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

/** How far a level sits in: by the width of a row's leading icon and its gap for each, so
 * a folder's files line up under its name. */
const inset = (levels: number) => `${levels} * (16px + var(--gap))`;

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
          element.style.paddingLeft = `calc(var(--edge) + ${inset(depth)})`;
          const symbol = entry.directory ? icon(open ? 'chevronDown' : 'chevronRight', 12) : fileIcon(entry.name);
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
      element.style.paddingLeft = `calc(${element.style.paddingLeft || 'var(--edge)'} + ${inset(steps)})`;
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

/** The open document's project when no folder is open, or one that doesn't hold it: a
 * chapter opened on its own still shows the paper it belongs to. */
function looseProjectRows(again: () => void): Row[] {
  const rows = [sectionRow('project', t('latex.project', 'Project'))];
  if (!closedSections.has('project')) rows.push(...projectRows(null, again));
  return rows;
}

/** The open folder in two sections: Projects and Notes. */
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
  empty.append(textButton(t('workspace.openFolder', 'Open Folder…'), () => post({ kind: 'choose-folder' })));
  return empty;
}

let actions: SidebarActions;
const element = document.getElementById('sidebar')!;

export function renderSidebar(next: SidebarActions): void {
  actions = next;
  if (state.root !== shownRoot) {
    shownRoot = state.root;
    folders.clear();
    stale.clear();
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
    action(icon('plus'), t('menu.new', 'New'), '', false, () => post({ kind: 'menu', id: 'new' })),
    action(icon('search'), t('workspace.quickSearch', 'Search'), '⌘P', false, () => actions.quickOpen()),
    action(icon('findText'), t('search.inFiles', 'Find in Folder'), '⇧⌘F', state.page === 'search', page('search')),
    action(kindMark('pdf'), t('reading.papers', 'Papers'), '', false, () =>
      post({ kind: 'open-library', view: 'all' }),
    ),
  );
  // Away from the folder's sections, the heading leads back to them.
  const section = document.createElement('button');
  section.className = 'section back';
  const heading = state.root ? t('search.in', 'Search in %@', baseName(state.root)) : '';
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
  const footer = folderFoot(() => {
    menuOpen = !menuOpen;
    renderSidebar(actions);
    const menu = element.querySelector('.menu');
    if (menu) menuArrives(menu, 'below');
  });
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
    const reread = stale.delete(relative);
    const before = folders.get(relative);
    folders.set(relative, { entries, truncated });
    // A saved file changes its folder on disk but seldom what the folder lists. Other
    // listings still to be read again are asked for by the redraw.
    if (reread && !stale.size && before && sameListing(before, entries, truncated)) return;
    if (state.page === 'files') renderSidebar(actions);
  },
  /** Folder contents changed on disk: ask again for what is shown, which stays in view meanwhile. */
  refresh(): void {
    requested.clear();
    for (const path of folders.keys()) stale.add(path);
    for (const path of ['', ...expanded]) request(path);
  },
};

const sameListing = (before: Folder, entries: Entry[], truncated: boolean): boolean =>
  before.truncated === truncated &&
  before.entries.length === entries.length &&
  before.entries.every((entry, index) => {
    const next = entries[index];
    return entry.path === next.path && entry.name === next.name && entry.directory === next.directory;
  });
