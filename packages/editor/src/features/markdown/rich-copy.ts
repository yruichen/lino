// Copy as Rich Text: the selection, or the whole note, rendered as formatted text for mail,
// word processors and chat apps, which paste HTML; apps that take only plain text get the
// words without Markdown's marks. Images stored beside the note can't travel by clipboard,
// so they become their descriptions; maths stays as TeX, which those apps can't draw.
import MarkdownIt, { type MarkdownIt as Renderer, type Token } from 'markdown-it';
import footnotes from 'markdown-it-footnote';
import DOMPurify from 'dompurify';
import { StateEffect, StateField } from '@codemirror/state';
import { showTooltip, type EditorView, type Tooltip } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';

export type WriteRichClipboard = (text: string, html: string) => Promise<void>;

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const BLOCKS = new Set([
  'P',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'PRE',
  'BLOCKQUOTE',
  'TABLE',
  'TR',
  'HR',
  'SECTION',
]);

/** Elements that hold blocks or cells, where spaces between tags are layout. */
const CONTAINERS = new Set(['UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TR', 'BLOCKQUOTE', 'SECTION', 'DIV']);

function renderer(): Renderer {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
  md.use(footnotes);
  // Maths stays as written: its * and _ are not emphasis.
  md.inline.ruler.before('escape', 'lino_math', (state, silent) => {
    const src = state.src,
      start = state.pos;
    if (src[start] !== '$') return false;
    const fence = src.startsWith('$$', start) ? '$$' : '$';
    const end = src.indexOf(fence, start + fence.length);
    if (end < 0 || end === start + fence.length) return false;
    if (fence === '$' && (/\s/.test(src[start + 1]) || /\s/.test(src[end - 1]))) return false;
    if (!silent) state.push('text', '', 0).content = src.slice(start, end + fence.length);
    state.pos = end + fence.length;
    return true;
  });
  // ==Highlighted== text, as Lino shows it.
  md.inline.ruler.before('emphasis', 'lino_mark', (state, silent) => {
    const src = state.src,
      start = state.pos;
    if (!src.startsWith('==', start) || /\s/.test(src[start + 2] ?? ' ')) return false;
    const end = src.indexOf('==', start + 2);
    if (end < 0 || /\s/.test(src[end - 1])) return false;
    if (!silent) {
      state.push('mark_open', 'mark', 1);
      const tokens: Token[] = [];
      state.md.inline.parse(src.slice(start + 2, end), state.md, state.env, tokens);
      state.tokens.push(...tokens);
      state.push('mark_close', 'mark', -1);
    }
    state.pos = end + 2;
    return true;
  });
  // Task boxes as characters every app shows.
  md.core.ruler.push('lino_tasks', state => {
    const tokens = state.tokens;
    for (let index = 2; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.type !== 'inline' || tokens[index - 2].type !== 'list_item_open') continue;
      const first = token.children?.[0];
      const match = first?.type === 'text' && /^\[([ xX])\] /.exec(first.content);
      if (match && first) first.content = (match[1] === ' ' ? '☐ ' : '☑ ') + first.content.slice(4);
    }
  });
  // A picture stored beside the note doesn't survive the clipboard: its description does.
  const image = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index];
    if (/^https:\/\//i.test(String(token.attrGet('src') ?? ''))) return image(tokens, index, options, env, self);
    const alt = self.renderInlineAsText(token.children ?? [], options, env);
    return alt ? `[${md.utils.escapeHtml(alt)}]` : '';
  };
  return md;
}

let shared: Renderer | undefined;

/** Plain text from rendered HTML: blocks on their own lines, list items marked, cells by tabs. */
function plainText(root: Element): string {
  let text = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? '';
      if (node.parentElement?.closest('pre')) return void (text += value);
      // The line breaks between tags in the HTML are not text.
      if (!value.trim() && (!text || /[\n\t]$/.test(text) || CONTAINERS.has(node.parentElement?.tagName ?? ''))) return;
      text += value.replace(/\s+/g, ' ');
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = node.tagName;
    if (tag === 'BR') return void (text += '\n');
    if (tag === 'IMG') return void (text += node.getAttribute('alt') ?? '');
    const block = BLOCKS.has(tag);
    // A list item's first paragraph stays on the line of its bullet.
    const lead = tag === 'P' && node.parentElement?.tagName === 'LI' && !node.previousElementSibling;
    if (block && text && !text.endsWith('\n') && !lead) text += '\n';
    if (tag === 'LI') {
      const list = node.parentElement;
      const depth = Math.max(0, node.parentElement ? countLists(node.parentElement) - 1 : 0);
      const number =
        list?.tagName === 'OL'
          ? `${Number(list.getAttribute('start') ?? 1) + [...list.children].indexOf(node)}. `
          : node.textContent?.trimStart().match(/^[☐☑]/)
            ? ''
            : '• ';
      text += '  '.repeat(depth) + number;
    }
    if (tag === 'TD' || tag === 'TH') {
      if (node.previousElementSibling) text += '\t';
    }
    if (tag === 'HR') text += '———';
    for (const child of node.childNodes) walk(child);
    if (block && !text.endsWith('\n')) text += '\n';
    if (['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'TABLE', 'UL', 'OL', 'HR'].includes(tag)) {
      // A blank line after a block, as between paragraphs, but not inside a list item.
      if (!node.parentElement?.closest('li') && !text.endsWith('\n\n')) text += '\n';
    }
  };
  walk(root);
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function countLists(element: Element): number {
  let count = 0;
  for (let node: Element | null = element; node; node = node.parentElement)
    if (node.tagName === 'UL' || node.tagName === 'OL') count++;
  return count;
}

/** Markdown as formatted HTML and as plain text, for the clipboard. */
export function richText(markdown: string): { html: string; text: string } {
  shared ??= renderer();
  const source = markdown.replace(FRONT_MATTER, '');
  const html = DOMPurify.sanitize(shared.render(source), {
    FORBID_TAGS: ['style', 'script', 'iframe', 'form', 'input', 'button', 'object', 'embed'],
    FORBID_ATTR: ['style'],
  });
  const holder = document.createElement('div');
  holder.innerHTML = html;
  // Links back from a footnote lead nowhere once pasted.
  for (const link of holder.querySelectorAll('.footnote-backref')) link.remove();
  return { html: holder.innerHTML, text: plainText(holder) };
}

const copiedHint = StateEffect.define<{ pos: number; key: 'copy.rich' | 'copy.richFailed' } | null>();
const hint = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(copiedHint)) {
        const shown = effect.value;
        value = shown && {
          pos: shown.pos,
          above: true,
          create: view => {
            const dom = document.createElement('div');
            dom.className = 'ot-copy-hint';
            dom.setAttribute('role', 'status');
            dom.textContent = tFor(view.state.facet(localeFacet), shown.key);
            return { dom };
          },
        };
      }
    if (value && (transaction.docChanged || transaction.selection)) return null;
    return value;
  },
  provide: field => showTooltip.from(field),
});
export const richCopyHint = hint;

const writers = new WeakMap<EditorView, WriteRichClipboard>();
export function setRichClipboard(view: EditorView, write: WriteRichClipboard): void {
  writers.set(view, write);
}

/** Copies the selection, or the whole note when nothing is selected, as rich text. */
export function copyRichText(view: EditorView): boolean {
  const write = writers.get(view);
  if (!write) return false;
  const ranges = view.state.selection.ranges.filter(range => !range.empty);
  const markdown = ranges.length
    ? ranges.map(range => view.state.sliceDoc(range.from, range.to)).join('\n\n')
    : view.state.doc.toString();
  if (!markdown.trim()) return false;
  const { html, text } = richText(markdown);
  const pos = view.state.selection.main.head;
  const doc = view.state.doc;
  const show = (key: 'copy.rich' | 'copy.richFailed') => {
    if (!view.dom.isConnected || view.state.doc !== doc) return;
    view.dispatch({ effects: copiedHint.of({ pos: Math.min(pos, view.state.doc.length), key }) });
    const shown = view.state.field(hint, false);
    // Only this copy's note goes; a later copy keeps its own for the full two seconds.
    setTimeout(() => {
      if (view.dom.isConnected && shown && view.state.field(hint, false) === shown)
        view.dispatch({ effects: copiedHint.of(null) });
    }, 2000);
  };
  void write(text, html).then(
    () => show('copy.rich'),
    () => show('copy.richFailed'),
  );
  return true;
}
