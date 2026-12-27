import { lino } from './state.ts';
import { t } from './i18n.ts';
import { menuArrives } from './motion.ts';

// Right-click menus for images, maths, diagrams, code, tables and CSV files' tables: the same commands per
// Right-click menus for images, maths, diagrams, code, tables and review marks: the same commands per
// component as the macOS host, run through the editor's own command handler.
/** A CSV file's table: rows and columns around the chosen cell, sorting by its column,
 * and copying. The palette offers the same. */
export const csvCommands: [string, string, string][] = [
  ['add-row-above', 'csv.rowAbove', 'Insert Row Above'],
  ['add-row', 'csv.rowBelow', 'Insert Row Below'],
  ['add-column-left', 'csv.columnLeft', 'Insert Column Left'],
  ['add-column', 'csv.columnRight', 'Insert Column Right'],
  ['delete-row', 'format.deleteRow', 'Delete Row'],
  ['delete-column', 'format.deleteColumn', 'Delete Column'],
  ['sort-ascending', 'csv.sortAscending', 'Sort Column Ascending'],
  ['sort-descending', 'csv.sortDescending', 'Sort Column Descending'],
  ['copy-as-markdown', 'csv.copyMarkdown', 'Copy as Markdown Table'],
];
type Context = 'image' | 'math' | 'diagram' | 'code' | 'table' | 'csv' | 'review';
const commands: Record<Context, [string, string, string][]> = {
  image: [
    ['image-properties', 'format.imageProperties', 'Image Properties…'],
    ['image-smaller', 'format.imageSmaller', 'Smaller'],
    ['image-larger', 'format.imageLarger', 'Larger'],
    ['image-reset-size', 'format.imageReset', 'Original Size'],
    ['image-copy', 'format.imageCopy', 'Copy Image'],
    ['image-reveal', 'format.imageReveal', 'Show in Folder'],
    ['preview-refresh', 'format.previewRefresh', 'Refresh'],
  ],
  math: [
    ['preview-copy-source', 'format.previewSource', 'Copy Source'],
    ['preview-copy-mathml', 'format.previewMathml', 'Copy MathML'],
    ['preview-refresh', 'format.previewRefresh', 'Refresh'],
    ['preview-cancel', 'format.previewCancel', 'Stop Rendering'],
  ],
  diagram: [
    ['preview-copy-source', 'format.previewSource', 'Copy Source'],
    ['preview-copy-svg', 'format.previewSvg', 'Copy SVG'],
    ['preview-save-svg', 'format.saveSvg', 'Save SVG…'],
    ['preview-refresh', 'format.previewRefresh', 'Refresh'],
    ['preview-cancel', 'format.previewCancel', 'Stop Rendering'],
  ],
  code: [
    ['code-language', 'format.codeLanguage', 'Language…'],
    ['code-copy', 'format.codeCopy', 'Copy Code'],
    ['code-indent', 'format.codeIndent', 'Indent'],
    ['code-outdent', 'format.codeOutdent', 'Outdent'],
    ['code-line-numbers', 'format.codeNumbers', 'Line Numbers'],
    ['code-wrap', 'format.codeWrap', 'Wrap Long Lines'],
  ],
  table: [
    ['add-row', 'format.addRow', 'Add Row'],
    ['add-column', 'format.addColumn', 'Add Column'],
    ['delete-row', 'format.deleteRow', 'Delete Row'],
    ['delete-column', 'format.deleteColumn', 'Delete Column'],
    ['move-row-up', 'format.moveRowUp', 'Move Row Up'],
    ['move-row-down', 'format.moveRowDown', 'Move Row Down'],
    ['move-column-left', 'format.moveColumnLeft', 'Move Column Left'],
    ['move-column-right', 'format.moveColumnRight', 'Move Column Right'],
    ['align-column-left', 'format.alignLeft', 'Align Left'],
    ['align-column-center', 'format.alignCenter', 'Align Centre'],
    ['align-column-right', 'format.alignRight', 'Align Right'],
    ['format-table', 'format.formatTable', 'Tidy Table'],
    ['delete-table', 'format.deleteTable', 'Delete Table'],
  ],
  csv: csvCommands,
  review: [
    ['accept-change', 'review.acceptChange', 'Accept Change'],
    ['reject-change', 'review.rejectChange', 'Reject Change'],
    ['next-change', 'review.nextChange', 'Next Change'],
    ['previous-change', 'review.previousChange', 'Previous Change'],
  ],
};
// Visual groups inside a menu, after these commands.
const breaks = new Set([
  'image-reset-size',
  'image-reveal',
  'preview-copy-mathml',
  'preview-save-svg',
  'code-copy',
  'code-outdent',
  'delete-column',
  'move-column-right',
  'align-column-right',
  'reject-change',
]);

// A CSV table's menu groups rows, columns, sorting and copying.
const csvBreaks = new Set(['add-row', 'add-column', 'delete-column', 'sort-descending']);

let open: HTMLElement | null = null;

export function closeContextMenu(): void {
  open?.remove();
  open = null;
}

export function showContextMenu(context: string, x: number, y: number, imageScale?: number): void {
  closeContextMenu();
  const list = commands[context as Context];
  if (!list) return;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  if (context === 'image' && imageScale !== undefined) {
    const scale = document.createElement('div');
    scale.className = 'context-caption';
    scale.textContent = t('format.imageScale', `Scale ${Math.round(imageScale * 100)}%`, Math.round(imageScale * 100));
    menu.append(scale, Object.assign(document.createElement('hr'), { className: 'menu-rule' }));
  }
  for (const [command, key, label] of list) {
    menu.append(menuItem(t(key, label), () => void lino()?.command(command)));
    if ((context === 'csv' ? csvBreaks : breaks).has(command) && command !== list.at(-1)![0])
      menu.append(Object.assign(document.createElement('hr'), { className: 'menu-rule' }));
  }
  place(menu, x, y);
}

/** One action of a shell menu; `rule` draws a separator above it. */
export interface MenuItem {
  label: string;
  run: () => void;
  rule?: boolean;
}

/** A right-click menu of the shell's own actions, such as a sidebar row's. */
export function showMenu(items: MenuItem[], x: number, y: number): void {
  closeContextMenu();
  if (!items.length) return;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  items.forEach((item, at) => {
    if (item.rule && at > 0) menu.append(Object.assign(document.createElement('hr'), { className: 'menu-rule' }));
    menu.append(menuItem(item.label, item.run));
  });
  place(menu, x, y);
}

function menuItem(label: string, run: () => void): HTMLElement {
  const item = document.createElement('button');
  item.className = 'menu-item';
  item.setAttribute('role', 'menuitem');
  item.textContent = label;
  item.addEventListener('click', () => {
    closeContextMenu();
    run();
  });
  return item;
}

function place(menu: HTMLElement, x: number, y: number): void {
  document.getElementById('overlay')!.append(menu);
  // Keep the whole menu on screen, opening up or left near the edges.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
  const up = y + height > innerHeight - 4;
  menu.style.top = `${Math.max(4, up ? y - height : y)}px`;
  menuArrives(menu, up ? 'below' : 'above');
  open = menu;
}

document.addEventListener('mousedown', event => {
  if (open && !open.contains(event.target as Node)) closeContextMenu();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeContextMenu();
});
window.addEventListener('blur', closeContextMenu);
