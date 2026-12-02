import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StringStream } from '@codemirror/language';
import { tags } from '@lezer/highlight';

// BibTeX source coloured by part: the `@type` of an entry, its key, field names, values
// and `@string` names; text between entries reads as the comment BibTeX takes it for.

interface BibState {
  /** Inside an entry's braces or parentheses. */
  entry: boolean;
  /** After `@type`, before the entry opens. */
  opening: boolean;
  /** After the entry opens, before its key. */
  key: boolean;
  /** Brace depth inside a value, and whether the value is in quotes. */
  depth: number;
  quoted: boolean;
}

/** Continues a value in braces or quotes to its end or the line's. */
function value(stream: StringStream, state: BibState): string {
  while (!stream.eol()) {
    const char = stream.next();
    if (char === '{') state.depth++;
    else if (char === '}') {
      state.depth--;
      if (state.depth === 0 && !state.quoted) break;
    } else if (char === '"' && state.quoted && state.depth === 0) {
      state.quoted = false;
      break;
    }
  }
  return 'string';
}

export const bibtex = StreamLanguage.define<BibState>({
  name: 'bibtex',
  startState: () => ({ entry: false, opening: false, key: false, depth: 0, quoted: false }),
  copyState: state => ({ ...state }),
  token(stream, state) {
    if (state.depth > 0 || state.quoted) return value(stream, state);
    if (stream.eatSpace()) return null;
    if (!state.entry) {
      if (stream.match(/^@\s*[A-Za-z]+/)) {
        state.opening = true;
        return 'keyword';
      }
      if (state.opening && stream.match(/^[{(]/)) {
        state.opening = false;
        state.entry = true;
        state.key = true;
        return 'bracket';
      }
      state.opening = false;
      if (!stream.skipTo('@')) stream.skipToEnd();
      return 'comment';
    }
    if (state.key) {
      state.key = false;
      if (stream.match(/^[^\s,{}()=]+(?=\s*,|\s*[})]|\s*$)/)) return 'def';
    }
    const char = stream.peek();
    if (char === '}' || char === ')') {
      stream.next();
      state.entry = false;
      return 'bracket';
    }
    if (char === '{') {
      stream.next();
      state.depth = 1;
      return value(stream, state);
    }
    if (char === '"') {
      stream.next();
      state.quoted = true;
      return value(stream, state);
    }
    if (stream.match(/^\d+(?![^\s,#}])/)) return 'number';
    if (stream.match(/^[^\s"#%'(),={}]+/)) return stream.match(/^\s*=/, false) ? 'propertyName' : 'atom';
    stream.next();
    return char === '=' || char === '#' ? 'operator' : null;
  },
  languageData: { commentTokens: { line: '%' } },
});

/** The shared highlighting leaves keys and field names plain; BibTeX picks them out. */
export const bibtexHighlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.propertyName, color: 'var(--ot-heading)' },
    { tag: tags.definition(tags.variableName), color: 'var(--ot-link)', fontWeight: '600' },
  ]),
);
