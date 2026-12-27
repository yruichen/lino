// The window's commands, as Quick Open lists them and `--show` runs them by id: which the
// shown document offers, and what each one does.
import type { Command } from './palette.ts';
import {
  compileLatex,
  isBibliography,
  isLatex,
  showInPdf,
  toggleLog,
  togglePreview,
  isTable,
  isText,
} from './preview.ts';
import {
  addByIdentifier,
  addFiles,
  addFolder,
  exportBibliography,
  findInLibrary,
  importBibliography,
  newCollection,
} from './library.ts';
import { pictureActions, pictureCommand, pictureShown } from './picture.ts';
import { lino, post, state } from './state.ts';
import { t } from './i18n.ts';
import { csvCommands } from './context.ts';
import {
  addPaper,
  canAddPaper,
  highlightSelection,
  noteFocused,
  noteShown,
  readPaperAloud,
  readingCommand,
  readingShown,
  readingStatus,
  setReadingStatus,
  toggleBookmark,
} from './reading.ts';
import { findInFolder, setPage, toggleSidebar } from './presentation.ts';
import { showInspector, toggleInspector } from './inspector.ts';
import { exportable, showExport } from './export-dialog.ts';
import { newSnippet } from './settings/snippets.ts';
import { pauseReading, readingAloud, readingPaused, speechAvailable, stopReading } from './reading-speech.ts';

/** What commands open over the page, which belong to the page that runs them. */
export interface CommandActions {
  quickOpen(): void;
  settings(page?: string): void;
}

export const editorCommand = (id: string) => () => void lino()?.command(id);
const hostCommand = (id: string) => () => post({ kind: 'menu', id });
const libraryCommand = (view: string) => () => post({ kind: 'open-library', view });
// Zoom and Find act on the pane with the keyboard: the editor, or a PDF being read. A
// picture only zooms, and Find in the Papers tab searches its list.
export const zoomPane = (id: string) => {
  if (state.library) return id === 'find' ? findInLibrary() : undefined;
  if (pictureShown()) return pictureCommand(id);
  if (readingShown() && !noteFocused()) readingCommand(id);
  else editorCommand(id)();
};
const zoomCommand = (id: string) => () => zoomPane(id);
// A document's kind decides its tools: Markdown formats and previews in place; LaTeX stays
// source and compiles to the PDF beside it; a bibliography is a library over its source;
// a PDF is read, never edited, and its Markdown note beside it takes Markdown's tools; a
// CSV or TSV file is a table over its source; a picture is only looked at; any other text
// file is plain source with the shared tools alone.
// None offers another's commands.
export const documentKind = () =>
  readingShown()
    ? 'reading'
    : pictureShown()
      ? 'picture'
      : isLatex()
        ? 'latex'
        : isBibliography()
          ? 'bibliography'
          : isTable()
            ? 'table'
            : isText()
              ? 'text'
              : 'markdown';
/** Commands that act on an editor document, which a reading tab has only with its note. */
const editing = new Set([
  'save',
  'save-as',
  'find',
  'replace',
  'goto-line',
  'undo',
  'redo',
  'sort-lines',
  'sort-lines-descending',
  'reverse-lines',
  'unique-lines',
  'join-lines',
  'trim-whitespace',
  'uppercase',
  'lowercase',
  'title-case',
  'select-next-occurrence',
  'select-all-occurrences',
  'add-cursor-above',
  'add-cursor-below',
  'split-selection-lines',
  'paste-plain',
]);
/** What the Papers tab offers: with no document, only what opens, finds or sets something. */
const inLibrary = new Set([
  'new',
  'open',
  'open-folder',
  'quick-open',
  'settings',
  'toggle-sidebar',
  'show-files',
  'find-in-folder',
  'show-library',
  'show-highlights',
  'show-flashcards-due',
  'find',
]);
/** What a picture has no use for, besides what edits. */
const notForPictures = new Set(['show-outline', 'toggle-inspector', 'snippet-settings']);
export const commands = (actions: CommandActions): Command[] =>
  everyCommand(actions).filter(command => {
    if (state.library) return command.mode === 'papers' || inLibrary.has(command.id);
    const kind = documentKind();
    const note = kind === 'reading' && noteShown();
    if (command.mode && command.mode !== kind && !(note && command.mode === 'markdown')) return false;
    if (kind === 'picture' && notForPictures.has(command.id)) return false;
    return !((kind === 'picture' || (kind === 'reading' && !note)) && editing.has(command.id));
  });
const everyCommand = (actions: CommandActions): Command[] => [
  { id: 'new', title: t('menu.new', 'New Document'), shortcut: '⌘N', run: hostCommand('new') },
  { id: 'open', title: t('menu.open', 'Open…'), shortcut: '⌘O', run: hostCommand('open') },
  {
    id: 'open-folder',
    title: t('workspace.openFolder', 'Open Folder…'),
    shortcut: '⇧⌘O',
    run: hostCommand('open-folder'),
  },
  { id: 'save', title: t('menu.save', 'Save'), shortcut: '⌘S', run: hostCommand('save') },
  { id: 'save-as', title: t('menu.saveAs', 'Save As…'), shortcut: '⇧⌘S', run: hostCommand('save-as') },
  { id: 'quick-open', title: t('workspace.quick', 'Quick Open'), shortcut: '⌘P', run: () => actions.quickOpen() },
  { id: 'settings', title: t('menu.settings', 'Settings'), shortcut: '⌘,', run: () => actions.settings() },
  {
    id: 'toggle-sidebar',
    title: t('navigation.toggleSidebar', 'Toggle Sidebar'),
    shortcut: '⌘\\',
    run: () => toggleSidebar(),
  },
  { id: 'show-files', title: t('navigation.files', 'Show Files'), run: () => setPage('files') },
  { id: 'show-outline', title: t('writing.outline', 'Show Outline'), run: () => showInspector('outline') },
  {
    id: 'show-review',
    title: t('inspector.showReview', 'Show Suggestions and Comments'),
    mode: 'markdown',
    run: () => showInspector('review'),
  },
  {
    id: 'toggle-inspector',
    title: t('navigation.toggleInspector', 'Toggle Inspector'),
    shortcut: '⌥⌘I',
    run: toggleInspector,
  },
  { id: 'show-library', title: t('library.show', 'Show Papers'), run: libraryCommand('all') },
  { id: 'show-highlights', title: t('library.showHighlights', 'Show Highlights'), run: libraryCommand('highlights') },
  { id: 'show-flashcards-due', title: t('library.showReview', 'Show Flashcards Due'), run: libraryCommand('review') },
  // In a PDF's tab, Find searches the PDF unless the keyboard is in its note.
  { id: 'find', title: t('menu.find', 'Find'), shortcut: '⌘F', run: zoomCommand('find') },
  { id: 'replace', title: t('menu.replace', 'Find and Replace'), run: editorCommand('replace') },
  { id: 'goto-line', title: t('menu.goToLine', 'Go to Line…'), shortcut: '⌥⌘G', run: editorCommand('goto-line') },
  {
    id: 'find-in-folder',
    title: t('search.findInFolder', 'Find in Folder…'),
    shortcut: '⇧⌘F',
    run: () => findInFolder(),
  },
  {
    id: 'copy-rich-text',
    title: t('menu.copyRichText', 'Copy as Rich Text'),
    shortcut: '⌥⌘C',
    mode: 'markdown',
    run: editorCommand('copy-rich-text'),
  },
  {
    id: 'select-next-occurrence',
    title: t('menu.selectNextOccurrence', 'Select Next Occurrence'),
    shortcut: '⌘D',
    run: editorCommand('select-next-occurrence'),
  },
  {
    id: 'select-all-occurrences',
    title: t('menu.selectAllOccurrences', 'Select All Occurrences'),
    shortcut: '⇧⌘D',
    run: editorCommand('select-all-occurrences'),
  },
  {
    id: 'add-cursor-above',
    title: t('menu.addCursorAbove', 'Add Cursor Above'),
    shortcut: '⌥⌘↑',
    run: editorCommand('add-cursor-above'),
  },
  {
    id: 'add-cursor-below',
    title: t('menu.addCursorBelow', 'Add Cursor Below'),
    shortcut: '⌥⌘↓',
    run: editorCommand('add-cursor-below'),
  },
  {
    id: 'split-selection-lines',
    title: t('menu.splitSelectionLines', 'Split into Lines'),
    run: editorCommand('split-selection-lines'),
  },
  {
    id: 'paste-plain',
    title: t('menu.pastePlain', 'Paste as Plain Text'),
    shortcut: '⌥⇧⌘V',
    run: hostCommand('paste-plain'),
  },
  { id: 'undo', title: t('menu.undo', 'Undo'), shortcut: '⌘Z', run: editorCommand('undo') },
  { id: 'redo', title: t('menu.redo', 'Redo'), shortcut: '⇧⌘Z', run: editorCommand('redo') },
  { id: 'sort-lines', title: t('text.sortLines', 'Sort Lines'), run: editorCommand('sort-lines') },
  {
    id: 'sort-lines-descending',
    title: t('text.sortLinesDescending', 'Sort Lines Descending'),
    run: editorCommand('sort-lines-descending'),
  },
  { id: 'reverse-lines', title: t('text.reverseLines', 'Reverse Lines'), run: editorCommand('reverse-lines') },
  { id: 'unique-lines', title: t('text.uniqueLines', 'Remove Duplicate Lines'), run: editorCommand('unique-lines') },
  { id: 'join-lines', title: t('text.joinLines', 'Join Lines'), run: editorCommand('join-lines') },
  {
    id: 'trim-whitespace',
    title: t('text.trimWhitespace', 'Trim Trailing Whitespace'),
    run: editorCommand('trim-whitespace'),
  },
  { id: 'uppercase', title: t('text.uppercase', 'Make Uppercase'), run: editorCommand('uppercase') },
  { id: 'lowercase', title: t('text.lowercase', 'Make Lowercase'), run: editorCommand('lowercase') },
  { id: 'title-case', title: t('text.titleCase', 'Capitalize Words'), run: editorCommand('title-case') },
  { id: 'zoom-in', title: t('writing.zoomIn', 'Zoom In'), shortcut: '⌘=', run: zoomCommand('zoom-in') },
  { id: 'zoom-out', title: t('writing.zoomOut', 'Zoom Out'), shortcut: '⌘-', run: zoomCommand('zoom-out') },
  { id: 'zoom-reset', title: t('writing.zoomReset', 'Actual Size'), shortcut: '⌘0', run: zoomCommand('zoom-reset') },
  {
    id: 'bookmark-page',
    title: t('reading.bookmarkPage', 'Bookmark This Page'),
    shortcut: '⌘D',
    mode: 'reading',
    run: toggleBookmark,
  },
  {
    id: 'highlight-selection',
    title: t('reading.highlightTitle', 'Highlight and quote in the note'),
    shortcut: '⌃⌘H',
    mode: 'reading',
    run: () => void highlightSelection(),
  },
  {
    id: 'open-note',
    title: t('reading.toggleNoteCommand', 'Show or Hide Note'),
    mode: 'reading',
    run: () => post({ kind: 'open-note' }),
  },
  ...paperCommands(),
  ...pictureActions().map(({ id, label, run }) => ({ id, title: label, mode: 'picture' as const, run })),
  ...readingListCommands(),
  ...readAloudCommands(),
  ...latexCommands(actions),
  {
    id: 'toggle-library',
    title: t('bibliography.toggle', 'Show References or Source'),
    shortcut: '⌘/',
    mode: 'bibliography',
    run: editorCommand('toggle-source'),
  },
  {
    id: 'toggle-table',
    title: t('csv.toggle', 'Show Table or Source'),
    shortcut: '⌘/',
    mode: 'table',
    run: editorCommand('toggle-source'),
  },
  ...csvCommands.map(([id, key, title]) => ({
    id,
    title: t(key, title),
    mode: 'table' as const,
    run: editorCommand(id),
  })),
  {
    id: 'add-by-doi',
    title: t('bibliography.addByDoi', 'Add Entry by DOI or arXiv…'),
    mode: 'bibliography',
    run: editorCommand('add-by-doi'),
  },
  ...markdownCommands().map(command => ({ ...command, mode: 'markdown' as const })),
  ...(['markdown', 'latex'] as const).map(mode => ({
    id: 'save-snippet',
    title: t('settings.saveSnippet', 'Save Selection as Snippet…'),
    mode,
    run: () => {
      newSnippet();
      actions.settings('snippets');
    },
  })),
  {
    id: 'snippet-settings',
    title: t('settings.editSnippets', 'Edit Snippets…'),
    run: () => actions.settings('snippets'),
  },
];
/** What puts papers in the library: from the PDF being read, or in the Papers tab. */
const paperCommands = (): Command[] => [
  ...(canAddPaper()
    ? [{ id: 'add-paper', title: t('library.addPaper', 'Add to Library'), mode: 'reading' as const, run: addPaper }]
    : []),
  { id: 'add-pdfs', title: t('library.addPdfs', 'Add PDFs…'), mode: 'papers', run: addFiles },
  { id: 'add-folder', title: t('library.addFolder', 'Add PDFs in a Folder…'), mode: 'papers', run: addFolder },
  {
    id: 'add-by-identifier',
    title: t('library.addIdentifier', 'Add by DOI or arXiv…'),
    mode: 'papers',
    run: addByIdentifier,
  },
  {
    id: 'import-bibliography',
    title: t('library.importBib', 'Import .bib File…'),
    mode: 'papers',
    run: importBibliography,
  },
  {
    id: 'export-bibliography',
    title: t('library.exportBib', 'Export .bib File…'),
    mode: 'papers',
    run: () => exportBibliography(),
  },
  { id: 'new-collection', title: t('library.newCollection', 'New Collection…'), mode: 'papers', run: newCollection },
];
/** The paper being read on the reading list: each offered only when it changes something. */
const readingListCommands = (): Command[] => {
  if (!readingShown()) return [];
  const status = readingStatus();
  const offered: Command[] = [];
  if (status !== 'to-read')
    offered.push({
      id: 'reading-list-add',
      title: t('reading.addToList', 'Add to Reading List'),
      mode: 'reading',
      run: () => setReadingStatus('to-read'),
    });
  if (status !== 'finished')
    offered.push({
      id: 'reading-finished',
      title: t('reading.markFinished', 'Mark as Finished'),
      mode: 'reading',
      run: () => setReadingStatus('finished'),
    });
  if (status)
    offered.push({
      id: 'reading-list-remove',
      title: t('reading.removeFromList', 'Remove from Reading List'),
      mode: 'reading',
      run: () => setReadingStatus(null),
    });
  return offered;
};
const latexCommands = (actions: CommandActions): Command[] => [
  { id: 'compile', title: t('latex.compile', 'Compile LaTeX'), shortcut: '⌘B', mode: 'latex', run: compileLatex },
  { id: 'toggle-preview', title: t('latex.togglePreview', 'Show or Hide PDF'), mode: 'latex', run: togglePreview },
  {
    id: 'toggle-document',
    title: t('latex.toggleDocument', 'Show Document or Source'),
    shortcut: '⌥⌘/',
    mode: 'latex',
    run: editorCommand('toggle-source'),
  },
  { id: 'show-in-pdf', title: t('latex.showInPdf', 'Show Line in PDF'), shortcut: '⌘J', mode: 'latex', run: showInPdf },
  { id: 'compile-log', title: t('latex.toggleLog', 'Show or Hide Compile Log'), mode: 'latex', run: toggleLog },
  {
    id: 'latex-toggle-star',
    title: t('latex.toggleStar', 'Toggle Starred Environment'),
    mode: 'latex',
    run: editorCommand('latex-toggle-star'),
  },
  {
    id: 'latex-select-environment',
    title: t('latex.selectEnvironment', 'Select Environment'),
    mode: 'latex',
    run: editorCommand('latex-select-environment'),
  },
  {
    id: 'latex-settings',
    title: t('latex.settingsCommand', 'LaTeX Settings…'),
    mode: 'latex',
    run: () => actions.settings('latex'),
  },
  { id: 'export-pdf', title: t('latex.savePdf', 'Save PDF…'), mode: 'latex', run: hostCommand('export-pdf') },
  {
    id: 'insert-snippet',
    title: t('format.insertSnippet', 'Insert Snippet…'),
    mode: 'latex',
    run: editorCommand('insert-snippet'),
  },
];
// The system's voice reads Markdown prose; a web view without one offers neither command.
const speech = (): Command[] =>
  typeof speechSynthesis === 'undefined'
    ? []
    : [
        { id: 'read-aloud', title: t('menu.readAloud', 'Read Aloud'), run: editorCommand('read-aloud') },
        { id: 'stop-reading', title: t('menu.stopReading', 'Stop Reading Aloud'), run: editorCommand('stop-reading') },
      ];
const markdownCommands = (): Command[] => [
  ...speech(),
  {
    id: 'toggle-source',
    title: t('menu.toggleSource', 'Toggle Source Mode'),
    shortcut: '⌘/',
    run: editorCommand('toggle-source'),
  },
  { id: 'bold', title: t('format.bold', 'Bold'), shortcut: '⌘B', run: editorCommand('bold') },
  { id: 'italic', title: t('format.italic', 'Italic'), run: editorCommand('italic') },
  { id: 'strikethrough', title: t('format.strikethrough', 'Strikethrough'), run: editorCommand('strikethrough') },
  { id: 'highlight', title: t('format.highlight', 'Highlight'), run: editorCommand('highlight') },
  { id: 'inline-code', title: t('format.inlineCode', 'Inline Code'), run: editorCommand('inline-code') },
  { id: 'link', title: t('format.link', 'Link'), run: editorCommand('link') },
  // Linux has no menu bar: what the Format and Review menus hold elsewhere is here too.
  {
    id: 'superscript',
    title: t('format.superscript', 'Superscript'),
    shortcut: '⌃⌘=',
    run: editorCommand('superscript'),
  },
  { id: 'subscript', title: t('format.subscript', 'Subscript'), shortcut: '⌃⌘-', run: editorCommand('subscript') },
  {
    id: 'math-inline',
    title: t('format.mathInline', 'Inline Formula'),
    shortcut: '⌃⌘M',
    run: editorCommand('math-inline'),
  },
  ...[1, 2, 3, 4, 5, 6].map(level => ({
    id: `heading-${level}`,
    title: t('format.headingLevel', `Heading ${level}`, level),
    run: editorCommand(`heading-${level}`),
  })),
  { id: 'paragraph', title: t('format.paragraph', 'Paragraph'), run: editorCommand('paragraph') },
  { id: 'bullet-list', title: t('format.bulletList', 'Bulleted List'), run: editorCommand('bullet-list') },
  { id: 'ordered-list', title: t('format.orderedList', 'Numbered List'), run: editorCommand('ordered-list') },
  { id: 'task-list', title: t('format.taskList', 'Task List'), run: editorCommand('task-list') },
  {
    id: 'toggle-task',
    title: t('format.toggleTask', 'Toggle Task Completion'),
    shortcut: '⇧⌘L',
    run: editorCommand('toggle-task'),
  },
  { id: 'indent', title: t('format.indent', 'Increase Indent'), shortcut: '⌘]', run: editorCommand('indent') },
  { id: 'outdent', title: t('format.outdent', 'Decrease Indent'), shortcut: '⌘[', run: editorCommand('outdent') },
  { id: 'blockquote', title: t('format.blockquote', 'Quote'), run: editorCommand('blockquote') },
  { id: 'code-block', title: t('format.codeBlock', 'Code Block'), run: editorCommand('code-block') },
  { id: 'insert-table', title: t('format.insertTable', 'Insert Table'), run: editorCommand('insert-table') },
  { id: 'math-block', title: t('format.mathBlock', 'Math Block'), run: editorCommand('math-block') },
  { id: 'insert-diagram', title: t('format.diagram', 'Diagram'), run: editorCommand('insert-diagram') },
  {
    id: 'image-import',
    title: t('format.imageImport', 'Import Image File…'),
    shortcut: '⇧⌘I',
    run: editorCommand('image-import'),
  },
  { id: 'horizontal-rule', title: t('format.rule', 'Horizontal Rule'), run: editorCommand('horizontal-rule') },
  { id: 'insert-footnote', title: t('format.footnote', 'Footnote'), run: editorCommand('insert-footnote') },
  { id: 'insert-toc', title: t('format.toc', 'Table of Contents'), run: editorCommand('insert-toc') },
  { id: 'insert-callout', title: t('format.callout', 'Callout'), run: editorCommand('insert-callout') },
  { id: 'insert-snippet', title: t('format.insertSnippet', 'Insert Snippet…'), run: editorCommand('insert-snippet') },
  { id: 'insert-frontmatter', title: t('format.metadata', 'Front Matter'), run: editorCommand('insert-frontmatter') },
  {
    id: 'review-flashcards',
    title: t('writing.reviewFlashcards', 'Review Flashcards'),
    run: editorCommand('review-flashcards'),
  },
  // Review: suggestions and comments written as review marks.
  {
    id: 'suggest-edits',
    title: t('review.suggest', 'Suggest Edits'),
    shortcut: '⇧⌘E',
    mode: 'markdown',
    run: editorCommand('suggest-edits'),
  },
  {
    id: 'add-comment',
    title: t('review.addComment', 'Add Comment'),
    shortcut: '⇧⌘C',
    mode: 'markdown',
    run: editorCommand('add-comment'),
  },
  {
    id: 'accept-change',
    title: t('review.acceptChange', 'Accept Change'),
    mode: 'markdown',
    run: editorCommand('accept-change'),
  },
  {
    id: 'reject-change',
    title: t('review.rejectChange', 'Reject Change'),
    mode: 'markdown',
    run: editorCommand('reject-change'),
  },
  {
    id: 'next-change',
    title: t('review.nextChange', 'Next Change'),
    mode: 'markdown',
    run: editorCommand('next-change'),
  },
  {
    id: 'previous-change',
    title: t('review.previousChange', 'Previous Change'),
    mode: 'markdown',
    run: editorCommand('previous-change'),
  },
  {
    id: 'accept-all-changes',
    title: t('review.acceptAll', 'Accept All Suggestions'),
    mode: 'markdown',
    run: editorCommand('accept-all-changes'),
  },
  {
    id: 'reject-all-changes',
    title: t('review.rejectAll', 'Reject All Suggestions'),
    mode: 'markdown',
    run: editorCommand('reject-all-changes'),
  },
  // Sections: fold a long draft down to its outline.
  {
    id: 'toggle-fold',
    title: t('sections.toggleFold', 'Fold or Unfold Section'),
    mode: 'markdown',
    run: editorCommand('toggle-fold'),
  },
  {
    id: 'fold-all',
    title: t('sections.foldAll', 'Fold All Sections'),
    mode: 'markdown',
    run: editorCommand('fold-all'),
  },
  {
    id: 'unfold-all',
    title: t('sections.unfoldAll', 'Unfold All Sections'),
    mode: 'markdown',
    run: editorCommand('unfold-all'),
  },
  {
    id: 'move-section-up',
    title: t('sections.moveUp', 'Move Section Up'),
    mode: 'markdown',
    run: editorCommand('move-section-up'),
  },
  {
    id: 'move-section-down',
    title: t('sections.moveDown', 'Move Section Down'),
    mode: 'markdown',
    run: editorCommand('move-section-down'),
  },
  {
    id: 'promote-section',
    title: t('sections.promote', 'Promote Section'),
    mode: 'markdown',
    run: editorCommand('promote-section'),
  },
  {
    id: 'demote-section',
    title: t('sections.demote', 'Demote Section'),
    mode: 'markdown',
    run: editorCommand('demote-section'),
  },
  {
    id: 'template-essay',
    title: t('templates.palette', 'Start from Template: %@', t('templates.essay', 'Essay')),
    run: editorCommand('template-essay'),
  },
  {
    id: 'template-paper',
    title: t('templates.palette', 'Start from Template: %@', t('templates.paper', 'Paper')),
    run: editorCommand('template-paper'),
  },
  {
    id: 'template-reading',
    title: t('templates.palette', 'Start from Template: %@', t('templates.reading', 'Reading notes')),
    run: editorCommand('template-reading'),
  },
  {
    id: 'template-lecture',
    title: t('templates.palette', 'Start from Template: %@', t('templates.lecture', 'Lecture notes')),
    run: editorCommand('template-lecture'),
  },
  {
    id: 'template-meeting',
    title: t('templates.palette', 'Start from Template: %@', t('templates.meeting', 'Meeting notes')),
    run: editorCommand('template-meeting'),
  },
  {
    id: 'template-journal',
    title: t('templates.palette', 'Start from Template: %@', t('templates.journal', 'Journal')),
    run: editorCommand('template-journal'),
  },
  {
    id: 'cloze-deletion',
    title: t('writing.cloze', 'Cloze Deletion'),
    shortcut: '⌥⌘B',
    run: editorCommand('cloze-deletion'),
  },
  { id: 'focus-mode', title: t('writing.focus', 'Focus Mode'), run: editorCommand('focus-mode') },
  { id: 'typewriter-mode', title: t('writing.typewriter', 'Typewriter Mode'), run: editorCommand('typewriter-mode') },
  {
    id: 'check-writing',
    title: t('writing.check', 'Check Writing'),
    mode: 'markdown',
    run: editorCommand('check-writing'),
  },
  {
    id: 'next-suggestion',
    title: t('check.next', 'Next Writing Suggestion'),
    mode: 'markdown',
    run: editorCommand('next-suggestion'),
  },
  {
    id: 'previous-suggestion',
    title: t('check.previous', 'Previous Writing Suggestion'),
    mode: 'markdown',
    run: editorCommand('previous-suggestion'),
  },
  {
    id: 'show-changes',
    title: t('compare.show', 'Show Changes Since Saved'),
    mode: 'markdown',
    run: editorCommand('show-changes'),
  },
  {
    id: 'next-unsaved-change',
    title: t('compare.next', 'Next Change Since Saved'),
    mode: 'markdown',
    run: editorCommand('next-unsaved-change'),
  },
  {
    id: 'previous-unsaved-change',
    title: t('compare.previous', 'Previous Change Since Saved'),
    mode: 'markdown',
    run: editorCommand('previous-unsaved-change'),
  },
  {
    id: 'version-history',
    title: t('history.menu', 'Version History…'),
    mode: 'markdown',
    run: editorCommand('version-history'),
  },
  ...(exportable() ? [{ id: 'export', title: t('export.menu', 'Export…'), shortcut: '⌥⌘E', run: showExport }] : []),
  { id: 'export-html', title: t('export.html', 'Export HTML…'), run: hostCommand('export-html') },
  { id: 'export-docx', title: t('export.docx', 'Export Word Document…'), run: hostCommand('export-docx') },
  { id: 'export-slides', title: t('export.slides', 'Export Slides…'), run: hostCommand('export-slides') },
  { id: 'export-epub', title: t('export.epub', 'Export EPUB…'), run: hostCommand('export-epub') },
  { id: 'export-pdf', title: t('export.pdf', 'Export PDF…'), run: hostCommand('export-pdf') },
  { id: 'export-latex', title: t('export.latex', 'Export LaTeX…'), run: hostCommand('export-latex') },
  { id: 'print', title: t('export.print', 'Print…'), shortcut: '⌥⌘P', run: hostCommand('print') },
];

/** Read Aloud in the PDF reader, where the system has a voice: each offered when it applies. */
const readAloudCommands = (): Command[] => {
  if (!readingShown() || !speechAvailable()) return [];
  if (!readingAloud())
    return [
      {
        id: 'pdf-read-aloud',
        title: t('reading.readAloud', 'Read Aloud'),
        mode: 'reading',
        run: () => void readPaperAloud(),
      },
    ];
  return [
    {
      id: 'pdf-pause-reading',
      title: readingPaused()
        ? t('reading.resumeReading', 'Resume Reading Aloud')
        : t('reading.pauseReading', 'Pause Reading Aloud'),
      mode: 'reading',
      run: pauseReading,
    },
    {
      id: 'pdf-stop-reading',
      title: t('reading.stopReading', 'Stop Reading Aloud'),
      mode: 'reading',
      run: stopReading,
    },
  ];
};
