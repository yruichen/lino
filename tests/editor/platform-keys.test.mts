import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupDOM } from './dom.mts';

setupDOM();
const { keys } = await import('../../packages/shell/src/i18n.ts');
const { platformKeys } = await import('../../packages/editor/src/localization/index.ts');

test('shortcuts read as Ctrl, Alt and Shift away from the Mac', () => {
  assert.equal(keys('Save or press ⌘B to compile the PDF.', false), 'Save or press Ctrl+B to compile the PDF.');
  assert.equal(keys('Command Palette (⇧⌘P)', false), 'Command Palette (Ctrl+Shift+P)');
  assert.equal(keys('Hide Inspector (⌥⌘I)', false), 'Hide Inspector (Ctrl+Alt+I)');
  assert.equal(keys('Hide sidebar (⌘\\)', false), 'Hide sidebar (Ctrl+\\)');
  assert.equal(keys('⌘-click a reference', false), 'Ctrl-click a reference');
  assert.equal(keys('⌘Return saves', false), 'Ctrl+Return saves');
  assert.equal(keys('Highlight (⌃⌘H)', false), 'Highlight (Ctrl+H)');
  assert.equal(keys('按住 ⌘ 点按以打开', false), '按住 Ctrl 点按以打开');
  assert.equal(keys('Save or press ⌘B', true), 'Save or press ⌘B');
});

test("the editor's own hints name the keys the same way", () => {
  assert.equal(platformKeys('⌘-click to open', false), 'Ctrl-click to open');
  assert.equal(platformKeys('Show the file as text (⌘/)', false), 'Show the file as text (Ctrl+/)');
  assert.equal(platformKeys('⌘ クリックで開く', false), 'Ctrl クリックで開く');
  assert.equal(platformKeys('⌘-click to open', true), '⌘-click to open');
});
