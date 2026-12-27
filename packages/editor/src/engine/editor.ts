import { Compartment, EditorSelection, EditorState, Prec, Text } from '@codemirror/state';
import {
  defaultKeymap,
  history,
  historyKeymap,
  redo,
  redoDepth,
  undo,
  undoDepth,
  indentMore,
  indentLess,
} from '@codemirror/commands';
import {
  markdown,
  markdownLanguage,
  markdownKeymap,
  insertNewlineContinueMarkupCommand,
} from '@codemirror/lang-markdown';
import { indentUnit } from '@codemirror/language';
import { EditorView, drawSelection, highlightActiveLine, keymap } from '@codemirror/view';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import {
  codeCommands,
  mediaCommands,
  referenceCommands,
  textCommands,
  reviewCommands,
  type ReviewCommand,
  sectionCommands,
  type SectionCommand,
  selectionCommands,
  markdownShortcuts,
  type TextCommand,
  type ReferenceCommand,
  type MediaCommand,
  type CodeCommand,
  type SelectionCommand,
  type EditorCommand,
  type EditorHostEvent,
  type EditorStatus,
} from '@lino/protocol/editor-host';
import type { AssetPort } from '@lino/protocol/assets';
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { SaveTarget } from '@lino/protocol/generated/SaveTarget';
import type { SaveTicket } from '@lino/protocol/generated/SaveTicket';
import { sourceDocument } from '../transactions/line-endings.ts';
import {
  changeComposition,
  changeMode,
  compositionState,
  modeState,
  type EditorMode,
} from '../features/source-mode/state.ts';
import { htmlBlockPresentation, markdownPresentation } from '../features/markdown/presentation.ts';
import { blockSpacing, keepBlankLines } from '../features/markdown/spacing.ts';
import { applyFormat, formatCommands, type FormatCommand } from '../features/markdown/commands.ts';
import { tableNavigation, tableView } from '../features/tables/view.ts';
import { runTableCommand, tableCommands, tableControls, type TableCommand } from '../features/tables/commands.ts';
import { restoreCellFocus, tableCellFocus } from '../features/tables/state.ts';
import { documentSearch } from '../features/search/panel.ts';
import { runSearchCommand } from '../features/search/commands.ts';
import { replacementVisible } from '../features/search/commands.ts';
import { nativeSearchUI, searchProjection } from '../features/search/state.ts';
import { SearchQuery, getSearchQuery, setSearchQuery } from '@codemirror/search';
import { goToLine, lineNavigation } from '../features/navigation/line.ts';
import { flashcardReview, reviewFlashcards } from '../features/flashcards/review.ts';
import { clozeKeymap, insertCloze } from '../features/flashcards/cloze.ts';
import '../controls/panels.css';
import '../features/flashcards/flashcards.css';
import { historyPanel, openVersionHistory } from '../features/compare/history.ts';
import { multipleSelections, runSelectionCommand } from '../features/selection/cursors.ts';
import { readAloud, stopReading, toggleReading } from '../features/speech/view.ts';
import { chooseSnippet, markdownSnippetExtension, userSnippets } from '../features/snippets/snippets.ts';
import { editorLocalization } from '../localization/editor.ts';
import { currentLocale, t } from '../localization/index.ts';
import { runTextCommand } from '../features/text/transform.ts';
import {
  changeCount,
  compareExtension,
  setBaseline,
  showChanges,
  stepChange,
  toggleShowChanges,
} from '../features/compare/compare.ts';
import { editorTheme, preferredAppearance, themePreferences } from '../themes/editor.ts';
import { bodyFont, codeFont, selectedTheme } from '../themes/catalog.ts';
import { codeLanguageForMarkdown } from '../features/code/languages.ts';
import { codeBlockAt, selectedCodeLines } from '../features/code/model.ts';
import { codeControls, runCodeCommand, setCodeClipboard, type WriteClipboard } from '../features/code/controls.ts';
import { codeOptions, changeCodeOptions } from '../features/code/state.ts';
import { codePresentation } from '../features/code/view.ts';
import { statistics } from '../features/analysis/model.ts';
import { nativeAnalysisView } from '../features/analysis/native.ts';
import { nativeAnalysisUI, analysisEmitter } from '../features/analysis/capabilities.ts';
import { documentAnalysis } from '../features/analysis/view.ts';
import { writingCommand, writingOptions, changeWriting, type WritingOptions } from '../features/writing/state.ts';
import {
  setWritingCheck,
  stepSuggestion,
  suggestionCount,
  toggleWritingCheck,
  writingCheck,
  writingCheckExtension,
} from '../features/check/check.ts';
import { writingPresentation } from '../features/writing/view.ts';
import { smartPunctuationExtension } from '../features/writing/punctuation.ts';
import { zoomLayout } from '../features/writing/zoom.ts';
import { mathSyntax } from '../features/media/syntax.ts';
import { mathCompletion } from '../features/media/math-completion.ts';
import { slashCommands } from '../features/markdown/slash-commands.ts';
import { pasteLink } from '../features/markdown/paste-link.ts';
import { imageSizes, importAnchor, mediaContextChanged, setMediaHost } from '../features/media/state.ts';
import { mediaPresentation } from '../features/media/view.ts';
import { mediaControls, runMediaCommand } from '../features/media/controls.ts';
import { settleImports, prepareImageDrop, commitImageDrop, cancelImageDrop } from '../features/media/commands.ts';
import { referenceSyntax } from '../features/references/syntax.ts';
import { reviewSyntax } from '../features/review/syntax.ts';
import { citationSyntax } from '../features/citations/syntax.ts';
import { citationExtension, citationInsertion } from '../features/citations/citations.ts';
import { crossrefSyntax } from '../features/crossrefs/syntax.ts';
import { crossrefExtension } from '../features/crossrefs/crossrefs.ts';
import { referenceIndex } from '../features/references/model.ts';
import { referenceControls } from '../features/references/state.ts';
import { referencePanels, runReferenceCommand } from '../features/references/controls.ts';
import { openLink } from '../features/references/commands.ts';
import { referencePresentation, referenceInteraction } from '../features/references/view.ts';
import { noteCompletion } from '../features/references/notes.ts';
import { taskPresentation, toggleTasks } from '../features/markdown/tasks.ts';
import {
  runTemplateCommand,
  templateCommands,
  templateExtension,
  type TemplateCommand,
} from '../features/templates/templates.ts';
import { notices } from '../features/notice/notice.ts';
import { localImageSources } from '../features/media/resources.ts';
import { contextualViewport } from '../controls/contextual.ts';
import { selectionToolbar } from '../controls/selection-toolbar.ts';
import { reviewControls, runReviewCommand } from '../features/review/controls.ts';
import { suggesting } from '../features/review/suggest.ts';
import { runSectionCommand, sectionFolding } from '../features/sections/fold.ts';
import { runStructureCommand, sectionStructure, type StructureCommand } from '../features/sections/structure.ts';
import { htmlHasText, htmlToMarkdown } from '../features/markdown/paste.ts';
import { copyRichText, richCopyHint, setRichClipboard } from '../features/markdown/rich-copy.ts';
import { guardTextBlocks } from '../features/markdown/selection.ts';
import { componentMenus } from '../controls/components.ts';
import { pointerPresentation } from '../controls/pointer.ts';
import { textSelection } from '../view/selection/text-selection.ts';
import '../controls/contextual.css';
import '../styles/motion.css';
import '../features/references/references.css';
import '../features/citations/citations.css';
import '../features/crossrefs/crossrefs.css';
import '../features/media/media.css';
import '../features/analysis/analysis.css';
import '../features/code/code.css';
import '../features/search/search.css';
import '../features/speech/speech.css';
import '../features/tables/tables.css';
import '../features/navigation/navigation.css';
import '../features/compare/history.css';

// Enter on an empty continued item exits its list level. The library default
// instead expands a two-item tight list by inserting an extra blank line.
const continuingMarkdownKeymap = markdownKeymap.map(binding =>
  binding.key === 'Enter'
    ? {
        ...binding,
        run: (view: EditorView) =>
          leaveList(view) || leaveQuote(view) || insertNewlineContinueMarkupCommand({ nonTightLists: false })(view),
      }
    : binding,
);

/** Enter on the empty last item of a list that starts at the margin leaves the list with
 * a blank line under it. Without one, the paragraph typed next would belong to the last
 * item: Markdown reads a line right under an item as more of that item, as every other
 * app showing the note (and its export) would. */
function leaveList(view: EditorView): boolean {
  const { state } = view;
  const selection = state.selection.main;
  if (state.selection.ranges.length > 1 || !selection.empty || state.readOnly) return false;
  const line = state.doc.lineAt(selection.head);
  if (selection.head !== line.to || line.number === 1) return false;
  if (!/^(?:[-*+]|\d{1,9}[.)])(?: \[[ xX]\])?[ \t]*$/.test(line.text)) return false;
  if (!state.doc.line(line.number - 1).text.trim()) return false;
  if (line.number < state.doc.lines && /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(state.doc.line(line.number + 1).text))
    return false;
  const lineBreak = state.lineBreak;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: lineBreak },
    selection: { anchor: line.from + lineBreak.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

/** Enter on an empty `>` line that ends a quote or callout at the margin leaves it, the way
 * Enter on an empty list item leaves a list: the bare `>` becomes a blank line, which ends
 * the quote, and the cursor goes to the line under it. Without this the quote went on
 * growing `>` lines until a second empty one, which no writer expects. */
function leaveQuote(view: EditorView): boolean {
  const { state } = view;
  const selection = state.selection.main;
  if (state.selection.ranges.length > 1 || !selection.empty || state.readOnly) return false;
  const line = state.doc.lineAt(selection.head);
  if (selection.head !== line.to || line.number === 1 || !/^>[ \t]*$/.test(line.text)) return false;
  if (!/^>.*\S/.test(state.doc.line(line.number - 1).text)) return false;
  if (line.number < state.doc.lines && /^\s*>/.test(state.doc.line(line.number + 1).text)) return false;
  const lineBreak = state.lineBreak;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: lineBreak },
    selection: { anchor: line.from + lineBreak.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

function acceptsRichText(state: EditorState): boolean {
  try {
    guardTextBlocks(state);
    return true;
  } catch {
    return false;
  }
}

export class MarkdownEditor {
  readonly view: EditorView;
  continueOutline(): void {
    this.view.plugin(nativeAnalysisView)?.resume();
  }
  acceptsHeading(from: number, token: string): boolean {
    return (
      Number.isInteger(from) &&
      from >= 0 &&
      from <= this.view.state.doc.length &&
      !this.composing() &&
      this.view.plugin(nativeAnalysisView)?.token === token
    );
  }

  private readonly source;
  private pendingMode: EditorMode | undefined;
  private disposed = false;
  private compositionGeneration = 0;
  private readonly writable = new Compartment();
  private frozen = false;
  private documentReadOnly = false;
  private readonly preferences = new Compartment();
  private preferenceGeneration = 0;
  private openingView: Pick<EditorPreferences, 'focus_mode' | 'typewriter_mode' | 'writing_check'> | undefined;
  private baselineText: string | null | undefined;
  private nativeOutlineSequence = 0n;
  private nativeQuerySequence = 0n;
  private readonly emit: (event: EditorHostEvent) => void;
  private readonly onChange: (docChanged: boolean) => void;
  private readonly assets: AssetPort | undefined;
  constructor(
    parent: HTMLElement,
    raw: string,
    emit: (event: EditorHostEvent) => void,
    onChange: (docChanged: boolean) => void = () => {},
    writeClipboard?: WriteClipboard,
    assets?: AssetPort,
    capabilities: { nativeSearch?: boolean; nativeAnalysis?: boolean } = {},
  ) {
    this.emit = emit;
    this.onChange = onChange;
    this.assets = assets;
    this.source = sourceDocument(raw);
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: this.source.doc,
        extensions: [
          this.writable.of(EditorState.readOnly.of(false)),
          this.source.extension,
          history(),
          Prec.highest(
            keymap.of(
              markdownShortcuts.map(shortcut => ({
                key: [
                  ...shortcut.modifiers.map(
                    modifier => ({ command: 'Mod', shift: 'Shift', option: 'Alt', control: 'Ctrl' })[modifier],
                  ),
                  shortcut.key,
                ].join('-'),
                run: view => {
                  const focused = view.dom.ownerDocument.activeElement;
                  if (
                    focused instanceof HTMLElement &&
                    focused !== view.contentDOM &&
                    view.dom.contains(focused) &&
                    focused.matches('input, textarea, select, [contenteditable="true"]')
                  )
                    return false;
                  return this.command(shortcut.command as EditorCommand);
                },
                preventDefault: true,
              })),
            ),
          ),
          keymap.of([
            {
              key: 'Mod-/',
              run: () => {
                this.command('toggle-source');
                return true;
              },
              preventDefault: true,
            },
            {
              key: 'Tab',
              run: view => !!codeBlockAt(view.state) && runCodeCommand(view, 'code-indent'),
              shift: view => !!codeBlockAt(view.state) && runCodeCommand(view, 'code-outdent'),
            },
            ...historyKeymap,
            ...defaultKeymap.filter(binding => binding.key !== 'Mod-/'),
          ]),
          this.preferences.of([
            Prec.high(keymap.of(continuingMarkdownKeymap)),
            EditorView.contentAttributes.of({ spellcheck: 'false' }),
            highlightActiveLine(),
          ]),
          markdown({
            base: markdownLanguage,
            addKeymap: false,
            codeLanguages: codeLanguageForMarkdown,
            extensions: [mathSyntax, referenceSyntax, reviewSyntax, citationSyntax, crossrefSyntax],
          }),
          mathCompletion,
          slashCommands(command => this.command(command)),
          editorTheme(),
          // The caret and selection are drawn: WebKit's own caret is as tall as whatever
          // line box it sits in, and its selection paints a box per inline piece.
          drawSelection(),
          textSelection,
          multipleSelections,
          readAloud,
          markdownSnippetExtension(),
          modeState,
          compositionState,
          pointerPresentation,
          editorLocalization(),
          contextualViewport,
          selectionToolbar,
          documentSearch,
          lineNavigation,
          flashcardReview,
          clozeKeymap,
          richCopyHint,
          tableControls,
          tableView,
          tableNavigation,
          htmlBlockPresentation,
          markdownPresentation,
          blockSpacing,
          codeOptions,
          codeControls,
          codePresentation,
          importAnchor,
          imageSizes,
          mediaControls,
          mediaPresentation,
          writingOptions,
          zoomLayout(),
          capabilities.nativeAnalysis
            ? [statistics, nativeAnalysisUI.of(true), analysisEmitter.of(emit), nativeAnalysisView]
            : documentAnalysis,
          writingPresentation,
          EditorView.lineWrapping,
          referenceIndex,
          referenceControls,
          referencePanels,
          reviewControls,
          sectionFolding,
          sectionStructure,
          referencePresentation,
          referenceInteraction,
          noteCompletion,
          citationExtension,
          crossrefExtension,
          taskPresentation,
          writingCheckExtension,
          compareExtension,
          historyPanel,
          notices,
          templateExtension,
          notices,
          componentMenus.of((context, x, y, imageScale) =>
            this.emit({ kind: 'context-menu', context, x, y, imageScale }),
          ),
          nativeSearchUI.of(!!capabilities.nativeSearch),
          EditorView.updateListener.of(update => {
            this.publish();
            this.onChange(update.docChanged);
          }),
          EditorView.domEventHandlers({
            click: (event, view) => {
              const target = event.target instanceof Element ? event.target : null;
              const link = target?.closest<HTMLElement>('[data-lino-html-link]');
              if (link) {
                event.preventDefault();
                try {
                  return openLink(view, link.dataset.linoHtmlLink ?? '', error =>
                    this.emit({ kind: 'error', message: error instanceof Error ? error.message : String(error) }),
                  );
                } catch (error) {
                  this.emit({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
                  return true;
                }
              }
              const html = target?.closest<HTMLElement>('.ot-html-block, .ot-html-inline');
              const from = html ? Number(html.dataset.htmlFrom) : NaN;
              if (!html || !Number.isInteger(from) || from < 0 || from > view.state.doc.length) return false;
              event.preventDefault();
              view.dispatch({ selection: { anchor: from }, effects: view.scrollSnapshot() });
              view.focus();
              return true;
            },
            keydown: (event, view) => {
              if (event.key !== 'Enter' && event.key !== ' ') return false;
              const html =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>('.ot-html-block, .ot-html-inline')
                  : null;
              const from = html ? Number(html.dataset.htmlFrom) : NaN;
              if (!html || !Number.isInteger(from) || from < 0 || from > view.state.doc.length) return false;
              event.preventDefault();
              view.dispatch({ selection: { anchor: from }, effects: view.scrollSnapshot() });
              view.focus();
              return true;
            },
            paste: (event, view) => {
              if (view.state.readOnly || this.composing()) return false;
              if (pasteLink(view, event.clipboardData?.getData('text/plain') ?? '')) {
                event.preventDefault();
                return true;
              }
              const html = event.clipboardData?.getData('text/html') ?? '';
              // Office apps also put a rendered picture of copied text on the clipboard; the text wins.
              const image =
                !htmlHasText(html) &&
                Array.from(event.clipboardData?.items ?? []).some(
                  item => item.kind === 'file' && item.type.startsWith('image/'),
                );
              if (image) {
                event.preventDefault();
                runMediaCommand(view, 'image-paste');
                return true;
              }
              // Source mode and literal blocks (code, math, tables, front matter) take the plain clipboard text.
              if (view.state.field(modeState) === 'source' || !acceptsRichText(view.state)) return false;
              const markdownText = htmlToMarkdown(html);
              if (!markdownText) return false;
              event.preventDefault();
              const selection = view.state.selection.main;
              view.dispatch({
                changes: { from: selection.from, to: selection.to, insert: markdownText },
                userEvent: 'input.paste',
              });
              return true;
            },
            compositionstart: (_event, view) => {
              this.compositionGeneration++;
              view.dispatch({ effects: changeComposition.of(true) });
              return false;
            },
            compositionend: (_event, view) => {
              const generation = this.compositionGeneration;
              // CodeMirror queues its final DOM flush before user handlers.
              // Keep presentation frozen until that flush has consumed input.
              queueMicrotask(() => {
                if (!this.disposed && generation === this.compositionGeneration && !view.composing)
                  view.dispatch({ effects: changeComposition.of(false) });
              });
              return false;
            },
          }),
        ],
      }),
    });
    if (writeClipboard) {
      setCodeClipboard(this.view, writeClipboard);
      setRichClipboard(this.view, (text, html) => writeClipboard(text, html));
    }
    if (assets && writeClipboard) setMediaHost(this.view, { assets, copy: writeClipboard });
    this.publish();
  }
  read(): string {
    return this.source.read(this.view.state);
  }
  search(text: string, sequence?: string): void {
    if (sequence !== undefined) {
      if (!/^\d+$/.test(sequence)) throw new Error(t('editor.unknownCommand'));
      const next = BigInt(sequence);
      if (next <= this.nativeQuerySequence) return;
      this.nativeQuerySequence = next;
    }
    const previous = getSearchQuery(this.view.state);
    this.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...previous, search: text })) });
  }
  setOutlineVisible(visible: boolean, sequence: string): void {
    if (!/^\d+$/.test(sequence)) throw new Error(t('editor.unknownCommand'));
    const next = BigInt(sequence);
    if (next <= this.nativeOutlineSequence) return;
    this.nativeOutlineSequence = next;
    if (this.view.state.field(writingOptions).outline !== visible)
      this.view.dispatch({ effects: changeWriting.of({ outline: visible }) });
  }
  refreshResources(): void {
    this.view.dispatch({ effects: mediaContextChanged.of(null) });
  }
  prepareImageDrop(x: number, y: number): boolean {
    return prepareImageDrop(this.view, x, y);
  }
  cancelImageDrop(): void {
    cancelImageDrop(this.view);
  }
  async commitImageDrop(paths: string[]): Promise<void> {
    await commitImageDrop(this.view, paths);
  }
  async settleResources(): Promise<void> {
    await settleImports(this.view);
  }
  async copySaveImages(ticket: SaveTicket, target: SaveTarget, raw: string): Promise<void> {
    const sources = localImageSources(raw);
    if (sources.length && this.assets) {
      const result = await this.assets.request(
        'copy-save-images',
        JSON.stringify({ ticket_id: ticket.ticket_id, target, sources }),
      );
      if (result !== 'copied') throw new Error(t('media.importCancelled'));
    }
  }
  async applyPreferences(values: EditorPreferences): Promise<void> {
    const generation = ++this.preferenceGeneration;
    await this.settleComposition();
    if (this.disposed || generation !== this.preferenceGeneration) return;
    const theme = selectedTheme(values);
    const size = values.use_theme_font_size ? theme.font_size : values.font_size;
    const height = values.use_theme_line_height ? theme.line_height : values.line_height;
    // The document opens in the preferred mode. Focus, typewriter and the writing check follow later changes
    // to their settings too, but other preference changes keep this document's menu toggles.
    const previous = this.openingView;
    this.openingView = {
      focus_mode: values.focus_mode,
      typewriter_mode: values.typewriter_mode,
      writing_check: values.writing_check,
    };
    const check = previous?.writing_check !== values.writing_check ? [setWritingCheck.of(!!values.writing_check)] : [];
    const writing: Partial<WritingOptions> = {};
    if (previous?.focus_mode !== values.focus_mode) writing.focus = values.focus_mode;
    if (previous?.typewriter_mode !== values.typewriter_mode) writing.typewriter = values.typewriter_mode;
    const mode = !previous && values.open_mode === 'source' ? [changeMode.of('source')] : [];
    this.view.dispatch({
      effects: [
        ...check,
        this.preferences.reconfigure([
          preferredAppearance.of(values.theme),
          themePreferences.of(values),
          Prec.high(
            keymap.of(
              values.continue_lists
                ? continuingMarkdownKeymap
                : markdownKeymap.filter(binding => binding.key !== 'Enter'),
            ),
          ),
          values.auto_pair ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
          values.smart_punctuation ? smartPunctuationExtension : [],
          values.highlight_current_line ? highlightActiveLine() : [],
          keepBlankLines.of(values.keep_blank_lines),
          userSnippets.of(values.snippets ?? []),
          // Settings from a host that predates this key carry none; they indent by two spaces.
          indentUnit.of((values.indent_unit ?? '2') === 'tab' ? '\t' : ' '.repeat(Number(values.indent_unit ?? '2'))),
          EditorView.contentAttributes.of({ spellcheck: String(values.spell_check) }),
          EditorView.theme({
            '&': { '--code-font': codeFont(values) },
            '& > .cm-scroller > .cm-content': {
              fontFamily: bodyFont(values),
              fontSize: `calc(${size}px * var(--ot-editor-scale, 1))`,
              lineHeight: String(height / 100),
              maxWidth: values.content_width === 'fixed' ? `${values.page_width}px` : 'var(--ot-reading-width)',
            },
          }),
        ]),
        changeCodeOptions.of({ wrap: values.code_wrap, numbers: values.code_numbers }),
        changeWriting.of(writing),
        ...mode,
      ],
    });
  }
  composing(): boolean {
    return this.view.composing || this.view.state.field(compositionState);
  }
  /** Paste as Plain Text: the clipboard's text as it is, with no conversion from HTML. */
  pastePlain(text: string): boolean {
    if (this.view.state.readOnly || this.composing() || this.disposed || !text) return false;
    this.view.dispatch(this.view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' });
    this.view.focus();
    return true;
  }
  /** A bibliography's Cite: the key cited at the cursor, as one undoable edit. */
  insertCitation(key: string): boolean {
    if (this.view.state.readOnly || this.composing() || this.disposed) return false;
    this.view.dispatch({ ...citationInsertion(this.view.state, key), scrollIntoView: true, userEvent: 'input' });
    this.view.focus();
    return true;
  }
  /** Adds a block to the end as a paragraph of its own (a blank line before it), as one
   * undoable edit that leaves the cursor and view where they are. */
  appendBlock(text: string): boolean {
    if (this.view.state.readOnly || this.composing() || this.disposed) return false;
    const doc = this.view.state.doc;
    const end = doc.length;
    const tail = doc.sliceString(Math.max(0, end - 2), end);
    const separator = end === 0 || tail === '\n\n' ? '' : tail.endsWith('\n') ? '\n' : '\n\n';
    this.view.dispatch({ changes: { from: end, insert: separator + text }, userEvent: 'input' });
    return true;
  }
  canReplaceEmpty(): boolean {
    return this.view.state.doc.length === 0 && undoDepth(this.view.state) === 0 && redoDepth(this.view.state) === 0;
  }
  appearance(): 'light' | 'dark' {
    return this.view.state.facet(EditorView.darkTheme) ? 'dark' : 'light';
  }
  setViewportWidth(width: number): void {
    if (!Number.isFinite(width) || width <= 0) return;
    if (this.view.dom.style.width === `${width}px`) return;
    this.view.dom.style.width = `${width}px`;
    this.view.dom.style.marginInline = 'auto';
    this.view.requestMeasure();
  }
  /** The document as last saved, which Show Changes compares with; null when there is none. */
  setBaseline(text: string | null): void {
    if (text === this.baselineText) return;
    this.baselineText = text;
    // Never dispatch from inside another update: the session may publish during one.
    queueMicrotask(() => {
      if (!this.disposed && this.baselineText === text)
        this.view.dispatch({ effects: setBaseline.of(text === null ? null : Text.of(text.split(/\r\n|\r|\n/))) });
    });
  }
  setReadOnly(value: boolean): void {
    this.frozen = value;
    this.updateReadOnly();
  }
  setDocumentReadOnly(value: boolean): void {
    this.documentReadOnly = value;
    this.updateReadOnly();
  }
  private updateReadOnly(): void {
    this.view.dispatch({
      effects: this.writable.reconfigure(EditorState.readOnly.of(this.frozen || this.documentReadOnly)),
    });
  }
  async settleComposition(): Promise<void> {
    const started = Date.now();
    while (this.composing()) {
      if (Date.now() - started > 10000) throw new Error(t('editor.finishComposition'));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  snapshot() {
    return { text: this.source.read(this.view.state), selection: this.view.state.selection.toJSON(), ...this.status() };
  }
  status(): EditorStatus {
    const code = codeBlockAt(this.view.state);
    const writing = this.view.state.field(writingOptions);
    const codeView = this.view.state.field(codeOptions);
    const selection = this.view.state.selection.main;
    const line = this.view.state.doc.lineAt(selection.head);
    return {
      ...writing,
      writingCheck: this.view.state.field(writingCheck).on,
      suggestions: this.view.state.field(suggestionCount),
      showChanges: this.view.state.field(showChanges),
      changes: this.view.state.field(changeCount),
      cursorLine: line.number,
      cursorColumn: selection.head - line.from + 1,
      selectionLength: selection.to - selection.from,
      suggesting: this.view.state.field(suggesting, false) ?? false,
      search: searchProjection(
        this.view.state,
        this.view.state.field(replacementVisible),
        String(this.nativeQuerySequence),
      ),
      mode: this.view.state.field(modeState),
      composing: this.view.state.field(compositionState),
      pendingMode: this.pendingMode !== undefined,
      canUndo: !this.view.state.readOnly && undoDepth(this.view.state) > 0,
      canRedo: !this.view.state.readOnly && redoDepth(this.view.state) > 0,
      changedFromInitial: !this.view.state.doc.eq(this.source.doc),
      codeBlock: !!code,
      codeFenced: code?.fenced ?? false,
      codeWrap: codeView.wrap,
      codeNumbers: codeView.numbers,
      codeCanIndent: !this.view.state.readOnly && !!code && !!selectedCodeLines(this.view.state, code),
    };
  }
  private publish(): void {
    const composing = this.view?.state.field(compositionState) ?? false;
    if (this.pendingMode && !composing) {
      const next = this.pendingMode;
      this.pendingMode = undefined;
      // Never dispatch a second transaction from an update listener.
      queueMicrotask(() => {
        if (!this.disposed) this.command(next);
      });
    }
    if (this.view) this.emit({ kind: 'status', status: this.status() });
  }
  command(command: EditorCommand): boolean {
    if (command === 'toggle-source') {
      return this.command((this.pendingMode ?? this.view.state.field(modeState)) === 'source' ? 'visual' : 'source');
    }
    const composing = this.view.state.field(compositionState) || this.view.composing;
    if (composing) {
      if (command === 'visual' || command === 'source') this.pendingMode = command;
      this.emit({ kind: 'status', status: this.status() });
      return false;
    }
    if (
      command === 'find' ||
      command === 'replace' ||
      command === 'find-next' ||
      command === 'find-previous' ||
      command === 'toggle-find' ||
      command === 'close-find'
    )
      return runSearchCommand(this.view, command);
    if (writingCommand(this.view, command)) return true;
    if (command === 'check-writing') return toggleWritingCheck(this.view);
    if (command === 'next-suggestion' || command === 'previous-suggestion')
      return stepSuggestion(this.view, command === 'next-suggestion');
    if (command === 'show-changes') return toggleShowChanges(this.view);
    if (command === 'next-unsaved-change' || command === 'previous-unsaved-change')
      return stepChange(this.view, command === 'next-unsaved-change');
    if (command === 'version-history') return openVersionHistory(this.view);
    if (command === 'goto-line') return goToLine(this.view);
    if ((textCommands as readonly string[]).includes(command))
      return runTextCommand(this.view, command as TextCommand, { locale: currentLocale(), markdown: true });
    if (command === 'review-flashcards') return reviewFlashcards(this.view);
    if ((templateCommands as readonly string[]).includes(command))
      return runTemplateCommand(this.view, command as TemplateCommand);
    if (command === 'cloze-deletion') return insertCloze(this.view);
    if (command === 'copy-rich-text') return copyRichText(this.view);
    if ((selectionCommands as readonly string[]).includes(command))
      return runSelectionCommand(this.view, command as SelectionCommand);
    if (command === 'stop-reading') return stopReading(this.view);
    if (command === 'read-aloud') {
      const result = toggleReading(this.view);
      if (result === 'unavailable') this.emit({ kind: 'error', message: t('speech.unavailable') });
      return result === 'started' || result === 'stopped';
    }
    if (command === 'insert-snippet') return chooseSnippet(this.view);
    if (command === 'link' || (referenceCommands as readonly string[]).includes(command))
      return runReferenceCommand(this.view, command as ReferenceCommand | 'link');
    if ((reviewCommands as readonly string[]).includes(command))
      return runReviewCommand(this.view, command as ReviewCommand);
    if ((sectionCommands as readonly string[]).includes(command)) {
      const section = command as SectionCommand;
      return section === 'toggle-fold' || section === 'fold-all' || section === 'unfold-all'
        ? runSectionCommand(this.view, section)
        : runStructureCommand(this.view, section as StructureCommand);
    }
    if ((mediaCommands as readonly string[]).includes(command))
      return runMediaCommand(this.view, command as MediaCommand);
    if ((codeCommands as readonly string[]).includes(command)) return runCodeCommand(this.view, command as CodeCommand);
    this.view.focus();
    if (command === 'visual' || command === 'source') {
      this.view.dispatch({ effects: [changeMode.of(command), this.view.scrollSnapshot()] });
      const focus = this.view.state.field(tableCellFocus, false);
      if (command === 'visual' && focus) restoreCellFocus(this.view, focus);
      return true;
    }
    if (this.view.state.readOnly) return false;
    if (command === 'indent' || command === 'outdent')
      return (command === 'indent' ? indentMore : indentLess)(this.view);
    if (command === 'toggle-task') {
      try {
        return toggleTasks(this.view);
      } catch (error) {
        this.emit({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
        return false;
      }
    }
    if ((formatCommands as readonly string[]).includes(command)) {
      try {
        return applyFormat(this.view, command as FormatCommand);
      } catch (error) {
        this.emit({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
        return false;
      }
    }
    if (command === 'undo' || command === 'redo') {
      const changed = (command === 'undo' ? undo : redo)(this.view);
      const focus = this.view.state.field(tableCellFocus, false);
      if (changed && focus) restoreCellFocus(this.view, focus);
      return changed;
    }
    if ((tableCommands as readonly string[]).includes(command)) {
      return runTableCommand(this.view, command as TableCommand, message => this.emit({ kind: 'error', message }));
    }
    return false;
  }
  select(anchor: number, head = anchor): void {
    this.view.dispatch({ selection: EditorSelection.single(anchor, head) });
  }
  destroy(): void {
    this.disposed = true;
    this.view.destroy();
  }
}
