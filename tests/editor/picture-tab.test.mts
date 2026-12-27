import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { OpenedPicture } from '../../packages/protocol/src/generated/OpenedPicture.ts';

registerHooks({
  load(url, context, next) {
    if (url.endsWith('?url')) return { format: 'module', source: "export default '';", shortCircuit: true };
    return next(url, context);
  },
});
const fixture = setupDOM();
after(() => fixture.dom.window.close());
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: class {
    observe() {}
    disconnect() {}
  },
});
// A window of 832 × 632, which leaves 800 × 600 for the picture.
const { prototype } = window.HTMLElement;
Object.defineProperty(prototype, 'clientWidth', { configurable: true, get: () => 832 });
Object.defineProperty(prototype, 'clientHeight', { configurable: true, get: () => 632 });
for (const [name, side] of [
  ['offsetWidth', 'width'],
  ['offsetHeight', 'height'],
] as const)
  Object.defineProperty(prototype, name, {
    configurable: true,
    get(this: HTMLElement) {
      return parseFloat(this.style[side]) || 0;
    },
  });
/** jsdom loads no pictures: each one made is loaded, or refused, by the test. */
let latest: HTMLImageElement;
Object.defineProperty(globalThis, 'Image', {
  configurable: true,
  value: function () {
    return (latest = document.createElement('img'));
  },
});
document.body.append(Object.assign(document.createElement('div'), { id: 'panes' }));

const posted: Record<string, unknown>[] = [];
Object.assign(window, {
  ipc: {
    postMessage: (text: string) => {
      const { channel: _channel, ...message } = JSON.parse(text);
      posted.push(message);
    },
  },
});
const { onChange } = await import('../../packages/shell/src/state.ts');
interface PictureTab {
  openPicture(picture: OpenedPicture): void;
  pictureFailed(name: string, why: string): void;
  pictureCommand(command: string): void;
  pictureActions(): { id: string; run(): void }[];
  pictureZoom(): number;
  pictureSize(): string;
  renderPicture(): void;
}
const module = '../../packages/shell/src/picture.ts';
const tab: PictureTab = await import(module);
onChange(tab.renderPicture);

const open = (name: string, index: number, width: number, height: number, count = 3) => {
  tab.openPicture({ url: `./picture/1.png?${index}`, name, bytes: 2_500_000, index, count });
  Object.defineProperties(latest, { naturalWidth: { value: width }, naturalHeight: { value: height } });
  latest.dispatchEvent(new window.Event('load'));
};
const act = (id: string) =>
  tab
    .pictureActions()
    .find(action => action.id === id)!
    .run();
const text = (selector: string) => document.querySelector(selector)!.textContent;
const button = (label: string) => document.querySelector<HTMLButtonElement>(`#picture [aria-label="${label}"]`)!;
const arrow = (key: string) =>
  document
    .querySelector('.picture-view')!
    .dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

test('a picture is fitted to the window, never enlarged, and shown at any size asked for', () => {
  open('large.png', 1, 1600, 900);
  assert.deepEqual(posted.at(-1), { kind: 'picture', action: 'shown' });
  assert.equal(tab.pictureZoom(), 0.5);
  assert.equal(text('.picture-percent'), '50%');
  assert.equal(tab.pictureSize(), '1600 × 900');
  tab.pictureCommand('zoom-reset');
  assert.equal(text('.picture-percent'), '100%');
  tab.pictureCommand('zoom-in');
  assert.equal(text('.picture-percent'), '125%');
  act('picture-fit');
  assert.equal(text('.picture-percent'), '50%');
  open('small.png', 2, 40, 30);
  assert.equal(tab.pictureZoom(), 1, 'a small one keeps its own size');
});

test('turning it fits it again as it stands, and leaves the file alone', () => {
  open('tall.png', 1, 600, 1200);
  assert.equal(tab.pictureZoom(), 0.5);
  posted.length = 0;
  button('Rotate Right').click();
  assert.equal(tab.pictureSize(), '1200 × 600');
  assert.equal(tab.pictureZoom(), 800 / 1200);
  act('picture-turn-left');
  assert.equal(tab.pictureSize(), '600 × 1200');
  assert.deepEqual(posted, []);
});

test('the arrow keys and buttons step through the folder, but move over a picture larger than the window', () => {
  open('one.png', 1, 1600, 900);
  assert.equal(text('.page-indicator'), '1 / 3');
  posted.length = 0;
  arrow('ArrowRight');
  button('Previous Picture').click();
  assert.deepEqual(posted, [
    { kind: 'picture', action: 'next' },
    { kind: 'picture', action: 'previous' },
  ]);
  tab.pictureCommand('zoom-reset');
  arrow('ArrowRight');
  assert.equal(posted.length, 2);
  // Alone in its folder, there is nowhere to step.
  open('alone.png', 1, 100, 100, 1);
  assert.equal(document.querySelector<HTMLElement>('.picture-folder')!.hidden, true);
  assert.ok(!tab.pictureActions().some(action => action.id === 'picture-next'));
});

test('one read again after a change keeps its size and turn; another starts fitted', () => {
  open('chart.png', 1, 1600, 900);
  tab.pictureCommand('zoom-reset');
  act('picture-turn-right');
  open('chart.png', 1, 1600, 1000);
  assert.equal(tab.pictureZoom(), 1);
  assert.equal(tab.pictureSize(), '1000 × 1600');
  open('other.png', 2, 1600, 900);
  assert.equal(tab.pictureZoom(), 0.5);
  assert.equal(tab.pictureSize(), '1600 × 900');
});

test('one that cannot be shown says so, and the next is still a step away', () => {
  open('good.png', 1, 100, 100);
  tab.openPicture({ url: './picture/1.png?9', name: 'broken.png', bytes: 5, index: 2, count: 3 });
  latest.dispatchEvent(new window.Event('error'));
  assert.equal(text('.reader-problem'), 'broken.png could not be shown. Its contents are not a picture.');
  assert.equal(text('.page-indicator'), '2 / 3');
  const offered = tab.pictureActions().map(action => action.id);
  assert.ok(!offered.includes('picture-copy') && offered.includes('picture-next'));
  posted.length = 0;
  arrow('ArrowRight');
  assert.deepEqual(posted, [{ kind: 'picture', action: 'next' }]);
  // The host could not read the next one at all.
  tab.pictureFailed('huge.tif', 'It is too large.');
  assert.equal(text('.reader-problem'), 'huge.tif could not be shown. It is too large.');
  assert.equal(document.querySelector<HTMLElement>('.picture-folder')!.hidden, false);
  open('good.png', 1, 100, 100);
  assert.equal(document.querySelector('.reader-problem'), null);
  assert.ok(document.querySelector('.picture-stage img'));
});
