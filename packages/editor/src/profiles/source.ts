import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { indentUnit } from '@codemirror/language';
import { SearchQuery, getSearchQuery, setSearchQuery } from '@codemirror/search';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view';
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import {
  selectionCommands,
  textCommands,
  type EditorCommand,
  type EditorHostEvent,
  type EditorStatus,
  type SelectionCommand,
  type TextCommand,
} from '@lino/protocol/editor-host';
import { runTextCommand } from '../features/text/transform.ts';
import { currentLocale } from '../localization/index.ts';
import { sourceDocument } from '../transactions/line-endings.ts';
import { documentSearch } from '../features/search/panel.ts';
import { replacementVisible, runSearchCommand } from '../features/search/commands.ts';
import { searchProjection } from '../features/search/state.ts';
import { goToLine, lineNavigation } from '../features/navigation/line.ts';
import { multipleSelections, runSelectionCommand } from '../features/selection/cursors.ts';
import { editorLocalization } from '../localization/editor.ts';
import { tooltipRoom } from '../controls/contextual.ts';
import { editorTheme, preferredAppearance, themePreferences } from '../themes/editor.ts';
import { userSnippets } from '../features/snippets/snippets.ts';
import { bodyFont, codeFont, selectedTheme } from '../themes/catalog.ts';
import { textSelection } from '../view/selection/text-selection.ts';
import { t } from '../localization/index.ts';

/** Source reads as code: in the code font, or in the text's when that is the only one chosen. */
const sourceFont = (values?: EditorPreferences): string =>
  values?.body_font && !values.code_font
    ? `${JSON.stringify(values.body_font)}, ${codeFont(values)}`
    : codeFont(values);
const scaleTheme = (zoom: number) => EditorView.theme({ '&': { '--ot-editor-scale': String(zoom) } });

export interface SourceProfile {
  /** Extensions that take keys before the shared ones, such as completion's Enter. */
  leading?: Extension[];
  keys?: readonly KeyBinding[];
  /** The language, folding and what else the profile draws. */
  extensions: Extension[];
  /** Gutters and marks after the line numbers, such as the fold gutter. */
  afterNumbers?: Extension[];
  /** Which brackets close themselves. */
  brackets: string[];
}

/**
 * A plain-text source editor for a language Lino does not present: LaTeX and BibTeX
 * share the document transport and CodeMirror input model with Markdown, without its
 * presentation or mutation extensions. Text fills the pane beside line numbers like a
 * code editor; the preferences choose its font, size, spacing, pairing and indent.
 */
export class SourceEditor {
  readonly view: EditorView;
  protected readonly emit: (event: EditorHostEvent) => void;
  protected readonly onChange: (docChanged: boolean) => void;
  protected disposed = false;
  protected zoom = 1;
  private readonly source;
  private readonly writable = new Compartment();
  private readonly preferences = new Compartment();
  private readonly scale = new Compartment();
  private frozen = false;
  private documentReadOnly = false;
  private exportCapture = false;
  private querySequence = 0n;

  constructor(
    parent: HTMLElement,
    raw: string,
    emit: (event: EditorHostEvent) => void,
    onChange: (docChanged: boolean) => void,
    profile: SourceProfile,
  ) {
    this.emit = emit;
    this.onChange = onChange;
    this.source = sourceDocument(raw);
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: this.source.doc,
        extensions: [
          this.writable.of(EditorState.readOnly.of(false)),
          this.preferences.of(this.preferenceExtensions()),
          this.scale.of(scaleTheme(1)),
          this.source.extension,
          history(),
          ...(profile.leading ?? []),
          EditorState.languageData.of(() => [{ closeBrackets: { brackets: profile.brackets } }]),
          keymap.of([...(profile.keys ?? []), ...historyKeymap, ...defaultKeymap]),
          editorTheme(),
          drawSelection(),
          textSelection,
          multipleSelections,
          editorLocalization(),
          tooltipRoom,
          ...profile.extensions,
          ...(profile.afterNumbers ?? []),
          documentSearch,
          lineNavigation,
          EditorView.lineWrapping,
          EditorView.updateListener.of(update => {
            this.publish();
            this.onChange(update.docChanged);
            this.updated(update);
          }),
        ],
      }),
    });
  }
  /** A transaction reached the view; the profile follows the text or the selection. */
  protected updated(_update: ViewUpdate): void {}
  /** The extensions the preferences choose; before the first arrive, the defaults'. */
  private preferenceExtensions(values?: EditorPreferences) {
    const theme = selectedTheme(values);
    const size = !values || values.use_theme_font_size ? theme.font_size : values.font_size;
    const height = !values || values.use_theme_line_height ? theme.line_height : values.line_height;
    const unit = values?.indent_unit ?? '2';
    // Monospace runs wide, so source is a step smaller than prose; zoom scales it.
    const fontSize = `calc(${size * 0.9}px * var(--ot-editor-scale, 1))`;
    const lineHeight = String(height / 100);
    return [
      ...(values ? [preferredAppearance.of(values.theme), themePreferences.of(values)] : []),
      values?.auto_pair === false ? [] : [closeBrackets(), keymap.of(closeBracketsKeymap)],
      // Ahead of the profile's own gutters, which stand between the numbers and the text.
      values?.line_numbers === false ? [] : [lineNumbers(), highlightActiveLineGutter()],
      values?.highlight_current_line === false ? [] : highlightActiveLine(),
      indentUnit.of(unit === 'tab' ? '\t' : ' '.repeat(Number(unit))),
      userSnippets.of(values?.snippets ?? []),
      EditorView.contentAttributes.of({ spellcheck: String(values?.spell_check ?? false) }),
      EditorView.theme({
        '&': { '--code-font': codeFont(values) },
        // Source fills its pane like a code editor: line numbers at the left edge, text
        // beside them to the right edge, instead of a centred reading column like prose.
        // The reading width settings shape Markdown only.
        // The scrollbar takes room, so its space stays reserved: were it to come and go as
        // the text starts or stops overflowing (a zoom step), lines would rewrap after
        // CodeMirror measured them and their numbers would sit a row off.
        '& > .cm-scroller': { justifyContent: 'flex-start', overflowY: 'scroll' },
        '& > .cm-scroller > .cm-content': {
          fontFamily: sourceFont(values),
          // A view that draws the source as prose (TeX's Document view) reads in the font
          // Markdown would use.
          '--lino-prose-font': bodyFont(values),
          '--lino-prose-size': `calc(${size}px * var(--ot-editor-scale, 1))`,
          fontSize,
          lineHeight,
          maxWidth: 'none',
          flexGrow: '1',
          margin: '0',
          padding: '40px 24px max(120px, 35vh) 12px',
        },
        // Numbers match the text's size and spacing, so each sits on its line at any zoom,
        // in the theme's quiet colour rather than CodeMirror's grey band.
        '& .cm-gutters': {
          backgroundColor: 'transparent',
          border: 'none',
          color: 'var(--ot-muted)',
          fontFamily: codeFont(values),
          fontSize,
          lineHeight,
          fontVariantNumeric: 'tabular-nums',
          paddingLeft: '8px',
        },
        '& .cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 4px', opacity: '0.55' },
        '& .cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--ot-text)' },
        '& .cm-lineNumbers .cm-activeLineGutter': { opacity: '1' },
        '& .cm-foldGutter .cm-gutterElement': { display: 'grid', placeItems: 'center', opacity: '0.7' },
        '& .ot-fold-mark': { display: 'grid' },
      }),
    ];
  }

  read(): string {
    return this.source.read(this.view.state);
  }
  composing(): boolean {
    return this.view.composing;
  }
  async settleResources(): Promise<void> {}
  async settleComposition(): Promise<void> {
    const started = Date.now();
    while (this.composing()) {
      if (Date.now() - started > 10000) throw new Error(t('editor.finishComposition'));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  async captureExport(): Promise<void> {
    if (this.disposed || this.exportCapture) throw new Error(t('document.saving'));
    this.exportCapture = true;
  }
  endExportCapture(): void {
    this.exportCapture = false;
  }
  async applyPreferences(values: EditorPreferences): Promise<void> {
    if (this.disposed) return;
    this.view.dispatch({ effects: this.preferences.reconfigure(this.preferenceExtensions(values)) });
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
  /** The element given the window's width: the editor, or what the profile wraps it in. */
  protected get frame(): HTMLElement {
    return this.view.dom;
  }
  setViewportWidth(width: number): void {
    if (!Number.isFinite(width) || width <= 0 || this.frame.style.width === `${width}px`) return;
    this.frame.style.width = `${width}px`;
    this.frame.style.marginInline = 'auto';
    this.measureNow();
  }
  /** The text was rewrapped or resized: a new width or zoom. The line numbers must move
   * in the same frame, or they trail the text. requestMeasure waits for the next frame;
   * CodeMirror's own measure, not in its typings, does the same work now. The LaTeX
   * verify suite checks the numbers stay level through a drag and a zoom. */
  protected measureNow(): void {
    const view = this.view as EditorView & { measure?: () => void };
    if (typeof view.measure === 'function') view.measure();
    else view.requestMeasure();
  }
  canReplaceEmpty(): boolean {
    return this.view.state.doc.length === 0 && undoDepth(this.view.state) === 0 && redoDepth(this.view.state) === 0;
  }
  appearance(): 'light' | 'dark' {
    return this.view.state.facet(EditorView.darkTheme) ? 'dark' : 'light';
  }
  prepareImageDrop(_x: number, _y: number): boolean {
    return false;
  }
  cancelImageDrop(): void {}
  async commitImageDrop(_paths: string[]): Promise<void> {
    throw new Error(t('media.importCancelled'));
  }
  refreshResources(): void {}
  setLocale(_value: unknown): void {}

  search(text: string, sequence?: string): void {
    if (sequence !== undefined) {
      if (!/^\d+$/.test(sequence)) throw new Error(t('editor.unknownCommand'));
      const next = BigInt(sequence);
      if (next <= this.querySequence) return;
      this.querySequence = next;
    }
    const previous = getSearchQuery(this.view.state);
    this.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...previous, search: text })) });
  }
  /** Paste as Plain Text: in source, the same text an ordinary paste gives. */
  pastePlain(text: string): boolean {
    if (this.view.state.readOnly || this.view.composing || !text) return false;
    this.view.dispatch(this.view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' });
    this.view.focus();
    return true;
  }
  /** Commands every source profile shares: search, lines, undo and zoom; none when the
   * command is not one of them. */
  protected sharedCommand(command: EditorCommand): boolean | undefined {
    if (
      command === 'find' ||
      command === 'replace' ||
      command === 'find-next' ||
      command === 'find-previous' ||
      command === 'toggle-find' ||
      command === 'close-find'
    ) {
      return runSearchCommand(this.view, command);
    }
    if (command === 'goto-line') return goToLine(this.view);
    if ((textCommands as readonly string[]).includes(command))
      return runTextCommand(this.view, command as TextCommand, { locale: currentLocale() });
    if ((selectionCommands as readonly string[]).includes(command))
      return runSelectionCommand(this.view, command as SelectionCommand);
    if (command === 'undo' || command === 'redo') {
      if (this.view.state.readOnly) return false;
      return (command === 'undo' ? undo : redo)(this.view);
    }
    if (command === 'zoom-in' || command === 'zoom-out' || command === 'zoom-reset') {
      this.zoom =
        command === 'zoom-reset' ? 1 : Math.max(0.5, Math.min(3, this.zoom + (command === 'zoom-in' ? 0.1 : -0.1)));
      // A theme change, unlike a style set on the element, makes CodeMirror re-read line
      // heights: the content's height can stay put (it fills the pane) while lines grow.
      this.view.dispatch({ effects: this.scale.reconfigure(scaleTheme(this.zoom)) });
      this.measureNow();
      this.zoomed();
      this.publish();
      return true;
    }
    return undefined;
  }
  /** The zoom changed; a profile scales what it draws besides the source. */
  protected zoomed(): void {}
  /** `visual` while a profile shows something other than its source. */
  protected mode(): 'visual' | 'source' {
    return 'source';
  }
  snapshot() {
    return { text: this.read(), selection: this.view.state.selection.toJSON(), ...this.status() };
  }
  status(): EditorStatus {
    const selection = this.view.state.selection.main;
    const line = this.view.state.doc.lineAt(selection.head);
    return {
      mode: this.mode(),
      composing: this.composing(),
      pendingMode: false,
      canUndo: !this.view.state.readOnly && undoDepth(this.view.state) > 0,
      canRedo: !this.view.state.readOnly && redoDepth(this.view.state) > 0,
      changedFromInitial: !this.view.state.doc.eq(this.source.doc),
      codeBlock: false,
      codeFenced: false,
      codeCanIndent: false,
      codeWrap: false,
      codeNumbers: false,
      outline: false,
      statistics: false,
      focus: false,
      typewriter: false,
      writingCheck: false,
      suggestions: null,
      showChanges: false,
      changes: null,
      zoom: this.zoom,
      cursorLine: line.number,
      cursorColumn: selection.head - line.from + 1,
      selectionLength: selection.to - selection.from,
      suggesting: false,
      search: searchProjection(this.view.state, this.view.state.field(replacementVisible), String(this.querySequence)),
    };
  }
  protected publish(): void {
    if (!this.disposed) this.emit({ kind: 'status', status: this.status() });
  }
  destroy(): void {
    this.disposed = true;
    this.view.destroy();
  }
}
