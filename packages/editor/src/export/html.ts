import MarkdownIt, { type Token } from 'markdown-it';
import footnotes from 'markdown-it-footnote';
import DOMPurify from 'dompurify';
import { EditorState } from '@codemirror/state';
import { parser, GFM } from '@lezer/markdown';
import { highlightTree, classHighlighter } from '@lezer/highlight';
import type { SyntaxNode } from '@lezer/common';
import type { ExportSource } from '@lino/protocol/generated/ExportSource';
import { sourceDocument } from '../transactions/line-endings.ts';
import { mathSyntax } from '../features/media/syntax.ts';
import { linkDefinitions } from '../features/markdown/urls.ts';
import { footnoteBodies } from '../features/references/bodies.ts';
import { sourceNode, type PreviewSource } from '../features/media/model.ts';
import { referenceSyntax } from '../features/references/syntax.ts';
import { reviewSyntax } from '../features/review/syntax.ts';
import { citationSyntax } from '../features/citations/syntax.ts';
import { crossrefSyntax } from '../features/crossrefs/syntax.ts';
import { frontMatterValues, type CitationEntry } from '../features/citations/citations.ts';
import {
  citationHTML,
  references,
  referencesHTML,
  type CrossLookup,
  type References,
} from '../features/citations/render.ts';
import { crossName, crossReferences } from '../features/crossrefs/crossrefs.ts';
import { anchoredHeadings } from '../features/references/model.ts';
import { anchoredHeadings, headingAnchor } from '../features/references/model.ts';
import { languageForCode, loadCodeLanguage } from '../features/code/languages.ts';
import { previewRenderer, type PreviewRenderer, type RenderInput } from '../renderers/previews.ts';
import { t, tFor, normalizeLocale } from '../localization/index.ts';
import { exportStyle } from './style.ts';
import { arrangeSlides, slidesStyle, titleFields } from './slides.ts';
import { underlineReading } from '../features/markdown/reading.ts';
import { inlineHTML } from '../features/markdown/inline-reading.ts';
import { replaceParsedHTML } from '../features/markdown/html.ts';
import { calloutBlocks } from './callouts.ts';

export interface ExportPresentation {
  fontSize?: number;
  contentWidth?: number;
  padding?: number;
  imageScales?: ReadonlyMap<number, number>;
  /** The entries the document can cite, as the editor last listed them. */
  citations?: readonly CitationEntry[];
  /** Cut the page into full-window slides (see `slides.ts`). */
  slides?: boolean;
}
interface Slot {
  image?: PreviewSource;
  input?: RenderInput;
  html?: string;
  block: boolean;
  /** A figure's, equation's or table's label and the name it numbers: `fig:sun`, `Figure 1`. */
  label?: { id: string; name: string };
  /** A table caption line, to become the caption of the table before it. */
  tableCaption?: boolean;
}
interface FormatTrie {
  children: Map<string, FormatTrie>;
  format?: { tag: string; content: string; length: number };
}
const inlineTags: Record<string, string> = { Highlight: 'mark', Superscript: 'sup', Subscript: 'sub' };
const safeURL = (url: string) =>
  !/^[\s\u0000-\u001f]*\/\//.test(url) &&
  (!/^[a-z][a-z\d+.-]*:/i.test(url) || /^(https?:|mailto:|data:image\/)/i.test(url));
const escape = (value: string) =>
  value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
/** One immutable render plan serves HTML and native print/PDF. */
export class ExportPlan {
  readonly source: ExportSource;
  readonly images: string[];
  private readonly markdown = new MarkdownIt({ html: true, linkify: true, typographer: false });
  private readonly tokens: Token[];
  private readonly slots = new Map<string, Slot>();
  private readonly environment = {};
  private readonly abort = new AbortController();
  private readonly renderer: PreviewRenderer;
  private readonly presentation: ExportPresentation;
  /** The reference list to append, when the document cites entries it has. */
  private readonly bibliography: { html: string; title: string } | undefined;
  constructor(
    source: ExportSource,
    renderer: PreviewRenderer = previewRenderer,
    presentation: ExportPresentation = {},
  ) {
    this.source = source;
    this.renderer = renderer;
    this.presentation = presentation;
    const md = this.markdown;
    underlineReading(md);
    md.use(footnotes);
    md.disable('footnote_inline');
    calloutBlocks(md, kind => t(`callout.${kind}`));
    const state = EditorState.create({ doc: sourceDocument(source.text).doc });
    const tree = parser.configure([GFM, mathSyntax, referenceSyntax, reviewSyntax, citationSyntax]).parse(state.doc.toString());
    const tree = parser
      .configure([GFM, mathSyntax, referenceSyntax, citationSyntax, crossrefSyntax])
      .parse(state.doc.toString());
    const definitions = linkDefinitions(state, tree, footnoteBodies(state, tree));
    let cited: References | undefined;
    if (presentation.citations?.length) {
      const keys: string[] = [];
      tree.iterate({
        enter(node) {
          if (node.name === 'CitationKey') keys.push(state.sliceDoc(node.from + 1, node.to));
        },
      });
      if (keys.length) cited = references(presentation.citations, keys);
      const head = state.sliceDoc(0, Math.min(state.doc.length, 8192));
      // Pandoc's own fields: no list at all, or the list's heading.
      if (cited?.entries.length && frontMatterValues(head, 'suppress-bibliography')[0] !== 'true')
        this.bibliography = {
          html: referencesHTML(cited),
          title: frontMatterValues(head, 'reference-section-title')[0] ?? t('citations.references'),
        };
    }
    const cross = crossReferences(state, tree),
      locale = exportLocale(source);
    const crossLookup: CrossLookup = key => {
      const target = cross.targets.get(key);
      return target && { text: crossName(locale, target), id: key };
    };
    const headings: { from: number; to: number; title: string; level: number }[] = [];
    tree.iterate({
      enter(node) {
        if (['FrontMatter', 'FootnoteDefinition', 'FencedCode', 'CodeBlock', 'HTMLBlock'].includes(node.name))
          return false;
        const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
        if (!match) return;
        let from = node.from,
          to = node.to;
        for (let child = node.node.firstChild; child; child = child.nextSibling)
          if (child.name === 'HeaderMark') {
            if (child.from === from) from = child.to;
            else to = child.from;
          }
        headings.push({
          from: node.from,
          to: node.to,
          level: Number(match[1]),
          // A section label is not part of its title.
          title: state
            .sliceDoc(from, to)
            .replace(/\s*\{#(?:fig|tbl|eq|sec):[^}\s]*\}\s*$/u, '')
            .trim(),
        });
        return false;
      },
    });
    const outline = anchoredHeadings(headings),
      anchors = new Map(outline.map(entry => [state.doc.lineAt(entry.from).number - 1, entry.anchor]));
    // A labelled section is reached by its label, as references link to it.
    for (const target of cross.targets.values())
      if (target.kind === 'sec') {
        const line = state.doc.lineAt(target.from).number - 1;
        if (anchors.has(line)) anchors.set(line, target.name);
      }
    for (const entry of outline) {
      const line = state.doc.lineAt(entry.from).number - 1;
      entry.anchor = anchors.get(line) ?? entry.anchor;
    }
    const prefix = crypto.randomUUID(),
      seenNotes = new Set<string>();
    const formats: FormatTrie = { children: new Map() };
    md.inline.ruler.before('emphasis', 'lino_format', (inline, silent) => {
      let node = formats,
        found: FormatTrie['format'];
      for (let pos = inline.pos; pos < inline.posMax; pos++) {
        const next = node.children.get(inline.src[pos]);
        if (!next) break;
        node = next;
        if (node.format) found = node.format;
      }
      if (!found) return false;
      if (!silent) {
        const token = inline.push('lino_format', found.tag, 0);
        token.children = [];
        md.inline.parse(found.content, md, inline.env, token.children);
      }
      inline.pos += found.length;
      return true;
    });
    md.renderer.rules.lino_format = (tokens, index, options, env, renderer) =>
      `<${tokens[index].tag}>${renderer.renderInline(tokens[index].children!, options, env)}</${tokens[index].tag}>`;
    const slot = (node: SyntaxNode, value: Slot) => {
      const id = prefix + '-' + this.slots.size;
      this.slots.set(id, value);
      return `[lino-export](lino-slot:${id})` + '\n'.repeat(state.sliceDoc(node.from, node.to).split('\n').length - 1);
    };
    const rewrite = (node: SyntaxNode): string => {
      if (node.name === 'FrontMatter') return '\n'.repeat(state.sliceDoc(node.from, node.to).split('\n').length - 1);
      if (node.name === 'FootnoteDefinition') {
        const label = node.getChild('FootnoteLabel'),
          id = label && state.sliceDoc(label.from + 2, label.to - 1);
        if (id && seenNotes.has(id)) return '\n'.repeat(state.sliceDoc(node.from, node.to).split('\n').length - 1);
        if (id) seenNotes.add(id);
      }
      if (node.name === 'Citation') {
        const html = citationHTML(state.sliceDoc(node.from + 1, node.to - 1), cited?.labels ?? new Map(), crossLookup);
        if (html) return slot(node, { block: false, html });
      }
      if (node.name === 'CrossReference') {
        const target = crossLookup(state.sliceDoc(node.from + 1, node.to));
        if (target)
          return slot(node, {
            block: false,
            html: `<a class="cross-reference" href="#${escape(target.id)}">${escape(target.text)}</a>`,
          });
      }
      // A label is shown by what it numbers, not as written.
      if (node.name === 'CrossLabel') return '';
      if (node.name === 'Paragraph') {
        // `Table: Results {#tbl:results}`: the numbered caption of the table before it.
        const label = node.getChild('CrossLabel'),
          name = label && state.sliceDoc(label.from + 2, label.to - 1),
          target = name ? cross.targets.get(name) : undefined;
        const text = state.sliceDoc(node.from, node.to);
        if (target?.kind === 'tbl' && /^\s*(?:Table)?:\s/.test(text)) {
          const caption = md.renderInline(
            text
              .replace(/^\s*(?:Table)?:\s*/, '')
              .replace(/\s*\{#[^}]*\}\s*/g, ' ')
              .trim(),
          );
          return slot(node, {
            block: true,
            tableCaption: true,
            label: { id: target.name, name: crossName(locale, target) },
            html: caption,
          });
        }
      }
      if (node.name === 'DocumentTOC')
        return slot(node, {
          block: true,
          html: `<nav class="contents" aria-label="${escape(t('references.toc'))}"><ul>${outline.map(entry => `<li class="level-${entry.level}"><a href="#${escape(entry.anchor)}">${escape(entry.title)}</a></li>`).join('')}</ul></nav>`,
        });
      if (['InlineMath', 'MathBlock', 'FencedCode'].includes(node.name)) {
        const preview = sourceNode(state, node);
        if (preview && preview.kind !== 'image') {
          if (preview.tooLarge) throw new Error(t('export.limit'));
          const label = node.name === 'MathBlock' ? node.getChild('CrossLabel') : null,
            target = label ? cross.targets.get(state.sliceDoc(label.from + 2, label.to - 1)) : undefined;
          return slot(node, {
            block: preview.block,
            label: target?.kind === 'eq' ? { id: target.name, name: String(target.number) } : undefined,
            input: {
              kind: preview.kind,
              text: preview.text,
              block: preview.block,
              dark: source.preferences.theme === 'dark',
            },
          });
        }
        return state.sliceDoc(node.from, node.to);
      }
      if (node.name === 'Image') {
        const image = sourceNode(state, node, definitions);
        const next = node.nextSibling,
          target =
            next?.name === 'CrossLabel' && next.from === node.to
              ? cross.targets.get(state.sliceDoc(next.from + 2, next.to - 1))
              : undefined;
        if (image)
          return slot(node, {
            block: false,
            image,
            label: target?.kind === 'fig' ? { id: target.name, name: crossName(locale, target) } : undefined,
          });
      }
      // Review marks export as the changes they suggest: insertions, deletions, highlights
      // and comments, styled like tracked changes. Their text stays Markdown.
      if (node.name.startsWith('Critic')) {
        const inner = (child: string) => {
          const part = node.getChild(child);
          return part ? state.sliceDoc(part.from, part.to) : '';
        };
        const body = state.sliceDoc(node.from + 3, node.to - 3);
        if (node.name === 'CriticAddition') return `<ins class="critic">${body}</ins>`;
        if (node.name === 'CriticDeletion') return `<del class="critic">${body}</del>`;
        if (node.name === 'CriticHighlight') return `<mark class="critic">${body}</mark>`;
        if (node.name === 'CriticSubstitution')
          return `<del class="critic">${inner('CriticOld')}</del><ins class="critic">${inner('CriticNew')}</ins>`;
        if (node.name === 'CriticComment') return `<span class="critic-comment">${escape(inner('CriticNote'))}</span>`;
      }
      if (node.name === 'NoteLink') {
        // Another note can't be reached from an exported page, so its link reads as its
        // text; a heading of this document stays a link to that heading.
        const target = node.getChild('NoteTarget'),
          shown = node.getChild('NoteLabel') ?? target;
        const text = shown ? state.sliceDoc(shown.from, shown.to).trim() : '';
        const escaped = text.replace(/[\\`*_{}[\]()#+\-.!|<>~=^$&]/g, '\\$&');
        const goal = target ? state.sliceDoc(target.from, target.to).trim() : '';
        if (goal.startsWith('#')) {
          const wanted = goal.slice(1).trim();
          const entry = outline.find(
            heading => heading.title.toLowerCase() === wanted.toLowerCase() || heading.anchor === headingAnchor(wanted),
          );
          if (entry) return `[${escaped}](<#${entry.anchor.replace(/[<>]/g, '')}>)`;
        }
        return escaped;
      }
      if (['InlineCode', 'CodeBlock', 'HTMLBlock', 'HTMLTag', 'Image', 'LinkReference'].includes(node.name))
        return state.sliceDoc(node.from, node.to);
      const tag = inlineTags[node.name];
      let result = '',
        position = node.from;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        result += state.sliceDoc(position, child.from);
        result += rewrite(child);
        position = child.to;
      }
      result += state.sliceDoc(position, node.to);
      if (tag) {
        const marks = node.getChildren(node.name === 'Highlight' ? 'HighlightMark' : 'ScriptMark');
        if (marks.length === 2) {
          let trie = formats;
          for (let position = 0; position < result.length; position++) {
            const char = result[position];
            let next = trie.children.get(char);
            if (!next) {
              next = { children: new Map() };
              trie.children.set(char, next);
            }
            trie = next;
          }
          trie.format = {
            tag,
            content: result.slice(marks[0].to - marks[0].from, result.length - (marks[1].to - marks[1].from)),
            length: result.length,
          };
        }
      }
      return result;
    };
    this.tokens = md.parse(rewrite(tree.topNode), this.environment);
    const walk = (tokens: Token[], action: (token: Token) => void) => {
      for (const token of tokens) {
        action(token);
        if (token.children) walk(token.children, action);
      }
    };
    const images = new Set<string>();
    walk(this.tokens, token => {
      if (token.type === 'image') {
        const url = String(token.attrGet('src') ?? '');
        if (/^https?:/i.test(url)) throw new Error(t('export.remoteImage'));
        if (!safeURL(url)) throw new Error(t('export.unsafeURL'));
        if (!/^data:image\//i.test(url)) images.add(url);
      }
      if (token.type === 'heading_open') {
        const anchor = token.map && anchors.get(token.map[0]);
        if (anchor) token.attrSet('id', anchor);
      }
    });
    for (const slot of this.slots.values())
      if (slot.image) {
        const url = slot.image.text;
        if (/^https?:/i.test(url)) throw new Error(t('export.remoteImage'));
        if (!safeURL(url)) throw new Error(t('export.unsafeURL'));
        if (!/^data:image\//i.test(url)) images.add(url);
      }
    this.images = [...images];
    md.renderer.rules.fence = (tokens, index) => {
      const token = tokens[index],
        language = languageForCode(token.info),
        spans: string[] = [];
      let cursor = 0;
      if (language)
        highlightTree(language.parser.parse(token.content), classHighlighter, (from, to, classes) => {
          spans.push(
            escape(token.content.slice(cursor, from)),
            `<span class="${escape(classes)}">${escape(token.content.slice(from, to))}</span>`,
          );
          cursor = to;
        });
      spans.push(escape(token.content.slice(cursor)));
      return `<pre class="${source.preferences.code_wrap ? 'wrap' : ''}"><code>${spans.join('')}</code></pre>\n`;
    };
    md.renderer.rules.lino_task = (tokens, index) =>
      `<input type="checkbox" disabled${tokens[index].content === 'x' ? ' checked' : ''}>`;
    for (let i = 2; i < this.tokens.length; i++) {
      const token = this.tokens[i];
      if (
        token.type !== 'inline' ||
        this.tokens[i - 1].type !== 'paragraph_open' ||
        this.tokens[i - 2].type !== 'list_item_open'
      )
        continue;
      const first = token.children?.[0],
        match = first?.type === 'text' && /^\[([ xX])\] /.exec(first.content);
      if (match && first) {
        first.content = first.content.slice(4);
        const task = new (first.constructor as new (type: string, tag: string, nesting: 0) => Token)(
          'lino_task',
          '',
          0,
        );
        task.content = match[1].toLowerCase();
        token.children!.unshift(task);
      }
    }
  }
  cancel(): void {
    this.abort.abort();
  }
  async render(
    resources: Record<string, string>,
    mathCSS = '',
    background = '',
    widths: Record<string, number> = {},
  ): Promise<string> {
    if (this.abort.signal.aborted) throw new Error(t('export.cancelled'));
    const languages = new Set<string>();
    const collect = (tokens: Token[]) => {
      for (const token of tokens) {
        if (token.type === 'fence') languages.add(token.info);
        if (token.children) collect(token.children);
      }
    };
    collect(this.tokens);
    if (languages.size) await Promise.all([...languages].map(loadCodeLanguage));
    if (this.abort.signal.aborted) throw new Error(t('export.cancelled'));
    // Official language-data loaders share their loaded LanguageDescription.
    const md = this.markdown,
      imageRule = md.renderer.rules.image!;
    md.renderer.rules.image = (tokens, index, options, environment, renderer) => {
      const url = String(tokens[index].attrGet('src')!);
      if (!/^data:image\//i.test(url)) {
        const data = resources[url];
        if (!data || !/^data:image\/[a-z\d.+-]+;base64,[a-z\d+/=]+$/i.test(data))
          throw new Error(t('export.missingImage', { source: url }));
        tokens[index].attrSet('src', data);
      }
      return imageRule(tokens, index, options, environment, renderer);
    };
    const container = document.createElement('article');
    replaceParsedHTML(container, md.renderer.render(this.tokens, md.options, this.environment));
    let remaining = this.slots.size;
    while (true) {
      const placeholders = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="lino-slot:"]')];
      if (!placeholders.length) break;
      for (const placeholder of placeholders) {
        if (--remaining < 0) throw new Error(t('export.invalid'));
        const entry = this.slots.get(placeholder.getAttribute('href')!.slice('lino-slot:'.length));
        if (!entry) throw new Error(t('export.invalid'));
        let html: string;
        if (entry.image) {
          const image = entry.image,
            data = /^data:image\//i.test(image.text) ? image.text : resources[image.text];
          if (!data || !/^data:image\/[a-z\d.+-]+;base64,[a-z\d+/=]+$/i.test(data))
            throw new Error(t('export.missingImage', { source: image.text }));
          const scale = this.presentation.imageScales?.get(image.from) ?? 1;
          const width = widths[image.text];
          const size = Number.isFinite(width) && width > 0 ? ` style="width:${width * scale}px"` : '';
          const caption = await inlineHTML(
            image.caption ?? '',
            this.source.preferences.theme === 'dark',
            this.renderer,
            this.abort.signal,
          );
          const label = entry.label;
          const number = label && `<span class="figure-number">${escape(label.name)}</span>`;
          const captioned = !number
            ? caption
            : caption
              ? tFor(exportLocale(this.source), 'crossrefs.captioned', { name: number, caption })
              : number;
          html = `<span class="export-image"${label ? ` id="${escape(label.id)}"` : ''}><img src="${escape(data)}" alt="${escape(image.alt ?? '')}"${size}><span class="image-caption">${captioned}</span></span>`;
        } else html = entry.html ?? (await this.renderer.request(entry.input!, this.abort.signal)).html;
        if (this.abort.signal.aborted) throw new Error(t('export.cancelled'));
        const holder = document.createElement(entry.block ? 'div' : 'span');
        replaceParsedHTML(holder, html);
        if (entry.input?.kind === 'diagram') holder.className = 'export-diagram';
        if (entry.input?.kind === 'math' && entry.block && entry.label) {
          holder.className = 'export-equation';
          holder.id = entry.label.id;
          const number = holder.appendChild(document.createElement('span'));
          number.className = 'equation-number';
          number.textContent = `(${entry.label.name})`;
        }
        if (
          entry.block &&
          placeholder.parentElement?.tagName === 'P' &&
          placeholder.parentElement.textContent?.trim() === placeholder.textContent
        )
          placeholder.parentElement.replaceWith(holder);
        else placeholder.replaceWith(holder);
        if (entry.tableCaption && entry.label) placeTableCaption(holder, entry.label, exportLocale(this.source));
      }
    }
    if (this.bibliography) appendReferences(container, this.bibliography);
    // Generated namespaces are allowed; user HTML remains escaped literal text.
    const sanitized = String(
      DOMPurify.sanitize(container.innerHTML, {
        USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
        FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'style', 'template', 'audio', 'video', 'canvas'],
        FORBID_ATTR: ['srcset'],
        ALLOW_DATA_ATTR: false,
      }),
    );
    replaceParsedHTML(container, sanitized);
    for (const link of container.querySelectorAll('a'))
      if (!safeURL(link.getAttribute('href') ?? '')) link.removeAttribute('href');
    for (const image of container.querySelectorAll('img'))
      if (!/^data:image\//i.test(image.getAttribute('src') ?? '')) throw new Error(t('export.invalid'));
    for (const table of container.querySelectorAll('table')) {
      const scroll = document.createElement('div');
      scroll.className = 'export-table-scroll';
      scroll.tabIndex = 0;
      table.replaceWith(scroll);
      scroll.append(table);
    }
    const front = this.presentation.slides ? titleFields(this.source.text) : {};
    if (this.presentation.slides) arrangeSlides(container, front);
    const title = front.title ?? this.source.label ?? t('document.untitled');
    const mathStyle =
      [...this.slots.values()].some(slot => slot.input?.kind === 'math') ||
      container.querySelector('math,.katex,.katex-error')
        ? mathCSS
        : '';
    const html = `<!doctype html><html lang="${normalizeLocale(this.source.preferences.language)}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"><title>${escape(title)}</title><style>${exportStyle(this.source.preferences, this.presentation, background).replace(/<\/style/gi, '<\\/style')}${this.presentation.slides ? slidesStyle(this.source.preferences) : ''}\n${mathStyle.replace(/<\/style/gi, '<\\/style')}</style></head><body><div class="export-paper" aria-hidden="true"></div><div class="export-backdrop" aria-hidden="true">${background ? `<img src="${background}" alt="">` : ''}</div>${container.outerHTML}</body></html>`;
    if (html.length > 32 * 1024 * 1024) throw new Error(t('export.limit'));
    return html;
  }
}

/** Headings a writer gives the reference list themselves, at the end of the document. */
const referenceHeadings =
  /^(references|bibliography|works cited|literature|literatur|literaturverzeichnis|quellen|bibliographie|références|referencias|bibliografía|参考文献|參考文獻|참고문헌)$/i;

/**
 * The reference list goes at the end, before the footnotes, as in Pandoc. A last heading
 * the writer already gave it (`# References`, or the front matter's title) is kept and
 * the list goes under it; otherwise the list comes with its own heading.
 */
function appendReferences(container: HTMLElement, bibliography: { html: string; title: string }): void {
  const notes = container.querySelector(':scope > hr.footnotes-sep, :scope > section.footnotes');
  const last = notes ? notes.previousElementSibling : container.lastElementChild;
  const section = document.createElement('section');
  section.className = 'bibliography';
  const named =
    last &&
    /^H[1-6]$/.test(last.tagName) &&
    (referenceHeadings.test(last.textContent!.trim()) || last.textContent!.trim() === bibliography.title);
  replaceParsedHTML(section, (named ? '' : `<h2>${escape(bibliography.title)}</h2>`) + bibliography.html);
  if (named) last.after(section);
  else container.insertBefore(section, notes);
}

const exportLocale = (source: ExportSource) => normalizeLocale(source.preferences.language);

/** A table caption line becomes the numbered caption of the table just before it. */
function placeTableCaption(
  holder: HTMLElement,
  label: { id: string; name: string },
  language: ReturnType<typeof exportLocale>,
) {
  const html = tFor(language, 'crossrefs.captioned', {
    name: `<span class="table-number">${escape(label.name)}</span>`,
    caption: holder.innerHTML,
  });
  const table = holder.previousElementSibling;
  if (table?.tagName === 'TABLE') {
    const caption = (table as HTMLTableElement).createCaption();
    replaceParsedHTML(caption, html);
    table.id = label.id;
    holder.remove();
  } else {
    // No table before it: the caption stands as a paragraph with its number.
    const paragraph = document.createElement('p');
    paragraph.id = label.id;
    replaceParsedHTML(paragraph, html);
    holder.replaceWith(paragraph);
  }
}
