import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { settleDOM, setupDOM } from './dom.mts';

const fixture = setupDOM();
const posted: Record<string, unknown>[] = [];
(window as unknown as { ipc: { postMessage(text: string): void } }).ipc = {
  postMessage: text => {
    const { channel: _channel, ...message } = JSON.parse(text);
    posted.push(message);
  },
};
for (const id of ['overlay', 'workspace']) document.body.append(Object.assign(document.createElement('div'), { id }));
Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
const { hideWelcome, showWelcome } = await import('../../packages/shell/src/welcome.ts');
const { Palette } = await import('../../packages/shell/src/palette.ts');
after(() => fixture.dom.window.close());
beforeEach(() => void (posted.length = 0));

const click = (selector: string, label: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(item => item.textContent === label)!.click();
const open = () =>
  showWelcome({ files: [], folders: [], drafts: 0, defaultApp: null }, { quickOpen() {}, palette() {}, settings() {} });

test('the welcome page starts a LaTeX project: its kind, its name, then the host asks where', async () => {
  open();
  click('.welcome-row', 'New LaTeX Project…');
  click('#overlay .menu-item', 'Article');
  const input = document.querySelector<HTMLInputElement>('#overlay .name-prompt input')!;
  input.value = 'Small Models';
  input.dispatchEvent(new window.Event('input'));
  document.querySelector<HTMLFormElement>('#overlay .name-prompt')!.requestSubmit();
  await settleDOM();
  assert.deepEqual(posted, [{ kind: 'place-latex-project', name: 'Small Models', template: 'article' }]);
  hideWelcome();
});

test('Quick Open lists recent files, then the folder, before anything is typed', () => {
  const palette = new Palette(
    () => [],
    () => {},
  );
  palette.show(false);
  const request = posted.find(message => message.kind === 'search')!;
  assert.equal(request.query, '');
  const recent = { path: '/Elsewhere/Old.md', name: 'Old.md', title: '', location: '' };
  const inFolder = { path: '/Paper/main.tex', name: 'main.tex', title: '', location: '/Paper' };
  palette.results(request.id as number, [recent]);
  palette.results(request.id as number, [recent, inFolder]);
  const rows = [...document.querySelectorAll('.palette-section, .palette-item .label')].map(row => row.textContent);
  assert.deepEqual(rows, ['Recent', 'Old.md', 'Files', 'main.tex']);
  palette.close();
});
