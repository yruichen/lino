// Word export: the page that HTML export renders, written as a .docx package. Building on
// the rendered page means a Word document holds exactly what the HTML and PDF exports do,
// with images inlined, footnotes and the table of contents already resolved. Headings,
// lists, quotes, code, tables, links and images become Word's own styles and objects, so
// the document stays editable. Formulas keep their TeX source in a math font; diagrams,
// which Word can't show as drawn, are named by a short note in their place.
import { storedZip, type ZipEntry } from './zip.ts';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** The text column of a Letter or A4 page with one-inch margins, in pixels at 96 dpi. */
const TEXT_WIDTH = 624;
const EMU_PER_PIXEL = 9525;

export interface DocxOptions {
  title: string;
  language: string;
  /** Said in place of a diagram, which Word can't show. */
  diagramNote: string;
}

const INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
const xml = (text: string) =>
  text
    .replace(INVALID, '')
    .replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);

interface Format {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  mark?: boolean;
  underline?: boolean;
  script?: 'superscript' | 'subscript';
  math?: boolean;
  link?: boolean;
}
interface Context {
  /** Character formatting for the whole block, such as bold in a table's header row. */
  format?: Format;
  style?: string;
  /** The list item's numbering, used by its first paragraph only. */
  numbering?: { id: number; level: number; used: boolean };
  level: number;
  align?: string;
}

/** Width and height of a PNG, JPEG or GIF, read from its header. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47)
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1],
        length = view.getUint16(at + 2);
      // Start-of-frame markers hold the size; DHT (C4), JPG (C8) and DAC (CC) don't.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      at += 2 + length;
    }
  }
  return null;
}

function decodeDataURL(url: string): { bytes: Uint8Array; extension: string; mime: string } | null {
  const match = /^data:(image\/(png|jpeg|gif));base64,([a-z\d+/=]+)$/i.exec(url);
  if (!match) return null;
  const binary = atob(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const kind = match[2].toLowerCase();
  return { bytes, extension: kind === 'jpeg' ? 'jpg' : kind, mime: `image/${kind}` };
}

const BLOCKS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'TABLE',
  'HR',
  'DIV',
  'SECTION',
  'ARTICLE',
  'NAV',
  'FIGURE',
  'FIGCAPTION',
  'DETAILS',
  'SUMMARY',
  'DL',
  'DT',
  'DD',
  'HEADER',
  'FOOTER',
  'ASIDE',
]);
/** The TeX source of a rendered formula. The export keeps it as the MathML's own text. */
function texOf(element: Element): string {
  const annotation = element.querySelector('annotation[encoding="application/x-tex"]');
  if (annotation) return annotation.textContent ?? '';
  const math = element.querySelector('math');
  const own = math
    ? [...math.childNodes]
        .filter(node => node.nodeType === 3)
        .map(node => node.textContent)
        .join('')
    : '';
  return (own || math?.textContent || element.textContent || '').trim();
}

/** A task list item, which opens with its checkbox, directly or in its first paragraph. */
function isTask(item: Element): boolean {
  const first = item.firstElementChild;
  const box = first?.tagName === 'P' ? first.firstElementChild : first;
  return box?.tagName === 'INPUT' && box.getAttribute('type') === 'checkbox';
}

const isBlock = (node: Node): node is Element =>
  node.nodeType === 1 &&
  (BLOCKS.has((node as Element).tagName) ||
    (node as Element).classList.contains('export-image') ||
    (node as Element).classList.contains('katex-display'));

class Writer {
  readonly options: DocxOptions;
  readonly body: string[] = [];
  readonly relationships: string[] = [];
  readonly media: ZipEntry[] = [];
  readonly numbers: string[] = [];
  private nextRelationship = 3;
  private nextNumber = 2;
  private nextImage = 1;
  constructor(options: DocxOptions) {
    this.options = options;
  }

  private relationship(type: string, target: string, external = false): string {
    const id = `rId${this.nextRelationship++}`;
    this.relationships.push(
      `<Relationship Id="${id}" Type="${REL}/${type}" Target="${xml(target)}"${external ? ' TargetMode="External"' : ''}/>`,
    );
    return id;
  }

  private paragraph(content: string, context: Context, extra = ''): void {
    let properties = '';
    if (context.style) properties += `<w:pStyle w:val="${context.style}"/>`;
    // Word reads these in schema order: numbering, borders, then indentation and alignment.
    if (context.numbering && !context.numbering.used) {
      properties += `<w:numPr><w:ilvl w:val="${context.numbering.level}"/><w:numId w:val="${context.numbering.id}"/></w:numPr>`;
      context.numbering.used = true;
      properties += extra;
    } else if (context.numbering) properties += `${extra}<w:ind w:left="${720 * (context.numbering.level + 1)}"/>`;
    else properties += extra;
    if (context.align) properties += `<w:jc w:val="${context.align}"/>`;
    this.body.push(`<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${content}</w:p>`);
  }

  private run(text: string, format: Format): string {
    if (!text) return '';
    let properties = '';
    if (format.link) properties += '<w:rStyle w:val="Hyperlink"/>';
    else if (format.code) properties += '<w:rStyle w:val="CodeChar"/>';
    if (format.code && format.link) properties += '<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Consolas"/>';
    else if (format.math) properties += '<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>';
    if (format.bold) properties += '<w:b/>';
    if (format.italic) properties += '<w:i/>';
    if (format.strike) properties += '<w:strike/>';
    if (format.mark) properties += '<w:highlight w:val="yellow"/>';
    if (format.underline) properties += '<w:u w:val="single"/>';
    if (format.script) properties += `<w:vertAlign w:val="${format.script}"/>`;
    const parts = text.split(/(\t|\n)/);
    const content = parts
      .map(part =>
        part === '\t'
          ? '<w:tab/>'
          : part === '\n'
            ? '<w:br/>'
            : part
              ? `<w:t xml:space="preserve">${xml(part)}</w:t>`
              : '',
      )
      .join('');
    return `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}${content}</w:r>`;
  }

  /** Runs for inline content; whitespace collapses as it does on the page. */
  inline(nodes: Iterable<Node>, format: Format, state = { space: true }): string {
    let out = '';
    for (const node of nodes) {
      if (node.nodeType === 3) {
        let text = (node.textContent ?? '').replace(/\s+/g, ' ');
        if (state.space) text = text.replace(/^ /, '');
        if (text) state.space = text.endsWith(' ');
        out += this.run(text, format);
        continue;
      }
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      const tag = element.tagName;
      if (element.classList.contains('katex')) {
        out += this.run(texOf(element), { ...format, math: true });
        state.space = false;
        continue;
      }
      if (element.getAttribute('aria-hidden') === 'true' || element.classList.contains('footnote-backref')) continue;
      switch (tag) {
        case 'BR':
          out += '<w:r><w:br/></w:r>';
          state.space = true;
          break;
        case 'STRONG':
        case 'B':
          out += this.inline(element.childNodes, { ...format, bold: true }, state);
          break;
        case 'EM':
        case 'I':
          out += this.inline(element.childNodes, { ...format, italic: true }, state);
          break;
        case 'DEL':
        case 'S':
          out += this.inline(element.childNodes, { ...format, strike: true }, state);
          break;
        case 'U':
        case 'INS':
          out += this.inline(element.childNodes, { ...format, underline: true }, state);
          break;
        case 'MARK':
          out += this.inline(element.childNodes, { ...format, mark: true }, state);
          break;
        case 'SUP':
          out += this.inline(element.childNodes, { ...format, script: 'superscript' }, state);
          break;
        case 'SUB':
          out += this.inline(element.childNodes, { ...format, script: 'subscript' }, state);
          break;
        case 'CODE':
        case 'KBD':
        case 'SAMP':
          out += this.run(element.textContent ?? '', { ...format, code: true });
          state.space = false;
          break;
        case 'INPUT':
          if (element.getAttribute('type') === 'checkbox') {
            out += this.run(element.hasAttribute('checked') ? '☑ ' : '☐ ', format);
            state.space = true;
          }
          break;
        case 'IMG':
          out += this.image(element as HTMLImageElement);
          state.space = false;
          break;
        case 'A': {
          const href = element.getAttribute('href') ?? '';
          if (/^(https?:|mailto:)/i.test(href)) {
            const runs = this.inline(element.childNodes, { ...format, link: true }, state);
            out += `<w:hyperlink r:id="${this.relationship('hyperlink', href, true)}">${runs}</w:hyperlink>`;
          } else out += this.inline(element.childNodes, format, state);
          break;
        }
        case 'SVG':
        case 'svg':
          out += this.run(this.options.diagramNote, { ...format, italic: true });
          break;
        default:
          out += this.inline(element.childNodes, format, state);
      }
    }
    return out;
  }

  private image(element: HTMLImageElement): string {
    const decoded = decodeDataURL(element.getAttribute('src') ?? '');
    if (!decoded) return this.run(element.getAttribute('alt') ?? '', { italic: true });
    const natural = imageSize(decoded.bytes) ?? { width: 400, height: 300 };
    const styled = Number.parseFloat(/width:\s*([\d.]+)px/.exec(element.getAttribute('style') ?? '')?.[1] ?? '');
    let width = Number.isFinite(styled) && styled > 0 ? styled : natural.width;
    width = Math.min(width, TEXT_WIDTH);
    const height = natural.width ? (width * natural.height) / natural.width : width * 0.75;
    const index = this.nextImage++;
    const name = `image${index}.${decoded.extension}`;
    this.media.push({ name: `word/media/${name}`, data: decoded.bytes });
    const id = this.relationship('image', `media/${name}`);
    const cx = Math.round(width * EMU_PER_PIXEL),
      cy = Math.round(height * EMU_PER_PIXEL);
    const alt = xml(element.getAttribute('alt') ?? '');
    return (
      `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:docPr id="${index}" name="Picture ${index}" descr="${alt}"/>` +
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>` +
      `<pic:nvPicPr><pic:cNvPr id="${index}" name="${name}" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    );
  }

  private numbering(ordered: boolean, level: number, start: number): number {
    if (!ordered) return 1;
    const id = this.nextNumber++;
    this.numbers.push(
      `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
    );
    return id;
  }

  /** Paragraphs for block content, gathering loose inline nodes into paragraphs. */
  blocks(nodes: Iterable<Node>, context: Context): void {
    let pending: Node[] = [];
    // A list item with no text of its own still shows its number, once, at its end.
    const flush = (last = false) => {
      // The page drops a paragraph's trailing space, so the document does too.
      const content = this.inline(pending, context.format ?? {}).replace(/ (<\/w:t><\/w:r>)$/, '$1');
      if (content || (last && context.numbering && !context.numbering.used)) this.paragraph(content, context);
      pending = [];
    };
    for (const node of nodes) {
      if (!isBlock(node)) {
        // Rendered images and display formulas arrive wrapped in an inline holder.
        if (node.nodeType === 1 && (node as Element).querySelector('.export-image,.katex-display')) {
          flush();
          this.blocks(node.childNodes, context);
        } else if (node.nodeType === 1 && (node as Element).tagName.toLowerCase() === 'svg') {
          flush();
          this.paragraph(this.run(this.options.diagramNote, { italic: true }), context);
        } else pending.push(node);
        continue;
      }
      flush();
      this.block(node, context);
    }
    flush(true);
  }

  private block(element: Element, context: Context): void {
    const tag = element.tagName;
    const heading = /^H([1-6])$/.exec(tag);
    if (heading)
      return this.paragraph(this.inline(element.childNodes, {}), { ...context, style: `Heading${heading[1]}` });
    if (element.classList.contains('katex-display')) {
      return this.paragraph(this.run(texOf(element), { math: true }), { ...context, align: 'center' });
    }
    if (element.classList.contains('export-image')) {
      const image = element.querySelector('img');
      if (image) this.paragraph(this.image(image), { ...context, align: 'center' });
      const caption = element.querySelector('.image-caption');
      if (caption?.textContent?.trim())
        this.paragraph(this.inline(caption.childNodes, {}), { ...context, style: 'Caption' });
      return;
    }
    if (element.classList.contains('export-diagram'))
      return this.paragraph(this.run(this.options.diagramNote, { italic: true }), { ...context, style: 'Caption' });
    switch (tag) {
      case 'P':
      case 'DT':
      case 'SUMMARY':
      case 'FIGCAPTION':
        return this.blocks(element.childNodes, tag === 'FIGCAPTION' ? { ...context, style: 'Caption' } : context);
      case 'HR':
        return this.paragraph(
          '',
          context,
          '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>',
        );
      case 'BLOCKQUOTE':
        return this.blocks(element.childNodes, { ...context, style: 'Quote' });
      case 'PRE': {
        const lines = (element.textContent ?? '').replace(/\n$/, '').split('\n');
        lines.forEach((line, index) =>
          this.paragraph(
            this.run(line, {}),
            { ...context, style: 'Code' },
            index === lines.length - 1 ? '<w:spacing w:after="160"/>' : '',
          ),
        );
        return;
      }
      case 'UL':
      case 'OL': {
        const ordered = tag === 'OL';
        const level = Math.min(context.level, 8);
        const start = Number(element.getAttribute('start') ?? 1) || 1;
        const id = this.numbering(ordered, level, start);
        for (const item of element.children)
          if (item.tagName === 'LI')
            this.blocks(item.childNodes, {
              ...context,
              style: context.style === 'Quote' ? 'Quote' : 'ListParagraph',
              // A task's checkbox stands in for its bullet.
              numbering: { id, level, used: isTask(item) },
              level: level + 1,
            });
        return;
      }
      case 'TABLE':
        return this.table(element);
      default:
        return this.blocks(element.childNodes, context);
    }
  }

  private table(element: Element): void {
    const rows = [...element.querySelectorAll('tr')];
    const columns = Math.max(1, ...rows.map(row => row.children.length));
    const width = Math.floor((TEXT_WIDTH * 15) / columns); // twips: 1 px = 15 twips at 96 dpi
    let out = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>`;
    for (const row of rows) {
      const header = row.parentElement?.tagName === 'THEAD';
      out += `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}`;
      for (const cell of row.children) {
        const align = /text-align:\s*(left|center|right)/.exec(cell.getAttribute('style') ?? '')?.[1];
        const saved = this.body.length;
        this.blocks(cell.childNodes, {
          level: 0,
          align: align === 'right' ? 'right' : align === 'center' ? 'center' : undefined,
          format: header || cell.tagName === 'TH' ? { bold: true } : undefined,
        });
        const content = this.body.splice(saved).join('') || '<w:p/>';
        out += `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
      }
      out += '</w:tr>';
    }
    this.body.push(`${out}</w:tbl><w:p/>`);
  }
}

function styles(language: string): string {
  const heading = (level: number, size: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}>` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="PingFang SC" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="${xml(language)}" w:eastAsia="${xml(language)}"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    heading(1, 36) +
    heading(2, 30) +
    heading(3, 26) +
    heading(4, 24) +
    heading(5, 22) +
    heading(6, 22) +
    `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="D0D0D0"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:contextualSpacing/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F4F4"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Consolas"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:color w:val="666666"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Consolas"/><w:sz w:val="19"/><w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:color="BFBFBF"/></w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `</w:styles>`
  );
}

function numbering(instances: string[]): string {
  const bullets = ['•', '◦', '▪'];
  const formats = ['decimal', 'lowerLetter', 'lowerRoman'];
  const level = (index: number, ordered: boolean) =>
    `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? formats[index % 3] : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${index + 1}.` : bullets[index % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (index + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const abstract = (id: number, ordered: boolean) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: 9 }, (_, index) => level(index, ordered)).join('')}</w:abstractNum>`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${NS}>` +
    abstract(0, false) +
    abstract(1, true) +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${instances.join('')}</w:numbering>`
  );
}

/** A Word document from the HTML that export renders. */
export function htmlToDocx(html: string, options: DocxOptions): Uint8Array {
  const Parser = document.defaultView?.DOMParser;
  if (!Parser) throw new Error('No DOM parser');
  const page = new Parser().parseFromString(html, 'text/html');
  const root = page.querySelector('article') ?? page.body;
  const writer = new Writer(options);
  writer.blocks(root.childNodes, { level: 0 });
  const media = writer.media;
  const types = new Set(media.map(entry => entry.name.split('.').pop()!));
  const mime: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif' };
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    [...types].map(type => `<Default Extension="${type}" ContentType="${mime[type]}"/>`).join('') +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const rootRelationships =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const documentRelationships =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>` +
    `${writer.relationships.join('')}</Relationships>`;
  const main =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${writer.body.join('')}` +
    `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const core =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:title>${xml(options.title)}</dc:title><dc:language>${xml(options.language)}</dc:language></cp:coreProperties>`;
  return storedZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRelationships },
    { name: 'word/document.xml', data: main },
    { name: 'word/styles.xml', data: styles(options.language) },
    { name: 'word/numbering.xml', data: numbering(writer.numbers) },
    { name: 'word/_rels/document.xml.rels', data: documentRelationships },
    { name: 'docProps/core.xml', data: core },
    ...media,
  ]);
}

/** Bytes as base64, for handing the package to the host. */
export function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
