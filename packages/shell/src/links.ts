import type { Row } from './rows.ts';
import { post, state } from './state.ts';
import { t } from './i18n.ts';

// "Linked from" on the Outline page: the notes in the folder (or beside a saved note,
// when no folder is open) that link to this one with `[[…]]`. The host reads them off the
// window thread and answers with `shell.backlinks`.

export interface Backlink {
  /** The linking note's absolute path. */
  path: string;
  /** Its first linking line, from 1, and that line's text. */
  line: number;
  preview: string;
}

const FRESH_FOR = 60_000;
let shown: { session: string; links: Backlink[] } | null = null;
let asked: { session: string; at: number } | null = null;

/** Whether this document can have notes linking to it: a saved Markdown note. */
export function backlinksApply(): boolean {
  const kind = state.document?.documentKind;
  return Boolean(state.document?.sessionId && state.document.hasFile) && kind !== 'latex' && kind !== 'bibliography';
}

/** Asks the host for the links to this note, unless a recent answer still stands. */
export function requestBacklinks(force = false): void {
  const session = state.document?.sessionId;
  if (!session || !backlinksApply()) return;
  if (!force && asked?.session === session && Date.now() - asked.at < FRESH_FOR) return;
  asked = { session, at: Date.now() };
  post({ kind: 'backlinks' });
}

/** The host's answer. True when it belongs to the document in view and should be drawn. */
export function receiveBacklinks(session: string, links: Backlink[]): boolean {
  if (session !== state.document?.sessionId) return false;
  const before = shown?.session === session ? JSON.stringify(shown.links) : null;
  shown = { session, links };
  return before !== JSON.stringify(links);
}

const name = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, '');
const folder = (path: string) => path.split(/[\\/]/).slice(-2, -1)[0] ?? '';

/** A group heading and one row per linking note, or nothing when no note links here. */
export function backlinkRows(): Row[] {
  const links = shown?.session === state.document?.sessionId && backlinksApply() ? shown!.links : [];
  if (!links.length) return [];
  return [
    {
      key: 'backlinks',
      render(element) {
        element.classList.add('row-group');
        element.innerHTML = '<span class="label"></span><span class="detail"></span>';
        element.querySelector('.label')!.textContent = t('navigation.linkedFrom', 'Linked from');
        element.querySelector('.detail')!.textContent = links.length > 1 ? links.length.toLocaleString() : '';
      },
    },
    ...links.map(
      (link): Row => ({
        key: `backlink-${link.path}`,
        render(element) {
          element.innerHTML = '<span class="label"></span><span class="detail"></span>';
          element.querySelector('.label')!.textContent = name(link.path);
          element.querySelector('.detail')!.textContent = folder(link.path);
          element.title = `${link.preview}\n${link.path}`;
        },
        activate: () => post({ kind: 'open-at', path: link.path, line: link.line }),
      }),
    ),
  ];
}
