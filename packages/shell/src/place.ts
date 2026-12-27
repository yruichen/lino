// Redrawing a part of the window without disturbing what did not change. An element taken
// out of the page and put back loses its scroll position, the keyboard, and a press that
// has not been released yet, so a redraw leaves in place whatever is still wanted.

/** Puts `nodes` in `parent` in order, leaving those already in place untouched. */
export function placeChildren(parent: HTMLElement, nodes: HTMLElement[]): void {
  const kept = new Set<Element>(nodes);
  for (const child of [...parent.children]) if (!kept.has(child)) child.remove();
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
}

/** Whether something is being typed in `part`. */
function typedIn(part: HTMLElement): boolean {
  const field = document.activeElement;
  return !!field && part.contains(field) && field.matches('input, textarea, [contenteditable]');
}

/** Parts of a screen made again only when what they show differs from the last redraw. */
export class KeptParts {
  private readonly parts = new Map<string, HTMLElement>();
  /** The part called `name`, as already in the page when `made` would look the same, or
   * while something is typed in it. What a part does when pressed must not depend on
   * anything it does not show. */
  part(name: string, made: HTMLElement): HTMLElement {
    const before = this.parts.get(name);
    if (before && (before.isEqualNode(made) || typedIn(before))) return before;
    this.parts.set(name, made);
    return made;
  }
}
