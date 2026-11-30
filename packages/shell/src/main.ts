import { hostEventName } from '@lino/protocol/webkit';
import type { EditorHostEvent } from '@lino/protocol/editor-host';
import { icon } from './icons.ts';
import { Palette, type Command } from './palette.ts';
import { Settings } from './settings.ts';
import { closeContextMenu, showContextMenu } from './context.ts';
import { renderSidebar, scrollToCurrentHeading, sidebarHost } from './sidebar.ts';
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
} from './state.ts';
import { t } from './i18n.ts';
import './styles.css';

// One page for the whole window: sidebar, title bar, the editor and a status
// line, with Quick Open and Settings drawn over them.
const toolbar = document.getElementById('toolbar')!;
const status = document.getElementById('status')!;
const editorElement = document.getElementById('editor')!;

const editorCommand = (id: string) => () => void lino()?.command(id);
const hostCommand = (id: string) => () => post({ kind: 'menu', id });
const commands = (): Command[] => [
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
  { id: 'settings', title: t('menu.settings', 'Settings'), shortcut: '⌘,', run: () => settings.show() },
  {
    id: 'toggle-sidebar',
    title: t('navigation.toggleSidebar', 'Toggle Sidebar'),
    shortcut: '⌘\\',
    run: () => toggleSidebar(),
  },
  { id: 'show-files', title: t('navigation.files', 'Show Files'), run: () => setPage('files') },
  { id: 'show-outline', title: t('writing.outline', 'Show Outline'), run: () => setPage('outline') },
  { id: 'find', title: t('menu.find', 'Find'), shortcut: '⌘F', run: editorCommand('find') },
  { id: 'replace', title: t('menu.replace', 'Find and Replace'), run: editorCommand('replace') },
  {
    id: 'toggle-source',
    title: t('menu.toggleSource', 'Toggle Source Mode'),
    shortcut: '⌘/',
    run: editorCommand('toggle-source'),
  },
  { id: 'undo', title: t('menu.undo', 'Undo'), shortcut: '⌘Z', run: editorCommand('undo') },
  { id: 'redo', title: t('menu.redo', 'Redo'), shortcut: '⇧⌘Z', run: editorCommand('redo') },
  { id: 'bold', title: t('format.bold', 'Bold'), run: editorCommand('bold') },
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
  { id: 'zoom-in', title: t('writing.zoomIn', 'Zoom In'), shortcut: '⌘=', run: editorCommand('zoom-in') },
  { id: 'zoom-out', title: t('writing.zoomOut', 'Zoom Out'), shortcut: '⌘-', run: editorCommand('zoom-out') },
  { id: 'zoom-reset', title: t('writing.zoomReset', 'Actual Size'), shortcut: '⌘0', run: editorCommand('zoom-reset') },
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
function setPage(page: 'files' | 'outline'): void {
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
  if (state.collapsed) {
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
    const leading = document.createElement('div');
    leading.className = 'toolbar-leading';
    leading.append(toggle, search);
    parts.push(leading);
  }
  const title = document.createElement('div');
  title.className = 'document-title';
  title.dataset.drag = '';
  const label = state.document?.label ?? t('document.untitled', 'Untitled');
  title.textContent = label;
  if (state.document?.dirty) {
    const edited = document.createElement('span');
    edited.className = 'edited';
    edited.textContent = ' — Edited';
    title.append(edited);
  }
  parts.push(title);
  toolbar.replaceChildren(...parts);
  window.document.title = label;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function renderStatus(): void {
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
  if (state.words !== null)
    items.push(
      state.selection
        ? t('navigation.selectionWords', '%ld words selected', state.words.toLocaleString())
        : t('navigation.words', '%ld words', state.words.toLocaleString()),
    );
  if (state.document) {
    const saved = saveState(state.document);
    if (saved) items.push(saved);
  }
  status.replaceChildren(
    ...items.map(text => {
      if (typeof text !== 'string') return text;
      const item = document.createElement('span');
      item.textContent = text;
      return item;
    }),
  );
}

function render(): void {
  applyTheme();
  document.body.classList.toggle('collapsed', state.collapsed);
  document.documentElement.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  renderSidebar({ quickOpen: () => palette.show(false), setPage });
  renderToolbar();
  renderStatus();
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
      if (sessionChanged) syncOutline();
      break;
    }
    case 'statistics':
      state.words = detail.counts.words;
      state.selection = detail.selection;
      renderStatus();
      break;
    case 'status':
      state.mode = detail.status.mode;
      state.cursor = { line: detail.status.cursorLine, column: detail.status.cursorColumn };
      state.zoom = detail.status.zoom;
      renderStatus();
      break;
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
    update(partial: Partial<typeof state>): void {
      Object.assign(state, partial);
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
      changed();
    },
    command(id: string): void {
      if (id === 'quick-open') palette.show(false);
      else if (id === 'command-palette') palette.show(true);
      else if (id.startsWith('settings')) settings.show(id.split(':')[1]);
      else if (id === 'toggle-sidebar') toggleSidebar();
    },
    listing: (relative: string, entries: Entry[], truncated: boolean) =>
      sidebarHost.listing(relative, entries, truncated),
    refresh: () => sidebarHost.refresh(),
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
render();
post({ kind: 'ready' });
void load().catch(error => post({ kind: 'error', message: String(error) }));
