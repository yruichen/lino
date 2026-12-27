// Where a TeX command's arguments start and end, for the scans that read a source without
// compiling it.

// The longest argument read as a structure; a longer one is most likely an unclosed brace.
const MAX_ARGUMENT = 2000;

export function lineEnd(source: string, from: number): number {
  const end = source.indexOf('\n', from);
  return end === -1 ? source.length : end;
}

/** Where the brace group opened at `open` closes, or -1 when it runs past a paragraph or
 * too far to be one argument. */
export function closing(source: string, open: number): number {
  let depth = 0;
  const limit = Math.min(source.length, open + MAX_ARGUMENT);
  for (let index = open; index < limit; index++) {
    const char = source[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index;
    else if (char === '%') index = lineEnd(source, index) - 1;
    else if (char === '\n' && /^[ \t]*\n/.test(source.slice(index + 1, index + 80))) return -1;
  }
  return -1;
}

/** Skips optional arguments and spaces after a command; returns where its `{` is, or -1. */
export function braceAfter(source: string, from: number): number {
  let index = from;
  for (let optional = 0; optional < 3; optional++) {
    while (source[index] === ' ' || source[index] === '\t') index++;
    if (source[index] !== '[') break;
    const close = source.indexOf(']', index);
    if (close === -1 || close - index > 200 || source.slice(index, close).includes('\n')) return -1;
    index = close + 1;
  }
  while (source[index] === ' ' || source[index] === '\t') index++;
  return source[index] === '{' ? index : -1;
}
