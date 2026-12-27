// What TeX's common messages mean, in the reader's language. TeX words them for people who
// know its internals; a message not listed here is shown as TeX wrote it, and the log keeps
// every one in full.
import { t } from './i18n.ts';

const MESSAGES: [RegExp, (...found: string[]) => string][] = [
  [/^Undefined control sequence (\\\S+)$/, name => t('latex.unknownCommand', 'Unknown command %@', name)],
  [
    /^LaTeX Error: Environment (\S+) undefined/,
    name => t('latex.unknownEnvironment', 'Unknown environment “%@”', name),
  ],
  [
    /^LaTeX Error: \\begin\{([^}]*)\}.* ended by \\end\{([^}]*)\}/,
    (begun, ended) => t('latex.mismatchedEnd', '\\begin{%@} is closed by \\end{%@}', begun, ended),
  ],
  [/^LaTeX Error: File [`']([^']*)' not found/, name => t('latex.fileNotFound', 'File “%@” not found', name)],
  [/^Missing \$ inserted/, () => t('latex.missingDollar', 'Math outside $…$: a $ is missing')],
  [/^Missing [{}] inserted/, () => t('latex.missingBrace', 'A { or } is missing')],
  [/^(?:Too many \}'s|Extra \}, or forgotten)/, () => t('latex.extraBrace', 'There is a } without its {')],
  [
    /^(?:Paragraph ended before|File ended while scanning use of) (\\\S+)/,
    name => t('latex.unclosedArgument', '%@ is missing its closing }', name),
  ],
  [/^Extra alignment tab/, () => t('latex.extraColumn', 'This row has more & than the table has columns')],
  [
    /^Misplaced alignment tab character &/,
    () => t('latex.strayAmpersand', '& only works in a table; write \\& for the character'),
  ],
  [
    /^Citation [`']([^']*)' (?:on page \S+ )?undefined/,
    key => t('latex.unknownCitation', 'Citation “%@” is not in the bibliography', key),
  ],
  [
    /^The following entry could not be found in the database: (\S+)/,
    key => t('latex.unknownCitation', 'Citation “%@” is not in the bibliography', key),
  ],
  [
    /^Reference [`']([^']*)' (?:on page \S+ )?undefined/,
    label => t('latex.unknownLabel', 'No \\label is named “%@”', label),
  ],
  [
    /^Label [`']([^']*)' multiply defined/,
    label => t('latex.repeatedLabel', 'More than one \\label is named “%@”', label),
  ],
  [
    /^Overfull \\hbox \(([\d.]+)pt too wide\)/,
    points =>
      t(
        'latex.pastMargin',
        'Text runs %@ pt past the margin',
        Number(points).toLocaleString([], { maximumFractionDigits: 1 }),
      ),
  ],
];

/** A compile message in plain words, or as TeX wrote it. */
export function plainMessage(message: string): string {
  for (const [pattern, words] of MESSAGES) {
    const found = pattern.exec(message);
    if (found) return words(...found.slice(1));
  }
  return message;
}
