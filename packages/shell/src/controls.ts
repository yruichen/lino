// The controls every screen shares, as controls.css draws them.
import { icon } from './icons.ts';

/** A labelled button. `small` is for a bar, or beside what it acts on; `primary` is the one Return presses. */
export function textButton(label: string, run: () => void, kind: '' | 'small' | 'primary' = ''): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = kind ? `button ${kind}` : 'button';
  button.textContent = label;
  button.addEventListener('click', run);
  return button;
}

/** The one search box, around the input whose typing the screen listens to. */
export function searchBox(input: HTMLInputElement, className = ''): HTMLLabelElement {
  input.type = 'search';
  input.spellcheck = false;
  const box = document.createElement('label');
  box.className = className ? `search ${className}` : 'search';
  box.innerHTML = icon('search', 14);
  box.append(input);
  return box;
}
