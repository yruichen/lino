import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { ThemeDefinition } from '@lino/protocol/generated/ThemeDefinition';
import { icon, type IconName } from './icons.ts';
import { baseName, post, setPreference, state, values } from './state.ts';
import { t } from './i18n.ts';

// Settings change the shared preferences through the runtime, which validates
// and saves them; the page redraws from the snapshot the host sends back.
type Page = 'general' | 'appearance' | 'writing' | 'editing' | 'latex' | 'files';
const pages: [Page, string, string, IconName][] = [
  ['general', 'settings.general', 'General', 'sliders'],
  ['appearance', 'settings.appearance', 'Appearance', 'palette'],
  ['writing', 'settings.writing', 'Writing', 'pen'],
  ['editing', 'settings.editing', 'Editing', 'text'],
  ['latex', 'settings.latex', 'LaTeX', 'sigma'],
  ['files', 'settings.files', 'Files', 'folder'],
];
// The navigation draws a hairline after these pages: the app, the text, the files.
const groupEnds = new Set<Page>(['appearance', 'latex']);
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
const saveDelays = [1, 2, 5, 10, 30];
const compileDelays = [500, 1000, 1500, 3000, 5000];
const seconds_ = (value: number) => t('settings.seconds', '%@ s', value.toLocaleString());

// A page is a list of groups; a group is a titled list of rows divided by hairlines, each
// with its label and help on the left and its control on the right. Wide controls sit
// under their label.
function row(label: string, control: HTMLElement | null, detail?: string, wide = false): HTMLElement {
  const element = document.createElement('div');
  element.className = 'setting';
  element.classList.toggle('wide', wide);
  const text = document.createElement('div');
  text.className = 'setting-text';
  if (label) {
    const name = document.createElement('div');
    name.className = 'setting-label';
    name.textContent = label;
    text.append(name);
  }
  if (detail) {
    const note = document.createElement('p');
    note.className = 'setting-note';
    note.textContent = detail;
    text.append(note);
  }
  element.append(text);
  if (control) {
    const body = document.createElement('div');
    body.className = 'setting-control';
    body.append(control);
    element.append(body);
  }
  return element;
}
function group(title: string, rows: HTMLElement[], footer?: string): HTMLElement {
  const element = document.createElement('section');
  element.className = 'group';
  if (title) {
    const heading = document.createElement('h4');
    heading.textContent = title;
    element.append(heading);
  }
  const box = document.createElement('div');
  box.className = 'group-box';
  box.append(...rows);
  element.append(box);
  if (footer) {
    const note = document.createElement('p');
    note.className = 'group-footer';
    note.textContent = footer;
    element.append(note);
  }
  return element;
}
function switchRow(label: string, checked: boolean, change: (checked: boolean) => void, detail?: string): HTMLElement {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'switch';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', label);
  input.checked = checked;
  input.addEventListener('change', () => change(input.checked));
  const element = row(label, input, detail);
  // The whole row flips the switch, as in the system settings.
  element.addEventListener('click', event => {
    if (event.target !== input) input.click();
  });
  return element;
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
function select(options: [string, string][], current: string, choose: (value: string) => void): HTMLElement {
  const element = document.createElement('select');
  for (const [value, label] of options) element.append(new Option(label, value, false, value === current));
  element.addEventListener('change', () => choose(element.value));
  return element;
}
function button(label: string, run: () => void): HTMLElement {
  const element = document.createElement('button');
  element.className = 'pill';
  element.textContent = label;
  element.addEventListener('click', run);
  return element;
}
function buttons(...children: HTMLElement[]): HTMLElement {
  const element = document.createElement('div');
  element.className = 'setting-row';
  element.append(...children);
  return element;
}
const set = <K extends keyof EditorPreferences>(key: K, value: EditorPreferences[K]) =>
  setPreference(next => {
    next[key] = value;
  });

function general(value: EditorPreferences): HTMLElement[] {
  return [
    group(t('settings.window', 'Window'), [
      row(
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
      row(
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
      row(
        t('settings.language', 'Language'),
        select(
          languages.map(([code, name]) => [code, code === 'system' ? t('language.system', name) : name]),
          value.language,
          language => set('language', language),
        ),
      ),
      row(
        t('settings.openIn', 'Open files in'),
        segmented(
          [
            ['tab', t('settings.openInTab', 'Tabs')],
            ['window', t('settings.openInWindow', 'New windows')],
          ],
          value.open_in,
          where => set('open_in', where),
        ),
        t(
          'settings.openInDetail',
          'For File ▸ Open, Open Recent and the Dock menu. Files clicked in the sidebar open in the same window.',
        ),
      ),
    ]),
    group(t('settings.startup', 'At launch'), [
      switchRow(
        t('settings.reopenDocuments', 'Reopen the documents that were open when Lino quit'),
        value.reopen_documents,
        checked => set('reopen_documents', checked),
        t(
          'settings.reopenDetail',
          'Only saved files reopen. Unsaved documents are offered through draft recovery instead.',
        ),
      ),
    ]),
    group(t('settings.saving', 'Saving'), [
      switchRow(t('settings.autosavePause', 'Save automatically after a pause'), value.auto_save, checked =>
        set('auto_save', checked),
      ),
      ...(value.auto_save
        ? [
            row(
              t('settings.saveAfter', 'Save after'),
              segmented(
                saveDelays.map(seconds => [String(seconds), seconds_(seconds)] as [string, string]),
                String(value.auto_save_delay),
                seconds => set('auto_save_delay', Number(seconds)),
              ),
            ),
          ]
        : []),
    ]),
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
    group('', [
      row(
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
    ]),
    group(t('settings.theme', 'Theme'), [
      row('', themes, undefined, true),
      row(
        t('settings.customThemes', 'Custom themes'),
        customThemes(value),
        t(
          'settings.customizeDetail',
          'Customize copies the chosen theme so you can change its name, fonts and every color for light and dark. Export a theme to share it.',
        ),
        true,
      ),
    ]),
    ...themeEditor(value),
    group(t('settings.background', 'Background image'), background(value)),
  ];
}

function customThemes(value: EditorPreferences): HTMLElement {
  const row = buttons();
  const chosen = state.themes.find(theme => theme.id === value.theme_family);
  if (chosen) row.append(button(t('settings.customizeTheme', 'Customize…'), () => customize(chosen.definition)));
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

/** Copies a theme into a new custom one and chooses it, so its editor opens below. */
function customize(base: ThemeDefinition): void {
  const name = t('settings.themeCopyName', '%@ Copy', base.light.name_en || base.name);
  const copy: ThemeDefinition = structuredClone(base);
  copy.id = `custom-${base.id.replace(/^custom-/, '').replace(/-[a-z0-9]+$/, '')}-${Date.now().toString(36)}`;
  renameTheme(copy, name);
  setPreference(next => {
    next.custom_themes = [...next.custom_themes, copy];
    next.theme_family = copy.id;
  });
}
function renameTheme(theme: ThemeDefinition, name: string): void {
  theme.name = name;
  for (const variant of [theme.light, theme.dark]) variant.name = variant.name_en = name;
}
/** Changes the chosen custom theme; the runtime validates and saves the whole set. */
function editTheme(id: string, edit: (theme: ThemeDefinition) => void): void {
  setPreference(next => {
    next.custom_themes = next.custom_themes.map(theme => {
      if (theme.id !== id) return theme;
      const copy = structuredClone(theme);
      edit(copy);
      return copy;
    });
  });
}
// Every role a theme names, in the order the editor lists them.
const colorRoles: [string, string][] = [
  ['bg', 'Page'],
  ['surface', 'Panels'],
  ['sidebar', 'Sidebar'],
  ['sidebarActive', 'Sidebar selection'],
  ['border', 'Borders'],
  ['text', 'Text'],
  ['heading', 'Headings'],
  ['muted', 'Secondary text'],
  ['quote', 'Quotes'],
  ['link', 'Links'],
  ['accent', 'Accent'],
  ['focus', 'Focus ring'],
  ['selection', 'Selection'],
  ['match', 'Search matches'],
  ['error', 'Errors'],
  ['code', 'Code background'],
  ['keyword', 'Code keywords'],
  ['string', 'Code strings'],
  ['number', 'Code numbers'],
];
// The color grid stays open across the redraw each color change causes.
let colorsOpen = false;

function themeEditor(value: EditorPreferences): HTMLElement[] {
  const theme = value.custom_themes.find(theme => theme.id === value.theme_family);
  if (!theme) return [];
  const name = document.createElement('input');
  name.className = 'text-input';
  name.value = theme.name;
  name.addEventListener('change', () => {
    const next = name.value.trim();
    if (next) editTheme(theme.id, edited => renameTheme(edited, next));
  });
  const fonts = document.createElement('input');
  fonts.className = 'text-input wide';
  fonts.value = theme.font_families.join(', ');
  fonts.addEventListener('change', () => {
    const families = fonts.value
      .split(',')
      .map(family => family.trim())
      .filter(Boolean);
    if (families.length) editTheme(theme.id, edited => (edited.font_families = families));
  });
  const grid = document.createElement('div');
  grid.className = 'color-grid';
  for (const heading of ['', t('settings.light', 'Light'), t('settings.dark', 'Dark')]) {
    const cell = document.createElement('span');
    cell.className = 'color-heading';
    cell.textContent = heading;
    grid.append(cell);
  }
  for (const [role, label] of colorRoles) {
    const name = document.createElement('span');
    name.textContent = t(`color.${role}`, label);
    grid.append(name);
    for (const variant of ['light', 'dark'] as const) {
      const input = document.createElement('input');
      input.type = 'color';
      input.className = 'color-input';
      input.value = theme[variant].colors[role] ?? '#000000';
      input.title = `${name.textContent} · ${input.value.toUpperCase()}`;
      input.addEventListener('change', () =>
        editTheme(theme.id, edited => (edited[variant].colors[role] = input.value.toUpperCase())),
      );
      grid.append(input);
    }
  }
  const colors = document.createElement('details');
  colors.className = 'colors';
  colors.open = colorsOpen;
  colors.addEventListener('toggle', () => (colorsOpen = colors.open));
  const summary = document.createElement('summary');
  summary.textContent = t('settings.editColors', 'Edit Colors');
  colors.append(summary, grid);
  return [
    group(t('settings.editTheme', 'Edit Theme'), [
      row(t('settings.themeName', 'Theme name'), name),
      row(
        t('settings.themeFonts', 'Theme fonts'),
        fonts,
        t('settings.themeFontsDetail', 'Font names separated by commas; the first one installed is used.'),
        true,
      ),
      row(t('settings.themeColors', 'Colors'), colors, undefined, true),
    ]),
  ];
}

function background(value: EditorPreferences): HTMLElement[] {
  const choose = buttons(button(t('settings.chooseBackground', 'Choose Image…'), () => post({ kind: 'background' })));
  if (value.background_image)
    choose.append(button(t('settings.removeBackground', 'Remove'), () => post({ kind: 'background', remove: true })));
  const rows = [
    row(
      value.background_image ? baseName(value.background_image) : t('settings.noBackground', 'No background image'),
      choose,
    ),
  ];
  if (value.background_image) {
    const opacity = document.createElement('input');
    opacity.type = 'range';
    opacity.min = '0';
    opacity.max = '100';
    opacity.className = 'range-input';
    opacity.value = String(value.background_opacity);
    opacity.addEventListener('change', () => set('background_opacity', Number(opacity.value)));
    rows.push(row(t('settings.backgroundVisibility', 'Visibility'), opacity));
  }
  return rows;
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
  const fontField = document.createElement('div');
  fontField.append(font, list);
  const size = document.createElement('input');
  size.type = 'number';
  size.min = '10';
  size.max = '40';
  size.className = 'number-input';
  size.value = String(value.font_size);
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
    group(t('settings.text', 'Text'), [
      row(t('settings.bodyFont', 'Body font'), fontField),
      switchRow(t('settings.useThemeSize', 'Use the theme’s size'), value.use_theme_font_size, checked =>
        set('use_theme_font_size', checked),
      ),
      ...(value.use_theme_font_size ? [] : [row(t('settings.fontSize', 'Font size'), size)]),
      row(t('settings.lineHeight', 'Line spacing'), spacing),
      row(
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
    ]),
    group(
      t('settings.writingModes', 'Writing modes'),
      [
        row(
          t('settings.openMode', 'Open documents in'),
          segmented(
            [
              ['visual', t('editor.visual', 'Edit')],
              ['source', t('editor.source', 'Source')],
            ],
            value.open_mode,
            mode => set('open_mode', mode),
          ),
        ),
        switchRow(t('writing.focus', 'Focus Mode'), value.focus_mode, checked => set('focus_mode', checked)),
        switchRow(t('writing.typewriter', 'Typewriter Mode'), value.typewriter_mode, checked =>
          set('typewriter_mode', checked),
        ),
      ],
      t(
        'settings.writingModesDetail',
        'Documents open with these modes. The command palette (⇧⌘P) still switches them for one document.',
      ),
    ),
    group(t('settings.statusBar', 'Status bar'), [
      switchRow(t('writing.statistics', 'Word Count'), value.show_word_count, checked =>
        set('show_word_count', checked),
      ),
    ]),
  ];
}

function editing(value: EditorPreferences): HTMLElement[] {
  return [
    group(t('settings.typing', 'Typing'), [
      switchRow(t('settings.checkSpelling', 'Check spelling'), value.spell_check, checked =>
        set('spell_check', checked),
      ),
      switchRow(t('settings.continueLists', 'Continue lists on Return'), value.continue_lists, checked =>
        set('continue_lists', checked),
      ),
      switchRow(t('settings.autoPair', 'Auto-pair brackets and quotes'), value.auto_pair, checked =>
        set('auto_pair', checked),
      ),
      switchRow(t('settings.highlightLine', 'Highlight the current line'), value.highlight_current_line, checked =>
        set('highlight_current_line', checked),
      ),
    ]),
    group(t('settings.indentation', 'Indentation'), [
      row(
        t('settings.indentWith', 'Indent with'),
        segmented(
          [
            ['2', t('settings.indentSpaces', '%@ spaces', '2')],
            ['4', t('settings.indentSpaces', '%@ spaces', '4')],
            ['tab', t('settings.indentTab', 'Tab')],
          ],
          value.indent_unit,
          unit => set('indent_unit', unit),
        ),
        t('settings.indentDetail', 'Used by Increase Indent and by Tab in code blocks.'),
      ),
    ]),
    group(t('settings.code', 'Code blocks'), [
      switchRow(t('settings.codeWrap', 'Wrap long lines'), value.code_wrap, checked => set('code_wrap', checked)),
      switchRow(t('settings.codeNumbers', 'Show line numbers'), value.code_numbers, checked =>
        set('code_numbers', checked),
      ),
    ]),
  ];
}

function latex(value: EditorPreferences): HTMLElement[] {
  return [
    group(
      t('settings.latexEngine', 'Engine'),
      [
        row(
          t('settings.latexEngine', 'Engine'),
          segmented(
            [
              ['xelatex', 'XeLaTeX'],
              ['lualatex', 'LuaLaTeX'],
              ['pdflatex', 'pdfLaTeX'],
            ],
            value.latex_engine as 'xelatex' | 'lualatex' | 'pdflatex',
            engine => set('latex_engine', engine),
          ),
        ),
      ],
      t(
        'settings.latexEngineDetail',
        'XeLaTeX and LuaLaTeX use the fonts on this computer and handle Chinese, Japanese and other scripts; pdfLaTeX is the fastest for documents in Latin script. A document can choose its own with a first line such as % !TEX program = lualatex.',
      ),
    ),
    group(
      t('settings.latexCompiling', 'Compiling'),
      [
        switchRow(t('settings.latexCompileOnSave', 'Compile when saving'), value.latex_compile_on_save, checked =>
          set('latex_compile_on_save', checked),
        ),
        switchRow(
          t('settings.latexAutoCompile', 'Compile after a pause in typing'),
          value.latex_auto_compile,
          checked => set('latex_auto_compile', checked),
        ),
        ...(value.latex_auto_compile
          ? [
              row(
                t('settings.compileAfter', 'Compile after'),
                segmented(
                  compileDelays.map(ms => [String(ms), seconds_(ms / 1000)] as [string, string]),
                  String(value.latex_auto_compile_delay),
                  ms => set('latex_auto_compile_delay', Number(ms)),
                ),
              ),
            ]
          : []),
      ],
      t(
        'settings.latexCompilingDetail',
        '⌘B always compiles. Compiling after a pause updates the PDF as you type, without saving the file; a shorter pause uses more processor time.',
      ),
    ),
    library(value),
  ];
}

// My Library is a .bib the user keeps; Settings shows where it is, and the host's dialogs
// create or choose it.
function library(value: EditorPreferences): HTMLElement {
  const path = value.library_path;
  const actions = path
    ? buttons(
        button(t('library.open', 'Open'), () => post({ kind: 'library' })),
        button(t('workspace.reveal', 'Show in Finder'), () => post({ kind: 'library', action: 'reveal' })),
        button(t('library.changeButton', 'Change…'), () => post({ kind: 'library', action: 'change' })),
      )
    : buttons(button(t('library.setUp', 'Set Up…'), () => post({ kind: 'library' })));
  const entry = row(path ? baseName(path) : t('library.none', 'No library yet'), actions, path ? '_' : undefined);
  // The name is the label; under it, the folder, which breaks only after a slash.
  const folder = entry.querySelector('.setting-note');
  if (path && folder) {
    const parent = path.slice(0, path.lastIndexOf('/') + 1) || path;
    folder.replaceChildren(...parent.split(/(?<=\/)/).flatMap(part => [part, document.createElement('wbr')]));
    folder.setAttribute('title', path);
  }
  return group(
    t('library.title', 'My Library'),
    [entry],
    t(
      'library.detail',
      'A .bib file of your references that you cite from in any LaTeX document. Lino remembers only where it is; the file stays yours to back up, sync and open in other apps.',
    ),
  );
}

let folderFilter = '';

function folderList(): HTMLElement {
  const navigation = state.navigation;
  const locations = navigation?.values.locations ?? [];
  const list = document.createElement('div');
  list.className = 'folder-list';
  const empty = document.createElement('p');
  empty.className = 'setting-detail';
  empty.textContent = t('settings.noFolderMatch', 'No folders match.');
  const rows = locations.map(location => {
    const row = document.createElement('div');
    row.className = 'folder-row';
    row.classList.toggle('chosen', location === state.root);
    row.title = location;
    row.innerHTML = `${icon('folder')}<button class="folder-open"><span class="label"></span><span class="folder-path"></span></button><button class="link-button"></button>`;
    row.querySelector('.label')!.textContent = baseName(location);
    row.querySelector('.folder-path')!.textContent = location.slice(0, location.length - baseName(location).length);
    row.querySelector('.folder-open')!.addEventListener('click', () => post({ kind: 'switch-folder', root: location }));
    const remove = row.querySelector<HTMLButtonElement>('.link-button')!;
    remove.textContent = t('settings.removeFolder', 'Remove');
    remove.addEventListener('click', () =>
      post({
        kind: 'navigation',
        values: { ...navigation!.values, locations: locations.filter(path => path !== location) },
      }),
    );
    list.append(row);
    return { row, text: location.toLocaleLowerCase() };
  });
  // Filtering hides rows in place, so typing keeps focus and the list stays as the runtime sent it.
  const filter = () => {
    const query = folderFilter.trim().toLocaleLowerCase();
    for (const { row, text } of rows) row.hidden = !!query && !text.includes(query);
    empty.hidden = !query || rows.some(({ row }) => !row.hidden);
  };
  const header = buttons(button(t('navigation.addFolder', 'Add Folder…'), () => post({ kind: 'choose-folder' })));
  const parts: HTMLElement[] = [header];
  if (locations.length > 6) {
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text-input';
    search.placeholder = t('settings.filterFolders', 'Filter folders');
    search.value = folderFilter;
    search.addEventListener('input', () => {
      folderFilter = search.value;
      filter();
    });
    header.append(search);
  } else folderFilter = '';
  filter();
  if (locations.length) parts.push(list, empty);
  else {
    const none = document.createElement('p');
    none.className = 'setting-detail';
    none.textContent = t('settings.noFolders', 'No folders yet.');
    parts.push(none);
  }
  const element = document.createElement('div');
  element.className = 'stack';
  element.append(...parts);
  return element;
}

function files(value: EditorPreferences): HTMLElement[] {
  const navigation = state.navigation;
  const setNavigation = (change: Partial<NonNullable<typeof navigation>['values']>) =>
    post({ kind: 'navigation', values: { ...navigation!.values, ...change } });
  return [
    group(t('settings.imagesLabel', 'Images'), [
      row(
        t('settings.imageAdding', 'Adding an image'),
        select(
          [
            ['reference', t('settings.imageReference', 'Link to the original')],
            ['copy', t('settings.imageCopy', 'Copy next to the document')],
          ],
          value.image_insertion,
          mode => set('image_insertion', mode),
        ),
        t(
          'settings.imageInsertionDetail',
          'Original images are linked by default. Copying creates a document .assets folder.',
        ),
      ),
    ]),
    group(t('settings.sidebarMaterial', 'Sidebar'), [
      switchRow(
        t('settings.showExtensions', 'Show file extensions'),
        navigation?.values.show_extensions ?? true,
        checked => setNavigation({ show_extensions: checked }),
      ),
      row(
        t('settings.sortBy', 'Sort files by'),
        segmented(
          [
            ['name', t('settings.sortName', 'Name')],
            ['modified', t('settings.sortModified', 'Date Modified')],
          ],
          navigation?.values.sort ?? 'name',
          sort => setNavigation({ sort }),
        ),
        t('settings.sortDetail', 'Folders are listed first.'),
      ),
    ]),
    group(
      t('settings.folders', 'Folders'),
      [row(t('settings.foldersClick', 'Click a folder to show it in this window.'), folderList(), undefined, true)],
      t('settings.foldersDetail', 'Folders appear in the sidebar and in ⌘P search.'),
    ),
  ];
}

const builders: Record<Page, (value: EditorPreferences) => HTMLElement[]> = {
  general,
  appearance,
  writing,
  editing,
  latex,
  files,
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
  private readonly searchField = document.createElement('label');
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
    this.search.type = 'search';
    this.searchField.className = 'settings-search';
    this.searchField.innerHTML = icon('search', 15);
    this.searchField.append(this.search);
    this.search.addEventListener('input', () => this.render());
    this.search.addEventListener('keydown', event => {
      // Escape clears a search before it closes Settings.
      if (event.key === 'Escape' && this.search.value) {
        event.stopPropagation();
        this.search.value = '';
        this.render();
      }
    });
  }
  get open(): boolean {
    return this.visible;
  }
  show(page?: string): void {
    if (pages.some(([name]) => name === page)) {
      this.page = page as Page;
      this.search.value = '';
    }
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
    const query = this.search.value.trim().toLocaleLowerCase();
    const searching = document.activeElement === this.search;
    const caret = [this.search.selectionStart, this.search.selectionEnd];
    const sheet = document.createElement('div');
    sheet.className = 'settings';
    sheet.tabIndex = -1;
    // A title bar across the sheet, then the page list beside the page.
    const header = document.createElement('header');
    header.className = 'settings-header';
    const title = document.createElement('h2');
    title.textContent = t('menu.settings', 'Settings').replace('…', '');
    const close = document.createElement('button');
    close.className = 'icon-button settings-close';
    close.title = t('menu.close', 'Close');
    close.innerHTML = icon('close', 18);
    close.addEventListener('click', () => this.close());
    header.append(title, close);
    const nav = document.createElement('nav');
    nav.className = 'settings-nav';
    this.search.placeholder = t('workspace.quickSearch', 'Search');
    nav.append(this.searchField);
    for (const [page, key, label, glyph] of pages) {
      const button = document.createElement('button');
      button.className = 'action';
      button.classList.toggle('chosen', !query && page === this.page);
      button.innerHTML = `${icon(glyph, 17)}<span class="label"></span>`;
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
    const content = document.createElement('div');
    content.className = 'settings-content';
    const heading = document.createElement('h3');
    content.append(heading);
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
    const body = document.createElement('div');
    body.className = 'settings-body';
    body.append(nav, content);
    sheet.append(header, body);
    const scroll = this.backdrop.querySelector('.settings-content')?.scrollTop ?? 0;
    this.backdrop.replaceChildren(sheet);
    content.scrollTop = scroll;
    if (searching) {
      this.search.focus();
      this.search.setSelectionRange(caret[0], caret[1]);
    } else if (!this.backdrop.contains(document.activeElement)) sheet.focus();
  }
}
