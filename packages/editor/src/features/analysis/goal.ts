// Set Word Goal…: a small panel that writes `word-goal: N` into the document's front
// matter, so writers never have to know the key. The goal lives in the file itself,
// travels with it, and is what the status bar's progress reads.
import { StateEffect, StateField, type ChangeSpec, type Text } from '@codemirror/state';
import { EditorView, getPanel, showPanel, type Panel } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor } from '../../localization/index.ts';
import { compositionState } from '../source-mode/state.ts';
import { wordGoal } from './model.ts';

// Only a numeric goal counts: `goal: Finish chapter 3` is someone else's key.
const GOAL_LINE = /^(?:word[-_ ]?goal|goal)\s*:\s*["']?\d{1,8}["']?\s*(?:#.*)?$/i;
const MAX_GOAL = 10_000_000;

/** The front matter's closing line and the goal line inside it, when there is one. */
function frontMatter(doc: Text): { close: number; goal: number | null } | null {
  if (doc.lines < 2 || doc.line(1).text.trimEnd() !== '---') return null;
  let goal: number | null = null;
  for (let number = 2; number <= Math.min(doc.lines, 200); number++) {
    const text = doc.line(number).text;
    if (/^(?:---|\.\.\.)\s*$/.test(text)) return { close: number, goal };
    if (goal === null && GOAL_LINE.test(text)) goal = number;
  }
  return null;
}

/**
 * The change that sets the document's word goal, or removes it when `goal` is null.
 * An existing goal line is rewritten in place; otherwise the key joins the end of the
 * front matter, which is created when the document has none. Removing the only key
 * removes the front matter it leaves empty. Returns null when nothing would change.
 */
export function wordGoalChange(doc: Text, goal: number | null): ChangeSpec | null {
  const matter = frontMatter(doc);
  const line = `word-goal: ${goal}`;
  if (goal === null) {
    if (!matter || matter.goal === null) return null;
    const goalLine = doc.line(matter.goal);
    if (matter.close === 3) {
      // Only the goal was there: take the whole block and one blank line after it.
      const close = doc.line(matter.close);
      let to = close.to < doc.length ? close.to + 1 : close.to;
      if (matter.close < doc.lines && doc.line(matter.close + 1).text.trim() === '' && matter.close + 1 < doc.lines)
        to = doc.line(matter.close + 1).to + 1;
      return { from: 0, to, insert: '' };
    }
    return { from: goalLine.from, to: goalLine.to + 1, insert: '' };
  }
  if (matter?.goal != null) {
    const goalLine = doc.line(matter.goal);
    return goalLine.text === line ? null : { from: goalLine.from, to: goalLine.to, insert: line };
  }
  if (matter) return { from: doc.line(matter.close).from, insert: `${line}\n` };
  return { from: 0, insert: `---\n${line}\n---\n\n` };
}

/** A goal typed by the writer: blank or 0 clears it; null means it isn't a goal. */
export function parseGoal(value: string): number | 'clear' | null {
  const text = value.trim().replace(/[,\s_.'’]/g, '');
  if (text === '' || /^0+$/.test(text)) return 'clear';
  if (!/^\d{1,8}$/.test(text)) return null;
  const goal = Number(text);
  return goal <= MAX_GOAL ? goal : null;
}

interface GoalDraft {
  value: string;
  attempted: boolean;
}
const setGoalDraft = StateEffect.define<GoalDraft | null>();
const goalDraft = StateField.define<GoalDraft | null>({
  create: () => null,
  update: (draft, transaction) =>
    transaction.effects.reduce((value, effect) => (effect.is(setGoalDraft) ? effect.value : value), draft),
  provide: field => showPanel.from(field, draft => (draft ? createGoalPanel : null)),
});

function composing(view: EditorView): boolean {
  return view.composing || view.state.field(compositionState, false) === true;
}

function createGoalPanel(view: EditorView): Panel {
  const dom = document.createElement('form');
  dom.className = 'ot-goto-line ot-word-goal';
  const label = dom.appendChild(document.createElement('label'));
  const title = label.appendChild(document.createElement('span'));
  const input = label.appendChild(document.createElement('input'));
  input.name = 'word-goal';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.className = 'cm-textfield';
  const save = dom.appendChild(document.createElement('button'));
  save.type = 'submit';
  save.className = 'cm-button';
  const close = dom.appendChild(document.createElement('button'));
  close.type = 'button';
  close.className = 'cm-button';
  const note = dom.appendChild(document.createElement('output'));
  note.setAttribute('aria-live', 'polite');
  let inputComposing = false;
  const update = () => {
    const draft = view.state.field(goalDraft);
    if (!draft) return;
    if (!inputComposing && input.value !== draft.value) input.value = draft.value;
    const locale = view.state.facet(localeFacet);
    title.textContent = tFor(locale, 'goal.label');
    input.setAttribute('aria-label', title.textContent);
    input.placeholder = tFor(locale, 'goal.placeholder');
    save.textContent = tFor(locale, 'goal.save');
    close.textContent = tFor(locale, 'navigation.close');
    const invalid = draft.attempted && parseGoal(input.value) === null;
    input.setAttribute('aria-invalid', String(invalid));
    note.textContent = invalid ? tFor(locale, 'goal.invalid') : tFor(locale, 'goal.hint');
    note.classList.toggle('ot-word-goal-error', invalid);
    save.disabled = composing(view) || inputComposing || view.state.readOnly;
  };
  const dismiss = () => {
    if (composing(view) || inputComposing) return;
    view.dispatch({ effects: setGoalDraft.of(null) });
    view.focus();
  };
  close.addEventListener('click', dismiss);
  const commitInput = () => view.dispatch({ effects: setGoalDraft.of({ value: input.value, attempted: false }) });
  input.addEventListener('input', () => {
    if (!inputComposing) commitInput();
  });
  input.addEventListener('compositionstart', () => {
    inputComposing = true;
    update();
  });
  input.addEventListener('compositionend', () => {
    inputComposing = false;
    commitInput();
  });
  dom.addEventListener('keydown', event => {
    if (event.isComposing || composing(view) || inputComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    }
  });
  dom.addEventListener('submit', event => {
    event.preventDefault();
    if (composing(view) || inputComposing || view.state.readOnly) return;
    const goal = parseGoal(input.value);
    if (goal === null) {
      view.dispatch({ effects: setGoalDraft.of({ value: input.value, attempted: true }) });
      input.focus();
      return;
    }
    const changes = wordGoalChange(view.state.doc, goal === 'clear' ? null : goal);
    view.dispatch({ ...(changes ? { changes, userEvent: 'input.word-goal' } : {}), effects: setGoalDraft.of(null) });
    view.focus();
  });
  update();
  return {
    dom,
    top: true,
    mount: () => {
      input.focus();
      input.select();
    },
    update,
  };
}

/** Opens the word goal panel, filled with the document's current goal. */
export function setWordGoal(view: EditorView): boolean {
  if (composing(view) || view.state.readOnly) return false;
  if (!view.state.field(goalDraft))
    view.dispatch({ effects: setGoalDraft.of({ value: String(wordGoal(view.state.doc) ?? ''), attempted: false }) });
  const input = getPanel(view, createGoalPanel)?.dom.querySelector('input');
  input?.focus();
  input?.select();
  return true;
}

export const wordGoalPanel = goalDraft;
