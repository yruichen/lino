import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../packages/shell/src/styles.css', import.meta.url), 'utf8');

// WebKit sizes the scrolling strip from each tab's own width; with only a flex basis every
// tab sat at its minimum and cut "paper-ideas.md" short.
test('a tab asks for its width, so the strip gives it room before it shrinks', () => {
  const rule = css.match(/^\.tab \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(rule, /[^-]width: max-content;/);
  assert.match(rule, /min-width: 104px;/);
  assert.match(rule, /max-width: 240px;/);
  assert.match(rule, /flex: 0 1 auto;/);
});
