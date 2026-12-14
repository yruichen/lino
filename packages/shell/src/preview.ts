import { icon, type IconName } from './icons.ts';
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
export const isBibliography = () => state.document?.documentKind === 'bibliography';
export const isText = () => state.document?.documentKind === 'text';
/** A CSV or TSV file, which the editor shows as a table; the editor's `isTableFile` reads
 * the same names. */
export const isTable = () => isText() && /\.(?:csv|tsv|tab)$/i.test(state.document?.label ?? '');
export const previewHidden = () => hidden;

export function togglePreview(): void {
  hidden = !hidden;
  remember('preview.hidden', String(hidden));
  // The toolbar's panel button offers the way back.
  changed();
}

/** Compiles on request, showing the PDF if it was hidden: asking for it means wanting
 * to see it. Compiles on save or after a pause leave a hidden PDF hidden. */
export function compileLatex(): void {
  if (!isLatex()) return;
  if (hidden) togglePreview();
  post({ kind: 'menu', id: 'compile' });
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
  autoTimer = setTimeout(compileLatex, values()?.latex_auto_compile_delay ?? 1500);
}

function applyWidth(): void {
  // Half the panes by default; the editor keeps at least a readable column.
  const inspector = document.getElementById('inspector');
  const total = panes.clientWidth - (inspector?.offsetWidth ?? 0);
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

/** A quiet toolbar button: an icon, named in its tooltip with its shortcut. */
function button(
  name: IconName,
  label: string,
  run: () => void,
  options: { shortcut?: string; enabled?: boolean; pressed?: boolean } = {},
): HTMLButtonElement {
  const element = document.createElement('button');
  element.className = 'icon-button';
  element.title = options.shortcut ? `${label}  ${options.shortcut}` : label;
  element.setAttribute('aria-label', label);
  if (options.pressed !== undefined) element.setAttribute('aria-pressed', String(options.pressed));
  element.disabled = options.enabled === false;
  element.innerHTML = icon(name, 15);
  element.addEventListener('click', run);
  return element;
}

const count = (number: number, kind: 'warning' | 'error') =>
  number === 1 ? t(`latex.${kind}One`, `1 ${kind}`) : t(`latex.${kind}Many`, `%ld ${kind}s`, number.toLocaleString());

function stateLabel(): { text: string; tone: string } {
  const compile = state.compile;
  if (!compile) return { text: t('latex.notCompiled', 'Not compiled'), tone: '' };
  const errors = compile.diagnostics?.filter(item => item.severity === 'error').length ?? 0;
  const warnings = compile.diagnostics?.filter(item => item.severity === 'warning').length ?? 0;
  switch (compile.state) {
    case 'compiling':
    case 'queued':
    case 'preparing':
      return { text: t('latex.compiling', 'Compiling…'), tone: 'busy' };
    case 'succeeded':
      if (compile.stale) return { text: t('latex.outOfDate', 'Out of date'), tone: 'stale' };
      return {
        text: warnings ? count(warnings, 'warning') : t('latex.upToDate', 'Up to date'),
        tone: warnings ? 'warned' : 'ok',
      };
    case 'cancelled':
      return { text: t('latex.cancelled', 'Cancelled'), tone: 'stale' };
    default:
      if (compile.missing) return { text: t('latex.missingState', 'TeX not found'), tone: 'error' };
      return {
        text: errors ? count(errors, 'error') : t('latex.failed', 'Compilation failed'),
        tone: 'error',
      };
  }
}

/** Whether a diagnostic's file is this document: TeX names it from the main file's folder. */
function ownFile(file: string | null | undefined): boolean {
  const name = file?.replace(/^\.\//, '');
  return !name || name === (state.compile?.file ?? state.document?.label);
}

/** The editor marks this file's lines once per compile. */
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
  shareSymbols();
}

/** Offers the editor the labels and citation keys of the project as last read and of
 * the last compile, which also knows those that packages and `.aux` files add. */
export function shareSymbols(): void {
  const owner = state.document?.sessionId;
  if (!owner || !isLatex()) return;
  const project = state.project;
  const labels = new Set([...(project?.labels.map(label => label.name) ?? []), ...(forwarded?.symbols?.labels ?? [])]);
  const citations = new Set([
    ...(project?.citations.map(citation => citation.key) ?? []),
    ...(forwarded?.symbols?.citations ?? []),
  ]);
  const bibliographies = project?.files.filter(file => file.role === 'bibliography') ?? [];
  lino()?.setLatexSymbols?.(owner, {
    labels: [...labels],
    citations: [...citations],
    library: project?.library.map(({ key, title }) => ({ key, title })) ?? [],
    entries: project?.citations.map(({ key, title, author, year, file, line }) => ({
      key,
      title,
      author,
      year,
      file,
      line,
    })),
    sites: project?.labels.map(({ name, file, line }) => ({ name, file, line })),
    current: project?.current,
    // A key is known to be missing only when every `.bib` the project names was read,
    // and a label only when the whole project, from its main file, was.
    complete: {
      citations: bibliographies.length > 0 && bibliographies.every(file => !file.missing),
      labels: !!project?.main,
    },
  });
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
  // The state, then the engine that produced it, then the tools; the tools keep their
  // places and are only dimmed when they have nothing to act on.
  const status = document.createElement('span');
  status.className = `preview-state ${label.tone}`;
  status.textContent = label.text;
  const engine = document.createElement('span');
  engine.className = 'preview-engine';
  engine.textContent = compile?.engine ? (ENGINES[compile.engine] ?? '') : '';
  const spacer = document.createElement('span');
  spacer.className = 'preview-spacer';
  const run = document.createElement('button');
  run.className = 'preview-compile';
  run.title = `${t('latex.compile', 'Compile LaTeX')}  ⌘B`;
  run.disabled = label.tone === 'busy';
  run.innerHTML = icon('play', 11);
  const runLabel = document.createElement('span');
  runLabel.textContent = t('latex.compileButton', 'Compile');
  run.append(runLabel);
  run.addEventListener('click', () => compileLatex());
  header.replaceChildren(
    status,
    engine,
    spacer,
    button('locate', t('latex.showLine', 'Show Line'), showInPdf, {
      shortcut: '⌘J',
      enabled: Boolean(shownPdf) && !logOpen,
    }),
    button(
      'log',
      logOpen ? t('latex.showPdfView', 'Show the PDF') : t('latex.showLog', 'Show the compile log'),
      toggleLog,
      { enabled: Boolean(compile?.log), pressed: logOpen },
    ),
    button('download', t('latex.savePdf', 'Save PDF…'), () => post({ kind: 'menu', id: 'export-pdf' }), {
      enabled: Boolean(shownPdf),
    }),
    run,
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
  // Without TeX, the pane says how to get it, over any earlier PDF.
  const missing = Boolean(compile?.missing);
  view.element.hidden = showingLog || missing;
  empty.hidden = (Boolean(shownPdf) && !missing) || showingLog;
  if (missing) empty.replaceChildren(missingTex());
  else
    empty.textContent = !state.document?.hasFile
      ? t('latex.saveToCompile', 'Save the document to compile it.')
      : label.tone === 'busy'
        ? ''
        : compile?.state === 'failed'
          ? t('latex.fixToCompile', 'Fix the errors above, then compile again.')
          : values()?.latex_compile_on_save === false
            ? t('latex.pressToCompile', 'Press ⌘B to compile the PDF.')
            : t('latex.saveOrPressToCompile', 'Save or press ⌘B to compile the PDF.');
}

/** What to do when no TeX distribution is installed. */
function missingTex(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'preview-missing';
  const title = document.createElement('h3');
  title.textContent = t('latex.missingTitle', 'LaTeX needs a TeX distribution');
  const detail = document.createElement('p');
  detail.textContent = t(
    'latex.missingDetail',
    'Lino compiles with latexmk from a TeX distribution: MacTeX on macOS, MiKTeX on Windows or TeX Live on Linux. Install one, then compile again; Lino finds it without restarting.',
  );
  const get = document.createElement('button');
  get.className = 'pill';
  get.textContent = t('latex.getTex', 'Download TeX…');
  get.addEventListener('click', () => post({ kind: 'get-tex' }));
  const again = document.createElement('button');
  again.className = 'pill';
  again.textContent = t('latex.compileAgain', 'Compile Again');
  again.addEventListener('click', compileLatex);
  const actions = document.createElement('div');
  actions.className = 'setting-row';
  actions.append(get, again);
  box.append(title, detail, actions);
  return box;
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
      const row = document.createElement(line ? 'button' : 'div');
      row.className = `preview-problem ${item.severity}`;
      const where = document.createElement('span');
      where.className = 'preview-line';
      // A line in another file of the project names that file.
      where.textContent = line ? (own ? `${line}` : `${item.file!.replace(/^\.\//, '')}:${line}`) : '';
      const message = document.createElement('span');
      message.className = 'preview-message';
      message.textContent = item.message;
      row.append(where, message);
      // Another file of the project opens at the line.
      if (line)
        row.addEventListener('click', () => {
          if (!own) return post({ kind: 'open-project-file', path: item.file!.replace(/^\.\//, ''), line });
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
    logView.textContent = response.ok ? await response.text() : t('latex.logUnavailable', 'The log is not available.');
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
