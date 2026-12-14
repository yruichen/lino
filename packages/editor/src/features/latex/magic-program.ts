// The `% !TEX program = …` line that names the engine a LaTeX project compiles with. The
// runtime reads it from the main file's leading comments; choosing an engine for the
// project writes it there, so the choice travels with the files.

/** The engines Lino compiles with, by the names a program line or preference uses. */
export const LATEX_PROGRAMS = [
  'xelatex',
  'lualatex',
  'pdflatex',
  'latex-dvipdfmx',
  'latex-dvips',
  'platex',
  'uplatex',
  'pdftex',
  'xetex',
  'luatex',
  'tectonic',
  'context',
] as const;

/** The change that makes `text` name `engine`: its program line among the leading
 * comments is rewritten, or one is added at the top. */
export function programEdit(text: string, engine: string): { from: number; to: number; insert: string } {
  const line = `% !TEX program = ${engine}`;
  let offset = 0;
  const lines = text.split('\n');
  for (let index = 0; index < Math.min(lines.length, 32); index += 1) {
    const current = lines[index];
    const trimmed = current.trim();
    if (trimmed) {
      if (!trimmed.startsWith('%')) break;
      const comment = trimmed.slice(1).trimStart().toLowerCase();
      if (comment.startsWith('!tex')) {
        const rest = comment.slice(4).trimStart();
        if (rest.startsWith('ts-program') || rest.startsWith('program')) {
          const end = offset + current.replace(/\r$/, '').length;
          return { from: offset, to: end, insert: line };
        }
      }
    }
    offset += current.length + 1;
  }
  return { from: 0, to: 0, insert: `${line}\n` };
}
