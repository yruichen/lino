import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { EditorPreferences } from '../../packages/protocol/src/generated/EditorPreferences.ts';

const fixture = setupDOM();
Object.assign(globalThis, { Option: window.Option });
(window as unknown as { ipc: { postMessage(text: string): void } }).ipc = { postMessage: () => {} };
document.body.append(Object.assign(document.createElement('div'), { id: 'overlay' }));
const { state } = await import('../../packages/shell/src/state.ts');
const { Settings } = await import('../../packages/shell/src/settings.ts');
after(() => fixture.dom.window.close());

// Every setting off or empty: the pages only need something to draw.
state.preferences = {
  schema_version: 1,
  revision: '1',
  values: { snippets: [], font_size: 16, line_height: 160, page_width: 760 } as unknown as EditorPreferences,
};

const pageNames = () => [...document.querySelectorAll('.settings-nav .action .label')].map(label => label.textContent);
const chosen = () => document.querySelector('.settings-nav .chosen .label')?.textContent;
const groupTitles = () => [...document.querySelectorAll('.settings-content h4')].map(title => title.textContent);

test('Settings has five pages, and Writing holds typing and your snippets too', () => {
  const settings = new Settings();
  settings.show();
  assert.deepEqual(pageNames(), ['General', 'Appearance', 'Writing', 'LaTeX', 'Updates']);
  settings.show('writing');
  const writing = groupTitles();
  assert(writing.includes('Typing'), writing.join(', '));
  assert(writing.includes('Your snippets'), writing.join(', '));
  settings.show('general');
  const general = groupTitles();
  assert(general.includes('Saving'), general.join(', '));
  assert(general.includes('Folders'), general.join(', '));
  settings.close();
});

test('a page that moved opens where it went', () => {
  const settings = new Settings();
  settings.show('snippets');
  assert.equal(chosen(), 'Writing');
  settings.show('files');
  assert.equal(chosen(), 'General');
  settings.show('editing');
  assert.equal(chosen(), 'Writing');
  settings.close();
});

test("the sheet's class is its own: the sidebar's settings button isn't drawn as a sheet", async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../../packages/shell/src/styles.css', import.meta.url), 'utf8');
  const settings = new Settings();
  settings.show();
  const sheet = document.querySelector('.settings-backdrop > *') as HTMLElement;
  // The sidebar's footer button is `.icon-button.settings`: a sheet rule on either class
  // would size it as a 900-pixel sheet.
  for (const name of ['icon-button', 'settings']) {
    assert(!sheet.classList.contains(name), name);
    assert.doesNotMatch(css, new RegExp(`^\\.${name} \\{[^}]*width: min\\(900px`, 'm'), name);
  }
  assert.match(css, new RegExp(`^\\.${sheet.className} \\{[^}]*width: min\\(900px`, 'm'));
  settings.close();
});
