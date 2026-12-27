import { textButton } from './controls.ts';
import { askProject } from './entries.ts';
import { fileIcon, icon, kindMark } from './icons.ts';
import { t, keys as platformKeys } from './i18n.ts';
import { lino, onChange, post, state } from './state.ts';

// The welcome page, drawn over the tab's untouched new document when Lino opens with
// nothing to open, or from Window ▸ Welcome to Lino…. Its buttons send the messages the
// menus send; the host fills in the recent files and folders, drafts and default app.
// It goes away once the tab has a document or the window a folder, or on New Document.

interface Recent {
  path: string;
  name: string;
  /** Where it is, with the home folder as `~`. */
  folder: string;
}
export interface Welcome {
  files: Recent[];
  folders: Recent[];
  /** Unsaved documents kept from earlier sessions. */
  drafts: number;
  /** Whether this app opens Markdown files from Finder; null when it cannot be chosen. */
  defaultApp: boolean | null;
}

let page: HTMLElement | null = null;
let rootWhenShown: string | null = null;

function row(symbol: string, label: string, detail: string, run: () => void, title = ''): HTMLElement {
  const button = document.createElement('button');
  button.className = 'welcome-row';
  button.innerHTML = `<i class="lead">${symbol}</i><span class="label"></span><span class="detail"></span>`;
  button.querySelector('.label')!.textContent = label;
  button.querySelector('.detail')!.textContent = platformKeys(detail);
  if (title) button.title = title;
  button.addEventListener('click', run);
  return button;
}

function section(heading: string, ...children: HTMLElement[]): HTMLElement {
  const element = document.createElement('section');
  element.className = 'welcome-section';
  const title = document.createElement('h2');
  title.textContent = heading;
  element.append(title, ...children);
  return element;
}

/** A line with a short explanation and, when there is something to do, one button. */
function notice(text: string, action?: [string, () => void]): HTMLElement {
  const line = document.createElement('div');
  line.className = 'welcome-notice';
  const words = document.createElement('p');
  words.textContent = text;
  line.append(words);
  if (action) line.append(textButton(...action));
  return line;
}

function key(keys: string, label: string, run: () => void): HTMLElement {
  const button = document.createElement('button');
  button.className = 'welcome-key';
  button.innerHTML = '<kbd></kbd><span></span>';
  button.querySelector('kbd')!.textContent = platformKeys(keys);
  button.querySelector('span')!.textContent = label;
  button.addEventListener('click', run);
  return button;
}

export function hideWelcome(focusEditor = false): void {
  if (!page) return;
  page.remove();
  page = null;
  if (focusEditor) lino()?.focusEditor();
}

export function showWelcome(
  welcome: Welcome,
  commands: { quickOpen(): void; palette(): void; settings(): void },
): void {
  const fresh = !page;
  page?.remove();
  page = document.createElement('div');
  page.className = 'welcome';
  page.tabIndex = -1;
  if (fresh) rootWhenShown = state.root;

  const top = document.createElement('div');
  top.className = 'welcome-titlebar';
  top.dataset.drag = '';

  const body = document.createElement('div');
  body.className = 'welcome-body';
  const heading = document.createElement('h1');
  heading.textContent = t('setup.title', 'Welcome to Lino');
  const lead = document.createElement('p');
  lead.className = 'welcome-lead';
  lead.textContent = t('setup.writeSubtitle', 'Start with a blank page, or open something you’re working on.');

  // The kind and the name are asked here; the host then asks for the place.
  const project = row(kindMark('latex'), `${t('workspace.newLatexProject', 'New LaTeX Project')}…`, '', () => {
    const { left, bottom } = project.getBoundingClientRect();
    askProject(left, bottom, (name, template) => post({ kind: 'place-latex-project', name, template }));
  });
  const start = section(
    t('welcome.start', 'Start'),
    row(kindMark('note'), t('setup.newDocument', 'New Document'), '', () => hideWelcome(true)),
    project,
    row(icon('file'), t('setup.openFile', 'Open File…'), '⌘O', () => post({ kind: 'menu', id: 'open' })),
    row(icon('folder'), t('workspace.openFolder', 'Open Folder…'), '⇧⌘O', () => post({ kind: 'choose-folder' })),
  );
  const recents = [
    ...welcome.files.map(file =>
      row(fileIcon(file.name), file.name, file.folder, () => post({ kind: 'open-file', path: file.path }), file.path),
    ),
    ...welcome.folders.map(folder =>
      row(
        icon('folder'),
        folder.name,
        folder.folder,
        () => post({ kind: 'switch-folder', root: folder.path }),
        folder.path,
      ),
    ),
  ];
  const recent = section(
    t('navigation.recent', 'Recent'),
    ...(recents.length ? recents : [notice(t('welcome.noRecent', 'Documents and folders you open will appear here.'))]),
  );
  const columns = document.createElement('div');
  columns.className = 'welcome-columns';
  columns.append(start, recent);
  body.append(heading, lead, columns);

  if (welcome.drafts > 0)
    body.append(
      section(
        t('recovery.title', 'Recover Unsaved Documents'),
        notice(t('welcome.drafts', '%ld unsaved documents can be recovered.', welcome.drafts), [
          t('recovery.review', 'Choose…'),
          () => post({ kind: 'menu', id: 'restore-draft' }),
        ]),
      ),
    );
  if (welcome.defaultApp !== null)
    body.append(
      section(
        t('setup.defaultApplication', 'Default Markdown App'),
        welcome.defaultApp
          ? notice(t('setup.defaultAlready', 'This copy of Lino is the default Markdown app.'))
          : notice(
              t('setup.defaultOptional', 'Choose Lino as the default to open Markdown files by double-clicking them.'),
              [
                t('setup.makeDefault', 'Set as Default for Markdown…').replace(/…$/, ''),
                () => post({ kind: 'welcome', action: 'make-default' }),
              ],
            ),
      ),
    );

  const keys = document.createElement('footer');
  keys.className = 'welcome-keys';
  keys.append(
    key('⌘P', t('workspace.quick', 'Quick Open'), commands.quickOpen),
    key('⇧⌘P', t('workspace.commandPalette', 'Command Palette…').replace(/…$/, ''), commands.palette),
    key('⌘,', t('menu.settings', 'Settings…').replace(/…$/, ''), commands.settings),
  );
  body.append(keys);

  const sheet = document.createElement('div');
  sheet.className = 'welcome-page';
  sheet.append(body);
  page.append(top, sheet);
  document.getElementById('workspace')!.append(page);
  // The keyboard leaves the hidden document, so typing cannot reach it unseen.
  if (fresh) page.focus();
}

// Escape writes in the new document.
document.addEventListener('keydown', event => {
  if (page && event.key === 'Escape' && !document.getElementById('overlay')!.childElementCount) hideWelcome(true);
});

/** A document in this tab, or a folder chosen for the window, takes the page's place. */
export function welcomeStateChanged(): void {
  if (!page) return;
  if (state.document?.hasFile || state.document?.dirty || (state.root && state.root !== rootWhenShown)) hideWelcome();
}
onChange(welcomeStateChanged);
