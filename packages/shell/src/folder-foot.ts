// The foot of the sidebar and of the Papers window's collections: the folder shown, which
// a press changes, and Settings.
import { icon } from './icons.ts';
import { t } from './i18n.ts';
import { baseName, post, state } from './state.ts';

export function folderFoot(choose: (folder: HTMLElement, event: MouseEvent) => void): HTMLElement {
  const footer = document.createElement('footer');
  footer.className = 'folder-foot';
  const folder = document.createElement('button');
  folder.className = 'folder';
  const title = state.root ? baseName(state.root) : t('sidebar.noFolder', 'No folder');
  folder.innerHTML = `${icon('folder')}<span class="label"></span>${icon('chevronDown', 12)}`;
  folder.querySelector('.label')!.textContent = title;
  folder.title = state.root ?? '';
  folder.addEventListener('click', event => {
    event.stopPropagation();
    choose(folder, event);
  });
  const settings = document.createElement('button');
  settings.className = 'icon-button settings';
  settings.title = t('menu.settings', 'Settings…');
  settings.setAttribute('aria-label', settings.title);
  settings.innerHTML = icon('settings', 17);
  settings.addEventListener('click', () => post({ kind: 'menu', id: 'settings' }));
  footer.append(folder, settings);
  return footer;
}
