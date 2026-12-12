// The writing check: when it's on, the prose of each visible paragraph is read by the rules
// in rules.ts and what they find is underlined. Hovering an underline explains it, with a
// button to apply the fix and one to ignore it for the rest of the session.
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  hoverTooltip,
  showTooltip,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type Locale } from '../../localization/index.ts';
import { MASK, checkProse, type Issue } from './rules.ts';

export const setWritingCheck = StateEffect.define<boolean>();
const ignoreIssue = StateEffect.define<string>();

/** Whether the check is on, and the issues set aside this session, by kind and text. */
export const writingCheck = StateField.define<{ on: boolean; ignored: ReadonlySet<string> }>({
  create: () => ({ on: false, ignored: new Set() }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setWritingCheck)) value = { ...value, on: effect.value };
      if (effect.is(ignoreIssue)) value = { ...value, ignored: new Set([...value.ignored, effect.value]) };
    }
    return value;
  },
});

// Inline nodes whose text isn't prose, and the marks around formatted text.
const masked =
  /^(?:InlineCode|URL|Autolink|HTMLTag|Comment|Image|LinkMark|LinkLabel|LinkTitle|EmphasisMark|CodeMark|StrikethroughMark|HighlightMark|ScriptMark|Escape|Entity|InlineMath|FootnoteReference|ReferenceMark|Critic\w*)$/;

/** A paragraph's text with every part that isn't prose replaced by MASK, length kept. */
function prose(state: EditorState, paragraph: SyntaxNode): string {
  const chars = state.sliceDoc(paragraph.from, paragraph.to).split('');
  const visit = (node: SyntaxNode) => {
    if (masked.test(node.name)) {
      for (let i = node.from; i < node.to; i++) chars[i - paragraph.from] = MASK;
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  };
  for (let child = paragraph.firstChild; child; child = child.nextSibling) visit(child);
  // A list item's or quote's continuation marks start some lines.
  return chars.join('').replace(/\n[ \t]*(?:>[ \t]?)+/g, line => '\n' + MASK.repeat(line.length - 1));
}

const issueKey = (state: EditorState, issue: Issue) =>
  `${issue.kind}:${state.sliceDoc(issue.from, issue.to).toLowerCase()}`;

/** The issues in the paragraphs between `from` and `to`, less the ones ignored. */
export function issuesIn(state: EditorState, from = 0, to = state.doc.length): Issue[] {
  const { ignored } = state.field(writingCheck);
  const locale = state.facet(localeFacet);
  const found: Issue[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (node.name !== 'Paragraph')
        return /^(?:FencedCode|CodeBlock|MathBlock|HTMLBlock|FrontMatter|Table)$/.test(node.name) ? false : undefined;
      for (const issue of checkProse(prose(state, node.node), node.from, locale))
        if (!ignored.has(issueKey(state, issue))) found.push(issue);
      return false;
    },
  });
  return found;
}

const marks = {
  repeated: Decoration.mark({ class: 'ot-check ot-check-repeated' }),
  spaces: Decoration.mark({ class: 'ot-check ot-check-spaces' }),
  punctuation: Decoration.mark({ class: 'ot-check ot-check-punctuation' }),
  wordy: Decoration.mark({ class: 'ot-check ot-check-wordy' }),
  long: Decoration.mark({ class: 'ot-check-long' }),
};

function decorations(view: EditorView): DecorationSet {
  if (!view.state.field(writingCheck).on) return Decoration.none;
  const ranges = [];
  for (const { from, to } of view.visibleRanges)
    for (const issue of issuesIn(view.state, from, to)) ranges.push(marks[issue.kind].range(issue.from, issue.to));
  return Decoration.set(ranges, true);
}

const underline = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.startState.field(writingCheck) !== update.state.field(writingCheck) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.decorations = decorations(update.view);
    }
  },
  { decorations: plugin => plugin.decorations },
);

/** The words of the message and fix button for an issue. */
export function describe(state: EditorState, issue: Issue): { message: string; fix?: string } {
  const locale: Locale = state.facet(localeFacet);
  switch (issue.kind) {
    case 'repeated':
      return {
        message: tFor(locale, 'check.repeated', { word: issue.detail ?? '' }),
        fix: tFor(locale, 'check.remove'),
      };
    case 'spaces':
      return { message: tFor(locale, 'check.spaces'), fix: tFor(locale, 'check.oneSpace') };
    case 'punctuation':
      return { message: tFor(locale, 'check.punctuation'), fix: tFor(locale, 'check.remove') };
    case 'wordy':
      return {
        message: tFor(locale, 'check.wordy', { phrase: issue.detail ?? '' }),
        fix: tFor(locale, 'check.use', { text: issue.replacement ?? '' }),
      };
    case 'long':
      return { message: tFor(locale, 'check.long') };
  }
}

/** Applies an issue's fix as one undo step, leaving the caret after it. */
export function applyFix(view: EditorView, issue: Issue): boolean {
  if (issue.replacement === undefined || view.state.readOnly) return false;
  view.dispatch({
    changes: { from: issue.from, to: issue.to, insert: issue.replacement },
    selection: EditorSelection.cursor(issue.from + issue.replacement.length),
    // Marked like an accepted completion, so features that track typed changes track a fix too.
    userEvent: 'input.complete',
  });
  view.focus();
  return true;
}

/** The hover card for an issue: what it is, its fix if it has one, and Ignore. */
export function issueCard(view: EditorView, issue: Issue): HTMLElement {
  const { message, fix } = describe(view.state, issue);
  const dom = document.createElement('div');
  dom.className = 'ot-check-card';
  const text = document.createElement('p');
  text.textContent = message;
  dom.append(text);
  const actions = document.createElement('div');
  actions.className = 'ot-check-actions';
  const button = (label: string, className: string, run: () => void) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.addEventListener('mousedown', event => event.preventDefault());
    element.addEventListener('click', run);
    actions.append(element);
  };
  if (fix) button(fix, 'ot-check-fix', () => applyFix(view, issue));
  button(tFor(view.state.facet(localeFacet), 'check.ignore'), 'ot-check-ignore', () =>
    view.dispatch({ effects: ignoreIssue.of(issueKey(view.state, issue)) }),
  );
  dom.append(actions);
  return dom;
}

/** The issue under `pos`, preferring a short one over the long sentence around it. */
export function issueAt(state: EditorState, pos: number, side: -1 | 1 = 1): Issue | null {
  if (!state.field(writingCheck).on) return null;
  const touching = issuesIn(state, pos, pos).filter(issue =>
    side < 0 ? issue.from < pos && pos <= issue.to : issue.from <= pos && pos < issue.to,
  );
  return touching.sort((a, b) => a.to - a.from - (b.to - b.from))[0] ?? null;
}

const hover = hoverTooltip((view, pos, side) => {
  const issue = issueAt(view.state, pos, side);
  return issue
    ? { pos: issue.from, end: issue.to, above: true, create: () => ({ dom: issueCard(view, issue) }) }
    : null;
});

// Turning the check on says how many suggestions it found, so an empty result isn't silent.
const checkNotice = StateEffect.define<{ pos: number; text: string } | null>();
const noticeField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(checkNotice))
        value = effect.value && {
          pos: effect.value.pos,
          above: true,
          create: () => {
            const dom = document.createElement('div');
            dom.className = 'ot-check-notice';
            dom.setAttribute('role', 'status');
            dom.textContent = (effect.value as { text: string }).text;
            return { dom };
          },
        };
    return value && tr.docChanged ? null : value;
  },
  provide: field => showTooltip.from(field),
});
const timers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

/** Turns the check on or off and says what it found. */
export function toggleWritingCheck(view: EditorView, on = !view.state.field(writingCheck).on): boolean {
  const locale = view.state.facet(localeFacet);
  view.dispatch({ effects: setWritingCheck.of(on) });
  const count = on ? issuesIn(view.state).length : 0;
  const text = on
    ? count
      ? tFor(locale, 'check.found', { count })
      : tFor(locale, 'check.clean')
    : tFor(locale, 'check.off');
  view.dispatch({ effects: checkNotice.of({ pos: view.state.selection.main.head, text }) });
  clearTimeout(timers.get(view));
  timers.set(
    view,
    setTimeout(() => {
      if (view.dom.isConnected) view.dispatch({ effects: checkNotice.of(null) });
    }, 2500),
  );
  return true;
}

export const writingCheckExtension: Extension = [writingCheck, underline, hover, noticeField];
