// The LaTeX page: the engine, when to compile, and My References.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { textButton as button } from '../controls.ts';
import { baseName, post } from '../state.ts';
import { revealLabel, t } from '../i18n.ts';
import { buttons, group, row, seconds_, segmented, select, set, switchRow } from './controls.ts';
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
    library(value),
  ];
}

// My References is a .bib the user keeps; Settings shows where it is, and the host's dialogs
// create or choose it.
function library(value: EditorPreferences): HTMLElement {
  const path = value.library_path;
  const actions = path
    ? buttons(
        button(t('library.open', 'Open'), () => post({ kind: 'library' })),
        button(revealLabel(), () => post({ kind: 'library', action: 'reveal' })),
        button(t('library.changeButton', 'Change…'), () => post({ kind: 'library', action: 'change' })),
      )
    : buttons(button(t('library.setUp', 'Set Up…'), () => post({ kind: 'library' })));
  const entry = row(path ? baseName(path) : t('library.none', 'No file yet'), actions, path ? '_' : undefined);
  // The name is the label; under it, the folder, which breaks only after a slash.
  const folder = entry.querySelector('.setting-note');
  if (path && folder) {
    const parent = path.slice(0, path.lastIndexOf('/') + 1) || path;
    folder.replaceChildren(...parent.split(/(?<=\/)/).flatMap(part => [part, document.createElement('wbr')]));
    folder.setAttribute('title', path);
  }
  return group(
    t('library.title', 'My References'),
    [entry],
    t(
      'library.detail',
      'A .bib file of your references that you cite from in any LaTeX document. Lino remembers only where it is; the file stays yours to back up, sync and open in other apps.',
    ),
  );
}
