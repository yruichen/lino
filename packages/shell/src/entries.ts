import { closeContextMenu, showMenu, type MenuItem } from './context.ts';
import { textButton } from './controls.ts';
import { revealLabel, t } from './i18n.ts';
import { menuArrives } from './motion.ts';
import { post, type Entry } from './state.ts';

// What a right click in the Files page offers for a file or folder of the window's
// folder: new files, rename, duplicate, Finder, the path, the Trash. The Rust host does
// the work through the workspace runtime, which never replaces an existing item and
// leaves alone anything an open document lives in.

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** A name for one item in a folder: not empty, not `.` or `..`, no separators. */
function validName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !/[\\/]/.test(name);
}

let prompt: HTMLElement | null = null;
let settle: ((name: string | null) => void) | null = null;

function closePrompt(name: string | null = null): void {
  prompt?.remove();
  prompt = null;
  const done = settle;
  settle = null;
  done?.(name);
}

/** Asks for a name beside the click; null when it is cancelled. The stem is selected so
 * typing keeps the extension. */
function askName(title: string, initial: string, x: number, y: number): Promise<string | null> {
  closePrompt();
  closeContextMenu();
  const panel = document.createElement('form');
  panel.className = 'name-prompt';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', title);
  const heading = document.createElement('div');
  heading.className = 'name-prompt-title';
  heading.textContent = title;
  const input = document.createElement('input');
  input.className = 'field';
  input.type = 'text';
  input.spellcheck = false;
  input.value = initial;
  const detail = document.createElement('p');
  detail.className = 'name-prompt-detail';
  detail.textContent = t('navigation.nameDetail', 'Choose a name. An existing file will not be replaced.');
  const buttons = document.createElement('div');
  buttons.className = 'name-prompt-buttons';
  const cancel = textButton(t('button.cancel', 'Cancel'), () => closePrompt(), 'small');
  const confirm = document.createElement('button');
  confirm.className = 'button small primary';
  confirm.type = 'submit';
  confirm.textContent = t('button.ok', 'OK');
  buttons.append(cancel, confirm);
  const check = () => (confirm.disabled = !validName(input.value.trim()));
  input.addEventListener('input', check);
  panel.addEventListener('submit', event => {
    event.preventDefault();
    const name = input.value.trim();
    if (validName(name)) closePrompt(name);
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePrompt();
    }
  });
  panel.append(heading, input, detail, buttons);
  document.getElementById('overlay')!.append(panel);
  const { width, height } = panel.getBoundingClientRect();
  panel.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
  panel.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
  menuArrives(panel);
  prompt = panel;
  check();
  input.focus();
  const dot = initial.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  return new Promise(resolve => (settle = resolve));
}

document.addEventListener('mousedown', event => {
  if (prompt && !prompt.contains(event.target as Node)) closePrompt();
});

/** A new file without an extension gets `.md`, so it is a document the sidebar lists. */
const documentName = (name: string) => (name.includes('.') ? name : `${name}.md`);

async function create(folder: string, directory: boolean, x: number, y: number, shown: (folder: string) => void) {
  const name = directory
    ? await askName(t('workspace.newFolder', 'New Folder'), t('navigation.newFolderName', 'New Folder'), x, y)
    : await askName(t('workspace.newFile', 'New File'), t('document.defaultFilename', 'Untitled.md'), x, y);
  if (name === null) return;
  shown(folder);
  post({
    kind: 'entry-mutate',
    operation: directory ? 'new-folder' : 'new-file',
    source: '',
    target: join(folder, directory ? name : documentName(name)),
  });
}

/** The LaTeX projects Lino starts from: each has a main file, `chapters/`, `figures/`
 * and `refs.bib`. */
const PROJECT_TEMPLATES: [template: string, key: string, label: string, name: string][] = [
  ['article', 'workspace.templateArticle', 'Article', 'Paper'],
  ['thesis', 'workspace.templateThesis', 'Thesis or Report', 'Thesis'],
  ['slides', 'workspace.templateSlides', 'Slides (Beamer)', 'Slides'],
];

/** Asks which kind of project, then its folder's name. */
export function askProject(x: number, y: number, make: (name: string, template: string) => void): void {
  showMenu(
    PROJECT_TEMPLATES.map(([template, key, label, name]) => ({
      label: t(key, label),
      run: async () => {
        const chosen = await askName(t('workspace.newLatexProject', 'New LaTeX Project'), name, x, y);
        if (chosen !== null) make(chosen, template);
      },
    })),
    x,
    y,
  );
}

/** Makes a project in `folder` and opens its main file. */
function newProject(folder: string, x: number, y: number, shown: (folder: string) => void): void {
  askProject(x, y, (name, template) => {
    shown(folder);
    post({
      kind: 'entry-mutate',
      operation: 'new-latex-project',
      source: '',
      target: join(folder, name),
      template,
    });
  });
}

/** Items that make something new in `folder`, the root when empty. */
export function newItems(folder: string, x: number, y: number, shown: (folder: string) => void): MenuItem[] {
  return [
    { label: `${t('workspace.newFile', 'New File')}…`, run: () => void create(folder, false, x, y, shown) },
    { label: `${t('workspace.newFolder', 'New Folder')}…`, run: () => void create(folder, true, x, y, shown) },
    {
      label: `${t('workspace.newLatexProject', 'New LaTeX Project')}…`,
      run: () => newProject(folder, x, y, shown),
    },
  ];
}

/** A file or folder row's menu, after any items the page adds first. */
export function entryMenu(entry: Entry, event: MouseEvent, first: MenuItem[], shown: (folder: string) => void): void {
  const x = event.clientX,
    y = event.clientY;
  const folder = entry.directory ? entry.path : parentOf(entry.path);
  const rename = async () => {
    const name = await askName(t('navigation.rename', 'Rename…').replace(/…$/, ''), entry.name, x, y);
    if (name === null || name === entry.name) return;
    post({ kind: 'entry-mutate', operation: 'move', source: entry.path, target: join(parentOf(entry.path), name) });
  };
  const duplicate = async () => {
    const dot = entry.directory ? -1 : entry.name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [entry.name.slice(0, dot), entry.name.slice(dot)] : [entry.name, ''];
    const initial = `${stem} ${t('navigation.copySuffix', 'copy')}${extension}`;
    const name = await askName(t('navigation.duplicate', 'Duplicate…').replace(/…$/, ''), initial, x, y);
    if (name === null) return;
    post({ kind: 'entry-mutate', operation: 'copy', source: entry.path, target: join(parentOf(entry.path), name) });
  };
  showMenu(
    [
      ...first,
      ...newItems(folder, x, y, shown).map((item, at) => (at === 0 && first.length ? { ...item, rule: true } : item)),
      { label: t('navigation.rename', 'Rename…'), run: () => void rename(), rule: true },
      { label: t('navigation.duplicate', 'Duplicate…'), run: () => void duplicate() },
      {
        label: revealLabel(),
        run: () => post({ kind: 'entry-reveal', path: entry.path }),
        rule: true,
      },
      { label: t('navigation.copyPath', 'Copy Path'), run: () => post({ kind: 'entry-copy-path', path: entry.path }) },
      {
        label: t('workspace.trash', 'Move to Trash'),
        run: () => post({ kind: 'entry-trash', path: entry.path }),
        rule: true,
      },
    ],
    x,
    y,
  );
}
