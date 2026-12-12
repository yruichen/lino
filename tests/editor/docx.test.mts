import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
const { PreviewRenderer } = await import('../../packages/editor/src/renderers/previews.ts');
const { render: math } = await import('../../packages/editor/src/renderers/math.ts');
const { htmlToDocx, imageSize, base64 } = await import('../../packages/editor/src/export/docx.ts');
const { crc32, storedZip } = await import('../../packages/editor/src/export/zip.ts');
after(() => fixture.dom.window.close());

const exportTest = readFileSync(new URL('./export.test.mts', import.meta.url), 'utf8');
const prefs = Function(
  `return ${exportTest.slice(exportTest.indexOf('const prefs = ') + 14, exportTest.indexOf('};\nconst source') + 1)}`,
)();
// A 2×1 PNG.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==';

/** The entries of a ZIP archive, checked against their CRCs. */
function unzip(bytes: Uint8Array): Map<string, string | Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (view.getUint32(end, true) !== 0x06054b50) end--;
  const count = view.getUint16(end + 10, true);
  assert.equal(
    view.getUint32(end + 16, true) + view.getUint32(end + 12, true),
    end,
    'the directory ends where the end record starts',
  );
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, string | Uint8Array>();
  for (let index = 0; index < count; index++) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const method = view.getUint16(at + 10, true),
      crc = view.getUint32(at + 16, true),
      size = view.getUint32(at + 20, true),
      nameLength = view.getUint16(at + 28, true),
      extra = view.getUint16(at + 30, true),
      comment = view.getUint16(at + 32, true),
      local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    let data = bytes.subarray(start, start + size);
    if (method === 8) data = new Uint8Array(inflateRawSync(data));
    assert.equal(crc32(data), crc, name);
    entries.set(name, /\.(xml|rels)$/.test(name) ? new TextDecoder().decode(data) : data);
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}
const parse = (text: string) => {
  const document = new fixture.dom.window.DOMParser().parseFromString(text, 'application/xml');
  assert.equal(document.getElementsByTagName('parsererror').length, 0, text.slice(0, 200));
  return document;
};
const options = { title: 'Notes', language: 'en', diagramNote: '[Diagram]' };

test('stored ZIP entries round-trip with their checksums', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const entries = unzip(
    storedZip([
      { name: 'a.xml', data: '<a>é</a>' },
      { name: 'b/c.bin', data: new Uint8Array([1, 2, 3]) },
    ]),
  );
  assert.equal(entries.get('a.xml'), '<a>é</a>');
  assert.deepEqual([...(entries.get('b/c.bin') as Uint8Array)], [1, 2, 3]);
});

test('image sizes come from PNG, GIF and JPEG headers', () => {
  assert.deepEqual(imageSize(Buffer.from(png, 'base64')), { width: 2, height: 1 });
  const gif = Buffer.from('R0lGODlhBQADAIAAAP///wAAACH5BAEAAAAALAAAAAAFAAMAAAIDhI9WADs=', 'base64');
  assert.deepEqual(imageSize(gif), { width: 5, height: 3 });
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 30, 0, 40, 3, 0, 0, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { width: 40, height: 30 });
  assert.equal(imageSize(new Uint8Array([1, 2, 3])), null);
});

test('a rendered export becomes a Word document with styles, lists, links, tables, images, math and notes', async () => {
  const text = [
    '# Title',
    '',
    'Some **bold**, *italic*, ~~gone~~, `code` and a [link](https://example.com/a?b=1&c=2) with $x^2$.',
    '',
    '- one',
    '  - nested',
    '- two',
    '',
    '3. three',
    '4. four',
    '',
    '- [x] done',
    '',
    '> quoted',
    '',
    '```',
    'let a = 1;',
    '  indented',
    '```',
    '',
    '| Name | Count |',
    '| ---- | ----: |',
    '| a & b | 2 |',
    '',
    '![A picture](pic.png "The caption")',
    '',
    '$$',
    '\\frac{a}{b}',
    '$$',
    '',
    '---',
    '',
    'Note[^1]',
    '',
    '[^1]: The note.',
    '',
  ].join('\n');
  const plan = new ExportPlan(
    { job_id: '1', session_id: '1', revision: '1', label: 'Notes.md', preferences: prefs, text },
    new PreviewRenderer(math),
  );
  const html = await plan.render({ 'pic.png': `data:image/png;base64,${png}` }, '', '', { 'pic.png': 300 });
  const files = unzip(htmlToDocx(html, options));
  assert.deepEqual([...files.keys()].sort(), [
    '[Content_Types].xml',
    '_rels/.rels',
    'docProps/core.xml',
    'word/_rels/document.xml.rels',
    'word/document.xml',
    'word/media/image1.png',
    'word/numbering.xml',
    'word/styles.xml',
  ]);
  for (const [name, data] of files) if (typeof data === 'string') parse(data);
  const document = files.get('word/document.xml') as string;
  const body = parse(document);
  const paragraphs = [...body.getElementsByTagName('w:p')];
  const textOf = (node: Element) => [...node.getElementsByTagName('w:t')].map(t => t.textContent).join('');
  const style = (node: Element) => node.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val');
  assert.equal(style(paragraphs[0]), 'Heading1');
  assert.equal(textOf(paragraphs[0]), 'Title');
  const intro = paragraphs[1];
  assert.equal(textOf(intro), 'Some bold, italic, gone, code and a link with x^2.');
  assert(document.includes('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">bold</w:t>'));
  assert(intro.innerHTML.includes('<w:strike/>'));
  assert(intro.innerHTML.includes('CodeChar'));
  assert(intro.innerHTML.includes('Cambria Math'));
  const link = intro.getElementsByTagName('w:hyperlink')[0];
  const rels = files.get('word/_rels/document.xml.rels') as string;
  assert(rels.includes(`Id="${link.getAttribute('r:id')}"`));
  assert(rels.includes('Target="https://example.com/a?b=1&amp;c=2" TargetMode="External"'));
  const listed = paragraphs.filter(p => p.getElementsByTagName('w:numPr').length);
  assert.deepEqual(
    listed.map(p => [textOf(p), p.getElementsByTagName('w:ilvl')[0].getAttribute('w:val')]),
    [
      ['one', '0'],
      ['nested', '1'],
      ['two', '0'],
      ['three', '0'],
      ['four', '0'],
      ['The note.', '0'],
    ],
  );
  const numbering = files.get('word/numbering.xml') as string;
  assert(numbering.includes('<w:startOverride w:val="3"/>'));
  assert.equal(style(paragraphs.find(p => textOf(p) === 'quoted')!), 'Quote');
  const task = paragraphs.find(p => textOf(p) === '\u2611 done')!;
  assert(!task.getElementsByTagName('w:numPr').length && task.getElementsByTagName('w:ind').length);
  const code = paragraphs.filter(p => style(p) === 'Code').map(textOf);
  assert.deepEqual(code, ['let a = 1;', '  indented']);
  const table = body.getElementsByTagName('w:tbl')[0];
  const cells = [...table.getElementsByTagName('w:tc')];
  assert.deepEqual(cells.map(textOf), ['Name', 'Count', 'a & b', '2']);
  assert(cells[0].innerHTML.includes('<w:b/>'));
  assert(!cells[2].innerHTML.includes('<w:b/>'));
  assert(cells[3].innerHTML.includes('<w:jc w:val="right"/>'));
  assert(table.getElementsByTagName('w:tblHeader').length);
  assert.equal(table.getElementsByTagName('w:gridCol').length, 2);
  const picture = paragraphs.find(p => p.getElementsByTagName('w:drawing').length)!;
  assert(picture.innerHTML.includes('<w:jc w:val="center"/>'));
  assert.equal(textOf(picture), '');
  const extent = body.getElementsByTagName('wp:extent')[0];
  assert.equal(extent.getAttribute('cx'), String(300 * 9525));
  assert.equal(extent.getAttribute('cy'), String(150 * 9525));
  assert.equal(body.getElementsByTagName('wp:docPr')[0].getAttribute('descr'), 'A picture');
  assert(rels.includes('Target="media/image1.png"'));
  assert.equal(style(paragraphs[paragraphs.indexOf(picture) + 1]), 'Caption');
  assert.equal(textOf(paragraphs[paragraphs.indexOf(picture) + 1]), 'The caption');
  assert((files.get('[Content_Types].xml') as string).includes('Extension="png" ContentType="image/png"'));
  assert(paragraphs.some(p => textOf(p) === '\\frac{a}{b}' && p.innerHTML.includes('<w:jc w:val="center"/>')));
  assert(paragraphs.some(p => p.getElementsByTagName('w:pBdr').length));
  assert(paragraphs.some(p => textOf(p) === 'The note.'));
  assert(!document.includes('↩'));
  assert((files.get('docProps/core.xml') as string).includes('<dc:title>Notes</dc:title>'));
});

test('diagrams, wide images, control characters and nested quotes stay valid', () => {
  const html =
    '<article><p>Bad\u0001char &amp; <svg><text>x</text></svg></p><div class="export-diagram"><svg></svg></div>' +
    `<p><span class="export-image"><img src="data:image/png;base64,${png}" alt="" style="width:2000px"><span class="image-caption">Cap <em>tion</em></span></span></p>` +
    '<ul><li><p>loose</p><blockquote><p>inside</p></blockquote></li><li></li></ul><table><tbody><tr><td><table><tr><td>deep</td></tr></table></td></tr></tbody></table></article>';
  const files = unzip(htmlToDocx(html, options));
  for (const data of files.values()) if (typeof data === 'string') parse(data);
  const document = files.get('word/document.xml') as string;
  assert(document.includes('>Badchar &amp;</w:t>'));
  assert.equal(document.split('[Diagram]').length - 1, 2);
  assert(document.includes(`cx="${624 * 9525}"`));
  assert(document.includes('<w:pStyle w:val="Caption"/>'));
  assert.equal(document.split('<w:numPr>').length - 1, 2, 'each item numbers once, even an empty one');
  assert(document.includes('deep'));
  assert.equal(base64(new TextEncoder().encode('hi')), 'aGk=');
});
