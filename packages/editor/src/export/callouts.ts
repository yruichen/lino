import type { MarkdownIt } from 'markdown-it';
import { readCalloutLine, type CalloutKind } from '../features/markdown/callouts.ts';

const escape = (value: string) =>
  value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
/**
 * Exports a callout as the editor shows it: a quote with a class for its kind and a title
 * line, its marker removed. It runs before inline parsing, so the marker never reaches the
 * page as text and the rest of the first paragraph is parsed as usual.
 */
export function calloutBlocks(md: MarkdownIt, label: (kind: CalloutKind) => string): void {
  md.core.ruler.after('block', 'lino_callout', state => {
    const tokens = state.tokens;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === 'blockquote_close') depth--;
      if (token.type !== 'blockquote_open') continue;
      depth++;
      if (depth > 1 || tokens[i + 1]?.type !== 'paragraph_open' || tokens[i + 2]?.type !== 'inline') continue;
      const inline = tokens[i + 2],
        end = inline.content.indexOf('\n'),
        callout = readCalloutLine(end < 0 ? inline.content : inline.content.slice(0, end));
      if (!callout) continue;
      token.meta = { ...token.meta, callout };
      token.attrJoin('class', `callout callout-${callout.kind}`);
      if (end < 0) tokens.splice(i + 1, 3);
      else inline.content = inline.content.slice(end + 1);
    }
  });
  md.renderer.rules.blockquote_open = (tokens, index, options, _env, renderer) => {
    const token = tokens[index],
      callout = token.meta?.callout as { kind: CalloutKind; title: string } | undefined;
    const open = renderer.renderToken(tokens, index, options);
    return callout
      ? `${open}<p class="callout-title">${callout.title ? md.renderInline(callout.title) : escape(label(callout.kind))}</p>\n`
      : open;
  };
}
