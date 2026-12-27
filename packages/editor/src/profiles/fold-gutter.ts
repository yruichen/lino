import { foldGutter } from '@codemirror/language';
import { t } from '../localization/index.ts';

/** The fold gutter with the window's own chevrons: CodeMirror's are characters, which sit
 * low on the line in a monospaced font. */
export const foldMarks = () =>
  foldGutter({
    markerDOM(open) {
      const mark = document.createElement('span');
      mark.className = 'ot-fold-mark';
      mark.title = t(open ? 'sections.fold' : 'sections.unfold');
      mark.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${open ? 'm6 9.5 6 6 6-6' : 'm9.5 6 6 6-6 6'}"/></svg>`;
      return mark;
    },
  });
