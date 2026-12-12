import type { MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';
import { MATH_LABEL } from '../crossrefs/syntax.ts';

/** A display equation's closing line: `$$`, with an equation label after it or not. */
const closing = new RegExp(`^ {0,3}\\$\\$\\s*(?:${MATH_LABEL.source}\\s*)?$`, 'u');
/** Math is part of the existing Markdown parser, not a second document scan. */
export const mathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'InlineMath', style: tags.special(tags.string) },
    { name: 'MathBlock', block: true, style: tags.special(tags.string) },
    { name: 'MathMark', style: tags.processingInstruction },
    // A cross-reference label; defined here as an equation's closing line holds one.
    { name: 'CrossLabel', style: tags.meta },
  ],
  parseInline: [
    {
      name: 'InlineMath',
      after: 'InlineCode',
      parse(cx, next, pos) {
        if (next !== 36) return -1;
        if (cx.char(pos + 1) === 36) {
          // `$$…$$` within a line of text: display math written inline, drawn inline.
          // Read as `$` + `$…$` + `$`, it would show a stray dollar on each side.
          for (let end = pos + 2; end < cx.end - 1; end++) {
            const char = cx.char(end);
            if (char === 10) return -1;
            if (char === 92) {
              end++;
              continue;
            }
            if (char === 36 && cx.char(end + 1) === 36) {
              if (end === pos + 2) return -1;
              return cx.addElement(
                cx.elt('InlineMath', pos, end + 2, [
                  cx.elt('MathMark', pos, pos + 2),
                  cx.elt('MathMark', end, end + 2),
                ]),
              );
            }
          }
          return -1;
        }
        if (/\s/.test(cx.slice(pos + 1, pos + 2))) return -1;
        for (let end = pos + 1; end < cx.end; end++) {
          const char = cx.char(end);
          if (char === 10) return -1;
          if (char === 92) {
            end++;
            continue;
          }
          if (char === 36) {
            if (/\s/.test(cx.slice(end - 1, end)) || /\d/.test(cx.slice(end + 1, end + 2))) return -1;
            return cx.addElement(
              cx.elt('InlineMath', pos, end + 1, [cx.elt('MathMark', pos, pos + 1), cx.elt('MathMark', end, end + 1)]),
            );
          }
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      name: 'MathBlock',
      before: 'FencedCode',
      parse(cx, line) {
        // Container math remains source until its prefix mapping is supported.
        if (cx.depth !== 1 || !/^ {0,3}\$\$\s*$/.test(line.text)) return false;
        const from = cx.lineStart,
          mark = from + line.text.indexOf('$$');
        let to = from + line.text.length;
        const marks = [cx.elt('MathMark', mark, mark + 2)];
        while (cx.nextLine()) {
          to = cx.lineStart + line.text.length;
          if (closing.test(line.text)) {
            const end = cx.lineStart + line.text.indexOf('$$');
            marks.push(cx.elt('MathMark', end, end + 2));
            // pandoc-crossref's equation label: `$$ {#eq:id}`.
            const label = MATH_LABEL.exec(line.text.slice(line.text.indexOf('$$') + 2));
            if (label) {
              const at = end + 2 + label.index;
              marks.push(cx.elt('CrossLabel', at, at + label[0].length));
            }
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt('MathBlock', from, to, marks));
        return true;
      },
      endLeaf: (_cx, line) => closing.test(line.text),
    },
  ],
};
