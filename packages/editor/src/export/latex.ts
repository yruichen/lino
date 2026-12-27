// Markdown to LaTeX, for writers who draft in Markdown and hand in a .tex file: a journal's
// template, a thesis class, a co-author who works in TeX. The result is a whole document
// that compiles as it is, and whose body reads as if written by hand, so it can be pasted
// into a template instead.
//
// Pandoc's conventions carry over: `{#fig:…}`, `{#tbl:…}`, `{#eq:…}` and `{#sec:…}`
// labels become \label, references become \ref (\nameref for sections), and citations
// become natbib's \citep. A bibliography named in the front matter is used as it is;
// otherwise the entries Lino found are written into the document.
import { parser, GFM } from '@lezer/markdown';
import type { SyntaxNode } from '@lezer/common';
import { mathSyntax } from '../features/media/syntax.ts';
import { referenceSyntax } from '../features/references/syntax.ts';
import { citationSyntax } from '../features/citations/syntax.ts';
import { crossrefSyntax, crossKind } from '../features/crossrefs/syntax.ts';
import { citationItems, references } from '../features/citations/render.ts';
import { frontMatterBibliographies, frontMatterValues, type CitationEntry } from '../features/citations/citations.ts';
import { tFor, type Locale } from '../localization/index.ts';

export interface LatexOptions {
  locale: Locale;
  /** The entries Lino read for the document, written out when no .bib file is named. */
  entries?: readonly CitationEntry[];
}

const markdown = parser.configure([GFM, mathSyntax, referenceSyntax, citationSyntax, crossrefSyntax]);

const TEXT_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '^': '\\textasciicircum{}',
  _: '\\_',
  '%': '\\%',
  '~': '\\textasciitilde{}',
  '|': '\\textbar{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
};
/** Text as LaTeX prints it literally. */
export const escapeLatex = (text: string) => text.replace(/[\\{}$&#^_%~|<>]/g, char => TEXT_ESCAPES[char]);
/** A URL or file path as \href, \url and \includegraphics take it. */
const escapeTarget = (url: string) =>
  url
    .trim()
    .replace(/^<|>$/g, '')
    .replace(/[\\{}]/g, char => encodeURIComponent(char))
    .replace(/[#%]/g, '\\$&');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const entity = (text: string) => {
  const name = text.slice(1, -1);
  if (name.startsWith('#')) {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : text;
  }
  return ENTITIES[name] ?? text;
};

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/u;
const REFERENCES_HEADING =
  /^(references|bibliography|works cited|literature( cited)?|sources|literatur(verzeichnis)?|références|bibliographie|referencias|bibliografía|参考文献|參考文獻|文献|参考資料|참고문헌)$/iu;
const SECTIONS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'];
const ENVIRONMENT_MATH = /^\s*\\begin\{(align|alignat|gather|multline|flalign|equation|eqnarray)\*?\}/;

interface Footnote {
  body: string;
}

class Writer {
  readonly packages = new Set<string>();
  readonly cited = new Set<string>();
  readonly footnotes = new Map<string, Footnote>();
  /** Paragraphs read as a table's caption, by their start. */
  readonly captions = new Map<number, number>();
  title: string | null = null;
  /** The heading start used as the title, or the References heading the list replaces. */
  readonly skipped = new Set<number>();
  referencesTitle: string | null = null;
  readonly text: string;
  readonly options: LatexOptions;
  constructor(text: string, options: LatexOptions) {
    this.text = text;
    this.options = options;
  }

  slice(node: { from: number; to: number }) {
    return this.text.slice(node.from, node.to);
  }

  // Inline content: the text between children is escaped, children are converted, and
  // the marks a block's lines start with (`> `, list indentation) are dropped.
  inline(node: SyntaxNode, from = node.from, to = node.to, skip = new Set<string>()): string {
    let out = '';
    let pos = from;
    const gap = (end: number) => {
      if (end <= pos) return;
      out += escapeLatex(this.text.slice(pos, end).replace(/\n[ \t]*(?:>[ \t]?)*/g, '\n'));
    };
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= from || child.from >= to) continue;
      gap(child.from);
      if (!skip.has(child.name)) out += this.inlineNode(child);
      pos = child.to;
    }
    gap(to);
    return out;
  }

  /** The text between a node's opening and closing marks. */
  between(node: SyntaxNode, mark: string): string {
    const marks = node.getChildren(mark);
    if (marks.length < 2) return this.inline(node);
    return this.inline(node, marks[0].to, marks[marks.length - 1].from, new Set([mark]));
  }

  inlineNode(node: SyntaxNode): string {
    switch (node.name) {
      case 'Emphasis':
        return `\\emph{${this.between(node, 'EmphasisMark')}}`;
      case 'StrongEmphasis':
        return `\\textbf{${this.between(node, 'EmphasisMark')}}`;
      case 'Strikethrough':
        this.packages.add('ulem');
        return `\\sout{${this.between(node, 'StrikethroughMark')}}`;
      case 'Highlight':
        this.packages.add('xcolor');
        return `\\colorbox{yellow!40}{${this.between(node, 'HighlightMark')}}`;
      case 'Superscript':
        return `\\textsuperscript{${this.between(node, 'ScriptMark')}}`;
      case 'Subscript':
        return `\\textsubscript{${this.between(node, 'ScriptMark')}}`;
      case 'InlineCode': {
        const marks = node.getChildren('CodeMark');
        const code = marks.length === 2 ? this.text.slice(marks[0].to, marks[1].from) : this.slice(node);
        return `\\texttt{${escapeLatex(code.replace(/^ (.*) $/s, '$1'))}}`;
      }
      case 'InlineMath': {
        const marks = node.getChildren('MathMark');
        return marks.length === 2 ? `$${this.text.slice(marks[0].to, marks[1].from)}$` : escapeLatex(this.slice(node));
      }
      case 'Link':
        return this.link(node);
      case 'Autolink':
      case 'URL': {
        const url = node.getChild('URL') ?? node;
        const target = this.slice(url);
        return /^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(target)
          ? `\\href{mailto:${escapeTarget(target)}}{${escapeLatex(target)}}`
          : `\\url{${escapeTarget(target)}}`;
      }
      case 'Image':
        return this.graphic(node);
      case 'NoteLink': {
        // Another note isn't part of the .tex, so `[[note]]` and `[[note|label]]` read as
        // their words, as they do in every other export; `[[#Heading]]` as the heading's.
        const shown = node.getChild('NoteLabel') ?? node.getChild('NoteTarget');
        return shown ? escapeLatex(this.slice(shown).trim().replace(/^#\s*/, '')) : '';
      }
      case 'Citation':
        return this.citation(node);
      case 'CrossReference':
        return this.reference(this.text.slice(node.from + 1, node.to));
      case 'FootnoteReference': {
        const label = node.getChild('FootnoteLabel');
        const note = label && this.footnotes.get(this.slice(label));
        return note ? `\\footnote{${note.body}}` : escapeLatex(this.slice(node));
      }
      case 'HardBreak':
        return '\\\\\n';
      case 'Escape':
        return escapeLatex(this.text.slice(node.from + 1, node.to));
      case 'Entity':
        return escapeLatex(entity(this.slice(node)));
      case 'HTMLTag':
        return /^<br\s*\/?>$/i.test(this.slice(node)) ? '\\\\\n' : '';
      case 'Comment':
      case 'CrossLabel':
      case 'QuoteMark':
      case 'ProcessingInstruction':
        return '';
      default:
        return node.firstChild ? this.inline(node) : escapeLatex(this.slice(node));
    }
  }

  link(node: SyntaxNode): string {
    const marks = node.getChildren('LinkMark');
    const close = marks.find(mark => this.slice(mark) === ']');
    const label = close ? this.inline(node, marks[0].to, close.from, new Set(['LinkMark'])) : this.inline(node);
    const url = node.getChild('URL');
    // `[text][ref]` keeps its text; brackets that aren't a link stay as written.
    if (!url) return node.getChild('LinkLabel') ? label : escapeLatex(this.slice(node));
    const target = this.slice(url);
    if (target.startsWith('#')) return label;
    return `\\href{${escapeTarget(target)}}{${label}}`;
  }

  graphic(node: SyntaxNode): string {
    const url = node.getChild('URL');
    if (!url) return escapeLatex(this.slice(node));
    const target = this.slice(url).replace(/^<|>$/g, '');
    if (/^https?:/i.test(target)) return `\\url{${escapeTarget(target)}}`;
    return `\\includegraphics{${escapeTarget(target)}}`;
  }

  /** The alt text of an image, as a caption. */
  alt(node: SyntaxNode): string {
    const marks = node.getChildren('LinkMark');
    const close = marks.find(mark => this.slice(mark) === ']');
    return close ? this.inline(node, marks[0].to, close.from, new Set(['LinkMark'])).trim() : '';
  }

  reference(name: string): string {
    const kind = crossKind(name);
    if (kind === 'sec') return `\\nameref{${name}}`;
    if (!kind) return escapeLatex(`@${name}`);
    const word = tFor(this.options.locale, `crossrefs.${kind}`, { number: '\u0000' });
    return escapeLatex(word)
      .replace(/ \u0000/, '~\u0000')
      .replace('\u0000', `\\ref{${name}}`);
  }

  citation(node: SyntaxNode): string {
    const inner = this.text.slice(node.from + 1, node.to - 1);
    const items = citationItems(inner);
    if (!items.length) return escapeLatex(this.slice(node));
    const cross = items.filter(item => crossKind(item.key));
    if (cross.length === items.length) return cross.map(item => this.reference(item.key)).join(', ');
    this.packages.add('natbib');
    // `p. 3` keeps its number on the same line.
    const postnote = (item: (typeof items)[number]) =>
      escapeLatex(item.suffix).replace(/\bpp?\. /g, match => `${match.trimEnd()}~`);
    const notes = (item: (typeof items)[number]) => {
      const pre = escapeLatex(item.prefix),
        post = postnote(item);
      return pre ? `[${pre}][${post}]` : post ? `[${post}]` : '';
    };
    for (const item of items) if (!crossKind(item.key)) this.cited.add(item.key);
    // `-@key`: the year alone, in parentheses with its notes.
    const year = (item: (typeof items)[number]) => {
      const pre = escapeLatex(item.prefix),
        post = postnote(item);
      return `${pre ? `${pre} ` : ''}\\citeyear{${item.key}}${post ? `, ${post}` : ''}`;
    };
    if (items.length === 1) {
      const [item] = items;
      if (!item.suppress) return `\\citep${notes(item)}{${item.key}}`;
      return item.prefix || item.suffix ? `\\citetext{${year(item)}}` : `\\citeyearpar{${item.key}}`;
    }
    const plain = items.every(item => !item.prefix && !item.suffix && !item.suppress && !crossKind(item.key));
    if (plain) return `\\citep{${items.map(item => item.key).join(',')}}`;
    const parts = items.map(item =>
      crossKind(item.key)
        ? this.reference(item.key)
        : item.suppress
          ? year(item)
          : `\\citealp${notes(item)}{${item.key}}`,
    );
    return `\\citetext{${parts.join('; ')}}`;
  }

  label(node: SyntaxNode): string {
    const label = node.getChild('CrossLabel');
    return label ? `\\label{${this.text.slice(label.from + 2, label.to - 1)}}` : '';
  }

  // Blocks: each returns its LaTeX, and the caller joins them with blank lines.
  blocks(node: SyntaxNode): string[] {
    const out: string[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (this.skipped.has(child.from) || child.name === 'QuoteMark') continue;
      const block = this.block(child);
      if (block) out.push(block);
    }
    return out;
  }

  block(node: SyntaxNode): string {
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
    if (heading) {
      const title = this.inline(node, node.from, node.to, new Set(['HeaderMark', 'CrossLabel'])).trim();
      return `\\${SECTIONS[Number(heading[1]) - 1]}{${title}}${this.label(node)}`;
    }
    switch (node.name) {
      case 'Paragraph':
        return this.paragraph(node);
      case 'MathBlock': {
        const marks = node.getChildren('MathMark');
        const body = (marks.length === 2 ? this.text.slice(marks[0].to, marks[1].from) : '').trim();
        const label = this.label(node);
        if (ENVIRONMENT_MATH.test(body)) return body;
        return label ? `\\begin{equation}\n${body}\n${label}\n\\end{equation}` : `\\[\n${body}\n\\]`;
      }
      case 'Table':
        return this.table(node);
      case 'BulletList':
      case 'OrderedList':
        return this.list(node, 0);
      case 'Blockquote':
        return this.quote(node);
      case 'FencedCode':
      case 'CodeBlock': {
        const code = node.getChild('CodeText');
        const body = code ? this.text.slice(code.from, code.to) : '';
        const lines =
          node.name === 'CodeBlock'
            ? body.split('\n').map(line => line.replace(/^(?: {4}|\t)/, ''))
            : body.split('\n').map(line => line.replace(/^[ \t]*>[ \t]?/, ''));
        return `\\begin{verbatim}\n${lines.join('\n').replace(/\\end\{verbatim\}/g, '\\end {verbatim}')}\n\\end{verbatim}`;
      }
      case 'HorizontalRule':
        return '\\noindent\\rule{\\linewidth}{0.4pt}';
      case 'DocumentTOC':
        return '\\tableofcontents';
      case 'HTMLBlock':
      case 'CommentBlock':
      case 'ProcessingInstructionBlock':
        return this.slice(node)
          .split('\n')
          .map(line => `% ${line}`)
          .join('\n');
      case 'FrontMatter':
      case 'LinkReference':
      case 'FootnoteDefinition':
        return '';
      default:
        return this.inline(node).trim();
    }
  }

  paragraph(node: SyntaxNode): string {
    if (this.captions.has(node.from)) return '';
    const children: SyntaxNode[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
    const image = children.find(child => child.name === 'Image');
    const alone =
      image &&
      children.every(child => child === image || child.name === 'CrossLabel') &&
      this.text
        .slice(node.from, node.to)
        .replace(this.slice(image), '')
        .replace(/\{#[^}]*\}/g, '')
        .trim() === '';
    if (image && alone) {
      const url = image.getChild('URL');
      const target = url ? this.slice(url).replace(/^<|>$/g, '') : '';
      if (!target || /^https?:/i.test(target)) return this.inline(node).trim();
      const caption = this.alt(image);
      return [
        '\\begin{figure}[htbp]',
        '\\centering',
        `\\includegraphics{${escapeTarget(target)}}`,
        caption ? `\\caption{${caption}}${this.label(node)}` : this.label(node),
        '\\end{figure}',
      ]
        .filter(Boolean)
        .join('\n');
    }
    return this.inline(node).trim();
  }

  table(node: SyntaxNode): string {
    this.packages.add('booktabs');
    const rows: SyntaxNode[] = [];
    let delimiter = '';
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === 'TableHeader' || child.name === 'TableRow') rows.push(child);
      else if (child.name === 'TableDelimiter') delimiter = this.slice(child);
    }
    const aligns = delimiter
      .replace(/^\s*\||\|\s*$/g, '')
      .split('|')
      .map(cell => {
        const spec = cell.trim();
        return spec.startsWith(':') && spec.endsWith(':') ? 'c' : spec.endsWith(':') ? 'r' : 'l';
      });
    const cells = (row: SyntaxNode) => row.getChildren('TableCell').map(cell => this.inline(cell).trim());
    const width = Math.max(aligns.length, ...rows.map(row => cells(row).length));
    while (aligns.length < width) aligns.push('l');
    const line = (row: SyntaxNode) => {
      const values = cells(row);
      while (values.length < width) values.push('');
      return `${values.join(' & ')} \\\\`;
    };
    const [header, ...body] = rows;
    const tabular = [
      `\\begin{tabular}{${aligns.join('')}}`,
      '\\toprule',
      ...(header ? [line(header), '\\midrule'] : []),
      ...body.map(line),
      '\\bottomrule',
      '\\end{tabular}',
    ];
    const caption = this.tableCaption(node);
    if (!caption) return ['\\begin{table}[htbp]', '\\centering', ...tabular, '\\end{table}'].join('\n');
    return [
      '\\begin{table}[htbp]',
      '\\centering',
      `\\caption{${caption.text}}${caption.label}`,
      ...tabular,
      '\\end{table}',
    ].join('\n');
  }

  /** A `Table: caption {#tbl:id}` paragraph just before or after the table. */
  tableCaption(table: SyntaxNode): { text: string; label: string } | null {
    for (const sibling of [table.prevSibling, table.nextSibling]) {
      if (sibling?.name !== 'Paragraph') continue;
      const text = this.slice(sibling);
      const lead = /^\s*(?:Table)?:\s+/.exec(text);
      if (!lead) continue;
      this.captions.set(sibling.from, table.from);
      return {
        text: this.inline(sibling, sibling.from + lead[0].length, sibling.to, new Set(['CrossLabel'])).trim(),
        label: this.label(sibling),
      };
    }
    return null;
  }

  list(node: SyntaxNode, depth: number): string {
    const ordered = node.name === 'OrderedList';
    const items: string[] = [];
    let start = 1;
    for (let item = node.firstChild; item; item = item.nextSibling) {
      if (item.name !== 'ListItem') continue;
      const mark = item.getChild('ListMark');
      if (ordered && mark && !items.length) start = parseInt(this.slice(mark), 10) || 1;
      let head = '\\item';
      const parts: string[] = [];
      for (let child = item.firstChild; child; child = child.nextSibling) {
        if (child.name === 'ListMark') continue;
        if (child.name === 'Task') {
          this.packages.add('amssymb');
          const marker = child.getChild('TaskMarker');
          const done = marker && /x/i.test(this.slice(marker));
          head = done ? '\\item[$\\boxtimes$]' : '\\item[$\\square$]';
          parts.push(this.inline(child, marker ? marker.to : child.from, child.to).trim());
        } else if (child.name === 'BulletList' || child.name === 'OrderedList') parts.push(this.list(child, depth + 1));
        else {
          const block = this.block(child);
          if (block) parts.push(block);
        }
      }
      items.push(`${head} ${parts.join('\n\n')}`.trimEnd());
    }
    const environment = ordered ? 'enumerate' : 'itemize';
    const counter = `enum${['i', 'ii', 'iii', 'iv'][Math.min(depth, 3)]}`;
    const reset = ordered && start !== 1 ? [`\\setcounter{${counter}}{${start - 1}}`] : [];
    return [`\\begin{${environment}}`, ...reset, ...items, `\\end{${environment}}`].join('\n');
  }

  quote(node: SyntaxNode): string {
    const parts: string[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === 'QuoteMark') continue;
      // A callout's `[!NOTE] Title` line becomes a bold lead-in.
      const callout =
        !parts.length && child.name === 'Paragraph' && /^\[!(\w+)\][+-]?[ \t]*([^\n]*)/.exec(this.slice(child));
      if (callout) {
        const kind = callout[1].charAt(0).toUpperCase() + callout[1].slice(1).toLowerCase();
        const end = child.from + callout[0].length;
        const title = callout[2].trim()
          ? this.inline(child, child.from + callout[0].indexOf(callout[2]), end).trim()
          : kind;
        const rest = this.inline(child, end, child.to).trim();
        parts.push(`\\textbf{${title}.}${rest ? ` ${rest}` : ''}`);
        continue;
      }
      const block = this.block(child);
      if (block) parts.push(block);
    }
    return ['\\begin{quote}', parts.join('\n\n'), '\\end{quote}'].join('\n');
  }

  /** A footnote's body, converted in a document of its own. */
  footnoteBody(source: string): string {
    const writer = new Writer(source, this.options);
    for (const [label, note] of this.footnotes) writer.footnotes.set(label, note);
    const body = writer.blocks(markdown.parse(source).topNode).join('\n\n');
    for (const name of writer.packages) this.packages.add(name);
    for (const key of writer.cited) this.cited.add(key);
    // A blank line inside \footnote is allowed; a verbatim block is not, so it stays as text.
    return body.replace(/\\begin\{verbatim\}\n([\s\S]*?)\n\\end\{verbatim\}/g, (_, code: string) =>
      code
        .split('\n')
        .map(line => `\\texttt{${escapeLatex(line)}}`)
        .join('\\\\\n'),
    );
  }
}

/** Front matter text, which may hold Markdown and math, as LaTeX. */
function markdownText(text: string, options: LatexOptions, inline = true): string {
  const writer = new Writer(text, options);
  const blocks = writer.blocks(markdown.parse(text).topNode);
  return inline ? blocks.join(' ') : blocks.join('\n\n');
}

function frontMatterValue(text: string, name: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(text);
  // A `|` or `>` block: its indented lines, joined as one paragraph or kept as lines.
  const block = head && new RegExp(`^${name}\\s*:\\s*([|>])[+-]?\\s*$`, 'm').exec(head[1]);
  if (head && block) {
    const lines: string[] = [];
    for (const line of head[1]
      .slice(block.index + block[0].length)
      .split('\n')
      .slice(1)) {
      if (line.trim() && !/^\s/.test(line)) break;
      lines.push(line.trim());
    }
    return (block[1] === '>' ? lines.join(' ') : lines.join('\n')).trim();
  }
  return frontMatterValues(text, name).join(', ');
}

/** The Markdown document as a LaTeX document that compiles on its own. */
export function markdownToLatex(text: string, options: LatexOptions): string {
  const source = text.replace(/\r\n?/g, '\n');
  const tree = markdown.parse(source);
  const writer = new Writer(source, options);
  const top = tree.topNode;

  // Footnote bodies first, so references can write them in place.
  for (let child = top.firstChild; child; child = child.nextSibling) {
    if (child.name !== 'FootnoteDefinition') continue;
    const label = child.getChild('FootnoteLabel');
    if (!label) continue;
    const id = source.slice(label.from + 2, label.to - 1);
    if (writer.footnotes.has(id)) continue;
    const body = source
      .slice(label.to, child.to)
      .replace(/^:[ \t]*/, '')
      .split('\n')
      .map((line, index) => (index ? line.replace(/^(?: {4}|\t)/, '') : line))
      .join('\n');
    writer.footnotes.set(id, { body: '' });
    writer.footnotes.get(id)!.body = writer.footnoteBody(body).trim();
  }

  // The title: the front matter's, or a document's one top heading when it opens it. A
  // note with both, the heading repeating the front matter's title, gets it once.
  const fmTitle = frontMatterValue(source, 'title');
  const headings: SyntaxNode[] = [];
  for (let child = top.firstChild; child; child = child.nextSibling)
    if (/Heading1$/.test(child.name)) headings.push(child);
  let first = top.firstChild;
  while (first && first.name === 'FrontMatter') first = first.nextSibling;
  const openingTitle =
    headings.length === 1 && first?.from === headings[0].from && !headings[0].getChild('CrossLabel')
      ? writer.inline(headings[0], headings[0].from, headings[0].to, new Set(['HeaderMark'])).trim()
      : null;
  const same = (a: string, b: string) => a.replace(/\s+/g, ' ').toLowerCase() === b.replace(/\s+/g, ' ').toLowerCase();
  if (fmTitle) {
    writer.title = markdownText(fmTitle, options);
    if (openingTitle !== null && same(openingTitle, writer.title)) writer.skipped.add(headings[0].from);
  } else if (openingTitle !== null) {
    writer.title = openingTitle;
    writer.skipped.add(headings[0].from);
  }

  // A closing References heading with nothing under it is where the list goes.
  const suppressed = /^(true|yes)$/i.test(frontMatterValue(source, 'suppress-bibliography'));
  let last = top.lastChild;
  while (last && (last.name === 'FootnoteDefinition' || last.name === 'LinkReference')) last = last.prevSibling;
  if (last && /Heading\d$/.test(last.name)) {
    const title = writer.inline(last, last.from, last.to, new Set(['HeaderMark', 'CrossLabel'])).trim();
    if (REFERENCES_HEADING.test(title.replace(/\\/g, ''))) {
      writer.referencesTitle = title;
      writer.skipped.add(last.from);
    }
  }
  const sectionTitle = frontMatterValue(source, 'reference-section-title');
  if (sectionTitle) writer.referencesTitle = markdownText(sectionTitle, options);

  const body = writer.blocks(top);
  // A References heading the list doesn't replace stays where it was.
  if (writer.referencesTitle && last && writer.skipped.has(last.from) && (!writer.cited.size || suppressed)) {
    writer.skipped.delete(last.from);
    body.push(writer.block(last));
  }

  const bibliography: string[] = [];
  if (writer.cited.size && !suppressed) {
    if (writer.referencesTitle) bibliography.push(`\\renewcommand{\\refname}{${writer.referencesTitle}}`);
    const files = frontMatterBibliographies(source).map(file => escapeTarget(file.replace(/\.bib$/i, '')));
    if (files.length) bibliography.push('\\bibliographystyle{plainnat}', `\\bibliography{${files.join(',')}}`);
    else {
      const list = references(options.entries ?? [], writer.cited);
      if (list.entries.length) {
        bibliography.push(`\\begin{thebibliography}{${list.entries.length}}`);
        for (const entry of list.entries) {
          const label = list.labels.get(entry.key)!;
          const parts = [
            entry.names || entry.author
              ? `${escapeLatex(entry.names ?? entry.author ?? '')} (${escapeLatex(label.year)}).`
              : '',
            entry.title ? `\\emph{${escapeLatex(entry.title)}}.` : '',
            entry.source ? `${escapeLatex(entry.source)}.` : '',
          ].filter(Boolean);
          bibliography.push(
            `\\bibitem[${escapeLatex(label.author)}(${escapeLatex(label.year)})]{${entry.key}}`,
            parts.join(' ') || escapeLatex(entry.key),
          );
        }
        bibliography.push('\\end{thebibliography}');
      }
    }
  }

  const authors = frontMatterValues(source, 'author').map(author => markdownText(author, options));
  const date = frontMatterValue(source, 'date');
  const abstract = frontMatterValue(source, 'abstract');
  const packages = writer.packages;
  const preamble = [
    '% Exported from Lino. XeLaTeX or LuaLaTeX handle any script; pdfLaTeX handles Latin text.',
    '\\documentclass{article}',
    '\\usepackage{iftex}',
    '\\ifPDFTeX',
    '  \\usepackage[utf8]{inputenc}',
    '  \\usepackage[T1]{fontenc}',
    '\\else',
    '  \\usepackage{fontspec}',
    ...(CJK.test(source) ? ['  \\ifXeTeX\\usepackage{xeCJK}\\fi', '  \\ifLuaTeX\\usepackage{luatexja}\\fi'] : []),
    '\\fi',
    '\\usepackage{amsmath}',
    '\\usepackage{amssymb}',
    '\\usepackage{graphicx}',
    // Images keep their own size unless it is wider or taller than the page.
    '\\makeatletter',
    '\\def\\maxwidth{\\ifdim\\Gin@nat@width>\\linewidth\\linewidth\\else\\Gin@nat@width\\fi}',
    '\\def\\maxheight{\\ifdim\\Gin@nat@height>\\textheight\\textheight\\else\\Gin@nat@height\\fi}',
    '\\makeatother',
    '\\setkeys{Gin}{width=\\maxwidth,height=\\maxheight,keepaspectratio}',
    ...(packages.has('booktabs') ? ['\\usepackage{booktabs}'] : []),
    ...(packages.has('ulem') ? ['\\usepackage[normalem]{ulem}'] : []),
    ...(packages.has('xcolor') ? ['\\usepackage{xcolor}'] : []),
    ...(packages.has('natbib') ? ['\\usepackage[round]{natbib}'] : []),
    '\\usepackage{hyperref}',
  ];
  const head = writer.title
    ? [
        `\\title{${writer.title}}`,
        `\\author{${authors.join(' \\and ')}}`,
        date ? `\\date{${escapeLatex(date)}}` : '\\date{}',
      ]
    : [];
  const opening = [
    ...(writer.title ? ['\\maketitle'] : []),
    ...(abstract ? [`\\begin{abstract}\n${markdownText(abstract, options, false)}\n\\end{abstract}`] : []),
  ];
  return [
    [...preamble, ...head].join('\n'),
    '\\begin{document}',
    ...opening,
    ...body,
    ...(bibliography.length ? [bibliography.join('\n')] : []),
    '\\end{document}',
    '',
  ].join('\n\n');
}
