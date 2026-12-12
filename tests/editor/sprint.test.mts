import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signedWords, sprintClock, WritingSprint } from '../../packages/shell/src/sprint.ts';

const minute = 60_000;

test('a sprint counts the words added from where each document stood', () => {
  const sprint = new WritingSprint(25, 0);
  sprint.count('a', 1200, 0);
  assert.equal(sprint.words(), 0, 'what was already written does not count');
  sprint.count('a', 1350, minute);
  assert.equal(sprint.words(), 150);
  // Another note opened partway counts from its own words, and both add up.
  sprint.count('b', 40, 2 * minute);
  sprint.count('b', 90, 3 * minute);
  assert.equal(sprint.words(), 200);
  // Cutting text takes words away again.
  sprint.count('a', 1300, 4 * minute);
  assert.equal(sprint.words(), 150);
});

test('the clock runs down, ends on time and sums up in whole minutes', () => {
  const sprint = new WritingSprint(15, 1000);
  assert.equal(sprint.remaining(1000), 15 * minute);
  assert.equal(sprint.done(1000 + 15 * minute - 1), false);
  assert.equal(sprint.done(1000 + 15 * minute), true);
  assert.equal(sprint.remaining(1000 + 20 * minute), 0);
  sprint.count('a', 10, 1000);
  sprint.count('a', 60, 2 * minute);
  assert.deepEqual(sprint.summary(1000 + 15 * minute, true), { minutes: 15, words: 50, finished: true });
  assert.deepEqual(sprint.summary(1000 + 7 * minute, false), { minutes: 7, words: 50, finished: false });
  assert.equal(sprint.summary(1000 + 10_000, false).minutes, 1, 'a sprint stopped at once still reads one minute');
});

test('a count that arrives just before a document switch is given back to the new document', () => {
  const sprint = new WritingSprint(25, 0);
  sprint.count('a', 500, 0);
  sprint.count('a', 520, 10_000);
  // The next document's first count reaches the window before it says it switched.
  sprint.count('a', 3000, 20_000);
  sprint.switched('a', 20_200);
  sprint.count('b', 3000, 20_300);
  assert.equal(sprint.words(), 20);
  sprint.count('b', 3010, 30_000);
  assert.equal(sprint.words(), 30);
});

test('an ordinary switch keeps every word written', () => {
  const sprint = new WritingSprint(25, 0);
  sprint.count('a', 500, 0);
  sprint.count('a', 600, 10_000);
  sprint.switched('a', 60_000);
  sprint.count('b', 200, 60_100);
  assert.equal(sprint.words(), 100);
  // Typing in the old note just before switching, to a count that differs, is kept too.
  sprint.count('b', 210, 70_000);
  sprint.switched('b', 70_100);
  sprint.count('a', 600, 70_200);
  assert.equal(sprint.words(), 110);
});

test('times read as minutes and seconds, and words carry their sign', () => {
  assert.equal(sprintClock(25 * minute), '25:00');
  assert.equal(sprintClock(61_000), '1:01');
  assert.equal(sprintClock(500), '0:01');
  assert.equal(sprintClock(0), '0:00');
  assert.equal(signedWords(156), '+156');
  assert.equal(signedWords(-12), '−12');
  assert.equal(signedWords(0), '0');
});
