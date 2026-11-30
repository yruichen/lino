import {
  EditorSelection,
  StateEffect,
  StateField,
  Transaction,
  type ChangeSpec,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state';
import { isolateHistory, invertedEffects } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { compositionState } from '../source-mode/state.ts';

export interface TableCellFocus {
  tableFrom: number;
  row: number;
  column: number;
}
export const focusTableCell = StateEffect.define<TableCellFocus | undefined>({
  map: (value, changes) => (value ? { ...value, tableFrom: changes.mapPos(value.tableFrom, 1) } : undefined),
});
export const tableCellFocus = StateField.define<TableCellFocus | undefined>({
  create: () => undefined,
  update(value, transaction) {
    if (value && transaction.docChanged)
      value = { ...value, tableFrom: transaction.changes.mapPos(value.tableFrom, 1) };
    if (transaction.selection) value = undefined;
    for (const effect of transaction.effects) if (effect.is(focusTableCell)) value = effect.value;
    return value;
  },
  provide: field =>
    invertedEffects.of(transaction =>
      transaction.docChanged ? [focusTableCell.of(transaction.startState.field(field))] : [],
    ),
});
export function tableWritable(state: EditorState, composing = false): boolean {
  return !state.readOnly && !composing && !state.field(compositionState, false);
}
export function tableTransaction(changes: ChangeSpec, focus?: TableCellFocus, anchor?: number): TransactionSpec {
  return {
    changes,
    ...(anchor === undefined ? {} : { selection: EditorSelection.cursor(anchor) }),
    effects: focusTableCell.of(focus),
    annotations: [Transaction.userEvent.of('input.table'), isolateHistory.of('full')],
  };
}
// Large tables render only visible rows; this event asks a table to render a row before focusing it.
export const revealTableRow = 'lino-table-reveal-row';
export function restoreCellFocus(view: EditorView, focus: TableCellFocus): void {
  const snapshot = view.state.doc;
  queueMicrotask(() => {
    if (!view.dom.isConnected || view.state.doc !== snapshot) return;
    const current = view.state.field(tableCellFocus, false);
    if (
      !current ||
      current.tableFrom !== focus.tableFrom ||
      current.row !== focus.row ||
      current.column !== focus.column
    )
      return;
    const table = view.dom.querySelector<HTMLElement>(`.markdown-table[data-table-from="${focus.tableFrom}"]`);
    table?.dispatchEvent(new CustomEvent(revealTableRow, { detail: focus.row }));
    const editor = table?.querySelector<HTMLTextAreaElement>(
      `textarea[data-row="${focus.row}"][data-column="${focus.column}"]`,
    );
    if (editor) {
      editor.focus();
      editor.select();
    }
  });
}
