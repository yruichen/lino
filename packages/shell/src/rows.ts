// A list that creates DOM only for rows in view, so a folder of any size costs
// the same to render and scroll as a short one. Rows have one fixed height; a few may
// ask for space above them.
export interface Row {
  key: string;
  /** Opens a section: some space sets it off from the rows before it. */
  opens?: boolean;
  render(element: HTMLElement): void;
  activate?(event: MouseEvent): void;
  /** A right click on the row. */
  menu?(event: MouseEvent): void;
}

/** The space above a row that opens a section. */
const GAP = 16;

/** The distance between rows, which controls.css sets for each density: a list's, or a table's. */
export const rowHeight = (measure: '--row' | '--table-row' = '--row'): number =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue(measure)) || 30;

export class RowList {
  readonly element = document.createElement('div');
  private readonly spacer = document.createElement('div');
  private rows: Row[] = [];
  /** Where the rows with space above them are, first to last. */
  private gaps: number[] = [];
  private height = 32;
  private frame = 0;
  constructor() {
    this.element.className = 'rows';
    this.spacer.className = 'rows-spacer';
    this.element.append(this.spacer);
    this.element.addEventListener('scroll', () => this.schedule());
    new ResizeObserver(() => this.schedule()).observe(this.element);
    this.element.addEventListener('click', event => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');
      if (target) this.rows[Number(target.dataset.index)]?.activate?.(event);
    });
    this.element.addEventListener('contextmenu', event => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');
      const row = target && this.rows[Number(target.dataset.index)];
      if (!row?.menu) return;
      event.preventDefault();
      row.menu(event);
    });
  }
  set(rows: Row[], height: number): void {
    this.rows = rows;
    this.height = height;
    this.gaps = rows.flatMap((row, index) => (row.opens && index ? [index] : []));
    this.spacer.style.height = `${this.top(rows.length)}px`;
    this.paint();
  }
  private top(index: number): number {
    return index * this.height + this.gaps.filter(gap => gap <= index).length * GAP;
  }
  scrollToRow(index: number): void {
    const top = this.top(index),
      bottom = top + this.height;
    if (top < this.element.scrollTop) this.element.scrollTop = top;
    else if (bottom > this.element.scrollTop + this.element.clientHeight)
      this.element.scrollTop = bottom - this.element.clientHeight;
  }
  private schedule(): void {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.paint());
  }
  private paint(): void {
    this.frame = 0;
    // As if every gap were above the view: a few rows too many rather than one too few.
    const above = Math.max(0, this.element.scrollTop - this.gaps.length * GAP);
    const first = Math.max(0, Math.floor(above / this.height) - 4);
    const last = Math.min(
      this.rows.length,
      Math.ceil((this.element.scrollTop + this.element.clientHeight) / this.height) + 4,
    );
    const fragment = document.createDocumentFragment();
    for (let index = first; index < last; index++) {
      const element = document.createElement('div');
      element.className = 'row';
      element.dataset.index = String(index);
      element.style.transform = `translateY(${this.top(index)}px)`;
      this.rows[index].render(element);
      fragment.append(element);
    }
    this.spacer.replaceChildren(fragment);
  }
}
