import type { LatexFileRole } from '@lino/protocol/generated/LatexFileRole';
import type { LatexProjectFile } from '@lino/protocol/generated/LatexProjectFile';
import { fileIcon, icon, kindMark } from './icons.ts';
import type { Row } from './rows.ts';
import { showMenu } from './context.ts';
import { searchBox, textButton } from './controls.ts';
import { baseName, lino, post, state, type DocumentInfo } from './state.ts';
import { t, keys } from './i18n.ts';
import { ENGINES, stateLabel } from './compile-state.ts';
import { plainMessage } from './compile-messages.ts';
import { engineMenu } from './engine-menu.ts';
import { previewActions } from './preview-actions.ts';

// A LaTeX document's sidebar. The Project page groups what the main file reads (the main
// file, included sources in reading order, bibliographies and figures) with each file's
// errors and warnings from the last compile, then the folder's other files. The
// Structure page lists the whole project's sections, labels and citations; a click on
// a label or citation writes a reference to it at the cursor.

export const projectShown = () => state.document?.documentKind === 'latex' && state.project !== null;
/** A LaTeX file just opened, whose project the host is still reading. */
export const projectComing = () =>
  state.document?.documentKind === 'latex' && state.document.hasFile && state.project === null;

/** The project's name in the sidebar: its main file, or this file while none is chosen. */
export const projectTitle = () => baseName(state.project?.main ?? state.project?.current ?? '');

let allFilesOpen = false;
let filter = '';
const filterInput = document.createElement('input');
filterInput.className = 'sidebar-filter';
const filterBox = searchBox(filterInput, 'sidebar-search');

/** Goes to a line of a project file: here when it is this document, else in its tab. */
function goTo(file: string, line: number): void {
  if (file === state.project?.current) {
    lino()?.navigateLine(line);
    lino()?.focusEditor();
  } else post({ kind: 'open-project-file', path: file, line });
}

/** What a Figures row carries on a drag: the path `\includegraphics` reads. Matches the
 * editor's figure drop. */
export const FIGURE_TYPE = 'application/x-lino-figure';

function insertFigure(path: string): void {
  const owner = state.document?.sessionId;
  if (owner && lino()?.insertLatexFigure?.(owner, path)) lino()?.focusEditor();
}

function insert(kind: 'ref' | 'cite', key: string): void {
  const owner = state.document?.sessionId;
  if (owner) lino()?.insertLatexReference?.(owner, kind, key);
}

/** Errors and warnings of the last compile by file, named from the main file's folder. */
function issues(): Map<string, { errors: number; warnings: number }> {
  const counts = new Map<string, { errors: number; warnings: number }>();
  for (const item of state.compile?.diagnostics ?? []) {
    if (!item.file || item.severity === 'info') continue;
    const file = item.file.replace(/^\.\//, '');
    const count = counts.get(file) ?? { errors: 0, warnings: 0 };
    if (item.severity === 'error') count.errors++;
    else count.warnings++;
    counts.set(file, count);
  }
  return counts;
}

function groupRow(key: string, title: string, count: number, toggle?: { open: boolean; run(): void }): Row {
  return {
    key: `group:${key}`,
    render(element) {
      element.classList.add('row-group');
      element.classList.toggle('toggles', Boolean(toggle));
      element.style.paddingLeft = 'var(--edge)';
      element.innerHTML = `${toggle ? `<i class="lead">${icon(toggle.open ? 'chevronDown' : 'chevronRight', 12)}</i>` : ''}<span class="label"></span><span class="detail"></span>`;
      element.querySelector('.label')!.textContent = title;
      element.querySelector('.detail')!.textContent = count > 1 ? count.toLocaleString() : '';
    },
    activate: toggle ? () => toggle.run() : undefined,
  };
}

/** The icon before a row's name, in the column every sidebar row keeps for one. */
function lead(markup: string): HTMLElement {
  const mark = document.createElement('i');
  mark.className = 'lead';
  mark.innerHTML = markup;
  return mark;
}

/** Fills a row: a name, a muted detail, and what else follows them. */
function fill(element: HTMLElement, label: string, detail: string, ...rest: HTMLElement[]): void {
  const name = document.createElement('span');
  name.className = 'label';
  name.textContent = label;
  const muted = document.createElement('span');
  muted.className = 'detail';
  muted.textContent = detail;
  element.replaceChildren(name, muted, ...rest);
}

function goButton(title: string): HTMLElement {
  const go = document.createElement('button');
  go.className = 'row-go';
  go.title = title;
  go.setAttribute('aria-label', title);
  go.innerHTML = icon('locate', 13);
  return go;
}

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

function fileRow(file: LatexProjectFile, indent: number, counts: ReturnType<typeof issues>): Row {
  const source = file.role === 'main' || file.role === 'source';
  return {
    key: `file:${file.path}`,
    render(element) {
      element.classList.toggle('selected', file.path === state.project?.current);
      element.classList.toggle('missing', file.missing);
      element.style.paddingLeft = `calc(var(--edge) + ${indent * 14}px)`;
      const count = counts.get(file.path);
      const badges: HTMLElement[] = [];
      for (const [kind, number] of [
        ['error', count?.errors ?? 0],
        ['warning', count?.warnings ?? 0],
      ] as const) {
        if (!number) continue;
        const badge = document.createElement('span');
        badge.className = `issue ${kind}`;
        badge.textContent = number.toLocaleString();
        // The two differ on sight only in colour, so each says what it counts.
        const one = kind === 'error' ? t('latex.errorOne', '1 error') : t('latex.warningOne', '1 warning');
        const many =
          kind === 'error'
            ? t('latex.errorMany', '%ld errors', badge.textContent)
            : t('latex.warningMany', '%ld warnings', badge.textContent);
        badge.title = number === 1 ? one : many;
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', badge.title);
        badges.push(badge);
      }
      // The main file says so, being the one the PDF is made from; another file says
      // which folder it is in.
      const detail = file.role === 'main' ? t('latex.mainFile', 'Main File') : folderOf(file.path);
      fill(element, baseName(file.path), detail, ...badges);
      element.prepend(lead(fileIcon(file.path)));
      element.title = file.missing ? `${t('latex.missingFile', 'File not found')}: ${file.path}` : file.path;
      // A figure dragged into the text goes in as a whole figure environment.
      const figure = file.role === 'picture' && !file.missing;
      element.draggable = figure;
      element.ondragstart = figure
        ? event => {
            event.dataTransfer?.setData(FIGURE_TYPE, file.path);
            event.dataTransfer?.setData('text/plain', file.path);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
          }
        : null;
    },
    activate() {
      if (!file.missing) post({ kind: 'open-project-file', path: file.path });
    },
    menu(event) {
      if (file.role === 'picture' && !file.missing) {
        showMenu(
          [{ label: t('latex.insertFigure', 'Insert as Figure'), run: () => insertFigure(file.path) }],
          event.clientX,
          event.clientY,
        );
        return;
      }
      if (file.missing || !source || file.path === state.project?.main) return;
      showMenu(
        [{ label: t('latex.setMain', 'Set as Main File'), run: () => post({ kind: 'choose-main', path: file.path }) }],
        event.clientX,
        event.clientY,
      );
    },
  };
}

/** How many of the last compile's problems the Project page lists; the log has them all. */
const MAX_PROBLEMS = 30;

/** The heading a line of a project file falls under, to name where a problem is. */
function sectionAt(file: string, line: number | null): string | null {
  let found: string | null = null;
  for (const section of state.project?.sections ?? []) {
    if (section.file !== file) continue;
    if (line !== null && section.line > line) break;
    found ??= section.title;
    if (line !== null) found = section.title;
  }
  return found;
}

const showLog = () => previewActions.showLog();

const compileMenu = (event: MouseEvent) =>
  engineMenu(
    event.clientX,
    event.clientY,
    state.compile?.log ? [{ label: t('latex.showLog', 'Show the compile log'), run: showLog, rule: true }] : [],
  );

/** How the last compile went, with which engine and when; then its errors and warnings by
 * file, each going to its line. */
function compileRows(): Row[] {
  const compile = state.compile;
  const label = stateLabel();
  const engine = compile?.engine ? (ENGINES[compile.engine] ?? '') : '';
  const finished =
    compile?.finished && label.tone !== 'busy'
      ? t(
          'latex.compiledAt',
          'Compiled at %@',
          new Date(compile.finished).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        )
      : '';
  const rows: Row[] = [
    {
      key: 'compile:state',
      render(element) {
        element.classList.add('compile-row');
        const tone = document.createElement('i');
        tone.className = 'lead';
        tone.innerHTML = `<span class="compile-dot ${label.tone}"></span>`;
        fill(element, label.text, [engine, finished].filter(Boolean).join(' · '));
        element.prepend(tone);
        element.title = keys(`${t('latex.compile', 'Compile LaTeX')}  ⌘B`);
      },
      activate: () => previewActions.compile(),
      menu: compileMenu,
    },
  ];
  const problems = (compile?.diagnostics ?? []).filter(item => item.severity !== 'info');
  if (label.tone === 'busy' || !problems.length) return rows;
  // Errors first, then by file in the order the main file reads them.
  const order = new Map((state.project?.files ?? []).map((file, index) => [file.path, index]));
  const fileOf = (item: (typeof problems)[number]) =>
    item.file?.replace(/^\.\//, '') || state.compile?.file || state.project?.main || '';
  const byFile = new Map<string, typeof problems>();
  for (const item of [...problems].sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))) {
    const file = fileOf(item);
    byFile.set(file, [...(byFile.get(file) ?? []), item]);
  }
  const files = [...byFile.keys()].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  let shown = 0;
  for (const file of files) {
    if (shown >= MAX_PROBLEMS) break;
    const items = byFile.get(file)!;
    const title = sectionAt(file, null);
    rows.push({
      key: `problems:${file}`,
      render(element) {
        element.classList.add('problem-file');
        element.style.paddingLeft = 'calc(var(--edge) + 14px)';
        fill(element, title ?? baseName(file), title ? baseName(file) : '');
        element.title = file;
      },
      activate: () => goTo(file, items.find(item => item.line)?.line ?? 1),
    });
    for (const item of items) {
      if (shown++ >= MAX_PROBLEMS) break;
      const line = item.line;
      const where = line ? sectionAt(file, line) : null;
      rows.push({
        key: `problem:${file}:${shown}`,
        render(element) {
          element.classList.add('problem-row', item.severity);
          element.style.paddingLeft = 'calc(var(--edge) + 28px)';
          const at = line ? t('latex.lineNumber', 'Line %ld', line.toLocaleString()) : '';
          fill(
            element,
            plainMessage(item.message),
            [where && where !== title ? where : '', at].filter(Boolean).join(' · '),
          );
          element.title = line ? `${file}:${line}\n${item.message}` : item.message;
        },
        activate: line ? () => goTo(file, line) : showLog,
      });
    }
  }
  if (problems.length > MAX_PROBLEMS)
    rows.push({
      key: 'problems:more',
      render(element) {
        element.style.paddingLeft = 'calc(var(--edge) + 14px)';
        fill(
          element,
          t('latex.moreInLog', '%ld more in the compile log', (problems.length - MAX_PROBLEMS).toLocaleString()),
          '',
        );
      },
      activate: showLog,
    });
  return rows;
}

/** The PDF the main file makes, shown beside the source, once there is one: until then
 * the compile row above already says there is none. */
function outputRows(): Row[] {
  const project = state.project!;
  const main = project.main ?? project.current;
  const name = `${baseName(main).replace(/\.tex$/i, '')}.pdf`;
  const compile = state.compile;
  const made = Boolean(compile?.pdf) || (compile?.state === 'succeeded' && !compile.missing);
  if (!made) return [];
  // The compile row says when the PDF is current; after a failure, this is an older one.
  const detail = compile?.state === 'failed' ? t('latex.outOfDate', 'Out of date') : '';
  return [
    {
      key: 'output:pdf',
      render(element) {
        fill(element, name, detail);
        element.prepend(lead(kindMark('pdf')));
        element.title = previewActions.hidden() ? t('latex.showPdf', 'Show PDF') : t('latex.hidePdf', 'Hide PDF');
      },
      activate: () => previewActions.toggle(),
      menu: event =>
        showMenu(
          [
            {
              label: previewActions.hidden() ? t('latex.showPdf', 'Show PDF') : t('latex.hidePdf', 'Hide PDF'),
              run: () => previewActions.toggle(),
            },
            { label: t('latex.savePdf', 'Save PDF…'), run: () => post({ kind: 'menu', id: 'export-pdf' }) },
          ],
          event.clientX,
          event.clientY,
        ),
    },
  ];
}

/** The order files are listed in: the main file, what it reads, then its bibliographies
 * and figures. Icons tell the first three apart; figures can be many, so they alone are
 * put under a heading. */
const ROLES: LatexFileRole[] = ['main', 'source', 'bibliography', 'picture'];

/** The Project page: the project's files by role, then the folder's files when the folder
 * the sidebar shows holds the project. */
export function projectRows(folderRows: (() => Row[]) | null, rerender: () => void): Row[] {
  const project = state.project!;
  const counts = issues();
  const rows: Row[] = [...compileRows(), ...outputRows()];
  for (const role of ROLES) {
    // While a main file must be chosen, this file stands in for one and is not called main.
    if (role === 'main' && project.main === null) continue;
    const files = project.files.filter(file => file.role === role);
    if (!files.length) continue;
    if (role === 'picture') rows.push(groupRow(role, t('latex.figures', 'Figures'), files.length));
    for (const file of files) rows.push(fileRow(file, role === 'source' ? Math.max(0, file.depth - 1) : 0, counts));
  }
  if (folderRows) {
    const run = () => {
      allFilesOpen = !allFilesOpen;
      rerender();
    };
    rows.push(groupRow('all', t('latex.allFiles', 'All Files'), 0, { open: allFilesOpen, run }));
    if (allFilesOpen) rows.push(...folderRows());
  }
  return rows;
}

/** What the Project page says above its files: which main file to compile with, when
 * several read this one, or that none does. */
export function projectNotes(): HTMLElement[] {
  const project = state.project!;
  if (project.reason === 'choice') {
    const box = document.createElement('div');
    box.className = 'project-choice';
    const text = document.createElement('p');
    text.textContent = t('latex.chooseMainTitle', 'Several main files include this file. Which one compiles it?');
    box.append(text);
    for (const candidate of project.candidates) {
      const choose = textButton(candidate, () => post({ kind: 'choose-main', path: candidate }), 'small');
      choose.title = t('latex.setMain', 'Set as Main File');
      box.append(choose);
    }
    return [box];
  }
  if (project.reason === 'alone') {
    const note = document.createElement('p');
    note.className = 'project-note';
    note.textContent = t('latex.alone', 'No main file includes this file, so it compiles on its own.');
    return [note];
  }
  return [];
}

/** The section the cursor is in, by its index in the project's sections. */
function currentSection(): number {
  const project = state.project;
  const line = state.cursor?.line;
  let found = -1;
  if (!project || !line) return found;
  project.sections.forEach((section, index) => {
    if (section.file === project.current && section.line <= line) found = index;
  });
  return found;
}
let shownSection = -1;
/** Whether the cursor has moved into another section since the Structure page drew. */
export function structureMoved(): boolean {
  return currentSection() !== shownSection;
}

/** The Structure page's rows, and the index of the cursor's section among them. */
export function structureRows(): { rows: Row[]; current: number } {
  const project = state.project!;
  const words = filter.trim().toLowerCase();
  const match = (...texts: (string | null)[]) => !words || texts.some(text => text?.toLowerCase().includes(words));
  const rows: Row[] = [];
  shownSection = currentSection();
  let current = -1;
  const sections = project.sections
    .map((section, index) => ({ section, index }))
    .filter(({ section }) => match(section.title));
  const top = Math.min(...sections.map(({ section }) => section.level));
  let previousFile = project.main ?? project.current;
  for (const { section, index } of sections) {
    // A section's file is named where the reading moves into another file.
    const detail = section.file === previousFile ? '' : baseName(section.file);
    previousFile = section.file;
    if (index === shownSection) current = rows.length;
    rows.push({
      key: `section:${index}`,
      render(element) {
        element.classList.toggle('selected', index === shownSection);
        element.classList.toggle('heading-top', section.level === top);
        element.style.paddingLeft = `calc(var(--edge) + ${(section.level - top) * 14}px)`;
        fill(element, section.title || t('analysis.untitled', 'Untitled heading'), detail);
        element.title = `${section.title} — ${section.file}:${section.line}`;
      },
      activate: () => goTo(section.file, section.line),
    });
  }
  const labels = project.labels.filter(label => match(label.name));
  if (labels.length) {
    rows.push(groupRow('labels', t('latex.labels', 'Labels'), labels.length));
    const go = t('latex.goToDefinition', 'Go to Definition');
    for (const label of labels)
      rows.push({
        key: `label:${label.file}:${label.name}`,
        render(element) {
          element.style.paddingLeft = 'var(--edge)';
          fill(element, label.name, baseName(label.file), goButton(go));
          element.title = `\\ref{${label.name}} — ${label.file}:${label.line}`;
        },
        activate(event) {
          if ((event.target as HTMLElement).closest('.row-go')) goTo(label.file, label.line);
          else insert('ref', label.name);
        },
      });
  }
  const citations = project.citations.filter(citation => match(citation.key, citation.title));
  if (citations.length) {
    rows.push(groupRow('citations', t('latex.citations', 'Citations'), citations.length));
    const open = t('latex.openBibliography', 'Open Bibliography');
    const uncited = t('latex.notCited', 'Not cited');
    for (const citation of citations)
      rows.push({
        key: `citation:${citation.file}:${citation.key}`,
        render(element) {
          element.style.paddingLeft = 'var(--edge)';
          // Entries the paper never cites are dimmed and say so.
          element.classList.toggle('uncited', !citation.cited);
          const detail = citation.cited
            ? (citation.title ?? '')
            : [uncited, citation.title].filter(Boolean).join(' · ');
          fill(element, citation.key, detail, goButton(open));
          const byline = [citation.author, citation.year].filter(Boolean).join(', ');
          element.title = [`\\cite{${citation.key}}`, citation.title, byline].filter(Boolean).join(' — ');
        },
        activate(event) {
          if ((event.target as HTMLElement).closest('.row-go'))
            post({ kind: 'open-project-file', path: citation.file, line: citation.line || undefined });
          else insert('cite', citation.key);
        },
      });
  }
  return { rows, current };
}

/** The Structure page's filter, kept across redraws so typing in it is never lost. */
export function structureFilter(rerender: () => void): HTMLElement {
  filterInput.placeholder = t('latex.filter', 'Filter');
  filterInput.oninput = () => {
    filter = filterInput.value;
    rerender();
  };
  filterInput.onkeydown = event => {
    if (event.key !== 'Escape') return;
    filterInput.value = filter = '';
    rerender();
    lino()?.focusEditor();
  };
  return filterBox;
}

/** What the Structure page says when it has no rows. */
export function structureEmpty(): string {
  return filter.trim()
    ? t('latex.noMatch', 'Nothing matches.')
    : t('latex.noStructure', 'No sections, labels or citations yet.');
}

// The project is read again after a pause in typing, with the unsaved text in place, so
// the structure follows the source.
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let lastRevision: string | undefined;
export function projectEdited(document: DocumentInfo): void {
  const revision = `${document.sessionId}:${document.revision}`;
  // Another document in the tab is read by the host as it arrives.
  const edited = revision !== lastRevision && lastRevision?.startsWith(`${document.sessionId}:`);
  lastRevision = revision;
  if (!edited || document.documentKind !== 'latex' || !document.hasFile) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => post({ kind: 'latex-project' }), 700);
}
