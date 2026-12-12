// The status line's word count, measured against the goal a document's front matter sets.
import { t } from './i18n.ts';

/** Words written against the goal the front matter sets, with a small bar that fills up. */
export function wordGoalItem(words: number, goal: number): HTMLElement {
  const item = document.createElement('span'),
    share = Math.min(1, words / goal);
  item.className = 'status-goal';
  item.classList.toggle('met', words >= goal);
  item.title = t('navigation.wordGoalHint', 'Word goal from the front matter: %ld', goal.toLocaleString());
  const bar = item.appendChild(document.createElement('span'));
  bar.className = 'status-goal-bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', String(goal));
  bar.setAttribute('aria-valuenow', String(Math.min(words, goal)));
  bar.style.setProperty('--share', `${Math.round(share * 1000) / 10}%`);
  item.append(t('navigation.wordGoal', '%ld of %ld words', words.toLocaleString(), goal.toLocaleString()));
  return item;
}
