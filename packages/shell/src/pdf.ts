import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { pageText, type FoundMatch, type PageText, type TextPiece } from './pdf-find.ts';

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

/** Where PDF.js finds the data it reads only for some documents: the CMaps that CJK
 * text needs, the standard 14 fonts that PDFs may name without embedding, and the
 * decoders for JPEG 2000 and JBIG2 scans. The app serves them beside the page
 * (apps/desktop/build.rs); without them such a page draws blank. */
function resources(data: Uint8Array): Parameters<Library['getDocument']>[0] {
  const base = (folder: string): string => new URL(`pdfjs/${folder}/`, location.href).href;
  return {
    data,
    cMapUrl: base('cmaps'),
    standardFontDataUrl: base('standard_fonts'),
    wasmUrl: base('wasm'),
    iccUrl: base('iccs'),
  };
}

/** Frees a document's worker-side state. */
function release(document: PDFDocumentProxy): void {
  void document.loadingTask.destroy();
}

/** What names a paper: its PDF's metadata, then its first page's text, bounded. */
async function identityOf(pdf: PDFDocumentProxy, limit = 64 * 1024): Promise<string> {
  const parts: string[] = [];
  try {
    const { info, metadata } = await pdf.getMetadata();
    for (const value of Object.values((info ?? {}) as Record<string, unknown>))
      if (typeof value === 'string') parts.push(value);
    // The XMP packet, where publishers often put `prism:doi` or `dc:identifier`.
    const raw: unknown = metadata?.getRaw();
    if (typeof raw === 'string') parts.push(raw.slice(0, 16 * 1024));
  } catch {
    // Metadata is a hint; the first page still says which paper this is.
  }
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    parts.push(content.items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join(''));
  } catch {
    // A page without text: scanned, or broken.
  }
  return parts.join('\n').slice(0, limit);
}

/** What names the paper in the PDF at `url`, read without drawing it; empty when it
 * cannot be read. */
export async function identityAt(url: string): Promise<string> {
  const pdfjs = await load();
  let pdf: PDFDocumentProxy | undefined;
  try {
    const data = new Uint8Array(await (await fetch(url)).arrayBuffer());
    pdf = await pdfjs.getDocument(resources(data)).promise;
    return await identityOf(pdf);
  } catch {
    return '';
  } finally {
    if (pdf) release(pdf);
  }
}

const gap = 12;
const margin = 16;

/** The text of `range` within a page's text layer, with its line breaks. */
function textIn(range: Range, layer: HTMLElement): string {
  let text = '';
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    if (node instanceof HTMLBRElement) text += '\n';
    else if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? '';
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : value.length;
      text += value.slice(start, end);
    }
  }
  return text;
}

/** A selection's boxes merged into one per line: pieces whose heights mostly overlap. */
function lines(rects: DOMRect[]): DOMRect[] {
  const merged: DOMRect[] = [];
  for (const rect of rects.filter(rect => rect.width > 0.5 && rect.height > 0.5).sort((a, b) => a.top - b.top)) {
    const line = merged.find(other => {
      const overlap = Math.min(other.bottom, rect.bottom) - Math.max(other.top, rect.top);
      return overlap > Math.min(other.height, rect.height) * 0.5;
    });
    if (!line) {
      merged.push(DOMRect.fromRect(rect));
      continue;
    }
    const left = Math.min(line.left, rect.left);
    const top = Math.min(line.top, rect.top);
    line.width = Math.max(line.right, rect.right) - left;
    line.height = Math.max(line.bottom, rect.bottom) - top;
    line.x = left;
    line.y = top;
  }
  return merged;
}

/** A piece kept within its page, or nothing when it lies outside. */
function clip(rect: PageRect): PageRect | undefined {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const width = Math.min(1, rect.x + rect.width) - x;
  const height = Math.min(1, rect.y + rect.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

interface Slot {
  page: PDFPageProxy;
  element: HTMLElement;
  /** The scale it was last drawn at; 0 when not drawn. */
  drawn: number;
  /** The drawing under way; a newer one cancels it. */
  task?: RenderTask;
  /** The page's selectable text, laid over the drawing once it is first drawn. */
  text?: HTMLElement;
  /** Highlights over the drawing, under the text. */
  marks?: HTMLElement;
  /** Matches of a search, over the highlights. */
  found?: HTMLElement;
  /** The sentence being read aloud. */
  spoken?: HTMLElement;
}

/** A piece of a page as fractions of its width and height from its top-left corner. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** A highlight drawn on a page (from 0). */
export interface PageMark {
  id: string;
  index: number;
  rects: PageRect[];
  /** Shows a small mark at its end: the reader wrote about it. */
  commented?: boolean;
}
/** The selected text on one page (from 0). */
export interface PageSelection {
  index: number;
  rects: PageRect[];
  text: string;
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
  /** Times the width-fitting scale; 1 fits the widest page to the pane. */
  private zoom = 1;
  private readonly moved?: (place: { index: number; fraction: number }) => void;
  /** The largest scale fitting the pane gives; zooming may go past it. */
  private readonly fitLimit: number;
  /** Whether pages carry selectable text. */
  private readonly selectable: boolean;
  private marks: PageMark[] = [];
  private found: FoundMatch[] = [];
  private spoken: FoundMatch | null = null;
  private current = -1;
  /** Every page's text with where it is drawn, read once per document for searching. */
  private texts: Promise<PageText[]> | undefined;

  /**
   * @param locate receives a page (from 1) and a point on it in PDF points from its
   *   top-left corner, when the reader ⌘-clicks or double-clicks the page.
   * @param moved receives the first page in view (from 0) and how far down it the view
   *   starts, whenever the reader scrolls.
   * @param fitLimit caps the scale that fits the pane, so a wide window keeps pages at a
   *   reading size instead of filling it.
   * @param selectable lays each page's text over it, so it can be selected and copied.
   */
  constructor(
    locate: (page: number, x: number, y: number) => void,
    moved?: (place: { index: number; fraction: number }) => void,
    fitLimit = Infinity,
    selectable = false,
  ) {
    this.moved = moved;
    this.fitLimit = fitLimit;
    this.selectable = selectable;
    this.element.className = 'pdf-pages';
    // Reported once a frame, after layout, so pages keep pace with a dragged divider.
    new ResizeObserver(() => this.resized()).observe(this.element);
    this.element.addEventListener(
      'scroll',
      () => {
        if (!this.element.clientWidth) return;
        this.place = this.anchor();
        this.moved?.(this.place);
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
    // Selectable text is selected by a double-click, as any text is.
    if (!selectable) this.element.addEventListener('dblclick', pick);
  }

  /** Draws these highlights, replacing those drawn before. */
  setMarks(marks: PageMark[]): void {
    this.marks = marks;
    this.slots.forEach((slot, index) => this.placeMarks(slot, index));
  }

  /** Every page's text with the box each run is drawn in, read once per document. */
  pageTexts(): Promise<PageText[]> {
    const pdf = this.document;
    if (!pdf) return Promise.resolve([]);
    this.texts ??= (async () => {
      const pdfjs = await load();
      const pages: PageText[] = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        try {
          const page = await pdf.getPage(number);
          const viewport = page.getViewport({ scale: 1 });
          const content = await page.getTextContent();
          const pieces: TextPiece[] = [];
          for (const item of content.items) {
            if (!('str' in item)) continue;
            const [, , c, d, left, baseline] = pdfjs.Util.transform(viewport.transform, item.transform);
            const size = Math.hypot(c, d);
            // Text set sideways has no simple box; it is still found, only not framed.
            const upright = Math.abs(item.transform[1]) < 1e-3 && Math.abs(item.transform[2]) < 1e-3;
            pieces.push({
              text: item.str,
              eol: item.hasEOL,
              box:
                upright && size > 0
                  ? {
                      x: left / viewport.width,
                      y: (baseline - size * 0.85) / viewport.height,
                      width: (item.width * viewport.scale) / viewport.width,
                      height: (size * 1.1) / viewport.height,
                    }
                  : null,
            });
          }
          pages.push(pageText(pieces));
        } catch {
          // A page whose text cannot be read has nothing to find.
          pages.push(pageText([]));
        }
      }
      return pages;
    })();
    return this.texts;
  }

  /** Draws a search's matches, `current` (an index into them) set apart, or none. */
  setFound(found: FoundMatch[], current = -1): void {
    this.found = found;
    this.current = current;
    this.slots.forEach((slot, index) => this.placeFound(slot, index));
  }

  /** Frames the sentence being read aloud, or none, and keeps it in view. */
  setSpoken(sentence: FoundMatch | null): void {
    const before = this.spoken?.index;
    this.spoken = sentence;
    if (before !== undefined && this.slots[before]) this.placeSpoken(this.slots[before], before);
    if (sentence && this.slots[sentence.index]) {
      this.placeSpoken(this.slots[sentence.index], sentence.index);
      this.revealFound(sentence);
    }
  }

  private placeSpoken(slot: Slot, index: number): void {
    const sentence = this.spoken?.index === index ? this.spoken : null;
    if (!sentence && !slot.spoken) return;
    if (!slot.spoken) {
      slot.spoken = document.createElement('div');
      slot.spoken.className = 'pdf-spoken';
      slot.element.append(slot.spoken);
    }
    slot.spoken.replaceChildren(
      ...(sentence?.rects ?? []).map(rect => {
        const piece = document.createElement('div');
        piece.className = 'pdf-spoken-piece';
        Object.assign(piece.style, {
          left: `${rect.x * 100}%`,
          top: `${rect.y * 100}%`,
          width: `${rect.width * 100}%`,
          height: `${rect.height * 100}%`,
        });
        return piece;
      }),
    );
  }

  /** Scrolls a match into view, when it is not already. */
  revealFound(match: FoundMatch): void {
    const slot = this.slots[match.index];
    if (!slot) return;
    const rect = match.rects[0];
    const height = parseFloat(slot.element.style.height);
    const top = slot.element.offsetTop + (rect ? rect.y * height : 0);
    const bottom = top + (rect ? rect.height * height : 0);
    const view = this.element;
    if (top < view.scrollTop + 24 || bottom > view.scrollTop + view.clientHeight - 24)
      view.scrollTop = Math.max(0, top - view.clientHeight / 3);
  }

  private placeFound(slot: Slot, index: number): void {
    const found = this.found.map((match, at) => ({ match, at })).filter(({ match }) => match.index === index);
    if (!found.length && !slot.found) return;
    if (!slot.found) {
      slot.found = document.createElement('div');
      slot.found.className = 'pdf-found';
      slot.element.append(slot.found);
    }
    slot.found.replaceChildren(
      ...found.flatMap(({ match, at }) =>
        match.rects.map(rect => {
          const piece = document.createElement('div');
          piece.className = at === this.current ? 'pdf-match current' : 'pdf-match';
          Object.assign(piece.style, {
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.width * 100}%`,
            height: `${rect.height * 100}%`,
          });
          return piece;
        }),
      ),
    );
  }

  /** The highlight under a point in the window, if any. */
  markAt(clientX: number, clientY: number): PageMark | undefined {
    const index = this.slots.findIndex(slot => {
      const box = slot.element.getBoundingClientRect();
      return clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
    });
    if (index < 0) return undefined;
    const box = this.slots[index].element.getBoundingClientRect();
    const x = (clientX - box.left) / box.width;
    const y = (clientY - box.top) / box.height;
    return this.marks.find(
      mark =>
        mark.index === index &&
        mark.rects.some(rect => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height),
    );
  }

  /** The text selected in these pages, page by page, with the lines it covers. */
  selection(): PageSelection[] {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return [];
    const range = selection.getRangeAt(0);
    const result: PageSelection[] = [];
    this.slots.forEach((slot, index) => {
      const layer = slot.text;
      if (!layer || !range.intersectsNode(layer)) return;
      const part = range.cloneRange();
      if (!layer.contains(part.startContainer)) part.setStart(layer, 0);
      if (!layer.contains(part.endContainer)) part.setEnd(layer, layer.childNodes.length);
      const text = textIn(part, layer);
      const box = slot.element.getBoundingClientRect();
      const rects = lines([...part.getClientRects()])
        .map(rect =>
          clip({
            x: (rect.left - box.left) / box.width,
            y: (rect.top - box.top) / box.height,
            width: rect.width / box.width,
            height: rect.height / box.height,
          }),
        )
        .filter((rect): rect is PageRect => rect !== undefined);
      if (text.trim() && rects.length) result.push({ index, rects, text });
    });
    return result;
  }

  private placeMarks(slot: Slot, index: number): void {
    const marks = this.marks.filter(mark => mark.index === index);
    if (!marks.length && !slot.marks) return;
    if (!slot.marks) {
      slot.marks = document.createElement('div');
      slot.marks.className = 'pdf-marks';
      slot.element.append(slot.marks);
    }
    slot.marks.replaceChildren(
      ...marks.flatMap(mark =>
        mark.rects.map((rect, at) => {
          const piece = document.createElement('div');
          piece.className = 'pdf-mark';
          piece.dataset.mark = mark.id;
          if (mark.commented && at === mark.rects.length - 1) piece.classList.add('commented');
          Object.assign(piece.style, {
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.width * 100}%`,
            height: `${rect.height * 100}%`,
          });
          return piece;
        }),
      ),
    );
  }

  /** Lays the page's text over its drawing, where it can be selected. */
  private async layText(slot: Slot): Promise<void> {
    if (slot.text) return;
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    slot.text = layer;
    slot.element.append(layer);
    const pdfjs = await load();
    try {
      await new pdfjs.TextLayer({
        textContentSource: slot.page.streamTextContent(),
        container: layer,
        viewport: slot.page.getViewport({ scale: 1 }),
      }).render();
    } catch {
      // A page whose text cannot be read is still drawn; it only cannot be selected.
    }
    steadySelection(layer);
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

  /** Shows a PDF; a later call wins over one still loading. `at` opens it at a page (from
   * 0) and a fraction down it instead of where the previous PDF was. */
  async show(data: Uint8Array, at?: { index: number; fraction: number }): Promise<void> {
    const token = ++this.loading;
    const pdfjs = await load();
    const next = await pdfjs.getDocument(resources(data)).promise;
    const pages = await Promise.all(Array.from({ length: next.numPages }, (_, index) => next.getPage(index + 1)));
    if (token !== this.loading) return release(next);
    const anchor = at
      ? { index: Math.min(Math.max(0, at.index), pages.length - 1), fraction: at.fraction }
      : this.element.clientWidth
        ? this.anchor()
        : this.place;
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
    this.texts = undefined;
    slots.forEach((slot, index) => {
      this.placeMarks(slot, index);
      this.placeFound(slot, index);
      this.placeSpoken(slot, index);
    });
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
    this.texts = undefined;
    this.found = [];
    this.current = -1;
    this.spoken = null;
  }

  get pageCount(): number {
    return this.slots.length;
  }

  /** Scrolls to a page (from 0), `fraction` of the way down it. */
  goTo(index: number, fraction = 0): void {
    if (!this.slots.length) return;
    this.place = { index: Math.min(Math.max(0, index), this.slots.length - 1), fraction };
    this.element.scrollTop = this.offsetOf(this.slots, this.place);
  }

  /** Zooms relative to fitting the widest page, keeping the same place in view. */
  setZoom(zoom: number): void {
    const next = Math.min(4, Math.max(0.5, zoom));
    if (next === this.zoom) return;
    this.zoom = next;
    this.relayout();
  }
  get zoomLevel(): number {
    return this.zoom;
  }

  /** What names the paper: the PDF's metadata, then its first page's text, bounded. */
  async identityText(): Promise<string> {
    return this.document ? identityOf(this.document) : '';
  }

  /** The PDF's own table of contents with the page (from 0) each entry leads to, depth
   * first; entries without a page are left out. */
  async contents(limit = 2000): Promise<{ title: string; index: number; level: number }[]> {
    const pdf = this.document;
    if (!pdf) return [];
    const result: { title: string; index: number; level: number }[] = [];
    type Item = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];
    const visit = async (items: Item[], level: number): Promise<void> => {
      for (const item of items) {
        if (result.length >= limit) return;
        try {
          const destination = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
          const target = destination?.[0];
          const index =
            typeof target === 'number'
              ? target
              : target && typeof target === 'object'
                ? await pdf.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0])
                : -1;
          if (index >= 0) result.push({ title: item.title.trim(), index, level });
        } catch {
          // A broken entry is skipped; the rest of the contents still lead somewhere.
        }
        if (item.items?.length) await visit(item.items, level + 1);
      }
    };
    await visit((await pdf.getOutline()) ?? [], 0);
    return result;
  }

  private fitScale(pages: PDFPageProxy[]): number {
    const widest = Math.max(...pages.map(page => page.getViewport({ scale: 1 }).width), 1);
    const fit = Math.min(this.fitLimit, (this.element.clientWidth - margin * 2) / widest);
    return Math.max(0.25, fit * this.zoom);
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
    // The page's text follows its scale without being laid out again.
    slot.element.style.setProperty('--total-scale-factor', String(this.scale));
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
    if (this.selectable) void this.layText(slot);
  }

  /** The pane changed width. Pages take the new size at once, their drawings stretched
   * to it, keeping the same place in view; those in view redraw once it settles. */
  private resized(): void {
    const width = this.element.clientWidth;
    if (width === this.width) return;
    this.width = width;
    this.relayout();
  }

  /** Pages take the current scale at once, keeping the same place in view. */
  private relayout(): void {
    // Hidden: nothing to lay out, and `place` keeps the reader's page for later.
    if (!this.element.clientWidth || !this.slots.length) return;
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

// Dragging across the gaps between runs of text would otherwise land on the page itself,
// and the selection would leap to the text before it: from the start of a line to the
// heading above. PDF.js's own viewer keeps a block at the end of each page's text that,
// while one selects, fills the page under the text and follows the selection's moving
// end, so a drag over a gap keeps to where it is. This is that, for these pages.
const textLayers = new Map<HTMLElement, HTMLElement>();

function steadySelection(layer: HTMLElement): void {
  const end = document.createElement('div');
  end.className = 'endOfContent';
  layer.append(end);
  layer.addEventListener('mousedown', event => {
    layer.classList.add('selecting');
    if (event.target === layer || event.target === end) selectFromGap(event, layer);
  });
  textLayers.set(layer, end);
  watchSelection();
}

interface Caret {
  node: Node;
  offset: number;
}

/** The text position nearest a point on a page: in the run of text level with it, at the
 * run's start when the point is before it and its end when after, else on the nearest line. */
function caretNear(layer: HTMLElement, x: number, y: number): Caret | undefined {
  let best: { node: Text; rect: DOMRect; score: number } | undefined;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const rect = node.parentElement?.getBoundingClientRect();
    if (!rect || !node.data.trim() || rect.height === 0) continue;
    const across = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const down = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    // Another line counts far more than the same line's distance across.
    const score = down * 1000 + across;
    if (!best || score < best.score) best = { node, rect, score };
  }
  if (!best) return undefined;
  const { node, rect } = best;
  if (x <= rect.left) return { node, offset: 0 };
  if (x >= rect.right) return { node, offset: node.length };
  const range = document.caretRangeFromPoint?.(x, rect.top + rect.height / 2);
  if (range && range.startContainer === node) return { node, offset: range.startOffset };
  return { node, offset: x - rect.left < rect.right - x ? 0 : node.length };
}

/** Where a moving pointer selects to: the text under it, else the nearest text on the page
 * under it, else nowhere new. */
function caretAt(x: number, y: number, fallback: HTMLElement): Caret | undefined {
  const layer = document.elementFromPoint(x, y)?.closest<HTMLElement>('.textLayer') ?? fallback;
  const range = document.caretRangeFromPoint?.(x, y);
  const end = textLayers.get(layer);
  if (range && layer.contains(range.startContainer) && range.startContainer.nodeType === Node.TEXT_NODE) {
    if (!end?.contains(range.startContainer)) return { node: range.startContainer, offset: range.startOffset };
  }
  return caretNear(layer, x, y);
}

// A drag that starts in the blank space beside a line, rather than on its letters, would
// begin at the end of the page's text, so selecting a heading from just left of it took in
// everything after it. Such a drag starts at the nearest letter instead, and the selection
// follows the pointer from there.
function selectFromGap(event: MouseEvent, layer: HTMLElement): void {
  if (event.button !== 0 || event.detail > 1 || event.shiftKey) return;
  const start = caretNear(layer, event.clientX, event.clientY);
  const selection = document.getSelection();
  if (!start || !selection) return;
  event.preventDefault();
  selection.collapse(start.node, start.offset);
  const move = (next: MouseEvent) => {
    if (!(next.buttons & 1)) return stop();
    const focus = caretAt(next.clientX, next.clientY, layer);
    if (focus) selection.setBaseAndExtent(start.node, start.offset, focus.node, focus.offset);
  };
  const stop = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', stop);
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', stop);
}

let watching = false;
function watchSelection(): void {
  if (watching) return;
  watching = true;
  const reset = (end: HTMLElement, layer: HTMLElement) => {
    if (!layer.isConnected) return void textLayers.delete(layer);
    layer.append(end);
    end.style.width = '';
    end.style.height = '';
    end.style.userSelect = '';
    layer.classList.remove('selecting');
  };
  const resetAll = () => textLayers.forEach(reset);
  let pointerDown = false;
  let previous: Range | undefined;
  document.addEventListener('pointerdown', () => (pointerDown = true));
  document.addEventListener('pointerup', () => {
    pointerDown = false;
    resetAll();
  });
  window.addEventListener('blur', () => {
    pointerDown = false;
    resetAll();
  });
  document.addEventListener('keyup', () => {
    if (!pointerDown) resetAll();
  });
  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return resetAll();
    const active = new Set<HTMLElement>();
    for (let index = 0; index < selection.rangeCount; index++) {
      const range = selection.getRangeAt(index);
      if (range.collapsed && !pointerDown) continue;
      for (const layer of textLayers.keys()) if (range.intersectsNode(layer)) active.add(layer);
    }
    for (const [layer, end] of textLayers) {
      if (active.has(layer)) layer.classList.add('selecting');
      else reset(end, layer);
    }
    if (!active.size) return;
    const range = selection.getRangeAt(0);
    const fromStart =
      !!previous &&
      (range.compareBoundaryPoints(Range.END_TO_END, previous) === 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, previous) === 0);
    let anchor: Node | null = fromStart ? range.startContainer : range.endContainer;
    if (anchor?.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (!fromStart && range.endOffset === 0 && anchor) {
      do {
        while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
        anchor = anchor?.previousSibling ?? null;
      } while (anchor && !anchor.childNodes.length);
    }
    const parent = anchor?.parentElement;
    const layer = parent?.closest<HTMLElement>('.textLayer');
    const end = layer ? textLayers.get(layer) : undefined;
    if (anchor && parent && layer && end && anchor !== end) {
      end.style.width = layer.style.width;
      end.style.height = layer.style.height;
      end.style.userSelect = 'text';
      parent.insertBefore(end, fromStart ? anchor : anchor.nextSibling);
    }
    previous = range.cloneRange();
  });
}
