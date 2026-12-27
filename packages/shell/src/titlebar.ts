// The title bar: the document's title or the strip of tabs, New, and the controls the
// shown kind of document adds at the right.
import { fileIcon, fileKind, icon } from './icons.ts';
import { isBibliography, isLatex, previewHidden, togglePreview } from './preview.ts';
import { toggleInspector } from './inspector.ts';
import { post, state } from './state.ts';
import { t, keys } from './i18n.ts';
import {
  noteShown,
  pageBookmarked,
  readingName,
  readingNote,
  readingPage,
  readingPages,
  readingShown,
  toggleBookmark,
} from './reading.ts';
import { editorCommand } from './commands.ts';
import { toggleSidebar } from './presentation.ts';

/** What the title bar's controls open over the page. */
export interface TitleBarActions {
  quickOpen(): void;
}

const toolbar = document.getElementById('toolbar')!;

export function renderToolbar(actions: TitleBarActions): void {
  const parts: HTMLElement[] = [];
  if (state.collapsed) parts.push(toolbarLeading(actions));
  // An untitled document goes by the numbered name the host gives its tab ("Untitled 2").
  const label = readingShown()
    ? readingName()
    : (state.document?.label ??
      state.tabs.find(tab => tab.id === state.tab)?.label ??
      t('document.untitled', 'Untitled'));
  // One document keeps a quiet title beside the controls; a second tab brings up the strip.
  if (state.tabs.length > 1) parts.push(renderTabs());
  else {
    const title = document.createElement('div');
    title.className = 'document-title';
    title.dataset.drag = '';
    title.innerHTML = `${fileIcon(label)}<span class="label"></span>`;
    title.querySelector('.label')!.textContent = label;
    if (state.document?.dirty) {
      const edited = document.createElement('span');
      edited.className = 'edited';
      edited.textContent = `— ${t('status.edited', 'Edited')}`;
      title.append(edited);
    }
    parts.push(title);
  }
  // New sits at the right end, before any controls a kind of document adds.
  parts.push(newTab());
  // A bibliography switches between its references and its source in the same place, and a
  // TeX file between its Document view and its source (⌘/ comments a line there).
  if (isBibliography() || isLatex()) {
    const latex = isLatex();
    viewSwitch.title = latex
      ? keys(`${t('latex.toggleDocument', 'Show Document or Source')} (⌥⌘/)`)
      : keys(`${t('bibliography.toggle', 'Show References or Source')} (⌘/)`);
    for (const [button, mode, name] of [
      [libraryButton, 'visual', latex ? t('latex.document', 'Document') : t('bibliography.library', 'References')],
      [sourceButton, 'source', latex ? t('latex.source', 'Source') : t('bibliography.source', 'Source')],
    ] as const) {
      button.textContent = name;
      button.classList.toggle('chosen', state.mode === mode);
      button.setAttribute('aria-pressed', String(state.mode === mode));
    }
    parts.push(viewTrailing);
  }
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
  // A PDF being read shows where the reader is and marks the page in view.
  if (readingShown() && readingPages()) {
    pageIndicator.textContent = `${readingPage() + 1} / ${readingPages()}`;
    const marked = pageBookmarked();
    const name = marked
      ? t('reading.removeBookmark', 'Remove Bookmark')
      : t('reading.bookmarkPage', 'Bookmark This Page');
    bookmarkButton.title = keys(`${name} (⌘D)`);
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
  if (state.document || readingShown()) {
    const shown = state.inspector;
    const name = shown
      ? t('inspector.hide', 'Hide Inspector (%@)', '⌥⌘I')
      : t('inspector.show', 'Show Inspector (%@)', '⌥⌘I');
    inspectorToggle.title = name;
    inspectorToggle.setAttribute('aria-label', name);
    inspectorToggle.setAttribute('aria-pressed', String(shown));
    parts.push(inspectorTrailing);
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
function toolbarLeading(actions: TitleBarActions): HTMLElement {
  if (leadingControls) return leadingControls;
  const toggle = document.createElement('button');
  toggle.className = 'icon-button';
  toggle.title = t('sidebar.show', 'Show sidebar (%@)', '⌘\\');
  toggle.innerHTML = icon('sidebar', 17);
  toggle.addEventListener('click', toggleSidebar);
  const search = document.createElement('button');
  search.className = 'icon-button';
  search.title = t('titlebar.search', 'Search (%@)', '⌘P');
  search.innerHTML = icon('search', 16);
  search.addEventListener('click', () => actions.quickOpen());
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
// The inspector's button, at the right end for every kind of document.
const inspectorToggle = document.createElement('button');
inspectorToggle.className = 'icon-button';
inspectorToggle.innerHTML = icon('inspector', 17);
inspectorToggle.addEventListener('click', () => toggleInspector());
const inspectorTrailing = trailingWith(inspectorToggle);
// A bibliography's References/Source switch.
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
  newTabButton.title = keys(`${t('menu.new', 'New')} (⌘N)`);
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
  const mark = document.createElement('i');
  mark.className = 'tab-mark';
  item.append(mark, name, close);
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
    item.title = tab.folder ? `${tab.label} — ${tab.folder}` : tab.label;
    item.setAttribute('aria-selected', String(tab.id === chosen));
    item.classList.toggle('active', tab.id === chosen);
    item.classList.toggle('dirty', tab.dirty);
    const name = item.querySelector('.tab-label')!;
    // Two tabs of one name, such as two projects' main.tex, also show their folders.
    if (name.textContent !== tab.label + (tab.folder ?? '')) {
      name.textContent = tab.label;
      item.querySelector('.tab-mark')!.innerHTML = fileIcon(tab.label);
      // The rule under the open tab is in its document's ink.
      item.dataset.kind = fileKind(tab.label);
      if (tab.folder) {
        const folder = document.createElement('span');
        folder.className = 'tab-folder';
        folder.textContent = tab.folder;
        name.append(folder);
      }
    }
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
