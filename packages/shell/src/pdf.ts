import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// The compiled PDF, drawn with PDF.js at the pane's width. Only pages near the view are
// drawn, so a long document costs what one screen does. A new PDF replaces the old one
// only once its pages in view have drawn, at the same page and offset, so a recompile
// neither flashes nor jumps. While the pane changes width the pages follow it frame by
// frame, stretching what is drawn, and redraw sharp once the width settles.
type Library = typeof import('pdfjs-dist');
let library: Promise<Library> | undefined;
// PDF.js loads with the first LaTeX preview, not with every page.
function load(): Promise<Library> {
  library ??= import('pdfjs-dist').then(pdfjs => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    return pdfjs;
  });
  return library;
}

/** Frees a document's worker-side state. */
function release(document: PDFDocumentProxy): void {
  void document.loadingTask.destroy();
}

const gap = 12;
const margin = 16;

interface Slot {
  page: PDFPageProxy;
  element: HTMLElement;
  /** The scale it was last drawn at; 0 when not drawn. */
  drawn: number;
  /** The drawing under way; a newer one cancels it. */
  task?: RenderTask;
}
/** How long the width stays still before pages redraw sharp at it. */
const SETTLE = 150;

export class PdfView {
  readonly element = document.createElement('div');
  private document: PDFDocumentProxy | undefined;
  private slots: Slot[] = [];
  private scale = 1;
  private loading = 0;
  private readonly observer = new IntersectionObserver(entries => this.visible(entries), {
    root: this.element,
    rootMargin: '100% 0px',
  });
  /** Pending while the width settles after a change. */
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private width = 0;
  /** Where the reader is, kept while the pane is hidden, which loses its scroll. */
  private place = { index: 0, fraction: 0 };

  /**
   * @param locate receives a page (from 1) and a point on it in PDF points from its
   *   top-left corner, when the reader ⌘-clicks or double-clicks the page.
   */
  constructor(locate: (page: number, x: number, y: number) => void) {
    this.element.className = 'pdf-pages';
    // Reported once a frame, after layout, so pages keep pace with a dragged divider.
    new ResizeObserver(() => this.resized()).observe(this.element);
    this.element.addEventListener(
      'scroll',
      () => {
        if (this.element.clientWidth) this.place = this.anchor();
      },
      { passive: true },
    );
    const pick = (event: MouseEvent) => {
      const index = this.slots.findIndex(slot => slot.element.contains(event.target as Node));
      if (index < 0) return;
      event.preventDefault();
      const box = this.slots[index].element.getBoundingClientRect();
      locate(index + 1, (event.clientX - box.left) / this.scale, (event.clientY - box.top) / this.scale);
    };
    this.element.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey) pick(event);
    });
    this.element.addEventListener('dblclick', pick);
  }

  /** Brings the first rectangle into view and marks them for a moment. */
  highlight(rects: { page: number; x: number; y: number; width: number; height: number }[]): void {
    const slot = this.slots[(rects[0]?.page ?? 0) - 1];
    if (!slot) return;
    for (const old of this.element.querySelectorAll('.pdf-highlight')) old.remove();
    const marks = rects.map(rect => {
      const mark = document.createElement('div');
      mark.className = 'pdf-highlight';
      Object.assign(mark.style, {
        left: `${rect.x * this.scale - 3}px`,
        top: `${rect.y * this.scale - 2}px`,
        width: `${rect.width * this.scale + 6}px`,
        height: `${rect.height * this.scale + 4}px`,
      });
      slot.element.append(mark);
      return mark;
    });
    const top = slot.element.offsetTop + rects[0].y * this.scale;
    const view = this.element;
    if (top < view.scrollTop + 24 || top > view.scrollTop + view.clientHeight - 48)
      view.scrollTo({ top: Math.max(0, top - view.clientHeight / 3), behavior: 'smooth' });
    setTimeout(() => marks.forEach(mark => mark.remove()), 1800);
  }

  /** Shows a PDF; a later call wins over one still loading. */
  async show(data: Uint8Array): Promise<void> {
    const token = ++this.loading;
    const pdfjs = await load();
    const next = await pdfjs.getDocument({ data }).promise;
    const pages = await Promise.all(Array.from({ length: next.numPages }, (_, index) => next.getPage(index + 1)));
    if (token !== this.loading) return release(next);
    const anchor = this.element.clientWidth ? this.anchor() : this.place;
    const previous = this.document;
    this.document = next;
    const width = this.element.clientWidth;
    this.width = width;
    this.scale = this.fitScale(pages);
    const slots = pages.map(page => this.slot(page));
    // Draw what will be in view before swapping, so the old pages stay until then.
    const top = this.offsetOf(slots, anchor);
    await Promise.all(this.near(slots, top).map(slot => this.draw(slot)));
    if (token !== this.loading) return release(next);
    this.observer.disconnect();
    this.slots = slots;
    this.element.replaceChildren(...slots.map(slot => slot.element));
    this.element.scrollTop = top;
    this.place = anchor;
    for (const slot of slots) this.observer.observe(slot.element);
    if (previous) release(previous);
    // The width changed while these pages drew: they take it now.
    if (this.element.clientWidth !== width) {
      this.width = width;
      this.resized();
    }
  }

  clear(): void {
    this.loading++;
    this.observer.disconnect();
    this.slots = [];
    this.place = { index: 0, fraction: 0 };
    this.element.replaceChildren();
    if (this.document) release(this.document);
    this.document = undefined;
  }

  private fitScale(pages: PDFPageProxy[]): number {
    const widest = Math.max(...pages.map(page => page.getViewport({ scale: 1 }).width), 1);
    return Math.max(0.25, (this.element.clientWidth - margin * 2) / widest);
  }

  private slot(page: PDFPageProxy): Slot {
    const element = document.createElement('div');
    element.className = 'pdf-page';
    const slot = { page, element, drawn: 0 };
    this.size(slot);
    return slot;
  }

  private size(slot: Slot): void {
    const viewport = slot.page.getViewport({ scale: this.scale });
    slot.element.style.width = `${Math.floor(viewport.width)}px`;
    slot.element.style.height = `${Math.floor(viewport.height)}px`;
  }

  /** The first page in view and how far down it the view starts, as a fraction. */
  private anchor(): { index: number; fraction: number } {
    const top = this.element.scrollTop;
    const index = this.slots.findIndex(slot => slot.element.offsetTop + slot.element.offsetHeight > top);
    if (index < 0) return { index: 0, fraction: 0 };
    const element = this.slots[index].element;
    return { index, fraction: Math.max(0, (top - element.offsetTop) / element.offsetHeight) };
  }

  /** Where the anchor sits in a layout of `slots`, before they are in the page. */
  private offsetOf(slots: Slot[], anchor: { index: number; fraction: number }): number {
    let top = margin;
    const index = Math.min(anchor.index, slots.length - 1);
    for (let i = 0; i < index; i++) top += parseFloat(slots[i].element.style.height) + gap;
    return Math.max(0, top + anchor.fraction * parseFloat(slots[index]?.element.style.height ?? '0'));
  }

  /** Slots within a screen of `top` in a layout not yet in the page. */
  private near(slots: Slot[], top: number): Slot[] {
    const height = this.element.clientHeight || 800;
    const result: Slot[] = [];
    let y = margin;
    for (const slot of slots) {
      const bottom = y + parseFloat(slot.element.style.height);
      if (bottom >= top - height && y <= top + height * 2) result.push(slot);
      y = bottom + gap;
    }
    return result;
  }

  private visible(entries: IntersectionObserverEntry[]): void {
    // Pages passing by while the width changes wait for it to settle.
    if (this.resizeTimer !== undefined) return;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const slot = this.slots.find(slot => slot.element === entry.target);
      if (slot && slot.drawn !== this.scale) void this.draw(slot);
    }
  }

  private async draw(slot: Slot): Promise<void> {
    const scale = this.scale;
    slot.drawn = scale;
    slot.task?.cancel();
    const ratio = window.devicePixelRatio || 1;
    const viewport = slot.page.getViewport({ scale: scale * ratio });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const task = slot.page.render({ canvas, viewport });
    slot.task = task;
    try {
      await task.promise;
    } catch {
      // Cancelled for a newer drawing, which keeps its own state; or a page of a
      // document replaced meanwhile, which the newer document draws.
      if (slot.task === task) {
        slot.task = undefined;
        slot.drawn = 0;
      }
      return;
    }
    if (slot.task === task) slot.task = undefined;
    // Marks over the page stay; only the drawing is replaced.
    if (slot.drawn === scale) {
      slot.element.querySelector('canvas')?.remove();
      slot.element.prepend(canvas);
    }
  }

  /** The pane changed width. Pages take the new size at once, their drawings stretched
   * to it, keeping the same place in view; those in view redraw once it settles. */
  private resized(): void {
    const width = this.element.clientWidth;
    if (width === this.width) return;
    this.width = width;
    // Hidden: nothing to lay out, and `place` keeps the reader's page for later.
    if (!width || !this.slots.length) return;
    this.scale = this.fitScale(this.slots.map(slot => slot.page));
    for (const slot of this.slots) this.size(slot);
    this.element.scrollTop = this.offsetOf(this.slots, this.place);
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      // The rest redraw as they come into view.
      for (const slot of this.near(this.slots, this.element.scrollTop))
        if (slot.drawn !== this.scale) void this.draw(slot);
    }, SETTLE);
  }
}
