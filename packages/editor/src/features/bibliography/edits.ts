import { parseBibliography, type BibEntry, type BibField } from './parse.ts';

// Changes to a BibTeX file made from the library's form. Each is one replacement of the
// smallest span it touches, so the rest of the file keeps its layout, comments and
// order, and each is one step to undo.

export interface Change {
  from: number;
  to: number;
  insert: string;
}

/** Whether braces in a value pair up, as BibTeX needs. */
export function balanced(value: string): boolean {
  let depth = 0;
  for (const char of value) {
    if (char === '{') depth++;
    else if (char === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

const MONTHS = new Set(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);

/** A value typed in the form as BibTeX writes it: bare when it was bare and still is a
 * number, a month or a name from `@string` (`macros`), quoted when it was quoted,
 * written as is when it joined parts with `#` and still reads as such a value, and in
 * braces otherwise. */
export function writtenValue(value: string, previous?: BibField, macros?: ReadonlySet<string>): string {
  switch (previous?.delimiter) {
    case 'bare':
      if (/^\d+$/.test(value) || MONTHS.has(value.toLowerCase()) || macros?.has(value.toLowerCase())) return value;
      break;
    case 'quotes':
      if (!value.includes('"')) return `"${value}"`;
      break;
    case 'joined': {
      // The value read back whole from a probe entry: `@misc{k,f=` is ten characters.
      const probe = parseBibliography(`@misc{k,f=${value}}`).entries[0]?.fields;
      if (probe?.length === 1 && probe[0].valueTo === 10 + value.trimEnd().length) return value;
      break;
    }
  }
  return `{${value}}`;
}

/** The indentation of an entry's fields, else two spaces. */
function indentOf(text: string, entry: BibEntry): string {
  const field = entry.fields[0];
  if (!field) return '  ';
  const lineStart = text.lastIndexOf('\n', field.from - 1) + 1;
  const before = text.slice(lineStart, field.from);
  return /^[ \t]*$/.test(before) && before ? before : '  ';
}

/** Sets a field, adding it after the entry's last field when it has none yet. */
export function setField(
  text: string,
  entry: BibEntry,
  name: string,
  value: string,
  macros?: ReadonlySet<string>,
): Change {
  const field = entry.fields.find(item => item.name === name);
  if (field) return { from: field.valueFrom, to: field.valueTo, insert: writtenValue(value, field, macros) };
  const line = `${indentOf(text, entry)}${name} = ${writtenValue(value)}`;
  const last = entry.fields.at(-1);
  if (last) return { from: last.to, to: last.to, insert: `,\n${line}` };
  // No fields: after the key, closing on a line of its own when it closed right after.
  const comma = text[entry.keyTo] === ',' || /^\s*,/.test(text.slice(entry.keyTo, entry.to));
  return comma
    ? { from: entry.keyTo, to: entry.keyTo, insert: `,\n${line}` }
    : { from: entry.keyTo, to: entry.keyTo, insert: `,\n${line}\n` };
}

/** Removes a field with its comma, and its line when it had one of its own. */
export function removeField(text: string, field: BibField): Change {
  let from = field.from,
    to = field.to;
  const trailing = /^[ \t]*,/.exec(text.slice(to));
  if (trailing) {
    to += trailing[0].length;
    const lineStart = text.lastIndexOf('\n', from - 1) + 1;
    const rest = /^[ \t]*(\r?\n)?/.exec(text.slice(to))!;
    // A field alone on its line takes the line with it; one among others on a line, the
    // spaces after its comma.
    if (/^[ \t]*$/.test(text.slice(lineStart, from)) && rest[1]) {
      from = lineStart;
      to += rest[0].length;
    } else if (!rest[1]) to += rest[0].length;
  } else {
    // The last field without a comma after it: the comma before it goes instead.
    const before = /,\s*$/.exec(text.slice(0, from));
    if (before) from = before.index;
  }
  return { from, to, insert: '' };
}

export const renameKey = (entry: BibEntry, key: string): Change => ({
  from: entry.keyFrom,
  to: entry.keyTo,
  insert: key,
});

export const setType = (entry: BibEntry, type: string): Change => ({
  from: entry.typeFrom,
  to: entry.typeTo,
  insert: type,
});

/** Removes an entry and the line break after it, and one blank line when it was set
 * apart by them. */
export function removeEntry(text: string, entry: BibEntry): Change {
  const lineStart = text.lastIndexOf('\n', entry.from - 1) + 1;
  const from = /^[ \t]*$/.test(text.slice(lineStart, entry.from)) ? lineStart : entry.from;
  const after = /^[ \t]*(\r?\n)?([ \t]*\r?\n)?/.exec(text.slice(entry.to))!;
  return { from, to: entry.to + after[0].length, insert: '' };
}

/** A new entry's text, one field a line. */
export function entryText(type: string, key: string, fields: [string, string][]): string {
  if (!fields.length) return `@${type}{${key},\n}`;
  return `@${type}{${key},\n${fields.map(([name, value]) => `  ${name} = ${writtenValue(value)}`).join(',\n')}\n}`;
}

/** Puts an entry's text after `position` (the end of the file when none), set apart
 * from its neighbours by a blank line. Returns the change and where the entry starts. */
export function insertEntry(text: string, entry: string, position = text.length): { change: Change; at: number } {
  const before = text.slice(0, position);
  const lead = !before.trim() ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const follows = text.slice(position);
  const tail = !follows ? '\n' : follows.startsWith('\n\n') ? '' : follows.startsWith('\n') ? '\n' : '\n\n';
  return { change: { from: position, to: position, insert: `${lead}${entry}${tail}` }, at: position + lead.length };
}

/** `base`, or with the first free letter (then number) after it. */
export function uniqueKey(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (const letter of 'bcdefghijklmnopqrstuvwxyz') if (!taken.has(base + letter)) return base + letter;
  for (let number = 2; ; number++) if (!taken.has(`${base}${number}`)) return `${base}${number}`;
}

/** An entry's text with another key. */
export function withKey(text: string, entry: BibEntry, key: string): string {
  return text.slice(entry.from, entry.keyFrom) + key + text.slice(entry.keyTo, entry.to);
}
