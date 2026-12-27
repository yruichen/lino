import { post } from './state.ts';

// On Linux each page is a window of its own, so the menus' shortcuts never reach it.
// The host lists the key presses its menus answer (window.__linoShortcuts) and the page
// sends one of those on, unless something in the page already took it: the editor's
// own Ctrl+B or a field's Ctrl+F. Elsewhere the list is empty and the menus take them.

/** A key press as the menus name it: `Ctrl+Alt+Shift+KeyP`. */
export function shortcutName(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'code'>,
): string {
  let name = '';
  if (event.ctrlKey) name += 'Ctrl+';
  if (event.altKey) name += 'Alt+';
  if (event.shiftKey) name += 'Shift+';
  if (event.metaKey) name += 'Meta+';
  return name + event.code;
}

export function forwardShortcuts(
  names: readonly string[] = (window as Window & { __linoShortcuts?: string[] }).__linoShortcuts ?? [],
  send: (keys: string) => void = keys => post({ kind: 'shortcut', keys }),
): void {
  const shortcuts = new Set(names);
  if (!shortcuts.size) return;
  window.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const keys = shortcutName(event);
    if (!shortcuts.has(keys)) return;
    // After every handler in the page has had the press, so the order they were added
    // in doesn't matter.
    setTimeout(() => {
      if (!event.defaultPrevented) send(keys);
    });
  });
}
