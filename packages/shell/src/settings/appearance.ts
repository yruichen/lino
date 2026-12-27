// The Appearance page: the theme and its custom copies with their colour editor, and the
// window background.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { ThemeDefinition } from '@lino/protocol/generated/ThemeDefinition';
import { baseName, post, setPreference, state } from '../state.ts';
import { mac, t } from '../i18n.ts';
import { textButton as button } from '../controls.ts';
import { buttons, group, row, segmented, set } from './controls.ts';

export function appearance(value: EditorPreferences): HTMLElement[] {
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
      // Only macOS has a Dock.
      ...(mac
        ? [
            row(
              t('settings.appIcon', 'App icon'),
              segmented(
                [
                  ['light', t('settings.light', 'Light')],
                  ['dark', t('settings.dark', 'Dark')],
                  ['system', t('settings.appearanceAuto', 'Automatic')],
                ],
                value.app_icon,
                icon => set('app_icon', icon),
              ),
              t('settings.appIconDetail', 'In the Dock while Lino is open. Automatic follows the Mac’s appearance.'),
            ),
          ]
        : []),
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
  name.className = 'field text-input';
  name.value = theme.name;
  name.addEventListener('change', () => {
    const next = name.value.trim();
    if (next) editTheme(theme.id, edited => renameTheme(edited, next));
  });
  const fonts = document.createElement('input');
  fonts.className = 'field text-input wide';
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
