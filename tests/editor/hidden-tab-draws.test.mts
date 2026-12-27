import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const window = readFileSync(new URL('../../apps/desktop/src/host/window.rs', import.meta.url), 'utf8');

// On Linux a hidden WebKit page never draws, so a PDF opened from the Library never
// reported itself shown and its tab never came into view; a resize then laid the hidden
// page over the shown one and the window went black.
test('a new tab draws out of view before it is shown', () => {
  const addTab = window.slice(window.indexOf('pub fn add_tab'), window.indexOf('pub fn prepare_spare'));
  assert.match(addTab, /#\[cfg\(not\(target_os = "macos"\)\)\]/);
  assert.match(addTab, /set_bounds\(Self::page_bounds\(&tab\.window, false\)\)/);
  assert.match(addTab, /set_visible\(true\)/);
});

test('a resize keeps a tab still waiting for its document out of view', () => {
  const layout = window.slice(window.indexOf('pub fn layout'));
  assert.match(layout, /id == entry\.shown \|\| \(id == entry\.active && !tab\.reveal\)/);
});
