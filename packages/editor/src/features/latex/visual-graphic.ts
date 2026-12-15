import type { Text } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import { mediaHost } from '../media/state.ts';

// A figure's image in the Document view. \includegraphics names a file relative to the
// document or to a \graphicspath folder, often without its extension, so the image is looked
// for the way graphicx looks for it. A PDF or EPS figure, or one not found, shows as its path.

/** Image types a web view can draw. graphicx tries a PDF first; when a figure has both, the
 * PNG or JPEG drawn here is most likely the same picture. */
const EXTENSIONS = ['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp'];
const DRAWN = /\.(?:png|jpe?g|svg|gif|webp)$/i;
const graphicsCache = new WeakMap<Text, string[]>();

/** The folders \graphicspath{{figures/}{img/}} adds, each ending in a slash. */
export function graphicsPaths(doc: Text): string[] {
  const known = graphicsCache.get(doc);
  if (known) return known;
  const paths: string[] = [];
  const found = /\\graphicspath\s*\{((?:\s*\{[^{}]*\})*)\s*\}/.exec(doc.toString());
  for (const folder of found?.[1].matchAll(/\{([^{}]*)\}/g) ?? []) {
    const path = folder[1].trim();
    if (path) paths.push(path.endsWith('/') ? path : `${path}/`);
  }
  graphicsCache.set(doc, paths);
  return paths;
}

/** The files to try for an \includegraphics path, in order; empty when it can't be drawn.
 * `main` leads from this file's folder to its main file's, like `../` for a chapter in its own
 * folder: TeX runs in the main file's folder, so a chapter's figures are found from there. */
export function graphicCandidates(path: string, folders: readonly string[], main = ''): string[] {
  const extension = /\.[A-Za-z0-9]+$/.exec(path.replace(/^.*\//, ''));
  if (extension && !DRAWN.test(path)) return [];
  const names = extension ? [path] : EXTENSIONS.map(ending => path + ending);
  const here = ['', ...folders];
  const roots = path.startsWith('/') ? [''] : main ? [...here.map(root => main + root), ...here] : here;
  return roots.flatMap(root => names.map(name => root + name)).slice(0, 36);
}

/** The way from a file the main file reads in, named from the main file's folder, back to
 * that folder: `../` for `chapters/intro.tex`. */
export function mainFolder(current: string | undefined): string {
  if (!current || current.startsWith('/') || current.startsWith('../')) return '';
  return '../'.repeat(current.split('/').length - 1);
}

/** The width an option list asks for, as a share of the text width, like `width=0.8\linewidth`. */
export function graphicWidth(options: string): number | null {
  const found = /(?:^|,)\s*width\s*=\s*([\d.]*)\s*\\(?:line|text|column)width/.exec(options.replace(/^\[|\]$/g, ''));
  if (!found) return null;
  const share = found[1] ? Number(found[1]) : 1;
  return Number.isFinite(share) && share > 0 ? Math.min(share, 1) : null;
}

export class GraphicWidget extends WidgetType {
  readonly path: string;
  readonly candidates: readonly string[];
  readonly width: number | null;
  constructor(path: string, candidates: readonly string[], width: number | null) {
    super();
    this.path = path;
    this.candidates = candidates;
    this.width = width;
  }
  override eq(other: GraphicWidget): boolean {
    return (
      other.path === this.path &&
      other.width === this.width &&
      other.candidates.join('\n') === this.candidates.join('\n')
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-tex-graphic-block';
    const fallback = () => {
      const label = document.createElement('span');
      label.className = 'cm-tex-label cm-tex-graphic';
      label.textContent = this.path;
      label.title = this.path;
      wrap.replaceChildren(label);
      view.requestMeasure();
    };
    const host = mediaHost(view);
    if (!host || !this.candidates.length) {
      fallback();
      return wrap;
    }
    const image = document.createElement('img');
    image.alt = this.path;
    image.title = this.path;
    if (this.width) image.style.width = `${Math.round(this.width * 100)}%`;
    let attempt = 0;
    const next = () => {
      const source = this.candidates[attempt++];
      if (source === undefined) return fallback();
      try {
        image.src = host.assets.imageURL(source);
      } catch {
        fallback();
      }
    };
    image.addEventListener('error', next);
    image.addEventListener('load', () => view.requestMeasure());
    wrap.append(image);
    next();
    return wrap;
  }
  override get estimatedHeight(): number {
    return 200;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
