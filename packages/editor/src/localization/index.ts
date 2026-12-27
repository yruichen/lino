import { en, type MessageKey, type Messages } from './messages/en.ts';
import { zhHans } from './messages/zh-Hans.ts';
import { zhHant } from './messages/zh-Hant.ts';
import { ja } from './messages/ja.ts';
import { ko } from './messages/ko.ts';
import { es } from './messages/es.ts';
import { fr } from './messages/fr.ts';
import { de } from './messages/de.ts';

/** Interface languages. The native app offers the same list; English is the fallback. */
export const translations = {
  en,
  'zh-Hans': zhHans,
  'zh-Hant': zhHant,
  ja: ja,
  ko: ko,
  es: es,
  fr: fr,
  de: de,
} as const satisfies Record<string, Messages>;
export type Locale = keyof typeof translations;
export const locales = Object.keys(translations) as Locale[];
export type { MessageKey };
type Slots<T extends string> = T extends `${string}{${infer Key}}${infer Rest}` ? Key | Slots<Rest> : never;
export type MessageArguments<K extends MessageKey> = [Slots<(typeof en)[K]>] extends [never]
  ? []
  : [parameters: Record<Slots<(typeof en)[K]>, string | number>];
const listeners = new Set<(locale: Locale) => void>();
const localizedErrors = new WeakSet<Error>();
const numberFormats = new Map<Locale, Intl.NumberFormat>();
export function formatNumber(language: Locale, value: number): string {
  let format = numberFormats.get(language);
  if (!format) numberFormats.set(language, (format = new Intl.NumberFormat(language)));
  return format.format(value);
}
export function normalizeLocale(value: unknown): Locale {
  return locales.includes(value as Locale) ? (value as Locale) : 'en';
}
let locale = normalizeLocale(
  typeof window === 'undefined' ? undefined : (window as Window & { __linoLocale?: unknown }).__linoLocale,
);
export function currentLocale(): Locale {
  return locale;
}
export function setLocale(value: unknown): Locale {
  const next = normalizeLocale(value);
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  if (next !== locale) {
    locale = next;
    for (const listener of listeners) listener(next);
  }
  return next;
}
export function onLocaleChange(listener: (locale: Locale) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function tFor<K extends MessageKey>(language: Locale, key: K, ...args: MessageArguments<K>): string {
  // Runtime guards also cover stale callers; a missing key or parameter remains
  // identifiable instead of displaying undefined or silently removing content.
  const template: string = platformKeys(translations[language]?.[key] || en[key] || key);
  const parameters = args[0] as Record<string, string | number> | undefined;
  return template.replace(/\{([^}]+)\}/g, (token, name: string) => {
    if (!parameters || !Object.hasOwn(parameters, name)) return token;
    const value = parameters[name];
    return typeof value === 'number' ? formatNumber(language, value) : value;
  });
}
const mac = typeof navigator === 'undefined' || !/Linux|Win/.test(navigator.platform);
/** Messages write shortcuts with the Mac's symbols; on Linux and Windows they read as
 * Ctrl, Alt and Shift, so a hint names the keys the person actually presses. */
export function platformKeys(text: string, onMac = mac): string {
  if (onMac) return text;
  return text.replace(/[⌃⌥⇧⌘]+([-\s]?)/g, (modifiers: string, after: string) => {
    const names: string[] = [];
    if (/[⌃⌘]/.test(modifiers)) names.push('Ctrl');
    if (modifiers.includes('⌥')) names.push('Alt');
    if (modifiers.includes('⇧')) names.push('Shift');
    return names.join('+') + (after || '+');
  });
}
export function t<K extends MessageKey>(key: K, ...args: MessageArguments<K>): string {
  return tFor(locale, key, ...args);
}
export function localizeMessage<E extends Error>(error: E, render: () => string): E {
  Object.defineProperty(error, 'message', { configurable: true, get: render });
  localizedErrors.add(error);
  return error;
}
export function localizeError<E extends Error, K extends MessageKey>(
  error: E,
  key: K,
  ...args: MessageArguments<K>
): E {
  return localizeMessage(error, () => t(key, ...args));
}
export function isLocalizedError(error: Error): boolean {
  return localizedErrors.has(error);
}
