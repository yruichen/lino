import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { searchBox } from './controls.ts';
import { icon, type IconName } from './icons.ts';
import { dialogArrives, switchTime } from './motion.ts';
import { values } from './state.ts';
import { t } from './i18n.ts';
import { appearance } from './settings/appearance.ts';
import { files } from './settings/files.ts';
import { general } from './settings/general.ts';
import { latex } from './settings/latex.ts';
import { updates } from './settings/updates.ts';
import { editing, writing } from './settings/writing.ts';
import { onSnippetDraft, snippets } from './settings/snippets.ts';

// Settings change the shared preferences through the runtime, which validates
// and saves them; the page redraws from the snapshot the host sends back.
type Page = 'general' | 'appearance' | 'writing' | 'latex' | 'updates';
const pages: [Page, string, string, IconName][] = [
  ['general', 'settings.general', 'General', 'sliders'],
  ['appearance', 'settings.appearance', 'Appearance', 'palette'],
  ['writing', 'settings.writing', 'Writing', 'pen'],
  ['latex', 'settings.latex', 'LaTeX', 'sigma'],
  ['updates', 'settings.updates', 'Updates', 'download'],
];
// Pages that were folded into another, for menu items and links that still name them.
const movedPages: Record<string, Page> = { editing: 'writing', snippets: 'writing', files: 'general' };
// The navigation draws a hairline after these pages: the app, the text, then Lino itself.
const groupEnds = new Set<Page>(['appearance', 'latex']);

const builders: Record<Page, (value: EditorPreferences) => HTMLElement[]> = {
  // The window, launch and saving, then the folders, the sidebar and images.
  general: value => [...general(value), ...files(value)],
  appearance,
  // How text looks and which modes it opens in, how typing behaves, then the user's snippets.
  writing: value => {
    const yours = snippets(value);
    yours[0].dataset.section = 'snippets';
    return [...writing(value), ...editing(value), ...yours];
  },
  latex,
  updates,
};

/** Shows only the rows that mention the query; a group whose title or note matches keeps all
 * its rows. Returns whether anything is left. */
function narrow(groups: HTMLElement[], query: string): boolean {
  let any = false;
  for (const element of groups) {
    const own = [element.querySelector('h4'), element.querySelector('.group-footer')]
      .map(part => part?.textContent?.toLocaleLowerCase() ?? '')
      .some(text => text.includes(query));
    let shown = false;
    for (const row of element.querySelectorAll<HTMLElement>('.group-box > .setting')) {
      row.hidden = !own && !row.textContent!.toLocaleLowerCase().includes(query);
      shown ||= !row.hidden;
    }
    element.hidden = !shown;
    any ||= shown;
  }
  return any;
}

export class Settings {
  private readonly backdrop = document.createElement('div');
  private readonly search = document.createElement('input');
  private readonly searchField = searchBox(this.search, 'settings-search');
  // The sheet and its two panes stay put while their contents are drawn again: WebKit on
  // Linux kept scrolling a pane that had been replaced, so the wheel stopped moving the
  // page after a page was chosen or a setting changed.
  private readonly sheet = document.createElement('div');
  private readonly title = document.createElement('h2');
  private readonly closeButton = document.createElement('button');
  private readonly nav = document.createElement('nav');
  private readonly content = document.createElement('div');
  /** The page and search the content shows, to keep its place when it is drawn again. */
  private shown = '';
  private page: Page = 'general';
  private section = '';
  private visible = false;
  private slidesUntil = 0;
  private settling: ReturnType<typeof setTimeout> | undefined;
  constructor() {
    this.backdrop.className = 'settings-backdrop';
    this.backdrop.addEventListener('mousedown', event => {
      if (event.target === this.backdrop) this.close();
    });
    this.backdrop.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.close();
    });
    onSnippetDraft(() => this.refresh());
    this.search.addEventListener('input', () => this.render());
    this.search.addEventListener('keydown', event => {
      // Escape clears a search before it closes Settings.
      if (event.key === 'Escape' && this.search.value) {
        event.stopPropagation();
        this.search.value = '';
        this.render();
      }
    });
    this.sheet.className = 'settings-sheet';
    this.sheet.tabIndex = -1;
    // The title and Close, over the page list and the page.
    const header = document.createElement('header');
    header.className = 'settings-header';
    this.closeButton.className = 'icon-button settings-close';
    this.closeButton.innerHTML = icon('close', 16);
    this.closeButton.addEventListener('click', () => this.close());
    header.append(this.title, this.closeButton);
    this.nav.className = 'settings-nav';
    this.content.className = 'settings-content';
    this.content.addEventListener('change', event => {
      if ((event.target as HTMLElement).classList.contains('switch')) this.slidesUntil = Date.now() + switchTime();
    });
    const body = document.createElement('div');
    body.className = 'settings-body';
    body.append(this.nav, this.content);
    this.sheet.append(header, body);
    this.backdrop.append(this.sheet);
  }
  get open(): boolean {
    return this.visible;
  }
  show(page?: string): void {
    // A page that moved into another opens there, scrolled to its part.
    this.section = page && page in movedPages ? page : '';
    if (page && page in movedPages) page = movedPages[page];
    if (pages.some(([name]) => name === page)) {
      this.page = page as Page;
      this.search.value = '';
    }
    if (!this.visible) {
      document.getElementById('overlay')!.append(this.backdrop);
      dialogArrives(this.backdrop, this.sheet);
    }
    this.visible = true;
    this.render();
  }
  close(): void {
    this.visible = false;
    this.backdrop.remove();
  }
  refresh(): void {
    if (!this.visible) return;
    // A switch still sliding is not replaced by a new one that has already arrived.
    clearTimeout(this.settling);
    const left = this.slidesUntil - Date.now();
    if (left > 0) this.settling = setTimeout(() => this.refresh(), left);
    else this.render();
  }
  private render(): void {
    const value = values();
    if (!value) return;
    const query = this.search.value.trim().toLocaleLowerCase();
    const searching = document.activeElement === this.search;
    const caret = [this.search.selectionStart, this.search.selectionEnd];
    this.title.textContent = t('menu.settings', 'Settings').replace('…', '');
    this.closeButton.title = t('menu.close', 'Close');
    const nav = this.nav;
    this.search.placeholder = t('workspace.quickSearch', 'Search');
    nav.replaceChildren(this.searchField);
    for (const [page, key, label, glyph] of pages) {
      const button = document.createElement('button');
      button.className = 'action';
      button.classList.toggle('chosen', !query && page === this.page);
      button.innerHTML = `${icon(glyph)}<span class="label"></span>`;
      button.querySelector('.label')!.textContent = t(key, label);
      button.addEventListener('click', () => {
        this.page = page;
        this.search.value = '';
        this.render();
      });
      nav.append(button);
      if (groupEnds.has(page))
        nav.append(Object.assign(document.createElement('hr'), { className: 'settings-divider' }));
    }
    const content = this.content;
    // The same page keeps its place as it is drawn again; another page starts at its top.
    const place = `${this.page}\n${query}`;
    const scroll = place === this.shown ? content.scrollTop : 0;
    this.shown = place;
    const heading = document.createElement('h3');
    content.replaceChildren(heading);
    if (query) {
      // Searching shows the matching rows of every page, each under its page's name.
      heading.textContent = t('workspace.quickSearch', 'Search');
      let found = false;
      for (const [page, key, label] of pages) {
        const groups = builders[page](value);
        if (!narrow(groups, query)) continue;
        found = true;
        const name = document.createElement('h4');
        name.className = 'search-page';
        name.textContent = t(key, label);
        content.append(name, ...groups);
      }
      if (!found) {
        const none = document.createElement('p');
        none.className = 'setting-detail';
        none.textContent = t('settings.noResults', 'No settings match “%@”.', this.search.value.trim());
        content.append(none);
      }
    } else {
      const [, key, label] = pages.find(([page]) => page === this.page)!;
      heading.textContent = t(key, label);
      content.append(...builders[this.page](value));
    }
    content.scrollTop = scroll;
    const section = this.section && content.querySelector(`[data-section="${this.section}"]`);
    this.section = '';
    if (section) section.scrollIntoView?.({ block: 'start' });
    if (searching) {
      this.search.focus();
      this.search.setSelectionRange(caret[0], caret[1]);
    } else if (!this.backdrop.contains(document.activeElement)) this.sheet.focus();
  }
}
