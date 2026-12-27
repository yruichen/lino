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
  /** The rows in the page, by key: one that looks the same is left alone by a redraw. */
  private drawn = new Map<string, HTMLElement>();
  /** Where the rows with space above them are, first to last. */
  private gaps: number[] = [];
  private height = 32;
  private frame = 0;
  /** A place asked for that the rows do not reach yet, such as while folders are still
   * being listed. It is taken once they do, unless the reader scrolls first. */
  private wanted: number | null = null;
  /** Where the list was when last in the page: taken out of it, it forgets. */
  private left = 0;
  constructor() {
    this.element.className = 'rows';
    this.spacer.className = 'rows-spacer';
    this.element.append(this.spacer);
    this.element.addEventListener('scroll', () => {
      if (this.element.isConnected) this.left = this.element.scrollTop;
      this.schedule();
    });
    for (const own of ['wheel', 'mousedown', 'keydown'] as const)
      this.element.addEventListener(own, () => (this.wanted = null), { passive: true });
    new ResizeObserver(() => {
      this.reach();
      this.schedule();
    }).observe(this.element);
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
    this.reach();
    this.paint(true);
  }
  /** How far down the list is, or is on its way to. */
  get position(): number {
    return this.wanted ?? (this.element.isConnected ? this.element.scrollTop : this.left);
  }
  /** Put back in the page after a while out of it, the list goes on from where it was. */
  returned(): void {
    if (this.element.isConnected) this.scrollTo(this.wanted ?? this.left);
  }
  /** Goes to `position`, now or once enough rows are listed. */
  scrollTo(position: number): void {
    this.wanted = position;
    this.reach();
    this.schedule();
  }
  /** Everything is listed: a place the rows still do not reach is no longer waited for. */
  settle(): void {
    if (this.element.clientHeight) this.wanted = null;
  }
  private reach(): void {
    if (this.wanted === null) return;
    this.element.scrollTop = this.wanted;
    if (Math.abs(this.element.scrollTop - this.wanted) < 1) this.wanted = null;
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
    if (!this.frame) this.frame = requestAnimationFrame(() => this.paint(false));
  }
  /** Draws the rows in view. Scrolling keeps those already drawn; `changed` rows are drawn
   * again, and replace what is in the page only where they look different, so a press, a
   * hover and a tooltip outlast a redraw. */
  private paint(changed: boolean): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    // As if every gap were above the view: a few rows too many rather than one too few.
    const above = Math.max(0, this.element.scrollTop - this.gaps.length * GAP);
    const first = Math.max(0, Math.floor(above / this.height) - 4);
    const last = Math.min(
      this.rows.length,
      Math.ceil((this.element.scrollTop + this.element.clientHeight) / this.height) + 4,
    );
    const drawn = new Map<string, HTMLElement>();
    for (let index = first; index < last; index++) {
      const row = this.rows[index];
      const before = this.drawn.get(row.key);
      // Two rows of one key, as a file listed twice, are each drawn.
      const key = drawn.has(row.key) ? `${row.key}\n${index}` : row.key;
      if (before && !changed && before.dataset.index === String(index)) {
        drawn.set(key, before);
        continue;
      }
      const element = document.createElement('div');
      element.className = 'row';
      element.dataset.index = String(index);
      element.style.transform = `translateY(${this.top(index)}px)`;
      row.render(element);
      drawn.set(key, before?.isEqualNode(element) ? before : element);
    }
    this.drawn = drawn;
    const nodes = [...drawn.values()];
    const kept = new Set<Element>(nodes);
    for (const child of [...this.spacer.children]) if (!kept.has(child)) child.remove();
    nodes.forEach((node, index) => {
      if (this.spacer.children[index] !== node) this.spacer.insertBefore(node, this.spacer.children[index] ?? null);
    });
  }
}
