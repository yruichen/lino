import type { ChangeSpec, EditorState } from '@codemirror/state';
import { hoverTooltip, type EditorView, type Tooltip } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';
import { syntaxTree } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { InlineContext, MarkdownConfig } from '@lezer/markdown';

// CriticMarkup: suggested changes written into the text itself, the way an editor marks up
// someone's draft. {++added++}, {--deleted--}, {~~old~>new~~}, {==highlighted==} and
// {>>a comment<<}. Edit mode shows them as tracked changes; Accept and Reject resolve them.

type Kind = 'Addition' | 'Deletion' | 'Substitution' | 'Highlight' | 'Comment';
const openers: Record<string, [Kind, string]> = {
  '++': ['Addition', '++}'],
  '--': ['Deletion', '--}'],
  '~~': ['Substitution', '~~}'],
  '==': ['Highlight', '==}'],
  '>>': ['Comment', '<<}'],
};

export const criticSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'CriticAddition', style: tags.inserted },
    { name: 'CriticDeletion', style: tags.deleted },
    { name: 'CriticSubstitution', style: tags.changed },
    { name: 'CriticOld', style: tags.deleted },
    { name: 'CriticNew', style: tags.inserted },
    { name: 'CriticHighlight', style: tags.special(tags.content) },
    { name: 'CriticComment', style: tags.comment },
    { name: 'CriticMark', style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: 'CriticMarkup',
      before: 'Link',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 123 /* { */) return -1;
        const opener = openers[cx.slice(pos + 1, pos + 3)];
        if (!opener) return -1;
        const [kind, closer] = opener;
        const body = pos + 3,
          close = cx.slice(body, cx.end).indexOf(closer);
        if (close < 0) return -1;
        const end = body + close,
          children = [cx.elt('CriticMark', pos, body)];
        if (kind === 'Substitution') {
          const arrow = cx.slice(body, end).indexOf('~>');
          if (arrow < 0) return -1;
          children.push(
            cx.elt('CriticOld', body, body + arrow),
            cx.elt('CriticMark', body + arrow, body + arrow + 2),
            cx.elt('CriticNew', body + arrow + 2, end),
          );
        }
        children.push(cx.elt('CriticMark', end, end + closer.length));
        return cx.addElement(cx.elt(`Critic${kind}`, pos, end + closer.length, children));
      },
    },
  ],
};

export interface Suggestion {
  kind: Kind;
  from: number;
  to: number;
  /** What the text reads once the suggestion is accepted, and once it is rejected. */
  accepted: string;
  rejected: string;
}

const kinds = new Set(['CriticAddition', 'CriticDeletion', 'CriticSubstitution', 'CriticHighlight', 'CriticComment']);

/** The suggestions in a document, in order. */
export function suggestions(state: EditorState): Suggestion[] {
  const found: Suggestion[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (!kinds.has(node.name)) return;
      const kind = node.name.slice(6) as Kind,
        text = state.sliceDoc(node.from, node.to);
      const inner = text.slice(3, -3);
      let accepted = inner,
        rejected = inner;
      if (kind === 'Addition') rejected = '';
      else if (kind === 'Deletion') accepted = '';
      else if (kind === 'Comment') accepted = rejected = '';
      else if (kind === 'Substitution') {
        const arrow = inner.indexOf('~>');
        rejected = inner.slice(0, arrow);
        accepted = inner.slice(arrow + 2);
      }
      found.push({ kind, from: node.from, to: node.to, accepted, rejected });
      return false;
    },
  });
  return found;
}

/**
 * Accepts or rejects the suggestions the selection touches, or all of them when nothing is
 * selected. Comments go either way, since what they were about has been settled; so does a
 * highlight's mark, keeping its text.
 */
export function resolveSuggestions(view: EditorView, accept: boolean): boolean {
  if (view.state.readOnly) return false;
  const ranges = view.state.selection.ranges.filter(range => !range.empty);
  return settle(
    view,
    suggestions(view.state).filter(
      item => !ranges.length || ranges.some(range => range.from < item.to && range.to > item.from),
    ),
    accept,
  );
}

function settle(view: EditorView, chosen: Suggestion[], accept: boolean): boolean {
  if (!chosen.length || view.state.readOnly) return false;
  const changes: ChangeSpec[] = chosen.map(item => {
    const insert = accept ? item.accepted : item.rejected;
    let to = item.to;
    // A suggestion that leaves nothing behind takes one of the spaces around it with it.
    if (!insert && view.state.sliceDoc(item.from - 1, item.from) === ' ' && view.state.sliceDoc(to, to + 1) === ' ')
      to++;
    return { from: item.from, to, insert };
  });
  view.dispatch({ changes, userEvent: 'input.critic', scrollIntoView: true });
  return true;
}

/** Hovering a suggestion offers to accept or reject just that one; a comment or a
 * highlight on its own is simply removed. */
export function suggestionCard(view: EditorView, position: number): Tooltip | null {
  const item = suggestions(view.state).find(entry => position >= entry.from && position <= entry.to);
  if (!item || view.state.readOnly) return null;
  return {
    pos: item.from,
    end: item.to,
    above: true,
    create: () => {
      const dom = document.createElement('div'),
        locale = view.state.facet(localeFacet);
      dom.className = 'ot-critic-actions';
      const button = (label: string, accept: boolean) => {
        const element = dom.appendChild(document.createElement('button'));
        element.type = 'button';
        element.textContent = label;
        element.addEventListener('mousedown', event => event.preventDefault());
        element.addEventListener('click', () => {
          // The text may have changed under the card; settle what is there now.
          const current = suggestions(view.state).find(entry => entry.from === item.from && entry.kind === item.kind);
          if (current) settle(view, [current], accept);
          view.focus();
        });
      };
      if (item.kind === 'Comment') button(tFor(locale, 'critic.deleteComment'), true);
      else if (item.kind === 'Highlight') button(tFor(locale, 'critic.removeHighlight'), true);
      else {
        button(tFor(locale, 'critic.accept'), true);
        button(tFor(locale, 'critic.reject'), false);
      }
      return { dom };
    },
  };
}
export const suggestionActions = hoverTooltip(suggestionCard);

/** Turns CriticMarkup into <ins>, <del>, <mark> and comment spans in exported HTML. */
export function criticExport(md: import('markdown-it').MarkdownIt): void {
  md.inline.ruler.before('emphasis', 'critic', (state, silent) => {
    const start = state.pos;
    if (state.src.charCodeAt(start) !== 123) return false;
    const opener = openers[state.src.slice(start + 1, start + 3)];
    if (!opener) return false;
    const [kind, closer] = opener;
    const end = state.src.indexOf(closer, start + 3);
    if (end < 0) return false;
    const inner = state.src.slice(start + 3, end);
    if (kind === 'Substitution' && !inner.includes('~>')) return false;
    if (!silent) {
      const add = (tag: string, text: string, className?: string) => {
        const open = state.push(`critic_${tag}_open`, tag, 1);
        if (className) open.attrSet('class', className);
        const content = state.push('text', '', 0);
        content.content = text;
        state.push(`critic_${tag}_close`, tag, -1);
      };
      if (kind === 'Addition') add('ins', inner);
      else if (kind === 'Deletion') add('del', inner);
      else if (kind === 'Highlight') add('mark', inner);
      else if (kind === 'Comment') add('span', inner, 'critic-comment');
      else {
        const arrow = inner.indexOf('~>');
        add('del', inner.slice(0, arrow));
        add('ins', inner.slice(arrow + 2));
      }
    }
    state.pos = end + closer.length;
    return true;
  });
}
