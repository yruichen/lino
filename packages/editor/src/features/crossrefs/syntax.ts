import type { MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

// pandoc-crossref's labels and references: `{#fig:id}` after an image, a heading or a
// table's caption line, `{#eq:id}` after a display equation's closing `$$`, and
// `@fig:id` in the text. Bracketed references (`[@fig:id]`) are citations to the
// parser, and are told apart by their kind prefix.

export const CROSS_KINDS = ['fig', 'tbl', 'eq', 'sec'] as const;
export type CrossKind = (typeof CROSS_KINDS)[number];
/** A label's or reference's name: its kind, a colon and an id. */
export const CROSS_NAME = /^(fig|tbl|eq|sec):[\p{L}\p{N}_][\p{L}\p{N}_:.\-]*/u;

/** The kind of a citation key, when it names a figure, table, equation or section. */
export function crossKind(key: string): CrossKind | undefined {
  const match = /^(fig|tbl|eq|sec):./.exec(key);
  return match ? (match[1] as CrossKind) : undefined;
}

/** `{#eq:id}`, as the closing line of a display equation may end. */
export const MATH_LABEL = /\{#eq:[\p{L}\p{N}_][\p{L}\p{N}_:.\-]*\}/u;

/** The name a reference or label at the start of `text` gives, trailing punctuation trimmed. */
function name(text: string): string | undefined {
  const match = CROSS_NAME.exec(text);
  const value = match?.[0].replace(/[:.\-]+$/, '');
  return value && crossKind(value) ? value : undefined;
}

export const crossrefSyntax: MarkdownConfig = {
  // CrossLabel is defined with math, whose equations carry labels; this goes with it.
  defineNodes: [{ name: 'CrossReference', style: tags.labelName }],
  parseInline: [
    {
      name: 'CrossLabel',
      before: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== 123 || cx.char(pos + 1) !== 35) return -1;
        const close = cx.slice(pos, Math.min(cx.end, pos + 200)).indexOf('}');
        if (close < 0) return -1;
        const label = name(cx.slice(pos + 2, pos + close));
        if (!label || label.length !== close - 2) return -1;
        return cx.addElement(cx.elt('CrossLabel', pos, pos + close + 1));
      },
    },
    {
      name: 'CrossReference',
      before: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== 64) return -1;
        // After a space, an opening bracket or the start, as Pandoc reads it; not in
        // an address such as `me@fig:x`.
        if (pos > cx.offset && /[\p{L}\p{N}_@.]/u.test(cx.slice(pos - 1, pos))) return -1;
        const reference = name(cx.slice(pos + 1, Math.min(cx.end, pos + 200)));
        if (!reference) return -1;
        return cx.addElement(cx.elt('CrossReference', pos, pos + 1 + reference.length));
      },
    },
  ],
};
