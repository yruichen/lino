import { fileIcon, icon } from './icons.ts';
import { lino, post, state, type QuickFile } from './state.ts';
import { t, keys } from './i18n.ts';
import { fileFolder } from './file-folder.ts';
import { dialogArrives } from './motion.ts';

// ⌘P opens files and this document's headings; ⇧⌘P (or a leading ">") lists commands.
// File matching and ranking stay in the runtime; headings are filtered here.
export interface Command {
  id: string;
  title: string;
  shortcut?: string;
  /** Offered only for this kind of document; otherwise for any. */
  mode?: 'markdown' | 'latex' | 'bibliography' | 'table' | 'reading' | 'picture' | 'papers';
  run(): void;
}
interface Item {
  /** What kind of thing it is, where a list mixes kinds; commands are all one. */
  icon?: string;
  title: string;
  detail: string;
  /** The group it is listed under; none for commands, which the ">" already names. */
  section: string;
  run(): void;
}

export class Palette {
  private readonly backdrop = document.createElement('div');
  private readonly panel = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly list = document.createElement('div');
  private items: Item[] = [];
  private files: QuickFile[] = [];
  private selected = 0;
  private request = 0;
  private visible = false;
  private readonly commands: () => Command[];
  private readonly onVisibility: (visible: boolean) => void;
  constructor(commands: () => Command[], onVisibility: (visible: boolean) => void) {
    this.commands = commands;
    this.onVisibility = onVisibility;
    this.backdrop.className = 'palette-backdrop';
    this.panel.className = 'palette';
    this.input.className = 'palette-input';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.list.className = 'palette-list';
    this.panel.append(this.input, this.list);
    this.backdrop.append(this.panel);
    this.backdrop.addEventListener('mousedown', event => {
      if (event.target === this.backdrop) this.close();
    });
    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('keydown', event => this.key(event));
  }
  get open(): boolean {
    return this.visible;
  }
  show(commands: boolean): void {
    if (!this.visible) {
      document.getElementById('overlay')!.append(this.backdrop);
      dialogArrives(this.backdrop, this.panel);
      this.visible = true;
      this.onVisibility(true);
    }
    this.input.value = commands ? '>' : '';
    this.files = [];
    this.update();
    this.input.focus();
  }
  close(): void {
    if (!this.visible) return;
    this.visible = false;
    this.backdrop.remove();
    lino()?.focusEditor();
    this.onVisibility(false);
  }
  /** File results from the runtime; older requests are ignored. */
  results(id: number, files: QuickFile[]): void {
    if (id !== this.request || !this.visible) return;
    this.files = files;
    this.render();
  }
  /** Headings changed while the palette is open. */
  refresh(): void {
    if (this.visible) this.render();
  }
  private get commandMode(): boolean {
    return this.input.value.startsWith('>');
  }
  private update(): void {
    this.selected = 0;
    this.input.placeholder = this.commandMode
      ? t('workspace.commandPalettePlaceholder', 'Search commands')
      : t('navigation.searchFiles', 'Search files…');
    if (!this.commandMode) {
      this.request += 1;
      post({ kind: 'search', id: this.request, query: this.input.value.trim() });
    }
    this.render();
  }
  private render(): void {
    const query = (this.commandMode ? this.input.value.slice(1) : this.input.value).trim().toLowerCase();
    const matches = (text: string) => !query || text.toLowerCase().includes(query);
    if (this.commandMode) {
      this.items = this.commands()
        // A command's id is its English name (suggest-edits), so the English words find
        // it whatever language the titles are in.
        .filter(command => matches(command.title) || matches(command.id.replace(/-/g, ' ')))
        .map(command => ({
          title: command.title,
          detail: keys(command.shortcut ?? ''),
          section: '',
          run: command.run,
        }));
    } else {
      const headings = state.headings
        .filter(heading => matches(heading.title))
        .slice(0, query ? 8 : 12)
        .map(heading => ({
          icon: icon('heading'),
          title: heading.title || t('analysis.untitled', 'Untitled heading'),
          detail: '',
          section: t('navigation.onThisPage', 'On this page'),
          run: () => {
            lino()?.navigateHeading(heading.from, state.headingToken);
          },
        }));
      const files = this.files.map(file => ({
        icon: fileIcon(file.name),
        title: file.name,
        detail: fileFolder(file.path, file.location || state.root || ''),
        // Before a query, the recent files come first, with no folder of their own named.
        section: query || file.location ? t('palette.files', 'Files') : t('palette.recent', 'Recent'),
        run: () => post({ kind: 'open-file', path: file.path }),
      }));
      this.items = [...headings, ...files];
    }
    this.selected = Math.min(this.selected, Math.max(0, this.items.length - 1));
    const fragment = document.createDocumentFragment();
    let section = '';
    this.items.forEach((item, index) => {
      if (item.section !== section) {
        section = item.section;
        const title = document.createElement('div');
        title.className = 'palette-section';
        title.textContent = section;
        fragment.append(title);
      }
      const row = document.createElement('div');
      row.className = 'palette-item';
      row.classList.toggle('selected', index === this.selected);
      row.innerHTML = `${item.icon ?? ''}<span class="label"></span><span class="detail"></span>`;
      row.querySelector('.label')!.textContent = item.title;
      row.querySelector('.detail')!.textContent = item.detail;
      row.addEventListener('mousemove', () => {
        if (this.selected !== index) {
          this.selected = index;
          this.render();
        }
      });
      row.addEventListener('click', () => this.run(index));
      fragment.append(row);
    });
    if (!this.items.length) {
      const empty = document.createElement('div');
      empty.className = 'palette-empty';
      empty.textContent = this.commandMode
        ? t('palette.noCommands', 'No matching commands')
        : query
          ? t('palette.noMatches', 'No matches')
          : t('palette.typeToSearch', 'Type to search files');
      fragment.append(empty);
    }
    this.list.replaceChildren(fragment);
    this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }
  private run(index: number): void {
    const item = this.items[index];
    if (!item) return;
    this.close();
    item.run();
  }
  private key(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === 'Escape') this.close();
    else if (event.key === 'Enter') this.run(this.selected);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.selected = (this.selected + step + this.items.length) % Math.max(1, this.items.length);
      this.render();
    } else return;
    event.preventDefault();
  }
}
