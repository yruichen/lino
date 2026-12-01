import { state } from './state.ts';

/** Interface text in the chosen language; English when the shared tables have no translation. */
export function t(key: string, fallback: string, ...values: (string | number)[]): string {
  let text = state.strings[key] ?? fallback;
  for (const value of values) text = text.replace(/%(?:\d\$)?(?:@|l?d)/, String(value));
  return text.replace(/%%/g, '%');
}
