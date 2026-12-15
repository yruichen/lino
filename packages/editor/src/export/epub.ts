// An EPUB 3 e-book from the HTML that export renders, for reading on e-readers, tablets
// and phones. The document is split into chapters at its top headings; the book's table
// of contents lists the headings to the third level. Formulas stay MathML, which e-book
// readers draw themselves, and pictures become files of the book.
import { storedZip, type ZipEntry } from './zip.ts';

export interface EpubOptions {
  title: string;
  /** A BCP 47 tag such as `en` or `zh-Hans`. */
  language: string;
  /** Unique to this book, kept as its `urn:uuid:` identifier. */
  identifier: string;
  /** When the book was made, as `YYYY-MM-DDThh:mm:ssZ`. */
  modified: string;
  /** The table of contents' own heading. */
  contents: string;
}

interface Chapter {
  file: string;
  title: string;
  nodes: Node[];
  mathml: boolean;
  svg: boolean;
}

interface Picture {
  name: string;
  mime: string;
  data: Uint8Array;
}

const INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
const xml = (text: string) =>
  text
    .replace(INVALID, '')
    .replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);

/** The picture types every EPUB 3 reader shows, with the file extension used for each. */
const PICTURES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

function decodePicture(url: string): { mime: string; data: Uint8Array } | null {
  const match = /^data:(image\/[a-z\d.+-]+);base64,([a-z\d+/=]+)$/i.exec(url);
  if (!match || !PICTURES[match[1].toLowerCase()]) return null;
  const binary = atob(match[2]);
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) data[index] = binary.charCodeAt(index);
  return { mime: match[1].toLowerCase(), data };
}

const STYLE = `body { margin: 0 4%; line-height: 1.5; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; page-break-after: avoid; break-after: avoid; }
h1 { font-size: 1.6em; margin: 1.2em 0 0.6em; }
h2 { font-size: 1.3em; margin: 1.1em 0 0.5em; }
h3 { font-size: 1.1em; }
p { margin: 0 0 0.8em; }
img, svg { max-width: 100%; height: auto; }
.export-image { display: block; margin: 1em 0; text-align: center; }
.export-image img { display: block; margin: 0 auto; }
.image-caption { display: block; font-size: 0.9em; opacity: 0.75; margin-top: 0.3em; }
.export-diagram { margin: 1em 0; text-align: center; }
blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid #999; }
pre { white-space: pre-wrap; font-size: 0.85em; padding: 0.6em; background: #f3f3f3; border-radius: 4px; }
code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.9em; }
table { border-collapse: collapse; margin: 1em 0; max-width: 100%; }
th, td { border: 1px solid #aaa; padding: 0.25em 0.5em; vertical-align: top; }
math[display="block"] { display: block; margin: 0.8em 0; text-align: center; }
li.task { list-style: none; }
nav.contents ul, nav#toc ol { list-style: none; padding-left: 1em; }
.footnotes { font-size: 0.9em; }
`;

const MATHML = 'http://www.w3.org/1998/Math/MathML';

/** Formulas as their MathML, which KaTeX renders beside its own HTML. */
function keepMathML(root: Element): void {
  for (const formula of [...root.querySelectorAll('.katex-display, .katex')]) {
    if (!formula.isConnected) continue;
    const math = formula.querySelector('math');
    if (!math) continue;
    if (formula.classList.contains('katex-display')) math.setAttribute('display', 'block');
    annotateSource(math);
    formula.replaceWith(math);
  }
}

/** The page's sanitizer drops KaTeX's `<semantics>` and `<annotation>` tags but keeps the
 * TeX source they held, so it stands as loose text in the formula, which a reader shows
 * after the typeset formula ("O(nk)O(nk)"). In a book the MathML is all there is, so the
 * source goes back into an annotation, which readers keep for copying and leave unseen. */
function annotateSource(math: Element): void {
  const loose = [...math.childNodes].filter(node => node.nodeType === 3);
  if (!loose.length) return;
  const source = loose
    .map(node => node.textContent ?? '')
    .join('')
    .trim();
  for (const node of loose) node.remove();
  if (!source) return;
  const document = math.ownerDocument;
  const semantics = document.createElementNS(MATHML, 'semantics');
  const only = math.childNodes.length === 1 ? math.firstElementChild : null;
  const presentation = only ?? document.createElementNS(MATHML, 'mrow');
  if (!only) presentation.append(...math.childNodes);
  semantics.append(presentation);
  const annotation = document.createElementNS(MATHML, 'annotation');
  annotation.setAttribute('encoding', 'application/x-tex');
  annotation.textContent = source;
  semantics.append(annotation);
  math.append(semantics);
}

/** What reads well in a book: no scroll boxes, checkboxes as marks, pictures as files. */
function tidy(root: Element, pictures: Picture[]): void {
  for (const scroll of [...root.querySelectorAll('.export-table-scroll')]) scroll.replaceWith(...scroll.childNodes);
  for (const box of [...root.querySelectorAll('input[type="checkbox"]')]) {
    box.closest('li')?.classList.add('task');
    box.replaceWith(box.ownerDocument.createTextNode(box.hasAttribute('checked') ? '☑ ' : '☐ '));
  }
  for (const element of root.querySelectorAll('[tabindex], [contenteditable]')) {
    element.removeAttribute('tabindex');
    element.removeAttribute('contenteditable');
  }
  for (const image of [...root.querySelectorAll('img')]) {
    const picture = decodePicture(image.getAttribute('src') ?? '');
    if (!picture) {
      image.replaceWith(image.ownerDocument.createTextNode(image.getAttribute('alt') ?? ''));
      continue;
    }
    const name = `images/picture-${pictures.length + 1}.${PICTURES[picture.mime]}`;
    pictures.push({ name, ...picture });
    image.setAttribute('src', `../${name}`);
    if (!image.hasAttribute('alt')) image.setAttribute('alt', '');
  }
}

/** The document's parts: before each top-level `h1`, or each `h2` when it has no `h1`. */
function chapters(root: Element, title: string): Chapter[] {
  const top = [...root.children];
  const level = top.some(element => element.tagName === 'H1')
    ? 'H1'
    : top.some(element => element.tagName === 'H2')
      ? 'H2'
      : '';
  const parts: Chapter[] = [];
  let current: Chapter | undefined;
  for (const node of [...root.childNodes]) {
    const starts = !!level && node.nodeType === 1 && (node as Element).tagName === level;
    if (!current || starts) {
      current = {
        file: `chapter-${parts.length + 1}.xhtml`,
        title: (starts && node.textContent?.trim()) || title,
        nodes: [],
        mathml: false,
        svg: false,
      };
      parts.push(current);
    }
    current.nodes.push(node);
  }
  // A blank opening part, such as whitespace before the first heading, is dropped.
  const kept = parts.filter(part => part.nodes.some(node => node.nodeType === 1 || node.textContent?.trim()));
  if (!kept.length) kept.push({ file: 'chapter-1.xhtml', title, nodes: [], mathml: false, svg: false });
  kept.forEach((part, index) => (part.file = `chapter-${index + 1}.xhtml`));
  return kept;
}

function page(title: string, language: string, body: string, stylesheet: string, epub = false): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n` +
    `<html xmlns="http://www.w3.org/1999/xhtml"${epub ? ' xmlns:epub="http://www.idpf.org/2007/ops"' : ''} xml:lang="${xml(language)}" lang="${xml(language)}">` +
    `<head><meta charset="UTF-8"/><title>${xml(title)}</title><link rel="stylesheet" type="text/css" href="${stylesheet}"/></head>` +
    `<body>${body}</body></html>`
  );
}

/** An EPUB 3 book from the HTML that export renders. */
export function htmlToEpub(html: string, options: EpubOptions): Uint8Array {
  const view = document.defaultView;
  if (!view?.DOMParser || !view.XMLSerializer) throw new Error('No DOM parser');
  const source = new view.DOMParser().parseFromString(html, 'text/html');
  const root = source.querySelector('article') ?? source.body;
  const pictures: Picture[] = [];
  keepMathML(root);
  tidy(root, pictures);
  const parts = chapters(root, options.title);

  // Every heading has an anchor for the table of contents; links between parts are
  // pointed at the part that holds their target.
  let generated = 0;
  const where = new Map<string, string>();
  for (const part of parts)
    for (const node of part.nodes) {
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      for (const heading of [element, ...element.querySelectorAll('h1, h2, h3')])
        if (/^H[1-3]$/.test(heading.tagName) && !heading.id) heading.id = `heading-${++generated}`;
      for (const target of [element, ...element.querySelectorAll('[id]')])
        if (target.id) where.set(target.id, part.file);
    }
  for (const link of root.querySelectorAll('a[href^="#"]')) {
    const file = where.get(decodeURIComponent(link.getAttribute('href')!.slice(1)));
    if (file) link.setAttribute('href', `${file}${link.getAttribute('href')}`);
  }

  const serializer = new view.XMLSerializer();
  const entries: { title: string; level: number; href: string }[] = [];
  const documents = parts.map(part => {
    const section = source.createElement('section');
    section.append(...part.nodes);
    part.mathml = !!section.querySelector('math');
    part.svg = !!section.querySelector('svg');
    for (const heading of section.querySelectorAll('h1, h2, h3'))
      entries.push({
        title: (heading.textContent ?? '').trim(),
        level: Number(heading.tagName[1]),
        href: `text/${part.file}#${heading.id}`,
      });
    const body = serializer.serializeToString(section).replace(INVALID, '');
    return page(part.title, options.language, body, '../style.css');
  });

  // The table of contents nests each heading under the nearest one above it.
  interface Entry {
    title: string;
    level: number;
    href: string;
    children: Entry[];
  }
  const tree: Entry[] = [];
  const open: Entry[] = [];
  for (const entry of entries) {
    const node: Entry = { ...entry, children: [] };
    while (open.length && open[open.length - 1].level >= node.level) open.pop();
    (open.length ? open[open.length - 1].children : tree).push(node);
    open.push(node);
  }
  const listed = (items: Entry[]): string =>
    `<ol>${items
      .map(
        item =>
          `<li><a href="${xml(item.href)}">${xml(item.title || options.title)}</a>${item.children.length ? listed(item.children) : ''}</li>`,
      )
      .join('')}</ol>`;
  const list = tree.length
    ? listed(tree)
    : `<ol><li><a href="text/${parts[0].file}">${xml(options.title)}</a></li></ol>`;
  const nav = page(
    options.contents,
    options.language,
    `<nav epub:type="toc" id="toc"><h1>${xml(options.contents)}</h1>${list}</nav>`,
    'style.css',
    true,
  );

  const properties = (part: Chapter) => {
    const own = [part.mathml && 'mathml', part.svg && 'svg'].filter(Boolean).join(' ');
    return own ? ` properties="${own}"` : '';
  };
  const opf =
    `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${xml(options.language)}">` +
    `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:uuid:${xml(options.identifier)}</dc:identifier>` +
    `<dc:title>${xml(options.title)}</dc:title><dc:language>${xml(options.language)}</dc:language>` +
    `<meta property="dcterms:modified">${xml(options.modified)}</meta></metadata>` +
    `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` +
    `<item id="style" href="style.css" media-type="text/css"/>` +
    parts
      .map(
        (part, index) =>
          `<item id="chapter-${index + 1}" href="text/${part.file}" media-type="application/xhtml+xml"${properties(part)}/>`,
      )
      .join('') +
    pictures
      .map((picture, index) => `<item id="picture-${index + 1}" href="${picture.name}" media-type="${picture.mime}"/>`)
      .join('') +
    `</manifest><spine>${parts.map((_, index) => `<itemref idref="chapter-${index + 1}"/>`).join('')}</spine></package>`;
  const container =
    `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
    `<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const files: ZipEntry[] = [
    // Readers find the package by this first entry, stored as it is.
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/style.css', data: STYLE },
    ...parts.map((part, index) => ({ name: `OEBPS/text/${part.file}`, data: documents[index] })),
    ...pictures.map(picture => ({ name: `OEBPS/${picture.name}`, data: picture.data })),
  ];
  return storedZip(files);
}

/** A new book identifier, as a UUID. */
export function bookIdentifier(): string {
  return crypto.randomUUID();
}

/** The time now, as EPUB's `dcterms:modified` wants it: to the second, in UTC. */
export function modifiedNow(now = new Date()): string {
  return now.toISOString().replace(/\.\d+Z$/, 'Z');
}
