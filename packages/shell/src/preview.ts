import { icon } from './icons.ts';
import { PdfView } from './pdf.ts';
import { changed, lino, post, state, values, type CompileInfo, type DocumentInfo } from './state.ts';
import { t } from './i18n.ts';

// A LaTeX document's PDF beside its source: a header with the compile's state, the
// errors and warnings that place themselves in the source, and the pages or the log.
// The PDF stays after a failed compile, marked out of date, as the LaTeX contract asks.
// ⌘-click or double-click in the PDF goes to the source; ⌘J shows the cursor's line in
// the PDF.
const panes = document.getElementById('panes')!;
const divider = document.getElementById('divider')!;
const preview = document.getElementById('preview')!;
const header = document.createElement('div');
header.className = 'preview-header';
const problems = document.createElement('div');
problems.className = 'preview-problems';
const empty = document.createElement('div');
empty.className = 'preview-empty';
const logView = document.createElement('pre');
logView.className = 'preview-log-full';
logView.hidden = true;
const view = new PdfView((page, x, y) => post({ kind: 'pdf-click', page, x, y }));
preview.append(header, problems, view.element, logView, empty);

// Width and visibility are this viewer's conveniences; storage may be unavailable.
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* kept for this page only */
  }
};
const recall = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
let hidden = recall('preview.hidden') === 'true';
let width = Number(recall('preview.width')) || 0;
let shownPdf: string | undefined;
let logOpen = false;
let shownLog: string | undefined;
/** The compile whose diagnostics and names the editor has. */
let forwarded: CompileInfo | null = null;

const ENGINES: Record<string, string> = {
  latexmk_xelatex: 'XeLaTeX',
  latexmk_lualatex: 'LuaLaTeX',
  latexmk_pdflatex: 'pdfLaTeX',
};

export const isLatex = () => state.document?.documentKind === 'latex';
export const previewHidden = () => hidden;

export function togglePreview(): void {
  hidden = !hidden;
  remember('preview.hidden', String(hidden));
  // The status line offers the way back.
  changed();
}

export function compileLatex(): void {
  if (isLatex()) post({ kind: 'menu', id: 'compile' });
}

/** Shows where the cursor's line was typeset. */
export function showInPdf(): void {
  if (!isLatex() || !state.cursor) return;
  if (hidden) togglePreview();
  post({ kind: 'show-in-pdf', line: state.cursor.line });
}

export function highlightPdf(rects: Parameters<PdfView['highlight']>[0]): void {
  if (logOpen) toggleLog();
  view.highlight(rects);
}

export function toggleLog(): void {
  logOpen = !logOpen;
  renderPreview();
}

// Compiling after a pause in typing: each new revision restarts the wait.
let autoTimer: ReturnType<typeof setTimeout> | undefined;
let lastRevision: string | undefined;
export function documentChanged(document: DocumentInfo): void {
  const revision = `${document.sessionId}:${document.revision}`;
  const edited = lastRevision !== undefined && revision !== lastRevision;
  lastRevision = revision;
  if (!edited || !isLatex() || !document.hasFile || !values()?.latex_auto_compile) return;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(compileLatex, 1500);
}

function applyWidth(): void {
  // Half the panes by default; the editor keeps at least a readable column.
  const total = panes.clientWidth;
  const chosen = width || total / 2;
  const clamped = Math.round(Math.min(Math.max(chosen, 240), Math.max(240, total - 320)));
  preview.style.width = `${clamped}px`;
}

divider.addEventListener('mousedown', event => {
  event.preventDefault();
  const start = event.clientX,
    initial = preview.offsetWidth;
  document.body.classList.add('resizing');
  const move = (next: MouseEvent) => {
    width = initial - (next.clientX - start);
    applyWidth();
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing');
    width = preview.offsetWidth;
    remember('preview.width', String(width));
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
divider.addEventListener('dblclick', () => {
  width = 0;
  remember('preview.width', '0');
  applyWidth();
});
new ResizeObserver(() => {
  if (panes.classList.contains('split')) applyWidth();
}).observe(panes);

function button(name: Parameters<typeof icon>[0] | null, label: string, run: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.className = name ? 'icon-button' : 'preview-action';
  element.title = label;
  element.setAttribute('aria-label', label);
  if (name) element.innerHTML = icon(name, 13);
  else element.textContent = label;
  element.addEventListener('click', run);
  return element;
}

const count = (number: number, one: string) => `${number} ${one}${number === 1 ? '' : 's'}`;

function stateLabel(): { text: string; tone: string } {
  const compile = state.compile;
  if (!compile) return { text: t('latex.compile', 'Compile LaTeX'), tone: '' };
  const errors = compile.diagnostics?.filter(item => item.severity === 'error').length ?? 0;
  const warnings = compile.diagnostics?.filter(item => item.severity === 'warning').length ?? 0;
  const engine = compile.engine ? ENGINES[compile.engine] : undefined;
  switch (compile.state) {
    case 'compiling':
    case 'queued':
    case 'preparing':
      return { text: t('latex.compiling', 'Compiling…'), tone: 'busy' };
    case 'succeeded':
      if (compile.stale) return { text: 'Out of date', tone: 'stale' };
      return {
        text: [t('latex.compiled', 'Compiled'), engine, warnings ? count(warnings, 'warning') : '']
          .filter(Boolean)
          .join(' · '),
        tone: warnings ? 'warned' : 'ok',
      };
    case 'cancelled':
      return { text: t('latex.cancelled', 'Cancelled'), tone: 'stale' };
    default:
      return {
        text: errors ? count(errors, 'error') : t('latex.failed', 'Compilation failed'),
        tone: 'error',
      };
  }
}

/** Whether a diagnostic's file is this document: TeX names it from the project folder. */
function ownFile(file: string | null | undefined): boolean {
  const name = file?.replace(/^\.\//, '');
  return !name || name === (state.compile?.root ?? state.document?.label);
}

/** The editor marks this file's lines and offers the project's names once per compile. */
function forward(compile: CompileInfo | null): void {
  if (compile === forwarded || !compile || compile.state === 'compiling') return;
  const owner = state.document?.sessionId;
  const editor = lino();
  if (!owner || !editor) return;
  forwarded = compile;
  editor.setLatexDiagnostics?.(
    owner,
    (compile.diagnostics ?? [])
      .filter(item => item.line && ownFile(item.file) && item.severity !== 'info')
      .map(item => ({
        line: item.line!,
        severity: item.severity === 'error' ? 'error' : 'warning',
        message: item.message,
      })),
  );
  if (compile.symbols) editor.setLatexSymbols?.(owner, compile.symbols);
}

export function renderPreview(): void {
  const split = isLatex() && !hidden;
  panes.classList.toggle('split', split);
  if (!isLatex() && shownPdf) {
    shownPdf = undefined;
    view.clear();
  }
  if (isLatex()) forward(state.compile);
  if (!split) return;
  applyWidth();
  const compile = state.compile;
  const label = stateLabel();
  const status = document.createElement('span');
  status.className = `preview-state ${label.tone}`;
  status.textContent = label.text;
  const spacer = document.createElement('span');
  spacer.className = 'preview-spacer';
  const logButton = button(null, logOpen ? 'PDF' : 'Log', toggleLog);
  logButton.title = logOpen ? 'Show the PDF' : 'Show the compile log';
  header.replaceChildren(
    status,
    spacer,
    ...(label.tone === 'busy' ? [] : [button(null, `${t('latex.compile', 'Compile')}  ⌘B`, () => compileLatex())]),
    ...(shownPdf && !logOpen ? [button(null, 'Show Line  ⌘J', showInPdf)] : []),
    ...(compile?.log ? [logButton] : []),
    ...(shownPdf ? [button(null, t('export.pdf', 'Save PDF…'), () => post({ kind: 'menu', id: 'export-pdf' }))] : []),
    button('close', 'Hide PDF', togglePreview),
  );
  problems.replaceChildren(...problemRows());
  problems.hidden = problems.childElementCount === 0;
  preview.classList.toggle('stale', Boolean(compile?.stale || compile?.state === 'failed'));
  if (compile?.pdf && compile.pdf !== shownPdf) {
    shownPdf = compile.pdf;
    void show(compile.pdf);
  } else if (!compile && shownPdf) {
    // The tab holds another document now; its PDF went with the last one.
    shownPdf = undefined;
    view.clear();
  }
  if (logOpen && compile?.log && compile.log !== shownLog) {
    shownLog = compile.log;
    void showLog(compile.log);
  }
  const showingLog = logOpen && Boolean(compile?.log);
  logView.hidden = !showingLog;
  view.element.hidden = showingLog;
  empty.hidden = Boolean(shownPdf) || showingLog;
  empty.textContent = state.document?.hasFile
    ? 'Save or press ⌘B to compile the PDF.'
    : 'Save the document to compile it.';
}

/** Errors and warnings; a click on one with a line goes there in the source. */
function problemRows(): HTMLElement[] {
  const compile = state.compile;
  const rows: HTMLElement[] = (compile?.diagnostics ?? [])
    .filter(item => item.severity !== 'info')
    .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
    .slice(0, 50)
    .map(item => {
      const own = ownFile(item.file);
      const line = item.line;
      const row = document.createElement(line && own ? 'button' : 'div');
      row.className = `preview-problem ${item.severity}`;
      const where = document.createElement('span');
      where.className = 'preview-line';
      // A line in another file of the project names that file.
      where.textContent = line ? (own ? `${line}` : `${item.file!.replace(/^\.\//, '')}:${line}`) : '';
      const message = document.createElement('span');
      message.className = 'preview-message';
      message.textContent = item.message;
      row.append(where, message);
      if (line && own)
        row.addEventListener('click', () => {
          lino()?.navigateLine(line);
          lino()?.focusEditor();
        });
      return row;
    });
  if (!rows.some(row => row.classList.contains('error')) && compile?.message) {
    const log = document.createElement('pre');
    log.className = 'preview-log';
    log.textContent = compile.message;
    rows.unshift(log);
  }
  return rows;
}

async function show(url: string): Promise<void> {
  try {
    // The page fetches the bytes itself: PDF.js streams only from http(s) addresses.
    const response = await fetch(url);
    if (!response.ok) throw new Error(`PDF unavailable (${response.status})`);
    await view.show(new Uint8Array(await response.arrayBuffer()));
    renderPreview();
  } catch (error) {
    post({ kind: 'error', message: String(error) });
  }
}

async function showLog(url: string): Promise<void> {
  try {
    const response = await fetch(url);
    logView.textContent = response.ok ? await response.text() : 'The log is not available.';
    logView.scrollTop = logView.scrollHeight;
  } catch (error) {
    logView.textContent = String(error);
  }
}

// ⌘B compiles a LaTeX document; in Markdown it stays the editor's bold. ⌘J shows the
// cursor's line in the PDF.
window.addEventListener(
  'keydown',
  event => {
    const primary = navigator.platform.startsWith('Mac') ? event.metaKey : event.ctrlKey;
    if (!primary || event.shiftKey || event.altKey || !isLatex()) return;
    const key = event.key.toLowerCase();
    if (key !== 'b' && key !== 'j') return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'b') compileLatex();
    else showInPdf();
  },
  true,
);
