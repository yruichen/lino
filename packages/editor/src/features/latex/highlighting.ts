import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { HEADING, argument, code } from './structure.ts';

// TeX source told apart at a glance: commands in the theme's link colour, so the prose
// between them stands out as text, and section titles bold, so a long file can be skimmed.
// Only the visible lines are read for titles.

const title = Decoration.mark({ class: 'cm-latex-title' });

function titles(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges)
    for (let position = from; position <= to; ) {
      const line = view.state.doc.lineAt(position);
      const text = code(line.text);
      if (text.includes('\\'))
        for (const match of text.matchAll(HEADING)) {
          const start = match.index + match[0].length;
          const end = start + argument(text, start).length;
          if (end > start) builder.add(line.from + start, line.from + end, title);
        }
      position = line.to + 1;
    }
  return builder.finish();
}

export const latexHighlighting: Extension = [
  syntaxHighlighting(HighlightStyle.define([{ tag: tags.tagName, color: 'var(--ot-link)' }])),
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = titles(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = titles(update.view);
      }
    },
    { decorations: plugin => plugin.decorations },
  ),
  EditorView.baseTheme({
    '.cm-latex-title, .cm-latex-title span': { fontWeight: '700', color: 'var(--ot-heading)' },
  }),
];
