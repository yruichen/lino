import { Text } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { braceAfter, closing } from './arguments.ts';
import { latexHeadings } from './structure.ts';

// What the Document view draws in place of whole lines of a main file: its preamble as one
// quiet row, \maketitle as the title it prints, and \input as the chapter it reads in.

export interface TitleLine {
  text: string;
  /** Where it is written in this document, for a click; -1 when that is another file. */
  at: number;
}
export interface TitleAuthor extends TitleLine {
  /** What the author's block says under the name: an affiliation, an address. */
  details: string[];
}
export interface TitleBlock {
  title: TitleLine | null;
  authors: TitleAuthor[];
  date: TitleLine | null;
}

/** An argument as it prints, less the commands that set it: `\textbf{Ann}~Lee` is Ann Lee. */
function readable(text: string): string {
  return text
    .replace(/(^|[^\\])%[^\n]*/g, '$1')
    .replace(
      /\\(?:thanks|footnote|footnotemark|inst|orcidID|label|vspace|hspace)\*?\s*(?:\[[^\]]*\])?(?:\{[^{}]*\})?/g,
      '',
    )
    .replace(/\\([%&_#$])/g, '$1')
    .replace(/\\[A-Za-z@]+\*?\s*|\\./g, ' ')
    .replace(/[{}$]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function argumentOf(source: string, command: string): { text: string; from: number } | null {
  const found = new RegExp(`^[^%\\n]*\\\\${command}(?![A-Za-z])`, 'm').exec(source);
  if (!found) return null;
  const open = braceAfter(source, found.index + found[0].length);
  const close = open === -1 ? -1 : closing(source, open);
  return close === -1 ? null : { text: source.slice(open + 1, close), from: open + 1 };
}

/** What \maketitle prints, from \title, \author and \date in `source`; `own` when that is
 * the document itself, whose places a click can go to. */
export function titleBlock(source: string, own: boolean): TitleBlock {
  const at = (from: number) => (own ? from : -1);
  const title = argumentOf(source, 'title');
  const author = argumentOf(source, 'author');
  const date = argumentOf(source, 'date');
  const authors: TitleAuthor[] = [];
  if (author) {
    let from = author.from;
    for (const part of author.text.split(/(\\(?:and|And|AND)(?![A-Za-z]))/)) {
      if (!/^\\(?:and|And|AND)$/.test(part)) {
        const [name, ...details] = part.split(/\\\\(?:\[[^\]]*\])?/).map(readable);
        const start = from + (part.length - part.trimStart().length);
        if (name) authors.push({ text: name, at: at(start), details: details.filter(Boolean) });
      }
      from += part.length;
    }
  }
  const line = (found: { text: string; from: number } | null): TitleLine | null => {
    const text = found && readable(found.text);
    return found && text ? { text, at: at(found.from) } : null;
  };
  // \today is the day it compiles, which the page can't know.
  return { title: line(title), authors, date: line(date) };
}

export class TitleWidget extends WidgetType {
  readonly block: TitleBlock;
  constructor(block: TitleBlock) {
    super();
    this.block = block;
  }
  override eq(other: TitleWidget): boolean {
    return JSON.stringify(other.block) === JSON.stringify(this.block);
  }
  toDOM(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'cm-tex-titleblock';
    const line = (name: string, text: string, at: number, parent = element) => {
      const row = document.createElement('div');
      row.className = name;
      row.textContent = text;
      if (at >= 0) row.dataset.at = String(at);
      parent.append(row);
    };
    if (this.block.title) line('cm-tex-maintitle', this.block.title.text, this.block.title.at);
    if (this.block.authors.length) {
      const authors = document.createElement('div');
      authors.className = 'cm-tex-authors';
      for (const author of this.block.authors) {
        const person = document.createElement('div');
        line('cm-tex-author', author.text, author.at, person);
        for (const detail of author.details) line('cm-tex-affiliation', detail, author.at, person);
        authors.append(person);
      }
      element.append(authors);
    }
    if (this.block.date) line('cm-tex-date', this.block.date.text, this.block.date.at);
    return element;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** The preamble, closed: one row that opens it. */
export class PreambleWidget extends WidgetType {
  readonly label: string;
  constructor(label: string) {
    super();
    this.label = label;
  }
  override eq(other: PreambleWidget): boolean {
    return other.label === this.label;
  }
  toDOM(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'cm-tex-preamble';
    const label = document.createElement('span');
    label.textContent = this.label;
    label.dataset.at = '0';
    element.append(label);
    return element;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** The project's files keep their identity until one changes, and with it their titles. */
const titles = new WeakMap<object, { title: string; level: number } | null>();

/** The first heading of a file the main file reads in. */
export function fileTitle(file: { text: string }): { title: string; level: number } | null {
  let known = titles.get(file);
  if (known === undefined) {
    const heading = latexHeadings(Text.of(file.text.split('\n')), 1)[0];
    known = heading ? { title: heading.title, level: heading.level } : null;
    titles.set(file, known);
  }
  return known;
}

/** `\input{sections/intro}` as the chapter it reads in: its title, then its file. */
export class FileWidget extends WidgetType {
  readonly path: string;
  readonly heading: { title: string; level: number } | null;
  readonly hint: string;
  constructor(path: string, heading: { title: string; level: number } | null, hint: string) {
    super();
    this.path = path;
    this.heading = heading;
    this.hint = hint;
  }
  override eq(other: FileWidget): boolean {
    return (
      other.path === this.path &&
      other.hint === this.hint &&
      other.heading?.title === this.heading?.title &&
      other.heading?.level === this.heading?.level
    );
  }
  toDOM(): HTMLElement {
    const element = document.createElement('span');
    element.className = `cm-tex-file${this.heading ? ` cm-tex-file-h${this.heading.level}` : ''}`;
    element.dataset.path = this.path;
    element.title = this.hint;
    if (this.heading) {
      const title = document.createElement('span');
      title.className = 'cm-tex-file-title';
      title.textContent = this.heading.title;
      element.append(title);
    }
    const name = document.createElement('span');
    name.className = 'cm-tex-file-name';
    name.textContent = this.path;
    element.append(name);
    return element;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
