// What the last compile came to, in words, for the PDF's header and the Project page.
import { state } from './state.ts';
import { t } from './i18n.ts';

/** The engines Lino compiles with: the compile's profile, the name a preference or
 * `% !TEX program` line gives it, and how it is shown. A rule starts each family: LaTeX,
 * the Japanese pLaTeX and upLaTeX, plain TeX, then Tectonic and ConTeXt. */
export const ENGINE_LIST: { profile: string; engine: string; name: string; rule?: boolean }[] = [
  { profile: 'latexmk_xelatex', engine: 'xelatex', name: 'XeLaTeX' },
  { profile: 'latexmk_lualatex', engine: 'lualatex', name: 'LuaLaTeX' },
  { profile: 'latexmk_pdflatex', engine: 'pdflatex', name: 'pdfLaTeX' },
  { profile: 'latexmk_dvipdfmx', engine: 'latex-dvipdfmx', name: 'LaTeX + dvipdfmx' },
  { profile: 'latexmk_dvips', engine: 'latex-dvips', name: 'LaTeX + dvips' },
  { profile: 'latexmk_platex', engine: 'platex', name: 'pLaTeX', rule: true },
  { profile: 'latexmk_uplatex', engine: 'uplatex', name: 'upLaTeX' },
  { profile: 'latexmk_pdftex', engine: 'pdftex', name: 'pdfTeX', rule: true },
  { profile: 'latexmk_xetex', engine: 'xetex', name: 'XeTeX' },
  { profile: 'latexmk_luatex', engine: 'luatex', name: 'LuaTeX' },
  { profile: 'tectonic', engine: 'tectonic', name: 'Tectonic', rule: true },
  { profile: 'context', engine: 'context', name: 'ConTeXt' },
];

export const ENGINES: Record<string, string> = Object.fromEntries(ENGINE_LIST.map(item => [item.profile, item.name]));

export const count = (number: number, kind: 'warning' | 'error') =>
  number === 1 ? t(`latex.${kind}One`, `1 ${kind}`) : t(`latex.${kind}Many`, `%ld ${kind}s`, number.toLocaleString());

export function stateLabel(): { text: string; tone: string } {
  const compile = state.compile;
  if (!compile) return { text: t('latex.notCompiled', 'Not compiled'), tone: '' };
  const errors = compile.diagnostics?.filter(item => item.severity === 'error').length ?? 0;
  const warnings = compile.diagnostics?.filter(item => item.severity === 'warning').length ?? 0;
  switch (compile.state) {
    case 'compiling':
    case 'queued':
    case 'preparing':
      return { text: t('latex.compiling', 'Compiling…'), tone: 'busy' };
    case 'succeeded':
      if (compile.stale) return { text: t('latex.outOfDate', 'Out of date'), tone: 'stale' };
      return {
        text: warnings ? count(warnings, 'warning') : t('latex.upToDate', 'Up to date'),
        tone: warnings ? 'warned' : 'ok',
      };
    case 'cancelled':
      return { text: t('latex.cancelled', 'Cancelled'), tone: 'stale' };
    default:
      if (compile.missing) return { text: t('latex.missingState', 'TeX not found'), tone: 'error' };
      return {
        text: errors ? count(errors, 'error') : t('latex.failed', 'Compilation failed'),
        tone: 'error',
      };
  }
}
