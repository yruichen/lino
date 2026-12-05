// The pieces every Settings page is built from, and the one way a control changes a
// preference.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { setPreference } from '../state.ts';
import { t } from '../i18n.ts';

export const seconds_ = (value: number) => t('settings.seconds', '%@ s', value.toLocaleString());

// A page is a list of groups; a group is a titled list of rows divided by hairlines, each
// with its label and help on the left and its control on the right. Wide controls sit
// under their label.
export function row(label: string, control: HTMLElement | null, detail?: string, wide = false): HTMLElement {
  const element = document.createElement('div');
  element.className = 'setting';
  element.classList.toggle('wide', wide);
  const text = document.createElement('div');
  text.className = 'setting-text';
  if (label) {
    const name = document.createElement('div');
    name.className = 'setting-label';
    name.textContent = label;
    text.append(name);
  }
  if (detail) {
    const note = document.createElement('p');
    note.className = 'setting-note';
    note.textContent = detail;
    text.append(note);
  }
  element.append(text);
  if (control) {
    const body = document.createElement('div');
    body.className = 'setting-control';
    body.append(control);
    element.append(body);
  }
  return element;
}
export function group(title: string, rows: HTMLElement[], footer?: string): HTMLElement {
  const element = document.createElement('section');
  element.className = 'group';
  if (title) {
    const heading = document.createElement('h4');
    heading.textContent = title;
    element.append(heading);
  }
  const box = document.createElement('div');
  box.className = 'group-box';
  box.append(...rows);
  element.append(box);
  if (footer) {
    const note = document.createElement('p');
    note.className = 'group-footer';
    note.textContent = footer;
    element.append(note);
  }
  return element;
}
export function switchRow(
  label: string,
  checked: boolean,
  change: (checked: boolean) => void,
  detail?: string,
): HTMLElement {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'switch';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', label);
  input.checked = checked;
  input.addEventListener('change', () => change(input.checked));
  const element = row(label, input, detail);
  // The whole row flips the switch, as in the system settings.
  element.addEventListener('click', event => {
    if (event.target !== input) input.click();
  });
  return element;
}
export function segmented<T extends string>(
  options: [T, string][],
  current: T,
  choose: (value: T) => void,
): HTMLElement {
  const group = document.createElement('div');
  group.className = 'segmented';
  for (const [value, label] of options) {
    const button = document.createElement('button');
    button.textContent = label;
    button.classList.toggle('chosen', value === current);
    button.addEventListener('click', () => choose(value));
    group.append(button);
  }
  return group;
}
export function select(options: [string, string][], current: string, choose: (value: string) => void): HTMLElement {
  const element = document.createElement('select');
  for (const [value, label] of options) element.append(new Option(label, value, false, value === current));
  element.addEventListener('change', () => choose(element.value));
  return element;
}
export function button(label: string, run: () => void): HTMLElement {
  const element = document.createElement('button');
  element.className = 'pill';
  element.textContent = label;
  element.addEventListener('click', run);
  return element;
}
export function buttons(...children: HTMLElement[]): HTMLElement {
  const element = document.createElement('div');
  element.className = 'setting-row';
  element.append(...children);
  return element;
}
export const set = <K extends keyof EditorPreferences>(key: K, value: EditorPreferences[K]) =>
  setPreference(next => {
    next[key] = value;
  });
