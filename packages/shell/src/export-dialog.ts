import { icon, type IconName } from './icons.ts';
import { post, state } from './state.ts';
import { t } from './i18n.ts';
import { dialogArrives } from './motion.ts';
import { readingShown } from './reading.ts';

// Export: one sheet that lists the formats this document can be saved as, each with what
// it is for, in place of a menu item for each. Choosing one asks the host for that export,
// which shows the save panel as the menu item did. The last format chosen is offered first.

interface Format {
  /** The host's menu command. */
  id: string;
  name: string;
  about: string;
  glyph: IconName;
}

const formats = (): Format[] => {
  if (readingShown()) return [];
  if (state.document?.documentKind === 'latex')
    return [
      {
        id: 'export-pdf',
        name: t('latex.savePdf', 'Save PDF…').replace(/\s*…$/, ''),
        about: t('export.aboutSavePdf', 'A copy of the PDF from the last compile.'),
        glyph: 'file',
      },
    ];
  if (state.document?.documentKind !== 'markdown') return [];
  return [
    {
      id: 'export-pdf',
      name: 'PDF',
      about: t('export.aboutPdf', 'Pages to share or print.'),
      glyph: 'file',
    },
    {
      id: 'export-docx',
      name: t('export.formatWord', 'Word Document'),
      about: t('export.aboutDocx', 'Real headings, lists and tables, to edit in Word, Pages or LibreOffice.'),
      glyph: 'text',
    },
    {
      id: 'export-html',
      name: 'HTML',
      about: t('export.aboutHtml', 'One web page that opens in any browser.'),
      glyph: 'braces',
    },
    {
      id: 'export-slides',
      name: t('export.formatSlides', 'Slides'),
      about: t('export.aboutSlides', 'Full-window slides in a web page; a line of --- starts each slide.'),
      glyph: 'play',
    },
    {
      id: 'export-epub',
      name: 'EPUB',
      about: t('export.aboutEpub', 'An e-book for Books and other readers.'),
      glyph: 'library',
    },
    {
      id: 'export-latex',
      name: 'LaTeX',
      about: t('export.aboutLatex', 'A .tex file to typeset or keep working on.'),
      glyph: 'sigma',
    },
    {
      id: 'print',
      name: t('export.print', 'Print…').replace(/\s*…$/, ''),
      about: t('export.aboutPrint', 'Send the document to a printer.'),
      glyph: 'printer',
    },
  ];
};

/** Whether this document has anything to export. */
export const exportable = (): boolean => formats().length > 0;

// Where storage is unavailable, the choice is kept for this page only.
let lastChosen: string | null = null;
const recall = (): string | null => {
  try {
    return localStorage.getItem('export.last') ?? lastChosen;
  } catch {
    return lastChosen;
  }
};
const remember = (id: string) => {
  lastChosen = id;
  try {
    localStorage.setItem('export.last', id);
  } catch {
    /* kept for this page only */
  }
};

const backdrop = document.createElement('div');
backdrop.className = 'settings-backdrop export-backdrop';
backdrop.addEventListener('mousedown', event => {
  if (event.target === backdrop) closeExport();
});
let chosen = 0;
let shown: Format[] = [];

export const exportOpen = (): boolean => backdrop.isConnected;

export function closeExport(): void {
  backdrop.remove();
}

function choose(format: Format): void {
  remember(format.id);
  closeExport();
  post({ kind: 'menu', id: format.id });
}

function render(): void {
  const sheet = document.createElement('div');
  sheet.className = 'export-sheet';
  sheet.tabIndex = -1;
  sheet.setAttribute('role', 'dialog');
  const header = document.createElement('header');
  header.className = 'settings-header';
  const title = document.createElement('h2');
  title.textContent = t('export.heading', 'Export As');
  const close = document.createElement('button');
  close.className = 'icon-button settings-close';
  close.title = t('menu.close', 'Close');
  close.innerHTML = icon('close', 16);
  close.addEventListener('click', closeExport);
  header.append(title, close);
  const list = document.createElement('div');
  list.className = 'export-formats';
  list.setAttribute('role', 'listbox');
  shown.forEach((format, index) => {
    const row = document.createElement('button');
    row.className = 'export-format';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(index === chosen));
    row.classList.toggle('chosen', index === chosen);
    row.innerHTML = `${icon(format.glyph, 18)}<span class="text"><span class="name"></span><span class="about"></span></span>`;
    row.querySelector('.name')!.textContent = format.name;
    row.querySelector('.about')!.textContent = format.about;
    row.addEventListener('mousemove', () => {
      if (chosen === index) return;
      chosen = index;
      render();
    });
    row.addEventListener('click', () => choose(format));
    list.append(row);
  });
  sheet.append(header, list);
  sheet.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeExport();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      chosen = (chosen + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      render();
    } else if (event.key === 'Enter') choose(shown[chosen]);
    else return;
    event.preventDefault();
  });
  backdrop.replaceChildren(sheet);
  sheet.focus();
}

/** Shows the formats this document can be exported as; nothing when there are none. */
export function showExport(): void {
  shown = formats();
  if (!shown.length) return;
  const last = shown.findIndex(format => format.id === recall());
  chosen = Math.max(0, last);
  const opening = !backdrop.isConnected;
  if (opening) document.getElementById('overlay')!.append(backdrop);
  render();
  if (opening) dialogArrives(backdrop, backdrop.firstElementChild!);
}
