import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { icon } from './icons.ts';
import { baseName, post, setPreference, state, values } from './state.ts';
import { t } from './i18n.ts';

// Settings change the shared preferences through the runtime, which validates
// and saves them; the page redraws from the snapshot the host sends back.
type Page = 'general' | 'appearance' | 'writing' | 'latex' | 'files';
const pages: [Page, string, string][] = [
  ['general', 'settings.general', 'General'],
  ['appearance', 'settings.appearance', 'Appearance'],
  ['writing', 'settings.writing', 'Writing'],
  ['latex', 'settings.latex', 'LaTeX'],
  ['files', 'settings.files', 'Files'],
];
const languages: [string, string][] = [
  ['system', 'System'],
  ['en', 'English'],
  ['zh-Hans', '简体中文'],
  ['zh-Hant', '繁體中文'],
  ['ja', '日本語'],
  ['ko', '한국어'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['de', 'Deutsch'],
];
const widths: [string, string, number | null][] = [
  ['Narrow', 'fixed', 640],
  ['Medium', 'adaptive', null],
  ['Wide', 'fixed', 1040],
  ['Full', 'fixed', 2000],
];
const spacings = [140, 160, 180, 200];
const fonts = [
  'Georgia',
  'Charter',
  'Iowan Old Style',
  'Palatino',
  'Times New Roman',
  'Helvetica Neue',
  'Avenir Next',
  'Inter',
  'PingFang SC',
  'Songti SC',
  'Menlo',
];

function field(label: string, control: HTMLElement, detail?: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'setting';
  const name = document.createElement('div');
  name.className = 'setting-label';
  name.textContent = label;
  const body = document.createElement('div');
  body.className = 'setting-control';
  body.append(control);
  if (detail) {
    const note = document.createElement('p');
    note.className = 'setting-detail';
    note.textContent = detail;
    body.append(note);
  }
  row.append(name, body);
  return row;
}
function segmented<T extends string>(options: [T, string][], current: T, choose: (value: T) => void): HTMLElement {
  const group = document.createElement('div');
  group.className = 'segmented';
  for (const [value, label] of options) {
    const button = document.createElement('button');
    button.textContent = label;
    button.classList.toggle('chosen', value === current);
    button.addEventListener('click', () => choose(value));
    group.append(button);
  }
  return group;
}
function toggle(label: string, checked: boolean, change: (checked: boolean) => void): HTMLElement {
  const wrapper = document.createElement('label');
  wrapper.className = 'toggle';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => change(input.checked));
  wrapper.append(input, document.createTextNode(label));
  return wrapper;
}
function select(options: [string, string][], current: string, choose: (value: string) => void): HTMLElement {
  const element = document.createElement('select');
  for (const [value, label] of options) element.append(new Option(label, value, false, value === current));
  element.addEventListener('change', () => choose(element.value));
  return element;
}
function stack(...children: HTMLElement[]): HTMLElement {
  const element = document.createElement('div');
  element.className = 'stack';
  element.append(...children);
  return element;
}
const set = <K extends keyof EditorPreferences>(key: K, value: EditorPreferences[K]) =>
  setPreference(next => {
    next[key] = value;
  });

function general(value: EditorPreferences): HTMLElement[] {
  return [
    field(
      t('settings.windowLayout', 'Window layout'),
      segmented(
        [
          ['focus', t('settings.layoutFocus', 'Focus')],
          ['project', t('settings.layoutProject', 'Project')],
        ],
        value.window_layout,
        layout => set('window_layout', layout),
      ),
      t(
        'settings.layoutDetail',
        'Focus hides the sidebar; press ⌘P to switch files or jump to a heading. Project keeps files and the outline beside the page.',
      ),
    ),
    field(
      t('settings.density', 'Density'),
      segmented(
        [
          ['comfortable', t('settings.densityComfortable', 'Comfortable')],
          ['compact', t('settings.densityCompact', 'Compact')],
        ],
        value.interface_density,
        density => set('interface_density', density),
      ),
    ),
    field(
      t('settings.language', 'Language'),
      select(
        languages.map(([code, name]) => [code, code === 'system' ? t('language.system', name) : name]),
        value.language,
        language => set('language', language),
      ),
    ),
  ];
}

function appearance(value: EditorPreferences): HTMLElement[] {
  const themes = document.createElement('div');
  themes.className = 'themes';
  for (const theme of state.themes) {
    const card = document.createElement('button');
    card.className = 'theme';
    card.classList.toggle('chosen', theme.id === value.theme_family);
    card.innerHTML = `<span class="swatch"><i></i><i></i></span><span class="theme-name"></span>`;
    const [light, dark] = card.querySelectorAll<HTMLElement>('.swatch i');
    for (const [part, colors] of [
      [light, theme.light],
      [dark, theme.dark],
    ] as const) {
      part.style.background = colors.bg;
      part.style.color = colors.text;
      part.style.borderColor = colors.border;
      part.innerHTML = `<b style="background:${colors.accent}"></b><b style="background:${colors.text}"></b><b style="background:${colors.muted}"></b>`;
    }
    card.querySelector('.theme-name')!.textContent = theme.name;
    card.addEventListener('click', () => set('theme_family', theme.id));
    themes.append(card);
  }
  return [
    field(
      t('settings.appearance', 'Appearance'),
      segmented(
        [
          ['light', t('settings.light', 'Light')],
          ['dark', t('settings.dark', 'Dark')],
          ['system', t('settings.appearanceAuto', 'Automatic')],
        ],
        value.theme,
        theme => set('theme', theme),
      ),
    ),
    field(t('settings.theme', 'Theme'), themes),
    field(t('settings.customThemes', 'Custom themes'), customThemes(value)),
    field(t('settings.background', 'Background image'), background(value)),
  ];
}

function button(label: string, run: () => void): HTMLElement {
  const element = document.createElement('button');
  element.className = 'pill';
  element.textContent = label;
  element.addEventListener('click', run);
  return element;
}

function customThemes(value: EditorPreferences): HTMLElement {
  const row = document.createElement('div');
  row.className = 'setting-row';
  row.append(
    button(t('settings.importTheme', 'Import Theme…'), () => post({ kind: 'import-theme' })),
    button(t('settings.exportTheme', 'Export Theme…'), () => post({ kind: 'export-theme' })),
  );
  if (value.custom_themes.some(theme => theme.id === value.theme_family))
    row.append(
      button(t('settings.removeTheme', 'Remove Theme'), () =>
        setPreference(next => {
          next.custom_themes = next.custom_themes.filter(theme => theme.id !== next.theme_family);
          next.theme_family = 'paper';
        }),
      ),
    );
  return row;
}

function background(value: EditorPreferences): HTMLElement {
  const row = document.createElement('div');
  row.className = 'setting-row';
  const name = document.createElement('span');
  name.textContent = value.background_image
    ? baseName(value.background_image)
    : t('settings.noBackground', 'No background image');
  row.append(
    name,
    button(t('settings.chooseBackground', 'Choose Image…'), () => post({ kind: 'background' })),
  );
  if (value.background_image)
    row.append(button(t('settings.removeBackground', 'Remove'), () => post({ kind: 'background', remove: true })));
  if (!value.background_image) return row;
  const opacity = document.createElement('input');
  opacity.type = 'range';
  opacity.min = '0';
  opacity.max = '100';
  opacity.className = 'range-input';
  opacity.value = String(value.background_opacity);
  opacity.addEventListener('change', () => set('background_opacity', Number(opacity.value)));
  const label = document.createElement('label');
  label.className = 'toggle';
  label.append('Visibility', opacity);
  return stack(row, label);
}

function writing(value: EditorPreferences): HTMLElement[] {
  const font = document.createElement('input');
  font.className = 'text-input';
  font.placeholder = t('settings.themeFont', 'Theme font');
  font.value = value.body_font;
  font.setAttribute('list', 'setting-fonts');
  const list = document.createElement('datalist');
  list.id = 'setting-fonts';
  for (const name of fonts) list.append(new Option(name));
  font.addEventListener('change', () => set('body_font', font.value.trim()));
  const size = document.createElement('input');
  size.type = 'number';
  size.min = '10';
  size.max = '40';
  size.className = 'number-input';
  size.value = String(value.font_size);
  size.disabled = value.use_theme_font_size;
  size.addEventListener('change', () => {
    const points = Math.round(Number(size.value));
    if (points >= 10 && points <= 40)
      setPreference(next => {
        next.font_size = points;
        next.use_theme_font_size = false;
      });
  });
  const heights = [...spacings];
  if (!value.use_theme_line_height && !heights.includes(value.line_height)) heights.push(value.line_height);
  const spacing = select(
    [
      ['0', t('settings.lineSpacingTheme', 'Theme')],
      ...heights.sort((a, b) => a - b).map(height => [String(height), String(height / 100)] as [string, string]),
    ],
    value.use_theme_line_height ? '0' : String(value.line_height),
    chosen =>
      setPreference(next => {
        next.use_theme_line_height = chosen === '0';
        if (chosen !== '0') next.line_height = Number(chosen);
      }),
  );
  const width = widths.findIndex(
    ([, mode, pixels]) => mode === value.content_width && (pixels === null || pixels === value.page_width),
  );
  return [
    field(t('settings.bodyFont', 'Body font'), stack(font, list)),
    field(
      t('settings.fontSize', 'Font size'),
      stack(
        size,
        toggle(t('settings.useThemeSize', 'Use the theme’s size'), value.use_theme_font_size, checked =>
          set('use_theme_font_size', checked),
        ),
      ),
    ),
    field(t('settings.lineHeight', 'Line spacing'), spacing),
    field(
      t('settings.pageWidth', 'Page width'),
      segmented(
        widths.map(([label], index) => [String(index), t(`settings.width${label}`, label)] as [string, string]),
        String(width),
        index =>
          setPreference(next => {
            const [, mode, pixels] = widths[Number(index)];
            next.content_width = mode;
            if (pixels !== null) next.page_width = pixels;
          }),
      ),
    ),
    field(
      t('settings.editing', 'Editing'),
      stack(
        toggle(t('settings.checkSpelling', 'Check spelling'), value.spell_check, checked =>
          set('spell_check', checked),
        ),
        toggle(t('settings.continueLists', 'Continue lists on Return'), value.continue_lists, checked =>
          set('continue_lists', checked),
        ),
      ),
    ),
    field(
      t('settings.code', 'Code blocks'),
      stack(
        toggle(t('settings.codeWrap', 'Wrap long lines'), value.code_wrap, checked => set('code_wrap', checked)),
        toggle(t('settings.codeNumbers', 'Show line numbers'), value.code_numbers, checked =>
          set('code_numbers', checked),
        ),
      ),
    ),
    field(
      t('settings.saving', 'Saving'),
      toggle(t('settings.autosavePause', 'Save automatically after a pause'), value.auto_save, checked =>
        set('auto_save', checked),
      ),
    ),
  ];
}

function latex(value: EditorPreferences): HTMLElement[] {
  return [
    field(
      'Engine',
      segmented(
        [
          ['xelatex', 'XeLaTeX'],
          ['lualatex', 'LuaLaTeX'],
          ['pdflatex', 'pdfLaTeX'],
        ],
        value.latex_engine as 'xelatex' | 'lualatex' | 'pdflatex',
        engine => set('latex_engine', engine),
      ),
      'XeLaTeX and LuaLaTeX use the fonts on this computer and handle Chinese, Japanese and other scripts; ' +
        'pdfLaTeX is the fastest for documents in Latin script. A document can choose its own with a first line ' +
        'such as % !TEX program = lualatex.',
    ),
    field(
      'Compiling',
      toggle('Compile after a pause in typing', value.latex_auto_compile, checked =>
        set('latex_auto_compile', checked),
      ),
      'Saving and ⌘B always compile. With this on, the PDF also follows your typing without saving the file.',
    ),
  ];
}

function files(value: EditorPreferences): HTMLElement[] {
  const navigation = state.navigation;
  const folders = stack();
  for (const location of navigation?.values.locations ?? []) {
    const row = document.createElement('div');
    row.className = 'folder-row';
    row.innerHTML = `${icon('folder')}<span class="label"></span><button class="link-button"></button>`;
    row.querySelector('.label')!.textContent = baseName(location);
    row.title = location;
    row.querySelector('button')!.textContent = t('settings.removeFolder', 'Remove');
    row.querySelector('button')!.addEventListener('click', () =>
      post({
        kind: 'navigation',
        values: { ...navigation!.values, locations: navigation!.values.locations.filter(path => path !== location) },
      }),
    );
    folders.append(row);
  }
  const add = document.createElement('button');
  add.className = 'pill';
  add.textContent = t('navigation.addFolder', 'Add Folder…');
  add.addEventListener('click', () => post({ kind: 'choose-folder' }));
  folders.append(add);
  return [
    field(
      t('settings.imagesLabel', 'Images'),
      segmented(
        [
          ['reference', t('settings.imageReference', 'Link to the original')],
          ['copy', t('settings.imageCopy', 'Copy next to the document')],
        ],
        value.image_insertion,
        mode => set('image_insertion', mode),
      ),
    ),
    field(
      t('settings.folders', 'Folders'),
      folders,
      t('settings.foldersDetail', 'Folders appear in the sidebar and in ⌘P search.'),
    ),
    field(
      t('settings.fileNames', 'File names'),
      toggle(
        t('settings.showExtensions', 'Show file extensions'),
        navigation?.values.show_extensions ?? true,
        checked => post({ kind: 'navigation', values: { ...navigation!.values, show_extensions: checked } }),
      ),
    ),
  ];
}

export class Settings {
  private readonly backdrop = document.createElement('div');
  private page: Page = 'general';
  private visible = false;
  constructor() {
    this.backdrop.className = 'settings-backdrop';
    this.backdrop.addEventListener('mousedown', event => {
      if (event.target === this.backdrop) this.close();
    });
    this.backdrop.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.close();
    });
  }
  get open(): boolean {
    return this.visible;
  }
  show(page?: string): void {
    if (pages.some(([name]) => name === page)) this.page = page as Page;
    if (!this.visible) document.getElementById('overlay')!.append(this.backdrop);
    this.visible = true;
    this.render();
  }
  close(): void {
    this.visible = false;
    this.backdrop.remove();
  }
  refresh(): void {
    if (this.visible) this.render();
  }
  private render(): void {
    const value = values();
    if (!value) return;
    const sheet = document.createElement('div');
    sheet.className = 'settings';
    sheet.tabIndex = -1;
    const nav = document.createElement('nav');
    nav.className = 'settings-nav';
    const title = document.createElement('h2');
    title.textContent = t('menu.settings', 'Settings').replace('…', '');
    nav.append(title);
    for (const [page, key, label] of pages) {
      const button = document.createElement('button');
      button.className = 'action';
      button.classList.toggle('chosen', page === this.page);
      button.textContent = t(key, label);
      button.addEventListener('click', () => {
        this.page = page;
        this.render();
      });
      nav.append(button);
    }
    const content = document.createElement('div');
    content.className = 'settings-content';
    const heading = document.createElement('h3');
    const [, key, label] = pages.find(([page]) => page === this.page)!;
    heading.textContent = t(key, label);
    const close = document.createElement('button');
    close.className = 'icon-button settings-close';
    close.title = 'Close';
    close.innerHTML = icon('close', 16);
    close.addEventListener('click', () => this.close());
    content.append(heading, close);
    const rows = { general, appearance, writing, latex, files }[this.page](value);
    content.append(...rows);
    sheet.append(nav, content);
    const scroll = this.backdrop.querySelector('.settings-content')?.scrollTop ?? 0;
    this.backdrop.replaceChildren(sheet);
    content.scrollTop = scroll;
    if (!this.backdrop.contains(document.activeElement)) sheet.focus();
  }
}
