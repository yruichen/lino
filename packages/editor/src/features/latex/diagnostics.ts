import { StateEffect, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

// The last compile's errors and warnings on their source lines. Marks move with edits
// until the next compile replaces them; hovering a marked line shows its messages.

export interface LineDiagnostic {
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

export const setLatexDiagnostics = StateEffect.define<LineDiagnostic[]>();

const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    marks = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setLatexDiagnostics)) continue;
      const doc = transaction.state.doc;
      // One mark per line: the worst severity, every message in its title.
      const byLine = new Map<number, LineDiagnostic[]>();
      for (const item of effect.value)
        if (item.line >= 1 && item.line <= doc.lines) byLine.set(item.line, [...(byLine.get(item.line) ?? []), item]);
      const ranges: Range<Decoration>[] = [...byLine.entries()]
        .sort(([a], [b]) => a - b)
        .map(([line, items]) =>
          Decoration.line({
            class: `cm-latex-problem cm-latex-${items.some(item => item.severity === 'error') ? 'error' : 'warning'}`,
            attributes: { title: items.map(item => item.message).join('\n') },
          }).range(doc.line(line).from),
        );
      marks = Decoration.set(ranges);
    }
    return marks;
  },
  provide: value => EditorView.decorations.from(value),
});

export const latexDiagnostics: Extension = [
  field,
  EditorView.baseTheme({
    '.cm-latex-problem': {
      backgroundImage: 'linear-gradient(to right, var(--latex-problem) 3px, transparent 3px)',
      backgroundRepeat: 'no-repeat',
      backgroundPositionX: '-1px',
    },
    '.cm-latex-error': {
      '--latex-problem': '#c8553d',
      backgroundColor: 'color-mix(in srgb, #c8553d 9%, transparent)',
    },
    '.cm-latex-warning': {
      '--latex-problem': '#c99a2e',
      backgroundColor: 'color-mix(in srgb, #c99a2e 8%, transparent)',
    },
  }),
];
