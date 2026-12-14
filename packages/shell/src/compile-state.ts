// What the last compile came to, in words, for the PDF's header and the Project page.
import { state } from './state.ts';
import { t } from './i18n.ts';

export const ENGINES: Record<string, string> = {
  latexmk_xelatex: 'XeLaTeX',
  latexmk_lualatex: 'LuaLaTeX',
  latexmk_pdflatex: 'pdfLaTeX',
};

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
