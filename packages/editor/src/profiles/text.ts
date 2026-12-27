import { Compartment } from '@codemirror/state';
import { toggleComment } from '@codemirror/commands';
import { LanguageDescription, bracketMatching, codeFolding, foldKeymap } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import type { ViewUpdate } from '@codemirror/view';
import type { EditorCommand, EditorHostEvent } from '@lino/protocol/editor-host';
import { countText } from '../features/analysis/model.ts';
import { foldMarks } from './fold-gutter.ts';
import { SourceEditor } from './source.ts';

/** The language a file's name calls for, or none for plain text. CodeMirror's language
 * list answers to extensions and to whole names such as `Dockerfile`. */
export function languageForFile(name: string): LanguageDescription | null {
  const base = name.split(/[\\/]/).pop() ?? '';
  if (!base) return null;
  // Lino opens `LIB.RS` as it opens `lib.rs`; CodeMirror matches extensions as written.
  const lowered = base.replace(/\.[^.]+$/, extension => extension.toLowerCase());
  return LanguageDescription.matchFilename(languages, base) ?? LanguageDescription.matchFilename(languages, lowered);
}

/**
 * Any other text file: code, configuration, data or plain notes. It is source only, like
 * LaTeX, highlighted and folded by the language its name calls for once that language has
 * loaded; until then, and for formats CodeMirror does not know, it reads as plain text.
 */
export class TextEditor extends SourceEditor {
  private readonly language: Compartment;
  private outlineSequence = '0';
  private statisticsTimer: ReturnType<typeof setTimeout> | undefined;
  /** Resolves once the language is in place, or the file is known to be plain text. */
  readonly languageReady: Promise<string | null>;

  constructor(
    parent: HTMLElement,
    raw: string,
    label: string | null,
    emit: (event: EditorHostEvent) => void,
    onChange: (docChanged: boolean) => void = () => {},
  ) {
    const language = new Compartment();
    super(parent, raw, emit, onChange, {
      keys: [{ key: 'Mod-/', run: toggleComment }, ...foldKeymap],
      brackets: ['(', '[', '{', "'", '"', '`'],
      extensions: [language.of([]), codeFolding()],
      afterNumbers: [foldMarks(), bracketMatching()],
    });
    this.language = language;
    this.languageReady = this.loadLanguage(label);
    this.publishStatistics();
    this.publish();
  }
  private async loadLanguage(label: string | null): Promise<string | null> {
    const description = label ? languageForFile(label) : null;
    if (!description) return null;
    try {
      const support = await description.load();
      if (this.disposed) return null;
      this.view.dispatch({ effects: this.language.reconfigure(support) });
      return description.name;
    } catch {
      // A language that fails to load leaves the file readable as plain text.
      return null;
    }
  }
  protected updated(update: ViewUpdate): void {
    if (update.docChanged) {
      clearTimeout(this.statisticsTimer);
      this.statisticsTimer = setTimeout(() => this.publishStatistics(), 150);
    } else if (update.selectionSet) this.publishStatistics();
  }
  /** Words in the file, or in the selection, as the status bar shows for prose. */
  private publishStatistics(): void {
    if (this.disposed) return;
    const { state } = this.view;
    const ranges = state.selection.ranges.filter(range => !range.empty);
    const counts = countText(
      ranges.length ? ranges.map(range => state.sliceDoc(range.from, range.to)).join('\n') : state.doc.toString(),
    );
    this.emit({ kind: 'statistics', counts, selection: ranges.length > 0, visible: false });
  }
  /** A text file has no headings: the outline says so instead of keeping the last file's. */
  setOutlineVisible(visible: boolean, sequence: string): void {
    this.outlineSequence = sequence;
    if (!visible || this.disposed) return;
    this.emit({
      kind: 'outline',
      token: `text:${this.outlineSequence}`,
      entries: [],
      current: null,
      complete: true,
      truncated: false,
      exhausted: true,
    });
  }
  continueOutline(): void {}
  acceptsHeading(): boolean {
    return false;
  }
  command(command: EditorCommand): boolean {
    const shared = this.sharedCommand(command);
    if (shared !== undefined) return shared;
    // Writing views belong to prose; a text file takes them as done, with nothing to show.
    return ['toggle-outline', 'toggle-statistics', 'focus-mode', 'typewriter-mode'].includes(command);
  }
  destroy(): void {
    clearTimeout(this.statisticsTimer);
    super.destroy();
  }
}
