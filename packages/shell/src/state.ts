import { postToShell } from '@lino/protocol/webkit';
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { PreferenceSnapshot } from '@lino/protocol/generated/PreferenceSnapshot';

// Window chrome holds presentation only. Folders, listings, search, preferences
// and documents stay with the Rust host and the editor; the chrome draws them.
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
}
export interface NavigationSnapshot {
  revision: number;
  values: { locations: string[]; show_extensions: boolean } & Record<string, unknown>;
}
export interface DocumentInfo {
  dirty: boolean;
  saving: boolean;
  hasFile: boolean;
  label: string | null;
  sessionId?: string;
  recoveryState?: string;
  autosave?: boolean;
  autosaveError?: string | null;
}
export interface State {
  palette: { light: Record<string, string>; dark: Record<string, string> } | null;
  themes: ThemeChoice[];
  preferences: PreferenceSnapshot | null;
  navigation: NavigationSnapshot | null;
  collapsed: boolean;
  page: 'files' | 'outline';
  root: string | null;
  /** The open document, relative to the root, when it lives there. */
  current: string | null;
  headings: Heading[];
  headingToken: string;
  currentHeading: number | null;
  document: DocumentInfo | null;
  words: number | null;
  selection: boolean;
  mode: 'visual' | 'source';
  cursor: { line: number; column: number } | null;
  zoom: number;
  /** The document's file as other apps left it: `unchanged`, `changed` or `deleted`. */
  external: string;
  /** A short message about an export or print, shown for a moment in the status line. */
  notice: string;
  /** Sidebar width, page and visibility, remembered by the host across windows and launches. */
  presentation: { width?: number; page?: 'files' | 'outline'; collapsed?: boolean } | null;
  sidebarWidth: number;
  /** Translations for the interface language, sent by the host. */
  strings: Record<string, string>;
}

export const state: State = {
  palette: null,
  themes: [],
  preferences: null,
  navigation: null,
  collapsed: false,
  page: 'files',
  root: null,
  current: null,
  headings: [],
  headingToken: '',
  currentHeading: null,
  document: null,
  words: null,
  selection: false,
  mode: 'visual',
  cursor: null,
  zoom: 1,
  external: 'unchanged',
  notice: '',
  presentation: null,
  sidebarWidth: 264,
  strings: {},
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
  setOutlineVisible(visible: boolean, sequence: string, owner: string, generation: number): void;
  setViewportWidth(width: number, sequence: string, generation: number): void;
  focusEditor(): void;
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
