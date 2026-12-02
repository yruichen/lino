import { countText, type Counts } from '../analysis/model.ts';

// Words a reader of the PDF would count: the body's prose, without the preamble, comments,
// math, command names, or the arguments that are names rather than text (labels,
// citations, packages, files). An estimate, as TeX decides the final text only when it
// typesets.

const NAME_ARGUMENTS =
  /\\(?:label|ref|eqref|pageref|autoref|cref|Cref|cite[a-z]*|usepackage|documentclass|input|include|includegraphics|bibliography|bibliographystyle|begin|end|url|href|hspace|vspace|setlength|newcommand|renewcommand)\*?(?:\s*\[[^\]]*\])*\s*\{[^}]*\}/g;

export function latexProse(source: string): string {
  const start = source.search(/\\begin\s*\{document\}/);
  const end = source.search(/\\end\s*\{document\}/);
  const body = start < 0 ? source : source.slice(start, end > start ? end : undefined);
  return (
    body
      // Comments run from an unescaped % to the end of the line.
      .replace(/(^|[^\\])%.*$/gm, '$1')
      .replace(
        /\\begin\s*\{(equation|align|gather|multline|displaymath|verbatim|lstlisting)\*?\}[\s\S]*?\\end\s*\{\1\*?\}/g,
        ' ',
      )
      .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g, ' ')
      .replace(NAME_ARGUMENTS, ' ')
      .replace(/\\[a-zA-Z@]+\*?(\s*\[[^\]]*\])?/g, ' ')
      .replace(/\\./g, ' ')
      .replace(/[{}~&]/g, ' ')
  );
}

export function latexCounts(source: string): Counts {
  return countText(latexProse(source));
}
