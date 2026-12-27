// The Writing and Editing pages: how text is set and how the editor behaves.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { setPreference } from '../state.ts';
import { t } from '../i18n.ts';
import { group, row, segmented, select, set, switchRow } from './controls.ts';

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

const codeFonts = [
  'SF Mono',
  'Menlo',
  'Monaco',
  'JetBrains Mono',
  'Fira Code',
  'Source Code Pro',
  'IBM Plex Mono',
  'Cascadia Code',
  'Consolas',
];

/** A font by its name, with a few suggestions; empty leaves the choice to `placeholder`. */
function fontField(
  id: string,
  current: string,
  placeholder: string,
  suggestions: string[],
  choose: (name: string) => void,
): HTMLElement {
  const input = document.createElement('input');
  input.className = 'field text-input';
  input.placeholder = placeholder;
  input.value = current;
  input.setAttribute('list', id);
  const list = document.createElement('datalist');
  list.id = id;
  for (const name of suggestions) list.append(new Option(name));
  input.addEventListener('change', () => choose(input.value.trim()));
  const field = document.createElement('div');
  field.append(input, list);
  return field;
}

export function writing(value: EditorPreferences): HTMLElement[] {
  const size = document.createElement('input');
  size.type = 'number';
  size.min = '10';
  size.max = '40';
  size.className = 'field number-input';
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
      row(
        t('settings.bodyFont', 'Body font'),
        fontField('setting-fonts', value.body_font, t('settings.themeFont', 'Theme font'), fonts, name =>
          set('body_font', name),
        ),
      ),
      row(
        t('settings.codeFont', 'Code font'),
        fontField(
          'setting-code-fonts',
          value.code_font,
          t('settings.codeFontDefault', 'System monospaced'),
          codeFonts,
          name => set('code_font', name),
        ),
        t('settings.codeFontDetail', 'For code, Source mode, LaTeX and BibTeX.'),
      ),
      switchRow(t('settings.useThemeSize', 'Use the theme’s size'), value.use_theme_font_size, checked =>
        set('use_theme_font_size', checked),
      ),
      ...(value.use_theme_font_size ? [] : [row(t('settings.fontSize', 'Font size'), size)]),
      row(t('settings.lineHeight', 'Line spacing'), spacing),
      switchRow(
        t('settings.keepBlankLines', 'Keep blank lines as typed'),
        value.keep_blank_lines,
        checked => set('keep_blank_lines', checked),
        t(
          'settings.keepBlankLinesDetail',
          'When off, Edit mode puts one even gap between blocks, however many blank lines separate them in the source.',
        ),
      ),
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
        switchRow(t('writing.check', 'Check Writing'), value.writing_check, checked => set('writing_check', checked)),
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

export function editing(value: EditorPreferences): HTMLElement[] {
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
      switchRow(t('settings.smartPunctuation', 'Smart quotes and dashes'), value.smart_punctuation, checked =>
        set('smart_punctuation', checked),
      ),
      switchRow(t('settings.highlightLine', 'Highlight the current line'), value.highlight_current_line, checked =>
        set('highlight_current_line', checked),
      ),
      switchRow(
        t('settings.lineNumbers', 'Line numbers in source files'),
        value.line_numbers,
        checked => set('line_numbers', checked),
        t('settings.lineNumbersDetail', 'For LaTeX, BibTeX and plain text documents.'),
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
