import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../packages/shell/src/styles.css', import.meta.url), 'utf8');

// WebKit sizes the scrolling strip from each tab's own width; with only a flex basis of
// 200px every tab sat at its 120px minimum and cut "paper-ideas.md" short.
test('a tab asks for its width, so the strip gives it room before it shrinks', () => {
  const rule = css.match(/^\.tab \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(rule, /width: 200px;/);
  assert.match(rule, /min-width: 120px;/);
  assert.match(rule, /flex: 0 1 auto;/);
  assert.doesNotMatch(rule, /flex: 0 1 200px/);
});
