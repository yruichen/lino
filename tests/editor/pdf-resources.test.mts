import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

// Without its CMaps PDF.js draws CJK text as nothing, so a Chinese thesis previews as
// blank pages; the standard fonts and decoders matter the same way for other PDFs.
test('PDF.js is given the data it reads for CJK text, standard fonts and scans', () => {
  const pdf = read('packages/shell/src/pdf.ts');
  for (const option of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl', 'iccUrl']) assert.match(pdf, new RegExp(option));
  assert.doesNotMatch(pdf, /getDocument\(\{ data \}\)/, 'every document opens with those resources');
  const build = read('apps/desktop/build.rs');
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    assert.match(build, new RegExp(`"${folder}"`), `the app serves pdfjs/${folder}`);
    assert.ok(existsSync(new URL(`node_modules/pdfjs-dist/${folder}/`, root)), `pdfjs-dist ships ${folder}`);
  }
  assert.match(read('apps/desktop/src/assets.rs'), /"wasm" => "application\/wasm"/);
});
