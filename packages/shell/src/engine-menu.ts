// The engines a LaTeX project can compile with, offered from the engine's name above the PDF
// and from the Project page's compile row.
import { ENGINE_LIST } from './compile-state.ts';
import { showMenu, type MenuItem } from './context.ts';
import { post, state } from './state.ts';

/** The choice goes into the main file's `% !TEX program` line, so it travels with the
 * files, and the project compiles again. `more` follows the engines. */
export function engineMenu(x: number, y: number, more: MenuItem[] = []): void {
  const chosen = state.compile?.engine;
  showMenu(
    [
      ...ENGINE_LIST.map(({ profile, engine, name, rule }) => ({
        label: profile === chosen ? `✓ ${name}` : name,
        rule,
        run: () => post({ kind: 'set-latex-program', engine }),
      })),
      ...more,
    ],
    x,
    y,
  );
}
