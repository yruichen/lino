import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { settleDOM, setupDOM } from './dom.mts';

const fixture = setupDOM();
const posted: Record<string, unknown>[] = [];
(window as unknown as { ipc: { postMessage(text: string): void } }).ipc = {
  postMessage: text => {
    const { channel: _channel, ...message } = JSON.parse(text);
    posted.push(message);
  },
};
document.body.append(Object.assign(document.createElement('div'), { id: 'overlay' }));
const { newItems } = await import('../../packages/shell/src/entries.ts');
after(() => fixture.dom.window.close());

const menuLabels = () => [...document.querySelectorAll('#overlay .menu-item')].map(item => item.textContent);
const click = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('#overlay .menu-item')].find(item => item.textContent === label)!.click();

test('a new LaTeX project is chosen from three kinds, named, and made in the folder', async () => {
  const shown: string[] = [];
  const items = newItems('Papers', 10, 10, folder => shown.push(folder));
  assert.deepEqual(
    items.map(item => item.label),
    ['New File…', 'New Folder…', 'New LaTeX Project…'],
  );
  items[2]!.run();
  assert.deepEqual(menuLabels(), ['Article', 'Thesis or Report', 'Slides (Beamer)']);
  click('Thesis or Report');
  const input = document.querySelector<HTMLInputElement>('#overlay .name-prompt input')!;
  assert.equal(input.value, 'Thesis');
  input.value = 'Graph Search';
  input.dispatchEvent(new window.Event('input'));
  document.querySelector<HTMLFormElement>('#overlay .name-prompt')!.requestSubmit();
  await settleDOM();
  assert.deepEqual(shown, ['Papers']);
  assert.deepEqual(posted.at(-1), {
    kind: 'entry-mutate',
    operation: 'new-latex-project',
    source: '',
    target: 'Papers/Graph Search',
    template: 'thesis',
  });
});

test('cancelling the name makes nothing', async () => {
  posted.length = 0;
  newItems('', 0, 0, () => {})[2]!.run();
  click('Article');
  document.querySelector<HTMLButtonElement>('#overlay .name-prompt button[type="button"]')!.click();
  await settleDOM();
  assert.deepEqual(posted, []);
});
