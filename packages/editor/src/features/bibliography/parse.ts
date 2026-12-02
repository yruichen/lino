// A BibTeX file read the way BibTeX and Biber read it: entries start at `@`, text between
// entries is a comment, `@comment` and `@preamble` hold no entry, and `@string` names a
// value later fields may use. Every part keeps its place in the text, so an edit can
// change one value, one field or one entry and leave the rest of the file as written.

export interface BibField {
  /** Lower case, as BibTeX compares them. */
  name: string;
  /** From the field's name to the end of its value. */
  from: number;
  to: number;
  valueFrom: number;
  valueTo: number;
  /** The value as written, inside its braces or quotes when it is one such part. */
  raw: string;
  /** How the value is written: in braces, in quotes, bare (a number or a `@string`
   * name), or several parts joined with `#`. */
  delimiter: 'braces' | 'quotes' | 'bare' | 'joined';
}

export interface BibEntry {
  /** Lower case: `article`, `book`, … */
  type: string;
  typeFrom: number;
  typeTo: number;
  key: string;
  keyFrom: number;
  keyTo: number;
  /** From `@` to the closing brace or parenthesis, included. */
  from: number;
  to: number;
  /** 1-based line of the `@`. */
  line: number;
  fields: BibField[];
}

export interface BibProblem {
  from: number;
  line: number;
  /** A message key: `unclosed`, `missingKey`, `expectedField`, `expectedValue`. */
  kind: 'unclosed' | 'missingKey' | 'expectedField' | 'expectedValue';
}

export interface BibFile {
  entries: BibEntry[];
  /** `@string` names, lower case, to their values as written. */
  strings: Map<string, string>;
  problems: BibProblem[];
}

const SPACE = /\s/;
const NAME = /[^\s"#%'(),={}]/;

export function parseBibliography(text: string): BibFile {
  const entries: BibEntry[] = [];
  const strings = new Map<string, string>();
  const problems: BibProblem[] = [];
  const lineStarts = [0];
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) lineStarts.push(index + 1);
  const lineAt = (position: number) => {
    let low = 0,
      high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  let at = 0;
  let groupOpen = false;
  const skipSpace = () => {
    while (at < text.length && SPACE.test(text[at])) at++;
  };
  const readName = () => {
    const start = at;
    while (at < text.length && NAME.test(text[at])) at++;
    return text.slice(start, at);
  };
  /** Moves past a group opened at `at` (`{` or `"`), braces balanced; false when the
   * text ends first. Like BibTeX, a backslash does not hide a brace. */
  const skipGroup = (): boolean => {
    const quoted = text[at] === '"';
    let depth = quoted ? 0 : 1;
    for (at++; at < text.length; at++) {
      const char = text[at];
      if (char === '{') depth++;
      else if (char === '}') depth--;
      const ended = quoted ? char === '"' && depth === 0 : depth === 0;
      if (ended) {
        at++;
        return true;
      }
    }
    return false;
  };
  /** The next entry's `@`: text outside entries is a comment, and so is a line starting
   * with `%`, which Biber skips. */
  const nextEntry = (): number => {
    while (at < text.length) {
      const char = text[at];
      if (char === '@') return at;
      if (char === '%') {
        const end = text.indexOf('\n', at);
        at = end < 0 ? text.length : end + 1;
      } else at++;
    }
    return -1;
  };
  /** After a problem, reading starts again at the next line that begins with `@`. */
  const recover = (from: number) => {
    const next = text.indexOf('\n@', from);
    at = next < 0 ? text.length : next + 1;
  };

  while (nextEntry() >= 0) {
    const start = at;
    at++;
    skipSpace();
    const typeFrom = at;
    const type = readName().toLowerCase();
    const typeTo = at;
    skipSpace();
    const open = text[at];
    if (!type || (open !== '{' && open !== '(')) continue;
    const close = open === '{' ? '}' : ')';
    if (type === 'comment' || type === 'preamble') {
      if (open === '{' ? !skipGroup() : !skipParenthesized()) {
        problems.push({ from: start, line: lineAt(start), kind: 'unclosed' });
        recover(start + 1);
      }
      continue;
    }
    at++;
    skipSpace();
    if (type === 'string') {
      const name = readName().toLowerCase();
      skipSpace();
      if (text[at] === '=') {
        at++;
        const value = readValue();
        if (value && name) strings.set(name, value.raw);
      }
      skipSpace();
      if (text[at] === close) at++;
      else recover(start + 1);
      continue;
    }
    const keyFrom = at;
    while (at < text.length && text[at] !== ',' && text[at] !== close && !SPACE.test(text[at])) at++;
    const keyTo = at;
    const key = text.slice(keyFrom, keyTo);
    skipSpace();
    if (!key || (text[at] !== ',' && text[at] !== close)) {
      problems.push({ from: start, line: lineAt(start), kind: 'missingKey' });
      recover(start + 1);
      continue;
    }
    const fields: BibField[] = [];
    let ended = false;
    let failed: BibProblem['kind'] | undefined;
    while (at < text.length) {
      skipSpace();
      if (text[at] === ',') {
        at++;
        continue;
      }
      if (text[at] === close) {
        at++;
        ended = true;
        break;
      }
      const from = at;
      const name = readName();
      skipSpace();
      if (!name || text[at] !== '=') {
        failed = 'expectedField';
        break;
      }
      at++;
      const value = readValue();
      if (!value) {
        failed = groupOpen ? 'unclosed' : 'expectedValue';
        break;
      }
      fields.push({
        name: name.toLowerCase(),
        from,
        to: value.to,
        valueFrom: value.valueFrom,
        valueTo: value.to,
        raw: value.raw,
        delimiter: value.delimiter,
      });
    }
    if (!ended) {
      problems.push({ from: start, line: lineAt(start), kind: failed ?? 'unclosed' });
      recover(start + 1);
      continue;
    }
    entries.push({ type, typeFrom, typeTo, key, keyFrom, keyTo, from: start, to: at, line: lineAt(start), fields });
  }
  return { entries, strings, problems };

  function skipParenthesized(): boolean {
    let depth = 0;
    while (at < text.length) {
      const char = text[at++];
      if (char === '(') depth++;
      else if (char === ')' && --depth === 0) return true;
    }
    return false;
  }
  /** A value: parts in braces, in quotes, numbers or `@string` names, joined by `#`.
   * None when it is missing, or when a part is never closed (`groupOpen`). */
  function readValue(): { valueFrom: number; to: number; raw: string; delimiter: BibField['delimiter'] } | undefined {
    skipSpace();
    const valueFrom = at;
    let parts = 0;
    let first: BibField['delimiter'] = 'bare';
    groupOpen = false;
    for (;;) {
      skipSpace();
      const char = text[at];
      if (char === '{' || char === '"') {
        if (!skipGroup()) {
          groupOpen = true;
          return undefined;
        }
        if (!parts) first = char === '{' ? 'braces' : 'quotes';
      } else {
        const start = at;
        while (at < text.length && /[\w:.+-]/.test(text[at])) at++;
        if (at === start) return undefined;
      }
      parts++;
      const end = at;
      skipSpace();
      if (text[at] !== '#') {
        at = end;
        break;
      }
      at++;
    }
    const to = at;
    if (parts > 1) return { valueFrom, to, raw: text.slice(valueFrom, to), delimiter: 'joined' };
    const inner = first === 'bare' ? text.slice(valueFrom, to) : text.slice(valueFrom + 1, to - 1);
    return { valueFrom, to, raw: inner, delimiter: first };
  }
}

/** A field of an entry by name. */
export const fieldOf = (entry: BibEntry, name: string) => entry.fields.find(field => field.name === name);

const MONTHS: Record<string, string> = {
  jan: 'January',
  feb: 'February',
  mar: 'March',
  apr: 'April',
  may: 'May',
  jun: 'June',
  jul: 'July',
  aug: 'August',
  sep: 'September',
  oct: 'October',
  nov: 'November',
  dec: 'December',
};

const ACCENTS: Record<string, string> = {
  "'": '́',
  '`': '̀',
  '^': '̂',
  '"': '̈',
  '~': '̃',
  '=': '̄',
  '.': '̇',
  u: '̆',
  v: '̌',
  H: '̋',
  c: '̧',
  k: '̨',
  r: '̊',
  d: '̣',
  b: '̱',
};
const LETTERS: Record<string, string> = {
  ss: 'ß',
  o: 'ø',
  O: 'Ø',
  aa: 'å',
  AA: 'Å',
  ae: 'æ',
  AE: 'Æ',
  oe: 'œ',
  OE: 'Œ',
  l: 'ł',
  L: 'Ł',
  i: 'i',
  j: 'j',
  TeX: 'TeX',
  LaTeX: 'LaTeX',
  LaTeXe: 'LaTeX2e',
  BibTeX: 'BibTeX',
  XeTeX: 'XeTeX',
  LuaTeX: 'LuaTeX',
  textendash: '–',
  textemdash: '—',
  dots: '…',
  ldots: '…',
  textregistered: '®',
  copyright: '©',
};

/** A field's value as a reader sees it: `@string` names and months filled in, accents
 * and special letters as characters, commands dropped but their text kept, braces and
 * TeX's dashes and spaces resolved. */
export function plainValue(field: BibField | undefined, strings: Map<string, string> = new Map()): string {
  if (!field) return '';
  const expand = (part: string) => {
    const name = part.toLowerCase();
    return strings.get(name) ?? MONTHS[name] ?? part;
  };
  let raw: string;
  if (field.delimiter === 'bare') raw = expand(field.raw);
  else if (field.delimiter === 'joined') {
    raw = splitJoined(field.raw)
      .map(part => (part.startsWith('{') || part.startsWith('"') ? part.slice(1, -1) : expand(part)))
      .join('');
  } else raw = field.raw;
  return plainTeX(raw);
}

/** The parts of a `#`-joined value, as written. */
function splitJoined(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0,
    quoted = false,
    start = 0;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === '"' && depth === 0) quoted = !quoted;
    else if (char === '#' && depth === 0 && !quoted) {
      parts.push(raw.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(raw.slice(start).trim());
  return parts;
}

/** TeX text as characters. */
export function plainTeX(raw: string): string {
  let text = raw.replace(
    /\\([`'^"~=.uvHckrdb])\s*(?:\{\s*(\\?[A-Za-z])\s*\}|(\\?[A-Za-z]))/g,
    (_, accent, braced, bare) => {
      const letter = (braced ?? bare).replace(/^\\/, '');
      return (LETTERS[letter] ?? letter) + ACCENTS[accent];
    },
  );
  text = text
    .replace(
      /\\(ss|aa|AA|ae|AE|oe|OE|o|O|l|L|i|j|TeX|LaTeXe|LaTeX|BibTeX|XeTeX|LuaTeX|textendash|textemdash|dots|ldots|textregistered|copyright)(?![A-Za-z])\s?/g,
      (_, name) => LETTERS[name],
    )
    .replace(/\\([&%$#_{}])/g, '$1')
    .replace(/\\\s/g, ' ')
    .replace(/\\[A-Za-z]+\*?\s*/g, '')
    .replace(/\$([^$]*)\$/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/``|''/g, '"')
    // Collapsing spaces keeps the unbreakable one `~` stands for.
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/~/g, ' ')
    .trim();
  return text.normalize('NFC');
}

/** The names in an `author` or `editor` value, split on `and` outside braces. */
export function names(raw: string): string[] {
  const found: string[] = [];
  let depth = 0,
    start = 0;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (depth === 0 && /\s/.test(char) && /^\s+and\s/i.test(raw.slice(index))) {
      found.push(raw.slice(start, index).trim());
      const match = /^\s+and\s+/i.exec(raw.slice(index))!;
      index += match[0].length - 1;
      start = index + 1;
    }
  }
  found.push(raw.slice(start).trim());
  return found.filter(Boolean);
}

/** A name's family part: before the first comma, else from the first lower-case `von`
 * word on (`van der Berg`, `de La Fontaine`), else the last word; a name in braces
 * stays whole. */
export function familyName(name: string): string {
  const words: string[] = [];
  let depth = 0,
    start = 0;
  let comma = -1;
  for (let index = 0; index <= name.length; index++) {
    const char = name[index];
    if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (depth === 0 && char === ',' && comma < 0) comma = index;
    if (index === name.length || (depth === 0 && /\s/.test(char ?? ''))) {
      if (index > start) words.push(name.slice(start, index));
      start = index + 1;
    }
  }
  if (comma >= 0) return plainTeX(name.slice(0, comma));
  if (words.length <= 1) return plainTeX(name);
  const von = words.findIndex((word, index) => index > 0 && index < words.length - 1 && /^[a-z]/.test(word));
  return plainTeX(words.slice(von > 0 ? von : words.length - 1).join(' '));
}

/** The authors (or else the editors) as a short line: one or two family names, or the
 * first with `et al.` */
export function authorLine(entry: BibEntry, strings?: Map<string, string>): string {
  const field = fieldOf(entry, 'author') ?? fieldOf(entry, 'editor');
  if (!field) return '';
  const raw = field.delimiter === 'bare' || field.delimiter === 'joined' ? plainValue(field, strings) : field.raw;
  const families = names(raw).map(familyName);
  if (families.length > 2) return `${families[0]} et al.`;
  return families.join(' & ');
}

/** The year, from `year` or a biblatex `date`. */
export function yearOf(entry: BibEntry, strings?: Map<string, string>): string {
  const year = plainValue(fieldOf(entry, 'year'), strings);
  if (year) return year;
  return /\d{4}/.exec(plainValue(fieldOf(entry, 'date'), strings))?.[0] ?? '';
}

/** Text for matching a search: lower case, accents taken off. */
export function searchable(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Pairs entries that look like the same work: the same DOI, or the same title once case,
 * accents, punctuation and spacing are set aside. Short titles ("Introduction") are too
 * common to tell works apart, so only titles of three words or more count. Each entry
 * maps to the first one it matches. One pass over the entries. */
export function sameWorks(file: BibFile): Map<BibEntry, BibEntry> {
  const twins = new Map<BibEntry, BibEntry>();
  const seen = new Map<string, BibEntry>();
  const pair = (entry: BibEntry, mark: string) => {
    const first = seen.get(mark);
    if (!first) return seen.set(mark, entry);
    if (!twins.has(entry)) twins.set(entry, first);
    if (!twins.has(first)) twins.set(first, entry);
  };
  for (const entry of file.entries) {
    const doi = doiOf(entry, file.strings);
    if (doi) pair(entry, `doi ${doi}`);
    const words = searchable(plainValue(fieldOf(entry, 'title'), file.strings)).match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.length >= 3) pair(entry, `title ${words.join(' ')}`);
  }
  return twins;
}

/** An entry's DOI as a comparable key: lower case, without a `https://doi.org/` or `doi:`
 * prefix; empty when it has none. */
export function doiOf(entry: BibEntry, strings?: Map<string, string>): string {
  return normalDoi(plainValue(fieldOf(entry, 'doi'), strings));
}
export function normalDoi(doi: string): string {
  return doi
    .toLowerCase()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, '')
    .trim();
}
