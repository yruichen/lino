import { hostEventName } from '@lino/protocol/webkit';
import type { EditorHostEvent } from '@lino/protocol/editor-host';
import { icon } from './icons.ts';
import { Palette, type Command } from './palette.ts';
import { Settings } from './settings.ts';
import { closeContextMenu, showContextMenu } from './context.ts';
import { cursorMoved, renderSidebar, scrollToCurrentHeading, sidebarHost, type SidebarView } from './sidebar.ts';
import { projectEdited, projectShown } from './project.ts';
import {
  compileLatex,
  documentChanged,
  highlightPdf,
  isBibliography,
  isLatex,
  previewHidden,
  renderPreview,
  shareSymbols,
  showInPdf,
  toggleLog,
  togglePreview,
} from './preview.ts';
import {
  changed,
  generation,
  lino,
  nextSequence,
  onChange,
  post,
  state,
  values,
  type DocumentInfo,
  type Entry,
  type QuickFile,
  type SidebarPage,
} from './state.ts';
import { t } from './i18n.ts';
import { showWelcome, welcomeStateChanged, type Welcome } from './welcome.ts';
import {
  focusReader,
  goToPage,
  highlightSelection,
  noteAttached,
  noteFocused,
  noteShown,
  openReading,
  identifyPaper,
  paperIdentified,
  paperLookedUp,
  toggleNote,
  pageBookmarked,
  readingCommand,
  readingFailed,
  readingName,
  readingNote,
  readingNotKept,
  readingPage,
  readingPages,
  readingProblem,
  readingShown,
  readingZoom,
  toggleBookmark,
} from './reading.ts';
import { paperFileIdentified, paperFileReady, paperList, relistPapers } from './papers.ts';
import './styles.css';

// One page for the whole window: sidebar, title bar, the editor and a status
// line, with Quick Open and Settings drawn over them.
const toolbar = document.getElementById('toolbar')!;
const status = document.getElementById('status')!;
const editorElement = document.getElementById('editor')!;

const editorCommand = (id: string) => () => void lino()?.command(id);
const hostCommand = (id: string) => () => post({ kind: 'menu', id });
// Zoom acts on the pane with the keyboard: the editor, or a PDF being read.
const zoomPane = (id: string) => (readingShown() && !noteFocused() ? readingCommand(id) : editorCommand(id)());
const zoomCommand = (id: string) => () => zoomPane(id);
// A document's kind decides its tools: Markdown formats and previews in place; LaTeX stays
// source and compiles to the PDF beside it; a bibliography is a library over its source;
// a PDF is read, never edited, and its Markdown note beside it takes Markdown's tools.
// None offers another's commands.
const documentKind = () =>
  readingShown() ? 'reading' : isLatex() ? 'latex' : isBibliography() ? 'bibliography' : 'markdown';
/** Commands that act on an editor document, which a reading tab has only with its note. */
const editing = new Set(['save', 'save-as', 'find', 'replace', 'undo', 'redo']);
const commands = (): Command[] =>
  everyCommand().filter(command => {
    const kind = documentKind();
    const note = kind === 'reading' && noteShown();
    if (command.mode && command.mode !== kind && !(note && command.mode === 'markdown')) return false;
    return !(kind === 'reading' && !note && editing.has(command.id));
  });
const everyCommand = (): Command[] => [
  { id: 'new', title: t('menu.new', 'New Document'), shortcut: '⌘N', run: hostCommand('new') },
  { id: 'open', title: t('menu.open', 'Open…'), shortcut: '⌘O', run: hostCommand('open') },
  {
    id: 'open-folder',
    title: t('workspace.openFolder', 'Open Folder…'),
    shortcut: '⇧⌘O',
    run: hostCommand('open-folder'),
  },
  { id: 'save', title: t('menu.save', 'Save'), shortcut: '⌘S', run: hostCommand('save') },
  { id: 'save-as', title: t('menu.saveAs', 'Save As…'), shortcut: '⇧⌘S', run: hostCommand('save-as') },
  { id: 'quick-open', title: t('workspace.quick', 'Quick Open'), shortcut: '⌘P', run: () => palette.show(false) },
  { id: 'my-library', title: t('library.title', 'My Library'), run: hostCommand('my-library') },
  { id: 'settings', title: t('menu.settings', 'Settings'), shortcut: '⌘,', run: () => settings.show() },
  {
    id: 'toggle-sidebar',
    title: t('navigation.toggleSidebar', 'Toggle Sidebar'),
    shortcut: '⌘\\',
    run: () => toggleSidebar(),
  },
  { id: 'show-files', title: t('navigation.files', 'Show Files'), run: () => setPage('files') },
  { id: 'show-outline', title: t('writing.outline', 'Show Outline'), run: () => setPage('outline') },
  { id: 'show-papers', title: t('reading.showPapers', 'Show Papers'), run: () => setPage('papers') },
  { id: 'find', title: t('menu.find', 'Find'), shortcut: '⌘F', run: editorCommand('find') },
  { id: 'replace', title: t('menu.replace', 'Find and Replace'), run: editorCommand('replace') },
  { id: 'undo', title: t('menu.undo', 'Undo'), shortcut: '⌘Z', run: editorCommand('undo') },
  { id: 'redo', title: t('menu.redo', 'Redo'), shortcut: '⇧⌘Z', run: editorCommand('redo') },
  { id: 'zoom-in', title: t('writing.zoomIn', 'Zoom In'), shortcut: '⌘=', run: zoomCommand('zoom-in') },
  { id: 'zoom-out', title: t('writing.zoomOut', 'Zoom Out'), shortcut: '⌘-', run: zoomCommand('zoom-out') },
  { id: 'zoom-reset', title: t('writing.zoomReset', 'Actual Size'), shortcut: '⌘0', run: zoomCommand('zoom-reset') },
  {
    id: 'bookmark-page',
    title: t('reading.bookmarkPage', 'Bookmark This Page'),
    shortcut: '⌘D',
    mode: 'reading',
    run: toggleBookmark,
  },
  {
    id: 'highlight-selection',
    title: t('reading.highlightTitle', 'Highlight and quote in the note'),
    shortcut: '⌃⌘H',
    mode: 'reading',
    run: () => void highlightSelection(),
  },
  {
    id: 'open-note',
    title: t('reading.toggleNoteCommand', 'Show or Hide Note'),
    mode: 'reading',
    run: () => post({ kind: 'open-note' }),
  },
  ...latexCommands(),
  {
    id: 'toggle-library',
    title: t('bibliography.toggle', 'Show Library or Source'),
    shortcut: '⌘/',
    mode: 'bibliography',
    run: editorCommand('toggle-source'),
  },
  {
    id: 'add-by-doi',
    title: t('bibliography.addByDoi', 'Add Entry by DOI or arXiv…'),
    mode: 'bibliography',
    run: editorCommand('add-by-doi'),
  },
  ...markdownCommands().map(command => ({ ...command, mode: 'markdown' as const })),
];
const latexCommands = (): Command[] => [
  { id: 'compile', title: t('latex.compile', 'Compile LaTeX'), shortcut: '⌘B', mode: 'latex', run: compileLatex },
  { id: 'toggle-preview', title: 'Show or Hide PDF', mode: 'latex', run: togglePreview },
  { id: 'show-in-pdf', title: 'Show Line in PDF', shortcut: '⌘J', mode: 'latex', run: showInPdf },
  { id: 'compile-log', title: 'Show or Hide Compile Log', mode: 'latex', run: toggleLog },
  { id: 'latex-settings', title: 'LaTeX Settings…', mode: 'latex', run: () => settings.show('latex') },
  { id: 'export-pdf', title: 'Save PDF…', mode: 'latex', run: hostCommand('export-pdf') },
];
const markdownCommands = (): Command[] => [
  {
    id: 'toggle-source',
    title: t('menu.toggleSource', 'Toggle Source Mode'),
    shortcut: '⌘/',
    run: editorCommand('toggle-source'),
  },
  { id: 'bold', title: t('format.bold', 'Bold'), shortcut: '⌘B', run: editorCommand('bold') },
  { id: 'italic', title: t('format.italic', 'Italic'), run: editorCommand('italic') },
  { id: 'strikethrough', title: t('format.strikethrough', 'Strikethrough'), run: editorCommand('strikethrough') },
  { id: 'highlight', title: t('format.highlight', 'Highlight'), run: editorCommand('highlight') },
  { id: 'inline-code', title: t('format.inlineCode', 'Inline Code'), run: editorCommand('inline-code') },
  { id: 'link', title: t('format.link', 'Link'), run: editorCommand('link') },
  ...[1, 2, 3, 4, 5, 6].map(level => ({
    id: `heading-${level}`,
    title: t('format.headingLevel', `Heading ${level}`, level),
    run: editorCommand(`heading-${level}`),
  })),
  { id: 'paragraph', title: t('format.paragraph', 'Paragraph'), run: editorCommand('paragraph') },
  { id: 'bullet-list', title: t('format.bulletList', 'Bulleted List'), run: editorCommand('bullet-list') },
  { id: 'ordered-list', title: t('format.orderedList', 'Numbered List'), run: editorCommand('ordered-list') },
  { id: 'task-list', title: t('format.taskList', 'Task List'), run: editorCommand('task-list') },
  { id: 'blockquote', title: t('format.blockquote', 'Quote'), run: editorCommand('blockquote') },
  { id: 'code-block', title: t('format.codeBlock', 'Code Block'), run: editorCommand('code-block') },
  { id: 'insert-table', title: t('format.insertTable', 'Insert Table'), run: editorCommand('insert-table') },
  { id: 'math-block', title: t('format.mathBlock', 'Math Block'), run: editorCommand('math-block') },
  { id: 'insert-diagram', title: t('format.diagram', 'Diagram'), run: editorCommand('insert-diagram') },
  { id: 'horizontal-rule', title: t('format.rule', 'Horizontal Rule'), run: editorCommand('horizontal-rule') },
  { id: 'insert-footnote', title: t('format.footnote', 'Footnote'), run: editorCommand('insert-footnote') },
  { id: 'insert-toc', title: t('format.toc', 'Table of Contents'), run: editorCommand('insert-toc') },
  { id: 'insert-frontmatter', title: t('format.metadata', 'Front Matter'), run: editorCommand('insert-frontmatter') },
  { id: 'focus-mode', title: t('writing.focus', 'Focus Mode'), run: editorCommand('focus-mode') },
  { id: 'typewriter-mode', title: t('writing.typewriter', 'Typewriter Mode'), run: editorCommand('typewriter-mode') },
  { id: 'export-html', title: t('export.html', 'Export HTML…'), run: hostCommand('export-html') },
  { id: 'export-pdf', title: t('export.pdf', 'Export PDF…'), run: hostCommand('export-pdf') },
];

let outlineShown = false;
let outlineOwner: string | undefined;
/** The editor publishes headings only while something shows them: the Outline page or Quick Open. */
function syncOutline(): void {
  const wanted = (!state.collapsed && state.page === 'outline') || palette.open;
  const owner = state.document?.sessionId;
  if (!owner || !lino() || (wanted === outlineShown && owner === outlineOwner)) return;
  outlineShown = wanted;
  outlineOwner = owner;
  lino()!.setOutlineVisible(wanted, nextSequence(), owner, generation());
}
const palette = new Palette(commands, () => syncOutline());
const settings = new Settings();

/** Remembers the sidebar's width, page and visibility for new windows and the next launch. */
function savePresentation(): void {
  post({
    kind: 'presentation',
    value: { width: state.sidebarWidth, page: state.page, collapsed: state.collapsed },
  });
}
function setPage(page: SidebarPage): void {
  if (page === 'papers') relistPapers();
  state.page = page;
  state.collapsed = false;
  changed();
  savePresentation();
}
function toggleSidebar(): void {
  state.collapsed = !state.collapsed;
  changed();
  savePresentation();
}

// The sidebar's edge drags to resize it.
const resizer = document.getElementById('resizer')!;
resizer.addEventListener('mousedown', event => {
  event.preventDefault();
  const start = event.clientX,
    width = state.sidebarWidth;
  document.body.classList.add('resizing');
  const move = (next: MouseEvent) => {
    state.sidebarWidth = Math.round(Math.min(420, Math.max(200, width + next.clientX - start)));
    document.documentElement.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing');
    savePresentation();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
resizer.addEventListener('dblclick', () => {
  state.sidebarWidth = 264;
  document.documentElement.style.setProperty('--sidebar-width', '264px');
  savePresentation();
});

function applyTheme(): void {
  const mode = values()?.theme ?? 'system';
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const colors = state.palette?.[dark ? 'dark' : 'light'];
  const root = document.documentElement;
  // Only the roles the chrome draws with; the palette also names editor-only colours such as `selection`.
  for (const role of ['bg', 'sidebar', 'text', 'muted', 'border', 'accent'])
    if (colors?.[role]) root.style.setProperty(`--${role}`, colors[role]);
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.density = values()?.interface_density ?? 'comfortable';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => changed());

function saveState(document: DocumentInfo): string {
  if (document.saving) return t('navigation.saving', 'Saving…');
  if (document.autosaveError) return 'Autosave paused';
  if (document.recoveryState === 'error') return 'Draft not protected';
  if (document.dirty) return document.hasFile ? 'Edited' : 'Not saved';
  return document.hasFile ? t('status.saved', 'Saved') : '';
}

function renderToolbar(): void {
  const parts: HTMLElement[] = [];
  if (state.collapsed) parts.push(toolbarLeading());
  // An untitled document goes by the numbered name the host gives its tab ("Untitled 2").
  const label = readingShown()
    ? readingName()
    : (state.document?.label ??
      state.tabs.find(tab => tab.id === state.tab)?.label ??
      t('document.untitled', 'Untitled'));
  // One document keeps a quiet centred title; a second tab brings up the strip.
  if (state.tabs.length > 1) parts.push(renderTabs());
  else {
    const title = document.createElement('div');
    title.className = 'document-title';
    title.dataset.drag = '';
    title.textContent = label;
    if (state.document?.dirty) {
      const edited = document.createElement('span');
      edited.className = 'edited';
      edited.textContent = ' — Edited';
      title.append(edited);
    }
    parts.push(title);
  }
  // New sits at the right end, before any controls a kind of document adds.
  parts.push(newTab());
  // A LaTeX document's PDF has its own panel button at the window's right edge,
  // mirroring the sidebar's at the left; it stays put whether the PDF shows or not.
  if (isLatex()) {
    const shown = !previewHidden();
    const name = shown ? t('latex.hidePdf', 'Hide PDF') : t('latex.showPdf', 'Show PDF');
    pdfToggle.title = name;
    pdfToggle.setAttribute('aria-label', name);
    pdfToggle.setAttribute('aria-pressed', String(shown));
    parts.push(pdfTrailing);
  }
  // A bibliography switches between its library and its source in the same place.
  if (isBibliography()) {
    viewSwitch.title = `${t('bibliography.toggle', 'Show Library or Source')} (⌘/)`;
    for (const [button, mode, name] of [
      [libraryButton, 'visual', t('bibliography.library', 'Library')],
      [sourceButton, 'source', t('bibliography.source', 'Source')],
    ] as const) {
      button.textContent = name;
      button.classList.toggle('chosen', state.mode === mode);
      button.setAttribute('aria-pressed', String(state.mode === mode));
    }
    parts.push(viewTrailing);
  }
  // A PDF being read shows where the reader is and marks the page in view.
  if (readingShown() && readingPages()) {
    pageIndicator.textContent = `${readingPage() + 1} / ${readingPages()}`;
    const marked = pageBookmarked();
    const name = marked
      ? t('reading.removeBookmark', 'Remove Bookmark')
      : t('reading.bookmarkPage', 'Bookmark This Page');
    bookmarkButton.title = `${name} (⌘D)`;
    bookmarkButton.setAttribute('aria-label', name);
    bookmarkButton.setAttribute('aria-pressed', String(marked));
    bookmarkButton.classList.toggle('marked', marked);
    const notes = noteShown()
      ? t('reading.hideNote', 'Hide Note (%@)', readingNote())
      : t('reading.showNote', 'Show Note (%@)', readingNote());
    noteButton.title = notes;
    noteButton.setAttribute('aria-label', notes);
    noteButton.setAttribute('aria-pressed', String(noteShown()));
    parts.push(readingTrailing);
  }
  placeChildren(toolbar, parts);
  window.document.title = label;
}

/** Puts `nodes` in `parent` in order, leaving those already in place untouched: the title
 * bar redraws while a button may be held down (a press that takes focus from the editor
 * sends status updates), and a button replaced between press and release loses its click. */
function placeChildren(parent: HTMLElement, nodes: HTMLElement[]): void {
  const kept = new Set<Element>(nodes);
  for (const child of [...parent.children]) if (!kept.has(child)) child.remove();
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
}

// The title bar's controls are made once and updated in place, so a held press survives a redraw.
let leadingControls: HTMLElement | undefined;
function toolbarLeading(): HTMLElement {
  if (leadingControls) return leadingControls;
  const toggle = document.createElement('button');
  toggle.className = 'icon-button';
  toggle.title = 'Show sidebar (⌘\\)';
  toggle.innerHTML = icon('sidebar', 17);
  toggle.addEventListener('click', toggleSidebar);
  const search = document.createElement('button');
  search.className = 'icon-button';
  search.title = 'Search (⌘P)';
  search.innerHTML = icon('search', 16);
  search.addEventListener('click', () => palette.show(false));
  leadingControls = document.createElement('div');
  leadingControls.className = 'toolbar-leading';
  leadingControls.append(toggle, search);
  return leadingControls;
}
function trailingWith(control: HTMLElement): HTMLElement {
  const trailing = document.createElement('div');
  trailing.className = 'toolbar-trailing';
  trailing.append(control);
  return trailing;
}
// A LaTeX document's PDF panel button.
const pdfToggle = document.createElement('button');
pdfToggle.className = 'icon-button';
pdfToggle.innerHTML = icon('panelRight', 17);
pdfToggle.addEventListener('click', () => togglePreview());
const pdfTrailing = trailingWith(pdfToggle);
// A bibliography's Library/Source switch.
const viewSwitch = document.createElement('div');
viewSwitch.className = 'segmented view-switch';
viewSwitch.setAttribute('role', 'group');
// A segment is chosen as it is pressed, as the tab strip's tabs are: a press that takes focus
// from the source editor sets off redraws and saving, and a click waiting for the release
// could be lost on the way. Choosing the shown view again does nothing, so the click that
// follows a press, or one from the keyboard, is harmless.
function viewButton(mode: 'visual' | 'source'): HTMLButtonElement {
  const button = document.createElement('button');
  const choose = editorCommand(mode);
  button.addEventListener('mousedown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    choose();
  });
  button.addEventListener('click', choose);
  return button;
}
const libraryButton = viewButton('visual');
const sourceButton = viewButton('source');
viewSwitch.append(libraryButton, sourceButton);
// A PDF's page number and bookmark button.
const pageIndicator = document.createElement('span');
pageIndicator.className = 'page-indicator';
const bookmarkButton = document.createElement('button');
bookmarkButton.className = 'icon-button';
bookmarkButton.innerHTML = icon('bookmark', 16);
bookmarkButton.addEventListener('click', toggleBookmark);
// The paper's note, where highlights are quoted.
const noteButton = document.createElement('button');
noteButton.className = 'icon-button';
noteButton.innerHTML = icon('file', 16);
noteButton.addEventListener('click', () => post({ kind: 'open-note' }));
const readingTrailing = trailingWith(pageIndicator);
readingTrailing.append(bookmarkButton, noteButton);
const viewTrailing = trailingWith(viewSwitch);

// The strip and each tab are made once and updated in place, like the other title bar
// controls, so a press on a close or New button survives the redraw it causes.
let tabStrip: HTMLElement | undefined;
/** New, at the title bar's right end whether one document or many are open. It covers
 * the bar's full height, so a press just above or below the icon makes a tab rather
 * than moving the window. */
let newTabButton: HTMLElement | undefined;
/** Runs `action` when the button is pressed rather than released. Each tab is its own page
 * with its own title bar, and a tab change brings another page to the front: a press
 * made just after one, as in quick repeated clicks, would otherwise end on a different
 * page and never count as a click. The keyboard still activates it with a click. */
function onPress(button: HTMLElement, action: () => void): void {
  button.addEventListener('mousedown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  });
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (event.detail === 0) action();
  });
}
function newTab(): HTMLElement {
  if (!newTabButton) {
    newTabButton = document.createElement('button');
    newTabButton.className = 'tab-new';
    newTabButton.innerHTML = icon('plus', 15);
    onPress(newTabButton, () => post({ kind: 'menu', id: 'new' }));
  }
  newTabButton.title = `${t('menu.new', 'New')} (⌘N)`;
  newTabButton.setAttribute('aria-label', t('menu.new', 'New'));
  return newTabButton;
}
const tabItems = new Map<number, HTMLElement>();

function tabItem(id: number): HTMLElement {
  const existing = tabItems.get(id);
  if (existing) return existing;
  const item = document.createElement('div');
  item.className = 'tab';
  item.setAttribute('role', 'tab');
  const name = document.createElement('span');
  name.className = 'tab-label';
  const close = document.createElement('button');
  close.className = 'tab-close';
  close.innerHTML = icon('close', 12);
  // Closing a tab in the background does not choose it first; closing on the press keeps
  // quick closes from ending on the page that comes forward.
  onPress(close, () => post({ kind: 'tab-close', id }));
  item.append(name, close);
  item.addEventListener('mousedown', event => {
    if (event.button === 0 && id !== chosenTab()) post({ kind: 'tab-select', id });
  });
  // A middle click closes, as in browsers.
  item.addEventListener('auxclick', event => {
    if (event.button === 1) post({ kind: 'tab-close', id });
  });
  tabItems.set(id, item);
  return item;
}

/** The window's tabs, which scroll sideways once they reach their narrowest; New stays
 * at the end in view. The strip's empty space still moves the window. */
let tabRow: HTMLElement | undefined;
let shownTab: number | null = null;
/** The tab marked in the strip: the window's chosen tab, which may be a new tab still
 * opening while this page stays in view. */
const chosenTab = (): number | null => state.chosenTab ?? state.tab;
/** Fades the row's edge on a side where tabs continue out of view. */
function markHiddenTabs(): void {
  if (!tabRow) return;
  const { scrollLeft, scrollWidth, clientWidth } = tabRow;
  tabRow.classList.toggle('more-before', scrollLeft > 1);
  tabRow.classList.toggle('more-after', scrollLeft + clientWidth < scrollWidth - 1);
}
function renderTabs(): HTMLElement {
  if (!tabStrip) {
    tabStrip = document.createElement('div');
    tabStrip.className = 'tabs';
    tabStrip.dataset.drag = '';
    tabRow = document.createElement('div');
    tabRow.className = 'tab-row';
    tabRow.dataset.drag = '';
    tabRow.setAttribute('role', 'tablist');
    // A mouse wheel scrolls the row sideways.
    tabRow.addEventListener(
      'wheel',
      event => {
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        tabRow!.scrollLeft += event.deltaY;
        event.preventDefault();
      },
      { passive: false },
    );
    tabStrip.append(tabRow);
    tabRow.addEventListener('scroll', markHiddenTabs, { passive: true });
    new ResizeObserver(markHiddenTabs).observe(tabRow);
  }
  const open = new Set(state.tabs.map(tab => tab.id));
  for (const id of tabItems.keys()) if (!open.has(id)) tabItems.delete(id);
  const chosen = chosenTab();
  const items = state.tabs.map(tab => {
    const item = tabItem(tab.id);
    item.title = tab.label;
    item.setAttribute('aria-selected', String(tab.id === chosen));
    item.classList.toggle('active', tab.id === chosen);
    item.classList.toggle('dirty', tab.dirty);
    const name = item.querySelector('.tab-label')!;
    if (name.textContent !== tab.label) name.textContent = tab.label;
    const close = item.querySelector<HTMLElement>('.tab-close')!;
    close.title = t('menu.close', 'Close');
    close.setAttribute('aria-label', close.title);
    return item;
  });
  placeChildren(tabRow!, items);
  markHiddenTabs();
  // The chosen tab scrolls into view when it changes, such as a new tab at the end.
  if (chosen !== shownTab) {
    shownTab = chosen;
    const active = chosen === null ? undefined : tabItems.get(chosen);
    requestAnimationFrame(() => active?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  return tabStrip;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function renderStatus(): void {
  if (readingShown()) return renderReadingStatus();
  const items: (string | HTMLElement)[] = [];
  if (state.notice) items.push(state.notice);
  if (state.external === 'changed' || state.external === 'deleted') {
    const external = document.createElement('button');
    external.className = 'status-action';
    external.textContent =
      state.external === 'deleted'
        ? t('status.externalDeleted', 'Deleted by another app')
        : t('status.externalChanged', 'Changed by another app — Reload');
    if (state.external === 'changed') external.addEventListener('click', () => post({ kind: 'reload' }));
    items.push(external);
  }
  if (state.mode === 'source' && state.cursor) items.push(`Ln ${state.cursor.line}, Col ${state.cursor.column}`);
  if (Math.abs(state.zoom - 1) > 0.001) items.push(`${Math.round(state.zoom * 100)}%`);
  // A bibliography counts entries in its library, not words.
  if (state.words !== null && !isBibliography() && values()?.show_word_count !== false)
    items.push(
      state.selection
        ? t('navigation.selectionWords', '%ld words selected', state.words.toLocaleString())
        : t('navigation.words', '%ld words', state.words.toLocaleString()),
    );
  if (state.document) {
    const saved = saveState(state.document);
    if (saved) items.push(saved);
  }
  // Which kind of document this is, so its tools never come as a surprise.
  const mode = document.createElement('span');
  mode.className = `status-mode ${documentKind()}`;
  mode.textContent = isLatex() ? 'LaTeX' : isBibliography() ? 'BibTeX' : 'Markdown';
  status.replaceChildren(
    ...(state.document ? [mode] : []),
    ...items.map(text => {
      if (typeof text !== 'string') return text;
      const item = document.createElement('span');
      item.textContent = text;
      return item;
    }),
  );
}

/** A PDF being read: its kind, the page, the zoom, and whether its notes can be kept. */
function renderReadingStatus(): void {
  const mode = document.createElement('span');
  mode.className = 'status-mode reading';
  mode.textContent = 'PDF';
  const items = [mode];
  const text = (value: string) => {
    const item = document.createElement('span');
    item.textContent = value;
    items.push(item);
  };
  if (state.notice) text(state.notice);
  if (readingPages()) text(t('reading.pageOf', 'Page %@ of %@', String(readingPage() + 1), String(readingPages())));
  if (Math.abs(readingZoom() - 1) > 0.001) text(`${Math.round(readingZoom() * 100)}%`);
  if (readingProblem()) text(readingProblem());
  status.replaceChildren(...items);
}

function render(): void {
  applyTheme();
  document.body.classList.toggle('collapsed', state.collapsed);
  document.documentElement.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  renderSidebar({ quickOpen: () => palette.show(false), setPage });
  renderToolbar();
  renderStatus();
  renderPreview();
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
        state.currentHeading = null;
        outlineOwner = undefined;
      }
      renderToolbar();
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
      renderStatus();
      break;
    case 'status': {
      const switched = state.mode !== detail.status.mode;
      state.mode = detail.status.mode;
      state.cursor = { line: detail.status.cursorLine, column: detail.status.cursorColumn };
      state.zoom = detail.status.zoom;
      if (switched && isBibliography()) renderToolbar();
      renderStatus();
      cursorMoved();
      break;
    }
    case 'outline':
      state.headingToken = detail.token;
      state.currentHeading = detail.current;
      if (detail.entries) state.headings = detail.entries;
      if (detail.entries || state.page === 'outline') renderSidebar({ quickOpen: () => palette.show(false), setPage });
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
    update({ sidebarView, ...partial }: Partial<typeof state> & { sidebarView?: SidebarView | null }): void {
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
        if (shown) requestAnimationFrame(() => requestAnimationFrame(() => post({ kind: 'painted' })));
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
        if (remembered.page) state.page = remembered.page;
        if (typeof remembered.collapsed === 'boolean') state.collapsed = remembered.collapsed;
      }
      if (partial.notice) {
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => {
          state.notice = '';
          renderStatus();
        }, 4000);
      }
      if (partial.current !== undefined || partial.external !== undefined) closeContextMenu();
      if (sidebarView) sidebarHost.applyView(sidebarView);
      // The editor offers the project's labels and citation keys as they are read.
      if ('project' in partial) shareSymbols();
      if (light && shape() === before) {
        // The Project page counts each file's errors and warnings from the compile.
        const counts = 'compile' in partial && projectShown() && state.page === 'files';
        if (sidebarView || counts) renderSidebar({ quickOpen: () => palette.show(false), setPage });
        renderToolbar();
        if ('compile' in partial) renderPreview();
        return;
      }
      changed();
    },
    openReading,
    goToPage,
    readingFailed,
    /** Zoom from the menu acts on the pane with the keyboard; the rest on the PDF. */
    readingCommand(command: string): void {
      if (command.startsWith('zoom-')) zoomPane(command);
      else readingCommand(command);
    },
    readingNotKept,
    focusReader,
    noteAttached,
    toggleNote,
    paperIdentified,
    paperLookedUp,
    paperList,
    paperFileReady,
    paperFileIdentified,
    identifyPaper,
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
      else if (id === 'show-outline') setPage('outline');
      else if (id === 'show-papers') setPage('papers');
      else if (id === 'compile') compileLatex();
      // Any other palette command by id, such as `--show add-by-doi`.
      else
        commands()
          .find(command => command.id === id)
          ?.run();
    },
    /** A menu's editor command. Its shortcut reaches the menu before the page, so a text
     * field outside the document keeps the keyboard: undo and redo act on the field and
     * formatting does nothing there. Fields the editor draws as part of the document,
     * such as a bibliography's form, leave the command to the editor. */
    menuCommand(command: string): void {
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
    refresh: () => sidebarHost.refresh(),
    highlightPdf,
    results: (id: number, files: QuickFile[]) => palette.results(id, files),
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
render();
post({ kind: 'ready' });
void load().catch(error => post({ kind: 'error', message: String(error) }));
