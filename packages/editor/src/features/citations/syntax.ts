import type { MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

// Pandoc's bracketed citations: `[@key]`, `[see @key, p. 4]`, `[@one; -@two]`, on one
// line. Each `@key` is a CitationKey; a bracket that names no key, or is followed by `(`
// or `[` (a link), is left to the other parsers.

/** A key's characters after its first: letters, digits and Pandoc's inner punctuation. */
const KEY = /^[\p{L}\p{N}_][\p{L}\p{N}_:.#$%&\-+?<>~/]*/u;

/** The keys in a citation's text, as offsets of each `@` and the key's end. */
export function citationKeys(text: string): { from: number; to: number; key: string }[] {
  const keys: { from: number; to: number; key: string }[] = [];
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    const before = at === 0 ? '' : text[at - 1];
    if (before && !/[\s;\-[]/.test(before)) continue;
    const match = KEY.exec(text.slice(at + 1));
    if (!match) continue;
    // Pandoc leaves trailing punctuation out of a key.
    const key = match[0].replace(/[:.#$%&\-+?<>~/]+$/, '');
    if (!key) continue;
    keys.push({ from: at, to: at + 1 + key.length, key });
  }
  return keys;
}

export const citationSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'Citation', style: tags.special(tags.link) },
    { name: 'CitationMark', style: tags.processingInstruction },
    { name: 'CitationKey', style: tags.labelName },
  ],
  parseInline: [
    {
      name: 'Citation',
      before: 'Link',
      parse(cx, next, pos) {
        // `[[…]]` is a wiki link and `[^…]` a footnote, inside or out.
        if (next !== 91 || cx.char(pos - 1) === 91 || cx.char(pos + 1) === 91 || cx.char(pos + 1) === 94) return -1;
        for (let end = pos + 1; end < cx.end; end++) {
          const char = cx.char(end);
          if (char === 91 || char === 10 || char === 13) return -1;
          if (char !== 93) continue;
          const after = cx.char(end + 1);
          // A link's `(url)` or `[label]` follows; a footnote's `[^…]` may.
          if (after === 40 || (after === 91 && cx.char(end + 2) !== 94)) return -1;
          const keys = citationKeys(cx.slice(pos + 1, end));
          if (!keys.length) return -1;
          const children = [cx.elt('CitationMark', pos, pos + 1)];
          for (const key of keys) children.push(cx.elt('CitationKey', pos + 1 + key.from, pos + 1 + key.to));
          children.push(cx.elt('CitationMark', end, end + 1));
          return cx.addElement(cx.elt('Citation', pos, end + 1, children));
        }
        return -1;
      },
    },
  ],
};
