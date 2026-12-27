// How things come into view. One short movement, the same everywhere: a thing fades in from
// a few pixels toward where it was asked for. Nothing eases out, so closing never waits, and
// typing, choosing a tab and redrawing a list move nothing. It is started by the action
// itself rather than by CSS, so drawing the same thing again does not play it again.
import { values } from './state.ts';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
/** A menu, beside the pointer. */
const QUICK = 100;
/** A dialog or a panel. */
const CALM = 160;

/** Whether things may move: as chosen in Settings, and never against the system's own wish. */
export const moves = (): boolean =>
  values()?.animations !== false && !matchMedia('(prefers-reduced-motion: reduce)').matches;

function play(element: Element, frames: Keyframe[], duration: number): void {
  if (!moves() || typeof element.animate !== 'function') return;
  element.animate(frames, { duration, easing: EASE });
}

/** A dialog settles down over a window that dims behind it. */
export function dialogArrives(backdrop: Element, dialog: Element): void {
  play(backdrop, [{ opacity: 0 }, { opacity: 1 }], CALM);
  play(dialog, [{ transform: 'translateY(-6px)' }, { transform: 'none' }], CALM);
}
/** A menu or a small prompt, opening away from what was pressed. */
export function menuArrives(menu: Element, from: 'above' | 'below' = 'above'): void {
  const offset = from === 'above' ? '-4px' : '4px';
  play(
    menu,
    [
      { opacity: 0, transform: `translateY(${offset})` },
      { opacity: 1, transform: 'none' },
    ],
    QUICK,
  );
}
/** A side panel, from the window's edge it belongs to. Only it moves: the page beside it
 * takes its new width at once, so its text wraps once and not on every frame. */
export function panelArrives(panel: Element, edge: 'left' | 'right'): void {
  const offset = edge === 'left' ? '-12px' : '12px';
  play(
    panel,
    [
      { opacity: 0, transform: `translateX(${offset})` },
      { opacity: 1, transform: 'none' },
    ],
    CALM,
  );
}
/** How long a switch takes to slide, so the page is not redrawn under it. */
export const switchTime = (): number => (moves() ? CALM : 0);
