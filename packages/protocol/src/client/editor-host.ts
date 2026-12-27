// Native view commands and UI projections. Document DTOs are generated from Rust.
import shortcuts from '../generated/shortcuts.json' with { type: 'json' };
import latexMarkup from '../generated/latex-markup.json' with { type: 'json' };
export const markdownShortcuts = shortcuts;
/** The Format commands a LaTeX document writes as TeX markup. */
export const latexMarkupCommands: readonly string[] = latexMarkup;
export const codeCommands = [
  'code-language',
  'code-indent',
  'code-outdent',
  'code-copy',
  'code-line-numbers',
  'code-wrap',
] as const;
export type CodeCommand = (typeof codeCommands)[number];
export const mediaCommands = [
  'image-properties',
  'image-import',
  'image-paste',
  'image-smaller',
  'image-larger',
  'image-reset-size',
  'image-reveal',
  'image-copy',
  'math-inline',
  'math-block',
  'insert-diagram',
  'preview-copy-source',
  'preview-copy-mathml',
  'preview-copy-svg',
  'preview-save-svg',
  'preview-refresh',
  'preview-cancel',
] as const;
export type MediaCommand = (typeof mediaCommands)[number];
export const referenceCommands = [
  'link-properties',
  'open-link',
  'copy-link',
  'unlink',
  'edit-link-reference',
  'insert-footnote',
  'goto-footnote',
  'insert-toc',
  'insert-frontmatter',
  'insert-callout',
  'horizontal-rule',
] as const;
export type ReferenceCommand = (typeof referenceCommands)[number];
export const structureCommands = [
  'paragraph',
  'highlight',
  'superscript',
  'subscript',
  'clear-formatting',
  'indent',
  'outdent',
  'toggle-task',
] as const;
/** Text tools every editable document has: line sorting and tidying, and letter case. */
export const textCommands = [
  'sort-lines',
  'sort-lines-descending',
  'reverse-lines',
  'unique-lines',
  'join-lines',
  'trim-whitespace',
  'uppercase',
  'lowercase',
  'title-case',
] as const;
export type TextCommand = (typeof textCommands)[number];
export const reviewCommands = [
  'add-comment',
  'accept-change',
  'reject-change',
  'accept-all-changes',
  'reject-all-changes',
  'next-change',
  'previous-change',
  'suggest-edits',
] as const;
export type ReviewCommand = (typeof reviewCommands)[number];

/** An open suggestion or comment, as the inspector lists it. */
export interface ReviewItem {
  /** Where the mark starts in the document. */
  from: number;
  kind: 'edit' | 'comment';
  /** What kind of mark it is, in the reader's language. */
  label: string;
  /** The text it is about, on one line. */
  text: string;
  /** A comment's note. */
  note: string;
}
export const sectionCommands = [
  'toggle-fold',
  'fold-all',
  'unfold-all',
  'move-section-up',
  'move-section-down',
  'promote-section',
  'demote-section',
] as const;
export type SectionCommand = (typeof sectionCommands)[number];
/** Commands that select several places at once and type at all of them. */
export const selectionCommands = [
  'select-next-occurrence',
  'select-all-occurrences',
  'add-cursor-above',
  'add-cursor-below',
  'split-selection-lines',
] as const;
export type SelectionCommand = (typeof selectionCommands)[number];
export const editorCommands = [
  'toggle-find',
  'close-find',
  'visual',
  'source',
  'toggle-source',
  'add-by-doi',
  'undo',
  'redo',
  'insert-table',
  'add-row',
  'add-row-above',
  'add-column',
  'add-column-left',
  'delete-row',
  'delete-column',
  'move-row-up',
  'move-row-down',
  'move-column-left',
  'move-column-right',
  'align-column-left',
  'align-column-center',
  'align-column-right',
  'format-table',
  'delete-table',
  'sort-ascending',
  'sort-descending',
  'copy-as-markdown',
  'find',
  'replace',
  'find-next',
  'find-previous',
  'goto-line',
  'insert-snippet',
  'bold',
  'italic',
  'strikethrough',
  'inline-code',
  'link',
  'heading-1',
  'heading-2',
  'heading-3',
  'heading-4',
  'heading-5',
  'heading-6',
  'bullet-list',
  'ordered-list',
  'task-list',
  'blockquote',
  'code-block',
  ...codeCommands,
  ...mediaCommands,
  ...referenceCommands,
  ...structureCommands,
  ...textCommands,
  ...reviewCommands,
  ...sectionCommands,
  ...selectionCommands,
  'toggle-outline',
  'toggle-statistics',
  'review-flashcards',
  'cloze-deletion',
  'copy-rich-text',
  'focus-mode',
  'typewriter-mode',
  'check-writing',
  'next-suggestion',
  'previous-suggestion',
  'show-changes',
  'next-unsaved-change',
  'previous-unsaved-change',
  'template-essay',
  'template-paper',
  'template-reading',
  'template-lecture',
  'template-meeting',
  'template-journal',
  'latex-toggle-star',
  'latex-select-environment',
  'version-history',
  'zoom-in',
  'zoom-out',
  'zoom-reset',
  'read-aloud',
  'stop-reading',
] as const;
export type EditorCommand = (typeof editorCommands)[number];
export interface SearchProjection {
  open: boolean;
  text: string;
  querySequence: string;
  count: number;
  index: number;
  overflow: boolean;
  error: boolean;
  replacing: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}
export type ComponentContext = 'image' | 'math' | 'diagram' | 'table' | 'code' | 'csv' | 'review';
export interface EditorStatus {
  mode: 'visual' | 'source';
  composing: boolean;
  pendingMode: boolean;
  canUndo: boolean;
  canRedo: boolean;
  changedFromInitial: boolean;
  codeBlock: boolean;
  codeFenced: boolean;
  codeCanIndent: boolean;
  codeWrap: boolean;
  codeNumbers: boolean;
  outline: boolean;
  statistics: boolean;
  focus: boolean;
  typewriter: boolean;
  /** Whether the writing check is on, and how many suggestions it has found (null until counted). */
  writingCheck: boolean;
  suggestions: number | null;
  /** Whether Show Changes is on, and how many changes since the last save (null until counted). */
  showChanges: boolean;
  changes: number | null;
  zoom: number;
  cursorLine: number;
  cursorColumn: number;
  selectionLength: number;
  /** Typing and deleting write review marks instead of changing the text. */
  suggesting: boolean;
  search: SearchProjection;
}
export type EditorHostEvent =
  | { kind: 'context-menu'; context: ComponentContext; x: number; y: number; imageScale?: number }
  | { kind: 'ready' }
  | { kind: 'image-drop'; names: string[]; x: number; y: number }
  | {
      kind: 'outline';
      token: string;
      /** `words` counts the section under the heading, its subsections included. */
      entries?: { id: string; from: number; to: number; level: number; title: string; words?: number }[];
      current: number | null;
      complete: boolean;
      truncated: boolean;
      exhausted: boolean;
    }
  | {
      kind: 'statistics';
      counts: { words: number; characters: number; nonWhitespace: number; lines: number };
      selection: boolean;
      visible: boolean;
      /** A LaTeX main file's count takes in the files it reads in. */
      project?: boolean;
      /** A Markdown document's flashcards, and how many of them are due today. */
      flashcards?: { total: number; due: number };
      /** Suggestions and comments still open in a Markdown document. */
      reviews?: number;
      /** The first of them in document order, for the inspector's Review list. */
      reviewItems?: ReviewItem[];
    }
  | { kind: 'rpc'; json: string }
  | {
      kind: 'document';
      dirty: boolean;
      saving: boolean;
      hasFile: boolean;
      label: string | null;
      revision: string;
      readOnly?: boolean;
      documentKind?: string;
      sessionId?: string;
      epoch?: string;
      fileRef?: string | null;
      recoveryRevision: string | null;
      recoveryState: 'pending' | 'saving' | 'saved' | 'error';
      recoveryError: string | null;
      autosave: boolean;
      autosaveError: string | null;
    }
  | { kind: 'status'; status: EditorStatus }
  /** A bibliography asks for `\cite{key}` in the LaTeX document the window last edited. */
  | { kind: 'cite'; key: string }
  /** A LaTeX document cited an entry from My Library's suggestions; its project needs the entry. */
  | { kind: 'library-cite'; key: string }
  /** Look up a DOI or arXiv identifier; the answer comes back through `lookupResult`. */
  | { kind: 'look-up'; requestId: string; input: string }
  /** Show a line of another file of the LaTeX project, such as where a citation's entry is. */
  | { kind: 'open-project-file'; path: string; line?: number }
  /** `html`, when given, goes on the clipboard beside the text, for apps that paste formatting. */
  | { kind: 'clipboard-write'; requestId: string; text: string; html?: string }
  | {
      kind: 'asset-operation';
      requestId: string;
      operation: import('./assets.ts').AssetOperation;
      payload: string;
      sessionId: string | null;
      fileRef: string | null;
    }
  | { kind: 'error'; message: string };
