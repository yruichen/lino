// Version History: the earlier saves Lino keeps of a document. Choosing one compares it
// with the text as it is now, using the same marks as Show Changes, and Restore puts that
// version back as one undoable edit. Nothing is saved until the writer saves.
import { EditorSelection, StateEffect, StateField, Text, type EditorState } from '@codemirror/state';
import { EditorView, showPanel, type Panel, type ViewUpdate } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type Locale } from '../../localization/index.ts';
import { showNotice } from '../notice/notice.ts';
import { mediaHost } from '../media/state.ts';
import { baseline, compared, savedChanges, setCompared, setShowChanges, showChanges } from './compare.ts';

/** One earlier save, as the host lists it: when it was saved (also its id) and its size. */
export interface VersionEntry {
  saved: number;
  bytes: number;
}

export interface HistoryState {
  status: 'loading' | 'ready' | 'error' | 'unsaved';
  versions: readonly VersionEntry[];
  error?: string;
  /** Whether Show Changes was on before the panel opened, so Done can put it back. */
  showWas: boolean;
}

export const setHistory = StateEffect.define<HistoryState | null>();
export const historyPanel = StateField.define<HistoryState | null>({
  create: () => null,
  update: (value, tr) => tr.effects.reduce((next, effect) => (effect.is(setHistory) ? effect.value : next), value),
  provide: field => showPanel.from(field, state => (state ? createHistoryPanel : null)),
});

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Today 14:05", "Yesterday 09:12", or the date and time for anything older. */
export function versionTime(locale: Locale, saved: number, now = new Date()): string {
  const date = new Date(saved);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  if (sameDay(date, now)) return tFor(locale, 'history.today', { time });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return tFor(locale, 'history.yesterday', { time });
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function versionSize(locale: Locale, bytes: number): string {
  return bytes < 1024
    ? new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'short' }).format(bytes)
    : new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: 'kilobyte',
        unitDisplay: 'short',
        maximumFractionDigits: 1,
      }).format(bytes / 1024);
}

/** Parses the host's list, keeping only well-formed entries, newest first. */
export function parseVersions(json: string | null): VersionEntry[] {
  if (!json) return [];
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is VersionEntry =>
        typeof entry === 'object' &&
        entry !== null &&
        Number.isSafeInteger((entry as VersionEntry).saved) &&
        Number.isSafeInteger((entry as VersionEntry).bytes),
    )
    .map(entry => ({ saved: entry.saved, bytes: entry.bytes }))
    .sort((a, b) => b.saved - a.saved);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Each request carries a number; an answer that arrives after a newer request is dropped.
const requests = new WeakMap<EditorView, number>();
function nextRequest(view: EditorView): number {
  const next = (requests.get(view) ?? 0) + 1;
  requests.set(view, next);
  return next;
}
function current(view: EditorView, request: number): boolean {
  return requests.get(view) === request && view.dom.isConnected && view.state.field(historyPanel, false) !== null;
}

/** Opens Version History and loads the list of earlier saves. */
export function openVersionHistory(view: EditorView): boolean {
  const open = view.state.field(historyPanel, false);
  if (open) {
    view.dom.querySelector<HTMLSelectElement>('.ot-history select')?.focus();
    return true;
  }
  const showWas = view.state.field(showChanges);
  const host = mediaHost(view);
  if (!view.state.field(baseline) || !host) {
    view.dispatch({ effects: setHistory.of({ status: 'unsaved', versions: [], showWas }) });
    return true;
  }
  view.dispatch({ effects: setHistory.of({ status: 'loading', versions: [], showWas }) });
  const request = nextRequest(view);
  host.assets.request('list-versions').then(
    json => {
      if (!current(view, request)) return;
      let versions: VersionEntry[];
      try {
        versions = parseVersions(json);
      } catch (error) {
        view.dispatch({ effects: setHistory.of({ status: 'error', versions: [], error: message(error), showWas }) });
        return;
      }
      view.dispatch({ effects: setHistory.of({ status: 'ready', versions, showWas }) });
    },
    error => {
      if (current(view, request))
        view.dispatch({ effects: setHistory.of({ status: 'error', versions: [], error: message(error), showWas }) });
    },
  );
  return true;
}

/** Compares the document with the version saved at `saved`. */
export function compareVersion(view: EditorView, saved: number): Promise<boolean> {
  const host = mediaHost(view);
  const panel = view.state.field(historyPanel, false);
  if (!host || !panel) return Promise.resolve(false);
  const request = nextRequest(view);
  return host.assets.request('read-version', String(saved)).then(
    text => {
      if (!current(view, request) || text === null) return false;
      const locale = view.state.facet(localeFacet);
      view.dispatch({
        effects: [setCompared.of({ saved, text: Text.of(text.split(/\r\n|\r|\n/)) }), setShowChanges.of(true)],
      });
      const count = savedChanges(view.state).length;
      showNotice(view, count ? tFor(locale, 'history.count', { count }) : tFor(locale, 'history.none'));
      return true;
    },
    error => {
      if (current(view, request)) {
        const panel = view.state.field(historyPanel);
        if (panel) view.dispatch({ effects: setHistory.of({ ...panel, status: 'error', error: message(error) }) });
      }
      return false;
    },
  );
}

function closing(state: EditorState) {
  const panel = state.field(historyPanel, false);
  return [setHistory.of(null), setCompared.of(null), setShowChanges.of(panel?.showWas ?? false)];
}

/** Closes Version History and goes back to comparing with the last save, if that was on. */
export function closeVersionHistory(view: EditorView): boolean {
  if (!view.state.field(historyPanel, false)) return false;
  nextRequest(view);
  view.dispatch({ effects: closing(view.state) });
  view.focus();
  return true;
}

/** Replaces the document with the chosen version, as one undoable edit, and closes the panel. */
export function restoreVersion(view: EditorView): boolean {
  const version = view.state.field(compared, false);
  if (!version || view.state.readOnly) return false;
  const locale = view.state.facet(localeFacet);
  const text = version.text.toString();
  nextRequest(view);
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: EditorSelection.cursor(0),
    effects: [...closing(view.state), EditorView.scrollIntoView(0)],
    userEvent: 'input.restore',
  });
  showNotice(view, tFor(locale, 'history.restored', { when: versionTime(locale, version.saved) }));
  view.focus();
  return true;
}

function createHistoryPanel(view: EditorView): Panel {
  const dom = document.createElement('div');
  dom.className = 'ot-history';
  dom.setAttribute('role', 'region');
  const title = dom.appendChild(document.createElement('strong'));
  const select = dom.appendChild(document.createElement('select'));
  select.className = 'cm-textfield';
  const note = dom.appendChild(document.createElement('output'));
  note.setAttribute('aria-live', 'polite');
  const restore = dom.appendChild(document.createElement('button'));
  restore.type = 'button';
  restore.className = 'cm-button';
  const done = dom.appendChild(document.createElement('button'));
  done.type = 'button';
  done.className = 'cm-button';
  let shown: { state: HistoryState | null; locale: Locale } | undefined;
  const render = () => {
    const state = view.state.field(historyPanel, false) ?? null;
    const locale = view.state.facet(localeFacet);
    const version = view.state.field(compared, false);
    restore.disabled = !version || view.state.readOnly;
    if (version && select.value !== String(version.saved)) select.value = String(version.saved);
    if (shown && shown.state === state && shown.locale === locale) return;
    shown = { state, locale };
    title.textContent = tFor(locale, 'history.title');
    dom.setAttribute('aria-label', title.textContent);
    select.setAttribute('aria-label', tFor(locale, 'history.choose'));
    restore.textContent = tFor(locale, 'history.restore');
    done.textContent = tFor(locale, 'history.done');
    const versions = state?.versions ?? [];
    select.replaceChildren();
    const placeholder = select.appendChild(document.createElement('option'));
    placeholder.value = '';
    placeholder.textContent = tFor(locale, 'history.choose');
    placeholder.disabled = true;
    const now = new Date();
    for (const entry of versions) {
      const option = select.appendChild(document.createElement('option'));
      option.value = String(entry.saved);
      option.textContent = `${versionTime(locale, entry.saved, now)} · ${versionSize(locale, entry.bytes)}`;
    }
    select.value = version ? String(version.saved) : '';
    select.hidden = !versions.length;
    note.textContent =
      state?.status === 'loading'
        ? tFor(locale, 'history.loading')
        : state?.status === 'unsaved'
          ? tFor(locale, 'history.unsaved')
          : state?.status === 'error'
            ? tFor(locale, 'history.failed', { error: state.error ?? '' })
            : versions.length
              ? ''
              : tFor(locale, 'history.empty');
    restore.hidden = !versions.length;
  };
  select.addEventListener('change', () => {
    const saved = Number(select.value);
    if (!Number.isSafeInteger(saved) || saved <= 0) return;
    // One read at a time: the host answers resource requests one by one.
    select.disabled = true;
    void compareVersion(view, saved).finally(() => {
      select.disabled = false;
      render();
    });
  });
  restore.addEventListener('click', () => restoreVersion(view));
  done.addEventListener('click', () => closeVersionHistory(view));
  dom.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      closeVersionHistory(view);
    }
  });
  render();
  return {
    dom,
    top: true,
    mount: () => (select.hidden ? done : select).focus(),
    update: (_update: ViewUpdate) => render(),
  };
}
