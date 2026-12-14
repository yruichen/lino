import { state } from './state.ts';

/** Interface text in the chosen language; English when the shared tables have no translation. */
export function t(key: string, fallback: string, ...values: (string | number)[]): string {
  let text = state.strings[key] ?? fallback;
  for (const value of values) text = text.replace(/%(?:\d\$)?(?:@|l?d)/, String(value));
  return keys(text.replace(/%%/g, '%'));
}

/** Whether keys are written the Mac's way. Linux and Windows pages say so in their
 * platform; anything else (a test's page included) keeps the Mac's symbols. */
const mac = typeof navigator === 'undefined' || !/Linux|Win/.test(navigator.platform);

/** Shortcuts as the platform writes them: ⇧⌘P on a Mac, Ctrl+Shift+P on Linux and
 * Windows, where the menus bind ⌘ to Ctrl. ⌘-click reads Ctrl-click. */
export function keys(text: string, onMac = mac): string {
  if (onMac) return text;
  return text.replace(/[⌃⌥⇧⌘]+([-\s]?)/g, (modifiers: string, after: string) => {
    const names: string[] = [];
    if (/[⌃⌘]/.test(modifiers)) names.push('Ctrl');
    if (modifiers.includes('⌥')) names.push('Alt');
    if (modifiers.includes('⇧')) names.push('Shift');
    return names.join('+') + (after || '+');
  });
}
