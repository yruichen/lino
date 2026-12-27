// The LaTeX page: the engine and when to compile.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { t } from '../i18n.ts';
import { group, row, seconds_, segmented, select, set, switchRow } from './controls.ts';
import { ENGINE_LIST } from '../compile-state.ts';

const compileDelays = [500, 1000, 1500, 3000, 5000];

export function latex(value: EditorPreferences): HTMLElement[] {
  return [
    group(
      t('settings.latexEngine', 'Engine'),
      [
        row(
          t('settings.latexEngine', 'Engine'),
          select(
            ENGINE_LIST.map(({ engine, name }) => [engine, name]),
            value.latex_engine,
            engine => set('latex_engine', engine),
          ),
        ),
      ],
      t(
        'settings.latexEngineDetail',
        'New projects compile with this engine. XeLaTeX and LuaLaTeX use the fonts on this computer and handle Chinese, Japanese and other scripts; pdfLaTeX is the fastest for documents in Latin script; pLaTeX and upLaTeX are for Japanese journals. A project keeps its own engine: choose it on the Project page, which writes a first line such as % !TEX program = lualatex.',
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
  ];
}
