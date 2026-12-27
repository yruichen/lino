import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setupDOM } from './dom.mts';

setupDOM();
const { forwardShortcuts, shortcutName } = await import('../../packages/shell/src/shortcuts.ts');
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const press = (init: KeyboardEventInit, take = false) => {
  const target = document.body;
  if (take) target.addEventListener('keydown', event => event.preventDefault(), { once: true });
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
};

test('a key press is named the way the menus name their shortcuts', () => {
  assert.equal(
    shortcutName({ ctrlKey: true, altKey: false, shiftKey: true, metaKey: false, code: 'KeyP' }),
    'Ctrl+Shift+KeyP',
  );
  assert.equal(
    shortcutName({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, code: 'KeyI' }),
    'Ctrl+Alt+KeyI',
  );
});

// On Linux the menus never see a key press, so the page sends the ones they answer.
test("the page sends the menus' shortcuts it leaves alone, and only those", async () => {
  const sent: string[] = [];
  forwardShortcuts(['Ctrl+KeyP', 'Ctrl+KeyB', 'Ctrl+Shift+KeyP'], keys => sent.push(keys));
  press({ ctrlKey: true, code: 'KeyP' });
  press({ ctrlKey: true, shiftKey: true, code: 'KeyP' });
  press({ ctrlKey: true, code: 'KeyB' }, true); // the editor's own Ctrl+B compiles or bolds
  press({ ctrlKey: true, code: 'KeyK' }); // no menu answers it
  press({ code: 'KeyP' }); // typing
  await settle();
  assert.deepEqual(sent, ['Ctrl+KeyP', 'Ctrl+Shift+KeyP']);
});

test('the host names its shortcuts the same way and hands them only to Linux pages', () => {
  const menus = readFileSync(new URL('../../apps/desktop/src/menus.rs', import.meta.url), 'utf8');
  for (const word of ['"Ctrl+"', '"Alt+"', '"Shift+"', '"Meta+"']) assert.ok(menus.includes(word));
  assert.ok(menus.indexOf('"Ctrl+"') < menus.indexOf('"Alt+"') && menus.indexOf('"Alt+"') < menus.indexOf('"Shift+"'));
  const window = readFileSync(new URL('../../apps/desktop/src/host/window.rs', import.meta.url), 'utf8');
  assert.match(window, /__linoShortcuts/);
  assert.match(window, /cfg!\(target_os = "linux"\)/);
  assert.match(
    readFileSync(new URL('../../apps/desktop/src/host/messages.rs', import.meta.url), 'utf8'),
    /"shortcut" =>/,
  );
});
