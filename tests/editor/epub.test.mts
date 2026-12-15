import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
const { PreviewRenderer } = await import('../../packages/editor/src/renderers/previews.ts');
const { render: math } = await import('../../packages/editor/src/renderers/math.ts');
const { htmlToEpub, modifiedNow } = await import('../../packages/editor/src/export/epub.ts');
const { crc32 } = await import('../../packages/editor/src/export/zip.ts');
after(() => fixture.dom.window.close());

const exportTest = readFileSync(new URL('./export.test.mts', import.meta.url), 'utf8');
const prefs = Function(
  `return ${exportTest.slice(exportTest.indexOf('const prefs = ') + 14, exportTest.indexOf('};\nconst source') + 1)}`,
)();
// A 2×1 PNG.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==';
const options = {
  title: 'Notes',
  language: 'en',
  identifier: '0b6e3a52-7c55-4c0c-9a51-6f0f1d9e2a10',
  modified: '2026-12-12T17:30:00Z',
  contents: 'Contents',
};

/** The archive's entries in order, each checked against its CRC; stored entries only. */
function unzip(bytes: Uint8Array): [string, Uint8Array][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: [string, Uint8Array][] = [];
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    assert.equal(view.getUint16(at + 8, true), 0, 'stored, not compressed');
    const crc = view.getUint32(at + 14, true),
      size = view.getUint32(at + 18, true),
      nameLength = view.getUint16(at + 26, true),
      extra = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const data = bytes.subarray(at + 30 + nameLength + extra, at + 30 + nameLength + extra + size);
    assert.equal(crc32(data), crc, name);
    entries.push([name, data]);
    at += 30 + nameLength + extra + size;
  }
  return entries;
}
const parse = (text: string) => {
  const document = new fixture.dom.window.DOMParser().parseFromString(text, 'application/xml');
  assert.equal(document.getElementsByTagName('parsererror').length, 0, text.slice(0, 300));
  return document;
};

async function book(text: string) {
  const plan = new ExportPlan(
    { job_id: '1', session_id: '1', revision: '1', label: 'Notes.md', preferences: prefs, text },
    new PreviewRenderer(math),
  );
  const html = await plan.render({ 'pic.png': `data:image/png;base64,${png}` }, '', '', { 'pic.png': 300 });
  const bytes = htmlToEpub(html, options);
  const entries = unzip(bytes);
  const files = new Map(entries.map(([name, data]) => [name, data]));
  const read = (name: string) => new TextDecoder().decode(files.get(name)!);
  return { bytes, entries, files, read };
}

test('a rendered export becomes an EPUB 3 book: one chapter for each top heading, and a nested contents', async () => {
  const { bytes, entries, files, read } = await book(
    [
      'Before any heading.',
      '',
      '# First part',
      '',
      'See [the second](#second-part) and $x^2$.',
      '',
      '## A section',
      '',
      '- [x] done',
      '',
      '| a | b |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '# Second part',
      '',
      '![A picture](pic.png)',
      '',
      '$$',
      '\\frac{a}{b}',
      '$$',
      '',
      '### Deep',
      '',
    ].join('\n'),
  );
  // The package opens with its media type, stored as it is, with no extra field.
  assert.equal(entries[0][0], 'mimetype');
  assert.equal(new TextDecoder().decode(entries[0][1]), 'application/epub+zip');
  assert.equal(new DataView(bytes.buffer).getUint16(28, true), 0);
  assert.deepEqual(
    entries.map(([name]) => name),
    [
      'mimetype',
      'META-INF/container.xml',
      'OEBPS/content.opf',
      'OEBPS/nav.xhtml',
      'OEBPS/style.css',
      'OEBPS/text/chapter-1.xhtml',
      'OEBPS/text/chapter-2.xhtml',
      'OEBPS/text/chapter-3.xhtml',
      'OEBPS/images/picture-1.png',
    ],
  );
  for (const [name] of entries) if (/\.(xml|opf|xhtml)$/.test(name)) parse(read(name));
  assert.equal(Buffer.from(files.get('OEBPS/images/picture-1.png')!).toString('base64'), png);

  const opf = parse(read('OEBPS/content.opf'));
  assert.equal(opf.getElementsByTagName('dc:identifier')[0].textContent, `urn:uuid:${options.identifier}`);
  assert.equal(opf.getElementsByTagName('dc:title')[0].textContent, 'Notes');
  assert.equal(opf.getElementsByTagName('dc:language')[0].textContent, 'en');
  assert.equal(opf.querySelector('meta[property="dcterms:modified"]')!.textContent, options.modified);
  const items = new Map([...opf.getElementsByTagName('item')].map(item => [item.getAttribute('href'), item]));
  assert.equal(items.get('nav.xhtml')!.getAttribute('properties'), 'nav');
  // Chapters with formulas say so, as EPUB requires.
  assert.equal(items.get('text/chapter-1.xhtml')!.getAttribute('properties'), null);
  assert.equal(items.get('text/chapter-2.xhtml')!.getAttribute('properties'), 'mathml');
  assert.equal(items.get('text/chapter-3.xhtml')!.getAttribute('properties'), 'mathml');
  assert.equal(items.get('images/picture-1.png')!.getAttribute('media-type'), 'image/png');
  assert.deepEqual(
    [...opf.getElementsByTagName('itemref')].map(item => item.getAttribute('idref')),
    ['chapter-1', 'chapter-2', 'chapter-3'],
  );

  // The text before the first heading opens the book; each part starts at its heading.
  assert.match(read('OEBPS/text/chapter-1.xhtml'), /Before any heading/);
  assert.match(read('OEBPS/text/chapter-1.xhtml'), /<title>Notes<\/title>/);
  const first = parse(read('OEBPS/text/chapter-2.xhtml'));
  assert.equal(first.getElementsByTagName('title')[0].textContent, 'First part');
  assert.equal(first.getElementsByTagName('h1')[0].textContent, 'First part');
  // A link to another part points at that part's file.
  assert.equal(first.querySelector('a[href*="second-part"]')!.getAttribute('href'), 'chapter-3.xhtml#second-part');
  // Formulas are MathML alone: KaTeX's own HTML is left out.
  assert.equal(first.getElementsByTagName('math').length, 1);
  assert.equal(first.querySelectorAll('.katex-html').length, 0);
  // The formula shows once: its TeX source is an annotation, not loose text after it.
  const formula = first.getElementsByTagName('math')[0];
  assert.deepEqual(
    [...formula.childNodes].map(node => node.nodeName),
    ['semantics'],
  );
  assert.equal(formula.getElementsByTagName('annotation')[0].getAttribute('encoding'), 'application/x-tex');
  // A checked task reads as a mark, and tables lose the export's scroll box.
  assert.match(first.documentElement.textContent!, /☑ done/);
  assert.equal(first.getElementsByTagName('input').length, 0);
  assert.equal(first.querySelectorAll('.export-table-scroll').length, 0);
  assert.equal(first.getElementsByTagName('table').length, 1);

  const second = parse(read('OEBPS/text/chapter-3.xhtml'));
  assert.equal(second.getElementsByTagName('img')[0].getAttribute('src'), '../images/picture-1.png');
  assert.equal(second.getElementsByTagName('img')[0].getAttribute('alt'), 'A picture');
  assert.equal(second.querySelector('math')!.getAttribute('display'), 'block');

  const nav = parse(read('OEBPS/nav.xhtml'));
  const toc = nav.getElementsByTagName('nav')[0];
  assert.equal(toc.getAttribute('epub:type'), 'toc');
  const outline = (list: Element): unknown[] =>
    [...list.children].map(item => {
      const link = item.getElementsByTagName('a')[0];
      const nested = [...item.children].find(child => child.tagName === 'ol');
      return nested ? [link.textContent, outline(nested)] : link.textContent;
    });
  assert.deepEqual(outline(toc.getElementsByTagName('ol')[0]), [
    ['First part', ['A section']],
    ['Second part', ['Deep']],
  ]);
  assert.match(toc.getElementsByTagName('a')[0].getAttribute('href')!, /^text\/chapter-2\.xhtml#/);
});

test('a document with no headings is one chapter, listed under its title', async () => {
  const { entries, read } = await book('Just a paragraph where 1 < 2 & an ampersand.\n');
  assert.deepEqual(
    entries.filter(([name]) => name.startsWith('OEBPS/text/')).map(([name]) => name),
    ['OEBPS/text/chapter-1.xhtml'],
  );
  const chapter = parse(read('OEBPS/text/chapter-1.xhtml'));
  assert.match(chapter.documentElement.textContent!, /1 < 2 & an ampersand/);
  const nav = parse(read('OEBPS/nav.xhtml'));
  const link = nav.getElementsByTagName('nav')[0].getElementsByTagName('a')[0];
  assert.equal(link.textContent, 'Notes');
  assert.equal(link.getAttribute('href'), 'text/chapter-1.xhtml');
});

test('the modified time is to the second, in UTC', () => {
  assert.equal(modifiedNow(new Date(Date.UTC(2026, 11, 12, 9, 5, 7, 345))), '2026-12-12T09:05:07Z');
});
