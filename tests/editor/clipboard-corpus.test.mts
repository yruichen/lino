import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

// Clipboard captures from real apps (npm run fixtures:clipboard) plus labelled synthetic seeds.
// Every capture goes through the editor's actual paste handler.
interface Capture {
  source: string;
  synthetic: boolean;
  html: string | null;
  text: string | null;
}
const root = new URL('../fixtures/clipboard/', import.meta.url).pathname;
const captures = readdirSync(root)
  .filter(name => name.endsWith('.json'))
  .sort();
const words = (text: string) => text.match(/[\p{L}\p{N}]{2,}/gu) ?? [];

function paste(capture: Capture): string {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '', () => {});
  try {
    const data: Record<string, string> = { 'text/html': capture.html ?? '', 'text/plain': capture.text ?? '' };
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: {
        items: Object.keys(data)
          .filter(type => data[type])
          .map(type => ({ kind: 'string', type })),
        getData: (type: string) => data[type] ?? '',
      },
    });
    editor.view.contentDOM.dispatchEvent(event);
    return editor.read();
  } finally {
    editor.destroy();
    mount.remove();
  }
}

test('the clipboard corpus is present', () => assert(captures.length >= 4));
for (const name of captures) {
  const capture: Capture = JSON.parse(readFileSync(join(root, name), 'utf8'));
  test(`${name} (${capture.source}) pastes without losing words, adding stray escapes or active content`, () => {
    const output = paste(capture),
      plain = output.replace(/\\/g, '');
    const missing = words(capture.text ?? '').filter(word => !plain.includes(word));
    assert(
      missing.length <= Math.floor(words(capture.text ?? '').length * 0.05),
      `missing words: ${missing.slice(0, 10).join(', ')}\n${output}`,
    );
    assert.doesNotMatch(output, /[\p{L}\p{N}]\\[.\-_+!][\p{L}\p{N}]/u, 'escape inside ordinary text');
    assert.doesNotMatch(output, /<script|javascript:/i);
    const expected = join(root, name.replace(/\.json$/, '.expected.md'));
    if (existsSync(expected)) assert.equal(output, readFileSync(expected, 'utf8'));
  });
}
