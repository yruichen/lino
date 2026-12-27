// A picture in a tab of its own (decision 0029): fitted to the window or at any size, turned,
// copied, and stepped from to the others in its folder. The host serves the file beside this
// page and sends it again when another app changes it; the file itself is never written.
import type { OpenedPicture } from '@lino/protocol/generated/OpenedPicture';
import { showMenu, type MenuItem } from './context.ts';
import { textButton } from './controls.ts';
import { icon, type IconName } from './icons.ts';
import { keys, revealLabel, t } from './i18n.ts';
import { changed, post } from './state.ts';

const element = document.createElement('main');
element.id = 'picture';
const bar = document.createElement('div');
bar.className = 'picture-bar';
const view = document.createElement('div');
view.className = 'picture-view';
view.tabIndex = 0;
/** As large as the picture is drawn, so the view scrolls over all of it. */
const stage = document.createElement('div');
stage.className = 'picture-stage';
const problem = document.createElement('div');
problem.className = 'reader-problem';
view.append(stage);

const NEAREST = 16;
const FARTHEST = 0.02;

let shown = false;
let opened: OpenedPicture | undefined;
let image: HTMLImageElement | undefined;
/** Fitted to the window until a size is chosen. */
let chosen: number | null = null;
/** Quarter turns to the right; how it is shown, never written to the file. */
let turns = 0;

export const pictureShown = (): boolean => shown;
export const pictureName = (): string => opened?.name ?? '';
/** "PNG", as its name says. */
export const pictureFormat = (): string => /\.([^.]+)$/.exec(pictureName())?.[1].toUpperCase() ?? '';
export const pictureZoom = (): number => chosen ?? fitted();
export const pictureSize = (): string => (image ? `${natural().width} × ${natural().height}` : '');
export function pictureBytes(): string {
  const bytes = opened?.bytes ?? 0;
  const [unit, digits] = bytes < 1e6 ? [1e3, 0] : [1e6, 1];
  if (!bytes) return '';
  return `${Math.max(bytes / unit, 1).toLocaleString(undefined, { maximumFractionDigits: digits })} ${unit === 1e3 ? 'KB' : 'MB'}`;
}

const vector = (): boolean => /\.svg$/i.test(pictureName());
/** The picture's own size, as it stands. An SVG may not say one. */
function natural(): { width: number; height: number } {
  const width = image?.naturalWidth || 300;
  const height = image?.naturalHeight || 150;
  return turns % 2 ? { width: height, height: width } : { width, height };
}
/** The size at which all of it shows: never larger than it is, but for an SVG, which has no pixels. */
function fitted(): number {
  const { width, height } = natural();
  const room = Math.min((view.clientWidth - MARGIN) / width, (view.clientHeight - MARGIN) / height);
  return Math.max(FARTHEST, Math.min(room > 0 ? room : 1, vector() ? NEAREST : 1));
}
/** The clear space around a fitted picture, both sides together. */
const MARGIN = 32;

function layout(): void {
  if (!image) return;
  const scale = pictureZoom();
  const { width, height } = natural();
  stage.style.width = `${width * scale}px`;
  stage.style.height = `${height * scale}px`;
  image.style.width = `${(turns % 2 ? height : width) * scale}px`;
  image.style.height = `${(turns % 2 ? width : height) * scale}px`;
  image.style.transform = `translate(-50%, -50%) rotate(${turns * 90}deg)`;
  // Enlarged to see its pixels, they show as they are.
  image.style.imageRendering = scale >= 3 && !vector() ? 'pixelated' : '';
  view.classList.toggle('pans', stage.offsetWidth > view.clientWidth || stage.offsetHeight > view.clientHeight);
}

/** Shows it at `scale`, or fitted, keeping what is under `at` (or the middle) in place. */
function zoomTo(scale: number | null, at?: { x: number; y: number }): void {
  if (!image) return;
  const box = view.getBoundingClientRect();
  const x = (at?.x ?? box.left + box.width / 2) - box.left;
  const y = (at?.y ?? box.top + box.height / 2) - box.top;
  const before = stage.getBoundingClientRect();
  const across = before.width ? (box.left + x - before.left) / before.width : 0.5;
  const down = before.height ? (box.top + y - before.top) / before.height : 0.5;
  chosen = scale === null ? null : Math.min(NEAREST, Math.max(FARTHEST, scale));
  layout();
  const after = stage.getBoundingClientRect();
  view.scrollLeft += after.left + across * after.width - (box.left + x);
  view.scrollTop += after.top + down * after.height - (box.top + y);
  changed();
}
function turn(by: number): void {
  turns = (turns + by + 4) % 4;
  layout();
  changed();
}

const step = (action: 'next' | 'previous') => (): void => {
  if ((opened?.count ?? 0) > 1) post({ kind: 'picture', action });
};
/** The picture as it stands, which the host puts on the clipboard. */
async function copy(): Promise<void> {
  const { width, height } = natural();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let png: string | undefined;
  try {
    const context = canvas.getContext('2d')!;
    context.translate(width / 2, height / 2);
    context.rotate((turns * Math.PI) / 2);
    const [across, down] = turns % 2 ? [height, width] : [width, height];
    context.drawImage(image!, -across / 2, -down / 2, across, down);
    png = canvas.toDataURL('image/png').split(',')[1];
  } catch {
    // Too large to draw whole: the host says it could not be copied.
  }
  post({ kind: 'picture', action: 'copy', png });
}

/** What can be done with it, for its menu and the palette. */
export function pictureActions(): (MenuItem & { id: string; shortcut?: string })[] {
  if (!opened) return [];
  return [
    ...(image
      ? [
          { id: 'picture-copy', label: t('picture.copy', 'Copy Picture'), run: () => void copy() },
          { id: 'picture-fit', label: t('picture.fit', 'Fit to Window'), run: () => zoomTo(null), rule: true },
          { id: 'picture-turn-left', label: t('picture.turnLeft', 'Rotate Left'), run: () => turn(-1) },
          { id: 'picture-turn-right', label: t('picture.turnRight', 'Rotate Right'), run: () => turn(1) },
        ]
      : []),
    ...(opened.count > 1
      ? [
          {
            id: 'picture-previous',
            label: t('picture.previous', 'Previous Picture'),
            run: step('previous'),
            rule: true,
          },
          { id: 'picture-next', label: t('picture.next', 'Next Picture'), run: step('next') },
        ]
      : []),
    { id: 'picture-reveal', label: revealLabel(), run: () => post({ kind: 'picture', action: 'reveal' }), rule: true },
    {
      id: 'picture-open',
      label: t('picture.openElsewhere', 'Open in Default App'),
      run: () => post({ kind: 'picture', action: 'open' }),
    },
  ];
}

export function pictureCommand(command: string): void {
  if (command === 'zoom-in') zoomTo(pictureZoom() * 1.25);
  else if (command === 'zoom-out') zoomTo(pictureZoom() / 1.25);
  else if (command === 'zoom-reset') zoomTo(1);
}

function iconButton(name: IconName, run: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'icon-button';
  button.innerHTML = icon(name, 16);
  button.addEventListener('click', run);
  return button;
}
const named = (button: HTMLButtonElement, name: string, shortcut = ''): void => {
  button.title = shortcut ? keys(`${name} (${shortcut})`) : name;
  button.setAttribute('aria-label', name);
};
const previous = iconButton('chevronLeft', step('previous'));
const next = iconButton('chevronRight', step('next'));
const place = document.createElement('span');
place.className = 'page-indicator';
const less = iconButton('minus', () => pictureCommand('zoom-out'));
const more = iconButton('plus', () => pictureCommand('zoom-in'));
const percent = document.createElement('button');
percent.className = 'picture-percent';
percent.addEventListener('click', () => zoomTo(1));
const fit = textButton('', () => zoomTo(chosen === null ? 1 : null), 'small');
const rotate = iconButton('rotate', () => turn(1));
const copyButton = textButton('', () => void copy(), 'small');
const reveal = textButton('', () => post({ kind: 'picture', action: 'reveal' }), 'small');
const folder = document.createElement('div');
folder.className = 'picture-folder';
folder.append(previous, place, next);
const size = document.createElement('div');
size.className = 'picture-size';
size.append(less, percent, more, fit, rotate);
const rest = document.createElement('div');
rest.className = 'picture-rest';
rest.append(copyButton, reveal);
bar.append(folder, size, rest);

/** The bar's buttons are made once and named again here, so a press is never lost. */
export function renderPicture(): void {
  if (!shown) return;
  size.hidden = copyButton.hidden = !image;
  folder.hidden = (opened?.count ?? 0) < 2;
  place.textContent = opened?.index ? `${opened.index} / ${opened.count}` : '';
  named(previous, t('picture.previous', 'Previous Picture'), '←');
  named(next, t('picture.next', 'Next Picture'), '→');
  named(less, t('writing.zoomOut', 'Zoom Out'), '⌘-');
  named(more, t('writing.zoomIn', 'Zoom In'), '⌘=');
  named(percent, t('writing.zoomReset', 'Actual Size'), '⌘0');
  percent.textContent = `${Math.round(pictureZoom() * 100)}%`;
  fit.textContent = t('picture.fitShort', 'Fit');
  fit.title = t('picture.fit', 'Fit to Window');
  fit.setAttribute('aria-pressed', String(chosen === null));
  named(rotate, t('picture.turnRight', 'Rotate Right'));
  copyButton.textContent = t('menu.copy', 'Copy');
  copyButton.title = t('picture.copy', 'Copy Picture');
  reveal.textContent = revealLabel();
  if (image) image.alt = pictureName();
}

function show(): void {
  shown = true;
  document.body.classList.add('picture');
  if (!element.isConnected) document.getElementById('panes')!.append(element);
}

/** The host read the picture: shown once it has loaded, the one before staying until then. */
export function openPicture(picture: OpenedPicture): void {
  show();
  const loading = new Image();
  loading.draggable = false;
  latest = loading;
  loading.onload = () => {
    if (latest !== loading) return;
    // Read again after a change, it stays at the size and place it was looked at.
    if (picture.name !== opened?.name) {
      chosen = null;
      turns = 0;
    }
    opened = picture;
    image = loading;
    stage.replaceChildren(image);
    // Put back only after a problem took its place: moving it would lose the keyboard.
    if (!view.contains(stage)) view.replaceChildren(stage);
    if (!view.isConnected) element.replaceChildren(bar, view);
    layout();
    arrived();
  };
  loading.onerror = () => {
    if (latest !== loading) return;
    opened = picture;
    pictureFailed(picture.name, t('picture.unreadable', 'Its contents are not a picture.'));
  };
  loading.src = picture.url;
}
let latest: HTMLImageElement | undefined;

/** Says why in the picture's place; the others in its folder are still a step away. */
export function pictureFailed(name: string, why: string): void {
  show();
  latest = image = undefined;
  // The host does not count the folder of a file it could not read: as many as before.
  if (opened?.name !== name) opened = { url: '', name, bytes: 0, index: 0, count: opened?.count ?? 1 };
  problem.textContent = `${t('picture.failed', '%@ could not be shown.', name)} ${why}`;
  view.classList.remove('pans');
  view.replaceChildren(problem);
  if (!view.isConnected) element.replaceChildren(bar, view);
  arrived();
}

function arrived(): void {
  changed();
  if (document.activeElement === document.body || document.activeElement === null) focusPicture();
  post({ kind: 'picture', action: 'shown' });
}
export const focusPicture = (): void => view.focus({ preventScroll: true });

new ResizeObserver(() => {
  if (!image) return;
  layout();
  if (chosen === null) changed();
}).observe(view);

view.addEventListener('contextmenu', event => {
  event.preventDefault();
  showMenu(pictureActions(), event.clientX, event.clientY);
});
view.addEventListener('dblclick', event =>
  zoomTo(chosen === null && fitted() < 1 ? 1 : chosen === null ? 2 : null, { x: event.clientX, y: event.clientY }),
);
view.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // While part of it is out of view, the arrow keys move over it.
  if (view.classList.contains('pans')) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  step(event.key === 'ArrowRight' ? 'next' : 'previous')();
});
// Dragging moves a picture larger than the window.
view.addEventListener('mousedown', event => {
  if (event.button !== 0 || !view.classList.contains('pans')) return;
  const from = { x: event.clientX + view.scrollLeft, y: event.clientY + view.scrollTop };
  view.classList.add('panning');
  const move = (at: MouseEvent) => view.scrollTo(from.x - at.clientX, from.y - at.clientY);
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    view.classList.remove('panning');
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
// A pinch: WebKit on a Mac sends gestures; elsewhere it is a wheel with Ctrl, as ⌘ or Ctrl
// with a mouse's wheel is everywhere.
view.addEventListener(
  'wheel',
  event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomTo(pictureZoom() * Math.exp(-event.deltaY / 200), { x: event.clientX, y: event.clientY });
  },
  { passive: false },
);
type Gesture = Event & { scale: number; clientX: number; clientY: number };
let pinched = 1;
view.addEventListener('gesturestart', event => {
  event.preventDefault();
  pinched = pictureZoom();
});
view.addEventListener('gesturechange', event => {
  event.preventDefault();
  const { scale, clientX, clientY } = event as Gesture;
  zoomTo(pinched * scale, { x: clientX, y: clientY });
});
