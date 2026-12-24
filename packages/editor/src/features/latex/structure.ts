import { foldService } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';

// The shape of a LaTeX document read from its source: sectioning commands for the
// outline and folding, and environments for folding and closing. A line-by-line scan,
// so it costs one pass over the text and never waits for a compile.

const LEVELS: Record<string, number> = {
  part: 1,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};
export const HEADING =
  /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]]*\])?\s*\{/g;
// ConTeXt's sectioning: \startsection[title={…}], at the same levels as LaTeX's.
const CONTEXT_LEVELS: Record<string, number> = {
  part: 1,
  chapter: 1,
  title: 1,
  section: 2,
  subject: 2,
  subsection: 3,
  subsubject: 3,
  subsubsection: 4,
  subsubsubsection: 5,
};
const CONTEXT_HEADING =
  /\\start(part|chapter|title|section|subject|subsection|subsubject|subsubsection|subsubsubsection)\s*\[/g;
const ENVIRONMENT = /\\(begin|end)\s*\{([^}]+)\}/g;
// What folds: LaTeX's environments and ConTeXt's \startname … \stopname pairs.
const FOLDED = /\\(?:(begin|end)\s*\{([^}]+)\}|(start|stop)([a-zA-Z]+))/g;

export interface LatexHeading {
  from: number;
  /** The end of the heading's line. */
  to: number;
  level: number;
  title: string;
}

/** Text before an unescaped `%`, which starts a comment. */
export function code(text: string): string {
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '%') return text.slice(0, index);
  }
  return text;
}

/** The argument starting at `open` (just after `{`), balanced over nested braces. */
export function argument(text: string, open: number): string {
  let depth = 1;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return text.slice(open, index);
  }
  return text.slice(open);
}

/** The `title=` value in ConTeXt options starting at `open` (just after `[`). */
function contextTitle(text: string, open: number): string | null {
  let depth = 0;
  let end = text.length;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === ']' && depth === 0) {
      end = index;
      break;
    }
  }
  const options = text.slice(open, end);
  const entries: string[] = [];
  let start = 0;
  depth = 0;
  for (let index = 0; index < options.length; index++) {
    const char = options[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === ',' && depth === 0) {
      entries.push(options.slice(start, index));
      start = index + 1;
    }
  }
  entries.push(options.slice(start));
  for (const entry of entries) {
    const equals = entry.indexOf('=');
    if (equals < 0 || entry.slice(0, equals).trim() !== 'title') continue;
    const value = entry.slice(equals + 1).trim();
    return value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  }
  return null;
}

/** A heading's title as the reader sees it: commands dropped, their text kept. */
function plain(title: string): string {
  return title
    .replace(/\\[a-zA-Z@]+\*?\s*/g, '')
    .replace(/[{}$]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function latexHeadings(doc: Text, limit = 1000): LatexHeading[] {
  const found: LatexHeading[] = [];
  for (let number = 1; number <= doc.lines && found.length < limit; number++) {
    const line = doc.line(number);
    const text = code(line.text);
    if (!text.includes('\\')) continue;
    for (const match of text.matchAll(HEADING)) {
      const start = match.index + match[0].length;
      found.push({
        from: line.from + match.index,
        to: line.to,
        level: LEVELS[match[1]],
        title: plain(argument(text, start)) || match[1],
      });
    }
    for (const match of text.matchAll(CONTEXT_HEADING)) {
      const title = contextTitle(text, match.index + match[0].length);
      if (title === null) continue;
      found.push({
        from: line.from + match.index,
        to: line.to,
        level: CONTEXT_LEVELS[match[1]],
        title: plain(title) || match[1],
      });
    }
  }
  return found;
}

/** Each `\begin{name}` paired with its `\end{name}`, and ConTeXt's `\startname` with its
 * `\stopname`, as line numbers. */
function environments(doc: Text): { name: string; begin: number; end: number }[] {
  const open: { name: string; begin: number }[] = [];
  const pairs: { name: string; begin: number; end: number }[] = [];
  for (let number = 1; number <= doc.lines; number++) {
    for (const match of code(doc.line(number).text).matchAll(FOLDED)) {
      const name = (match[2] ?? `context:${match[4]}`).trim();
      if (match[1] === 'begin' || match[3] === 'start') open.push({ name, begin: number });
      else {
        const index = open.map(entry => entry.name).lastIndexOf(name);
        if (index >= 0) pairs.push({ ...open.splice(index, 1)[0], end: number });
      }
    }
  }
  return pairs;
}

/** `\begin{name}` less `\end{name}` over the document: above zero, an `\end` is missing. */
export function environmentBalance(doc: Text, name: string): number {
  let balance = 0;
  for (let number = 1; number <= doc.lines; number++) {
    for (const match of code(doc.line(number).text).matchAll(ENVIRONMENT))
      if (match[2].trim() === name) balance += match[1] === 'begin' ? 1 : -1;
  }
  return balance;
}

/** The innermost environment open at `position`, for completing `\end{`. */
export function openEnvironment(state: EditorState, position: number): string | null {
  const open: string[] = [];
  const last = state.doc.lineAt(position);
  for (let number = 1; number <= last.number; number++) {
    const line = state.doc.line(number);
    const text = code(number === last.number ? line.text.slice(0, position - line.from) : line.text);
    for (const match of text.matchAll(ENVIRONMENT)) {
      const name = match[2].trim();
      if (match[1] === 'begin') open.push(name);
      else {
        const index = open.lastIndexOf(name);
        if (index >= 0) open.splice(index, 1);
      }
    }
  }
  return open.at(-1) ?? null;
}

// Folding keeps the heading or `\begin` line in view and hides what it holds: an
// environment up to its `\end`, a section up to the next heading of its level or above.
// Results are cached per document version, since every visible line asks.
let cached: { doc: Text; ranges: Map<number, number> } | undefined;
function foldRanges(doc: Text): Map<number, number> {
  if (cached?.doc === doc) return cached.ranges;
  const ranges = new Map<number, number>();
  for (const pair of environments(doc)) if (pair.end > pair.begin + 1) ranges.set(pair.begin, pair.end - 1);
  const headings = latexHeadings(doc, Infinity);
  const endOfDocument = Array.from({ length: doc.lines }, (_, index) => doc.lines - index).find(number =>
    /\\end\s*\{document\}|\\stoptext\b/.test(doc.line(number).text),
  );
  headings.forEach((heading, index) => {
    const start = doc.lineAt(heading.from).number;
    const next = headings.slice(index + 1).find(other => other.level <= heading.level);
    let end = next ? doc.lineAt(next.from).number - 1 : (endOfDocument ?? doc.lines + 1) - 1;
    while (end > start && doc.line(end).text.trim() === '') end--;
    if (end > start && !ranges.has(start)) ranges.set(start, end);
  });
  cached = { doc, ranges };
  return ranges;
}

export const latexFolding = foldService.of((state, from) => {
  const line = state.doc.lineAt(from);
  const end = foldRanges(state.doc).get(line.number);
  return end === undefined ? null : { from: line.to, to: state.doc.line(end).to };
});
