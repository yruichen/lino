import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource-variable/instrument-sans/wght-italic.css';
import { hostEventName } from '@lino/protocol/webkit';
import type { EditorHostEvent } from '@lino/protocol/editor-host';
import { Palette } from './palette.ts';
import { Settings } from './settings.ts';
import { closeContextMenu, showContextMenu } from './context.ts';
import { receiveBacklinks, type Backlink } from './links.ts';
import { renderSidebar, sidebarHost, type SidebarView } from './sidebar.ts';
import {
  cursorMoved,
  outlineWanted,
  renderInspector,
  scrollToCurrentHeading,
  showInspector,
  toggleInspector,
} from './inspector.ts';
import { projectEdited, projectShown } from './project.ts';
import { compileLatex, documentChanged, highlightPdf, isBibliography, renderPreview, shareSymbols } from './preview.ts';
import {
  changed,
  generation,
  lino,
  nextSequence,
  onChange,
  post,
  state,
  values,
  type Entry,
  type QuickFile,
} from './state.ts';
import { showWelcome, welcomeStateChanged, type Welcome } from './welcome.ts';
import {
  focusReader,
  goToPage,
  noteAttached,
  openReading,
  identifyPaper,
  paperIdentified,
  readingMoved,
  toggleNote,
  readingCommand,
  readingFailed,
  readingKept,
  readingNotKept,
  readingShown,
  noteFocused,
  toggleBookmark,
  setReadingStatus,
} from './reading.ts';
import { focusPicture, openPicture, pictureCommand, pictureFailed, pictureShown, renderPicture } from './picture.ts';
import {
  findInLibrary,
  focusLibrary,
  libraryChanged,
  openLibrary,
  paperNotFound,
  renderLibrary,
  showPaper,
} from './library.ts';
import { paperFileReady, paperList, paperLookedUpAs, paperStatusFailed } from './papers.ts';
import { highlightList } from './highlights.ts';
import { cardNotes } from './review.ts';
import { adoptFolderSearch, folderResults, type FolderSearchView } from './folder-search.ts';
import { commands, documentKind, zoomPane, type CommandActions } from './commands.ts';
import type { DocumentKind } from './icons.ts';
import { findInFolder, savePresentation, setPage, toggleSidebar } from './presentation.ts';
import { renderToolbar } from './titlebar.ts';
import { forwardShortcuts } from './shortcuts.ts';
import { renderStatus } from './status.ts';
import './controls.css';
import './styles.css';
import './library.css';

// One page for the whole window: sidebar, title bar, the editor and a status
// line, with Quick Open and Settings drawn over them.
const editorElement = document.getElementById('editor')!;

/** Quick Open and Settings, which commands and the title bar open over the page. */
const overlays: CommandActions = {
  quickOpen: () => palette.show(false),
  settings: page => settings.show(page),
};

let outlineShown = false;
let outlineOwner: string | undefined;
/** The editor publishes headings only while something shows them: the inspector's Outline or Quick Open. */
function syncOutline(): void {
  const wanted = outlineWanted() || palette.open;
  const owner = state.document?.sessionId;
  if (!owner || !lino() || (wanted === outlineShown && owner === outlineOwner)) return;
  outlineShown = wanted;
  outlineOwner = owner;
  lino()!.setOutlineVisible(wanted, nextSequence(), owner, generation());
}
const palette = new Palette(
  () => commands(overlays),
  open => {
    syncOutline();
    // The keyboard goes back to what the tab shows when that is no document.
    if (!open && state.library) focusLibrary();
    else if (!open && pictureShown()) focusPicture();
  },
);
const settings = new Settings();

function applyTheme(): void {
  const mode = values()?.theme ?? 'system';
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const colors = state.palette?.[dark ? 'dark' : 'light'];
  const root = document.documentElement;
  // Only the roles the chrome draws with; the palette also names editor-only colours such as `selection`.
  for (const role of ['bg', 'sidebar', 'surface', 'text', 'muted', 'border', 'accent'])
    if (colors?.[role]) root.style.setProperty(`--${role}`, colors[role]);
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.appearance = dark ? 'dark' : 'light';
  root.dataset.density = values()?.interface_density ?? 'comfortable';
  root.dataset.text = values()?.interface_text ?? 'standard';
  // Read by the editor's stylesheet too, which animates its own panels.
  root.dataset.motion = values()?.animations === false ? 'off' : 'on';
  // In the default theme the caret writes in the ink of the document in view; the others have
  // a caret colour of their own.
  if ((values()?.theme_family ?? 'paper') === 'paper') root.dataset.kind = windowKind();
  else delete root.dataset.kind;
}
/** Whose ink the page writes in. The Papers tab is all PDFs. */
function windowKind(): DocumentKind {
  if (state.library) return 'pdf';
  switch (documentKind()) {
    case 'reading':
      return 'pdf';
    case 'picture':
      return 'picture';
    case 'latex':
      return 'latex';
    case 'bibliography':
      return 'references';
    case 'table':
    case 'text':
      return 'text';
    case 'markdown':
      return 'note';
  }
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => changed());

let noticeTimer: ReturnType<typeof setTimeout> | undefined;

function render(): void {
  applyTheme();
  document.body.classList.toggle('collapsed', state.collapsed);
  document.documentElement.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  renderSidebar({ quickOpen: () => palette.show(false), setPage });
  renderToolbar(overlays);
  renderStatus();
  renderPreview();
  renderInspector();
  renderLibrary();
  renderPicture();
  settings.refresh();
  palette.refresh();
  syncOutline();
}
onChange(render);

// Editor events arrive in this page as well as at the host.
window.addEventListener(hostEventName, event => {
  const detail = (event as CustomEvent<EditorHostEvent>).detail;
  switch (detail.kind) {
    case 'document': {
      const sessionChanged = detail.sessionId !== state.document?.sessionId;
      state.document = detail;
      if (sessionChanged) {
        state.headings = [];
        state.headingToken = '';
        state.currentHeading = null;
        outlineOwner = undefined;
      }
      renderToolbar(overlays);
      renderStatus();
      renderPreview();
      documentChanged(detail);
      projectEdited(detail);
      welcomeStateChanged();
      if (sessionChanged) syncOutline();
      break;
    }
    case 'statistics':
      state.words = detail.counts.words;
      state.selection = detail.selection;
      state.projectWords = !!detail.project;
      state.reviews = detail.reviews ?? 0;
      state.reviewItems = detail.reviewItems ?? [];
      renderStatus();
      if (outlineWanted() || state.inspectorTab === 'review') renderInspector();
      break;
    case 'status': {
      const switched = state.mode !== detail.status.mode;
      state.mode = detail.status.mode;
      state.cursor = { line: detail.status.cursorLine, column: detail.status.cursorColumn };
      state.suggesting = detail.status.suggesting;
      state.zoom = detail.status.zoom;
      state.suggestions = detail.status.writingCheck ? (detail.status.suggestions ?? 0) : null;
      state.changes = detail.status.showChanges ? (detail.status.changes ?? 0) : null;
      if (switched && isBibliography()) renderToolbar(overlays);
      renderStatus();
      cursorMoved();
      break;
    }
    case 'outline':
      state.headingToken = detail.token;
      state.currentHeading = detail.current;
      if (detail.entries) state.headings = detail.entries;
      if (outlineWanted()) renderInspector();
      scrollToCurrentHeading();
      palette.refresh();
      break;
    case 'context-menu':
      showContextMenu(detail.context, detail.x, detail.y, detail.imageScale);
      break;
    case 'ready':
      new ResizeObserver(() => {
        lino()?.setViewportWidth(editorElement.clientWidth, nextSequence(), generation());
      }).observe(editorElement);
      syncOutline();
      break;
  }
});

// An empty title bar moves the window; a double-click zooms it, as a native one would.
document.addEventListener('mousedown', event => {
  const target = event.target as HTMLElement;
  if (event.button === 0 && target.dataset.drag !== undefined) post({ kind: event.detail === 2 ? 'zoom' : 'drag' });
});

let layoutApplied: string | undefined;
Object.assign(window, {
  shell: {
    update({
      sidebarView,
      sidebarSearch,
      ...partial
    }: Partial<typeof state> & { sidebarView?: SidebarView | null; sidebarSearch?: FolderSearchView | null }): void {
      // Update progress arrives often and touches only the status line and Settings.
      if (!sidebarView && Object.keys(partial).length === 1 && partial.updates !== undefined) {
        state.updates = partial.updates;
        renderStatus();
        settings.refresh();
        return;
      }
      // Switching tabs sends the strip, the shared sidebar view and the presentation; when
      // the sidebar's shape is unchanged only the title bar and the sidebar rows redraw.
      const light = Object.keys(partial).every(key =>
        ['tabs', 'tab', 'activeTab', 'chosenTab', 'presentation', 'compile'].includes(key),
      );
      const shape = () => `${state.collapsed} ${state.page} ${state.sidebarWidth}`;
      const before = shape();
      Object.assign(state, partial);
      // A tab in the background stays out of view but awake, so switching back is quick;
      // it pauses animations meanwhile. A chosen tab comes into view transparent and
      // tells the host once a frame has drawn, so the window swaps it in already painted.
      const shown = state.tab !== null && state.activeTab === state.tab;
      if (shown === document.body.classList.contains('background')) {
        document.body.classList.toggle('background', !shown);
        // Papers were read in other tabs meanwhile.
        if (shown && state.library) libraryChanged();
        // Once this update has asked for the folders its sidebar shows, they are waited for.
        if (shown)
          queueMicrotask(() =>
            sidebarHost.whenListed(() =>
              requestAnimationFrame(() => requestAnimationFrame(() => post({ kind: 'painted' }))),
            ),
          );
      }
      // The window layout is a preset: choosing it shows or hides the sidebar.
      const layout = values()?.window_layout;
      if (layout && layout !== layoutApplied) {
        const first = layoutApplied === undefined;
        layoutApplied = layout;
        state.collapsed = layout === 'focus';
        if (!first) savePresentation();
      }
      // A remembered sidebar wins over the preset for new windows and the next launch.
      if (partial.presentation) {
        const remembered = partial.presentation;
        if (remembered.width) state.sidebarWidth = Math.min(420, Math.max(200, remembered.width));
        // The Outline page became the inspector's first tab. A new window or tab keeps the
        // page one is on; the host forgets it between launches (see where it reads it).
        if (remembered.page === 'outline') {
          state.page = 'files';
          state.inspector = true;
          state.inspectorTab = 'outline';
        } else if (remembered.page) state.page = remembered.page;
        if (typeof remembered.collapsed === 'boolean') state.collapsed = remembered.collapsed;
        if (typeof remembered.inspector === 'boolean') state.inspector = remembered.inspector;
        if (remembered.inspectorTab) state.inspectorTab = remembered.inspectorTab;
      }
      if (partial.notice) {
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => {
          state.notice = '';
          renderStatus();
        }, 4000);
      }
      if (partial.current !== undefined || partial.external !== undefined) closeContextMenu();
      if (sidebarSearch) adoptFolderSearch(sidebarSearch);
      if (sidebarView) sidebarHost.applyView(sidebarView);
      // The editor offers the project's labels and citation keys as they are read.
      if ('project' in partial) shareSymbols();
      if (light && shape() === before) {
        // The Project page counts each file's errors and warnings from the compile.
        const counts = 'compile' in partial && projectShown() && state.page === 'files';
        if (sidebarView || counts) renderSidebar({ quickOpen: () => palette.show(false), setPage });
        renderToolbar(overlays);
        if ('compile' in partial) renderPreview();
        return;
      }
      changed();
    },
    openReading,
    goToPage,
    readingFailed,
    /** Zoom and Find from the menu act on the pane with the keyboard; the rest on the PDF. */
    readingCommand(command: string): void {
      if (command.startsWith('zoom-') || command === 'find') zoomPane(command);
      else readingCommand(command);
    },
    openPicture,
    pictureFailed,
    pictureCommand,
    focusPicture,
    readingKept,
    readingNotKept,
    openLibrary,
    focusLibrary,
    findInLibrary,
    listsChanged: libraryChanged,
    focusReader,
    noteAttached,
    toggleNote,
    paperIdentified,
    identifyPaper,
    readingMoved,
    setReadingStatus,
    paperList,
    showPaper,
    paperNotFound,
    paperLookedUpAs,
    paperStatusFailed,
    paperFileReady,
    highlightList,
    cardNotes,
    /** The welcome page over this tab's new document, with what the host knows. */
    welcome(welcome: Welcome): void {
      showWelcome(welcome, {
        quickOpen: () => palette.show(false),
        palette: () => palette.show(true),
        settings: () => settings.show(),
      });
    },
    /** A new window waits, transparent, until its first document has drawn. */
    revealWhenDrawn(): void {
      requestAnimationFrame(() => requestAnimationFrame(() => post({ kind: 'drawn' })));
    },
    command(id: string): void {
      if (id === 'quick-open') palette.show(false);
      else if (id === 'command-palette') palette.show(true);
      else if (id.startsWith('settings')) settings.show(id.split(':')[1]);
      else if (id === 'toggle-sidebar') toggleSidebar();
      else if (id === 'show-files') setPage('files');
      else if (id === 'show-outline') showInspector('outline');
      else if (id === 'toggle-inspector') toggleInspector();
      else if (id === 'find-in-folder') findInFolder();
      else if (id === 'compile') compileLatex();
      // Any other palette command by id, such as `--show add-by-doi`.
      else
        commands(overlays)
          .find(command => command.id === id)
          ?.run();
    },
    /** Paste as Plain Text: the clipboard's text, which the host read, goes into the field
     * with the keyboard as typed text, or into the document with no conversion from HTML. */
    pastePlain(text: string): void {
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        !focused.closest('.cm-editor') &&
        (focused.matches('input, textarea') || focused.isContentEditable)
      )
        return void document.execCommand('insertText', false, text);
      if ((readingShown() && !noteFocused()) || pictureShown() || state.library) return;
      lino()?.pastePlain?.(text);
    },
    /** A menu's editor command. Its shortcut reaches the menu before the page, so a text
     * field outside the document keeps the keyboard: undo and redo act on the field and
     * formatting does nothing there. Fields the editor draws as part of the document,
     * such as a bibliography's form, leave the command to the editor. */
    menuCommand(command: string): void {
      // ⌘D selects the next match in text and bookmarks the page in a PDF being read.
      if (command === 'select-next-occurrence' && readingShown() && !noteFocused()) return toggleBookmark();
      const focused = document.activeElement;
      const field =
        focused instanceof HTMLElement &&
        !focused.closest('[data-menu-commands="editor"]') &&
        (focused.matches('input, textarea, select') || (focused.isContentEditable && !focused.closest('.cm-editor')));
      if (!field) return void lino()?.command(command);
      if (command === 'undo' || command === 'redo') document.execCommand(command);
    },
    listing: (relative: string, entries: Entry[], truncated: boolean) =>
      sidebarHost.listing(relative, entries, truncated),
    refresh: () => {
      sidebarHost.refresh();
      // The folder's notes may have flashcards.
      if (state.library) libraryChanged();
    },
    backlinks: (session: string, links: Backlink[]) => {
      if (receiveBacklinks(session, links) && outlineWanted()) renderInspector();
    },
    highlightPdf,
    results: (id: number, files: QuickFile[]) => palette.results(id, files),
    folderResults,
  },
});

// The editor's own files sit beside this page; load them after the layout exists.
function load(): Promise<void> {
  for (const href of ['editor.css', 'math.css']) {
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
  }
  return ['math.js', 'editor.js'].reduce(
    (previous, src) =>
      previous.then(
        () =>
          new Promise<void>((resolve, reject) => {
            const script = Object.assign(document.createElement('script'), { src });
            script.onload = () => resolve();
            script.onerror = () => reject(new Error(`Cannot load ${src}`));
            document.body.append(script);
          }),
      ),
    Promise.resolve(),
  );
}
// A page starts in the background until the host chooses its tab.
document.body.classList.add('background');
forwardShortcuts();
render();
post({ kind: 'ready' });
void load().catch(error => post({ kind: 'error', message: String(error) }));
