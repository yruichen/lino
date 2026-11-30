import { Compartment, EditorState, Facet, Transaction, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { compositionState } from '../features/source-mode/state.ts';
import { currentLocale, onLocaleChange, tFor, type Locale, type MessageKey } from './index.ts';

export const localeFacet = Facet.define<Locale, Locale>({ combine: values => values[0] ?? 'en' });
/** CodeMirror's own phrases, translated through the message catalog. */
const codeMirrorPhrases = {
  'Go to line': 'codemirror.goToLine',
  go: 'codemirror.go',
  Cancel: 'codemirror.cancel',
  close: 'codemirror.close',
  'Selection deleted': 'codemirror.selectionDeleted',
  'Control character': 'codemirror.controlCharacter',
  'current match': 'codemirror.currentMatch',
  'on line': 'codemirror.onLine',
  'replaced $ matches': 'codemirror.replacedMatches',
  'replaced match on line $': 'codemirror.replacedMatchOnLine',
  Find: 'codemirror.find',
  Replace: 'codemirror.replace',
  next: 'codemirror.next',
  previous: 'codemirror.previous',
  all: 'codemirror.all',
  'match case': 'codemirror.matchCase',
  regexp: 'codemirror.regexp',
  'by word': 'codemirror.byWord',
  replace: 'codemirror.replaceLower',
  'replace all': 'codemirror.replaceAll',
  'folded code': 'codemirror.foldedCode',
  to: 'codemirror.to',
  unfold: 'codemirror.unfold',
} as const satisfies Record<string, MessageKey>;
export function localeConfiguration(locale: Locale): Extension {
  return [
    localeFacet.of(locale),
    EditorState.phrases.of(
      Object.fromEntries(Object.entries(codeMirrorPhrases).map(([phrase, key]) => [phrase, tFor(locale, key)])),
    ),
    EditorView.contentAttributes.of({ 'aria-label': tFor(locale, 'editor.label') }),
  ];
}
export function editorLocalization(): Extension {
  const compartment = new Compartment();
  return [
    compartment.of(localeConfiguration(currentLocale())),
    ViewPlugin.fromClass(
      class {
        private readonly view: EditorView;
        private readonly unsubscribe: () => void;
        private composing = false;
        private queued = false;
        private disposed = false;
        private readonly start = () => {
          this.composing = true;
        };
        private readonly end = () => {
          this.composing = false;
          this.schedule();
        };
        constructor(view: EditorView) {
          this.view = view;
          this.unsubscribe = onLocaleChange(() => this.schedule());
          // Capture composition from the document, table inputs and search fields.
          view.dom.addEventListener('compositionstart', this.start, true);
          view.dom.addEventListener('compositionend', this.end, true);
        }
        private schedule(): void {
          if (this.queued || this.disposed) return;
          this.queued = true;
          queueMicrotask(() => {
            this.queued = false;
            if (
              this.disposed ||
              this.composing ||
              this.view.composing ||
              this.view.state.field(compositionState, false)
            )
              return;
            const locale = currentLocale();
            if (this.view.state.facet(localeFacet) !== locale) {
              // CodeMirror may recreate panels when phrases change. Preserve the
              // focused control here for every feature, instead of per-panel copies.
              const active = this.view.dom.ownerDocument.activeElement;
              const control =
                active instanceof HTMLInputElement ||
                active instanceof HTMLTextAreaElement ||
                active instanceof HTMLSelectElement
                  ? active
                  : undefined;
              const focused = control && this.view.dom.contains(control) ? control : undefined;
              const selection =
                focused && 'selectionStart' in focused
                  ? ([focused.selectionStart, focused.selectionEnd, focused.selectionDirection] as const)
                  : undefined;
              this.view.dispatch({
                effects: compartment.reconfigure(localeConfiguration(locale)),
                annotations: Transaction.addToHistory.of(false),
              });
              if (focused && !focused.isConnected && focused.name) {
                const replacement = Array.from(
                  this.view.dom.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
                    'input, textarea, select',
                  ),
                ).find(node => node.tagName === focused.tagName && node.name === focused.name);
                if (replacement && !replacement.disabled) {
                  replacement.focus();
                  if (selection && selection[0] !== null && selection[1] !== null && 'setSelectionRange' in replacement)
                    replacement.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
                }
              }
            }
          });
        }
        update(update: ViewUpdate): void {
          if (update.state.facet(localeFacet) !== currentLocale()) this.schedule();
        }
        destroy(): void {
          this.disposed = true;
          this.unsubscribe();
          this.view.dom.removeEventListener('compositionstart', this.start, true);
          this.view.dom.removeEventListener('compositionend', this.end, true);
        }
      },
    ),
  ];
}
