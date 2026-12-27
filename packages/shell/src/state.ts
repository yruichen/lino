import { postToShell } from '@lino/protocol/webkit';
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { PreferenceSnapshot } from '@lino/protocol/generated/PreferenceSnapshot';
import type { ThemeDefinition } from '@lino/protocol/generated/ThemeDefinition';
import type { CompileDiagnostic } from '@lino/protocol/generated/CompileDiagnostic';
import type { CompileJobState } from '@lino/protocol/generated/CompileJobState';
import type { LatexProjectView } from '@lino/protocol/generated/LatexProjectView';
import type { ReviewItem } from '@lino/protocol/editor-host';
import type { UpdateStatus } from '@lino/protocol/generated/UpdateStatus';

// Window chrome holds presentation only. Folders, listings, search, preferences
// and documents stay with the Rust host and the editor; the chrome draws them.
/** The sidebar's pages: the folder's sections, or Find in Folder. */
export type SidebarPage = 'files' | 'search';
/** The inspector's tabs: what is in the document, and its open suggestions and comments. */
export type InspectorTab = 'outline' | 'review';

export interface Entry {
  path: string;
  name: string;
  directory: boolean;
}
export interface Heading {
  id: string;
  from: number;
  level: number;
  title: string;
  /** Words in the section, its subsections included. */
  words?: number;
}
export interface QuickFile {
  path: string;
  name: string;
  location: string;
}
export interface ThemeChoice {
  id: string;
  name: string;
  light: Record<string, string>;
  dark: Record<string, string>;
  definition: ThemeDefinition;
}
export interface NavigationSnapshot {
  revision: number;
  values: { locations: string[]; show_extensions: boolean; sort: 'name' | 'modified' } & Record<string, unknown>;
}
/** The tab's LaTeX compile as the host last reported it. */
export interface CompileInfo {
  state: CompileJobState | 'compiling';
  stale?: boolean;
  diagnostics?: CompileDiagnostic[];
  /** Why it failed, when no diagnostic places the error. */
  message?: string;
  /** No TeX distribution with latexmk was found. */
  missing?: boolean;
  /** The new PDF's address beside this page, on success. */
  pdf?: string;
  /** The engine's log beside this page. */
  log?: string;
  /** When the compile finished, in milliseconds since 1970. */
  finished?: number;
  /** The profile the compile ran, such as `latexmk_lualatex`. */
  engine?: string;
  /** This document within its project; diagnostics name files from the main file's
   * folder, as `./chapters/intro.tex`. */
  file?: string;
  symbols?: { labels: string[]; citations: string[]; numbers?: { label: string; number: string }[] };
}
export interface DocumentInfo {
  documentKind?: string;
  revision?: string;
  dirty: boolean;
  saving: boolean;
  hasFile: boolean;
  label: string | null;
  sessionId?: string;
  recoveryState?: string;
  autosave?: boolean;
  autosaveError?: string | null;
}
export interface TabInfo {
  id: number;
  label: string;
  /** The folder it is in, when another tab has the same name. */
  folder?: string | null;
  /** The Papers tab, which is no file. */
  kind?: 'papers' | null;
  dirty: boolean;
}
export interface State {
  palette: { light: Record<string, string>; dark: Record<string, string> } | null;
  themes: ThemeChoice[];
  preferences: PreferenceSnapshot | null;
  navigation: NavigationSnapshot | null;
  collapsed: boolean;
  page: SidebarPage;
  /** This page is the Papers tab, which has no document. */
  library: boolean;
  /** The kind of document last worked on, which quotations copied from papers are written for. */
  citing: 'latex' | 'markdown';
  /** The folder the literature library is kept in; none until something is added to it. */
  libraryPlace: string | null;
  root: string | null;
  /** The open document, relative to the root, when it lives there. */
  current: string | null;
  headings: Heading[];
  headingToken: string;
  currentHeading: number | null;
  document: DocumentInfo | null;
  words: number | null;
  /** Suggestions and comments still open in the Markdown document. */
  reviews: number;
  /** The first of them, for the inspector's Review list. */
  reviewItems: ReviewItem[];
  /** The panel at the window's right edge shows, and which of its tabs. */
  inspector: boolean;
  inspectorTab: InspectorTab;
  /** Suggest Edits is on in the Markdown document. */
  suggesting: boolean;
  selection: boolean;
  /** The words count a LaTeX main file and the files it reads in. */
  projectWords: boolean;
  mode: 'visual' | 'source';
  cursor: { line: number; column: number } | null;
  zoom: number;
  /** Writing suggestions in the document while the check is on; null when it's off. */
  suggestions: number | null;
  /** Changes since the last save while Show Changes is on; null when it's off. */
  changes: number | null;
  /** The document's file as other apps left it: `unchanged`, `changed` or `deleted`. */
  external: string;
  /** A short message about an export or print, shown for a moment in the status line. */
  notice: string;
  /** Sidebar width, page and visibility and the inspector's, remembered by the host across
   * windows and launches. A page saved before the inspector may be `outline`. */
  presentation: {
    width?: number;
    page?: SidebarPage | 'outline';
    collapsed?: boolean;
    inspector?: boolean;
    inspectorTab?: InspectorTab;
  } | null;
  sidebarWidth: number;
  /** Translations for the interface language, sent by the host. */
  strings: Record<string, string>;
  /** The window's tabs in strip order; this page is the tab `tab`, and `activeTab` is shown. */
  tabs: TabInfo[];
  tab: number | null;
  activeTab: number | null;
  /** The window's chosen tab, marked in the strip. A new tab is chosen at once but stays
   * out of view until its document is in place, so the page in view marks it meanwhile. */
  chosenTab: number | null;
  compile: CompileInfo | null;
  /** A LaTeX document's project: its main file, files, sections, labels and citations. */
  project: LatexProjectView | null;
  /** Where updating Lino stands, as the host last reported it. */
  updates: UpdateStatus | null;
}

export const state: State = {
  palette: null,
  themes: [],
  preferences: null,
  navigation: null,
  collapsed: false,
  page: 'files',
  library: false,
  citing: 'markdown',
  libraryPlace: null,
  root: null,
  current: null,
  headings: [],
  headingToken: '',
  currentHeading: null,
  document: null,
  words: null,
  reviews: 0,
  reviewItems: [],
  inspector: false,
  inspectorTab: 'outline',
  suggesting: false,
  selection: false,
  projectWords: false,
  mode: 'visual',
  cursor: null,
  zoom: 1,
  suggestions: null,
  changes: null,
  external: 'unchanged',
  notice: '',
  presentation: null,
  sidebarWidth: 264,
  strings: {},
  tabs: [],
  tab: null,
  activeTab: null,
  chosenTab: null,
  compile: null,
  project: null,
  updates: null,
};

export const post = postToShell;
export const values = (): EditorPreferences | null => state.preferences?.values ?? null;
export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Changes a preference through the host, which validates, saves and sends back the new snapshot. */
export function setPreference(edit: (next: EditorPreferences) => void): void {
  const current = values();
  if (!current) return;
  const next = structuredClone(current);
  edit(next);
  post({ kind: 'preferences', values: next });
}

/** The editor page API, present once its script has run. */
export interface Lino {
  command(name: string): Promise<boolean> | boolean;
  navigateHeading(from: number, token: string): boolean;
  navigateLine(line: number): boolean;
  goToReview?(owner: string, from: number): boolean;
  flashcardCounts?(texts: string[]): { total: number; due: number }[];
  setLatexDiagnostics?(owner: string, items: { line: number; severity: 'error' | 'warning'; message: string }[]): void;
  setLatexSymbols?(
    owner: string,
    symbols: {
      labels: string[];
      citations: string[];
      library: { key: string; title: string | null }[];
      entries?: {
        key: string;
        title: string | null;
        author: string | null;
        year: string | null;
        file: string;
        line: number;
      }[];
      sites?: { name: string; file: string; line: number }[];
      current?: string;
      complete: { citations: boolean; labels: boolean };
      preamble?: string;
      included?: { path: string; text: string }[];
      numbers?: Record<string, string>;
    },
  ): void;
  insertLatexReference?(owner: string, kind: 'ref' | 'cite', key: string): boolean;
  insertLatexFigure?(owner: string, path: string): boolean;
  setOutlineVisible(visible: boolean, sequence: string, owner: string, generation: number): void;
  setViewportWidth(width: number, sequence: string, generation: number): void;
  focusEditor(): void;
  pastePlain?(text: string): boolean;
  /** The selected text and its editor, for Save Selection as Snippet; null outside Markdown and LaTeX. */
  snippetSelection?(): { language: 'markdown' | 'latex'; text: string } | null;
}
export const lino = (): Lino | undefined => (window as Window & { lino?: Lino }).lino;
export const generation = (): number =>
  (window as Window & { __linoViewGeneration?: number }).__linoViewGeneration ?? 1;
let sequence = 0;
export const nextSequence = (): string => String(++sequence);

type Listener = () => void;
const listeners = new Set<Listener>();
export function onChange(listener: Listener): void {
  listeners.add(listener);
}
export function changed(): void {
  for (const listener of listeners) listener();
}
