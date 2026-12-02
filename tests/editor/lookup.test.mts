import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupDOM } from './dom.mts';
import type { EntryLookup } from '../../packages/protocol/src/generated/EntryLookup.ts';
import { LookupPanel, type LookupHost } from '../../packages/editor/src/features/bibliography/lookup.ts';

setupDOM();

const FOUND = {
  status: 'found' as const,
  key: 'lamport1978',
  text: '@article{lamport1978,\n  title = {Time, clocks}\n}',
  doi: '10.1145/359545.359563',
  title: 'Time, clocks',
  author: 'Lamport',
  year: '1978',
} satisfies EntryLookup;

function panel(answers: (input: string) => Promise<EntryLookup>, have?: { key: string; from: number }) {
  const added: [string, string][] = [];
  const shown: number[] = [];
  const host: LookupHost = {
    lookUp: answers,
    existing: doi => (have && doi === FOUND.doi ? have : undefined),
    add: (text, key) => added.push([text, key]),
    show: position => shown.push(position),
    readOnly: () => false,
  };
  const lookup = new LookupPanel(host);
  document.body.append(lookup.button, lookup.element);
  const input = lookup.element.querySelector('input')!;
  const ask = async (text: string) => {
    input.value = text;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  const text = () => lookup.element.querySelector('.ot-library-lookup-result')!.textContent;
  return { lookup, ask, text, added, shown };
}

test('a found entry is previewed and added only when asked', async () => {
  const { lookup, ask, text, added } = panel(async () => FOUND);
  lookup.button.click();
  assert.equal(lookup.element.hidden, false);
  await ask('10.1145/359545.359563');
  assert.match(text(), /Time, clocks/);
  assert.match(text(), /Lamport · 1978 · 10\.1145\/359545\.359563/);
  assert.deepEqual(added, []);
  (lookup.element.querySelector('.ot-library-lookup-add') as HTMLButtonElement).click();
  assert.deepEqual(added, [[FOUND.text, 'lamport1978']]);
  assert.equal(lookup.element.hidden, true);
});

test('an entry the library has already is shown instead of added again', async () => {
  const { lookup, ask, text, added, shown } = panel(async () => FOUND, { key: 'Lamport78', from: 42 });
  lookup.open();
  await ask('10.1145/359545.359563');
  assert.match(text(), /Lamport78/);
  assert.equal(lookup.element.querySelector('.ot-library-lookup-add'), null);
  (lookup.element.querySelector('.ot-library-lookup-secondary') as HTMLButtonElement).click();
  assert.deepEqual([added, shown], [[], [42]]);
});

test('a failure says why, and only the latest answer is shown', async () => {
  let release: (found: EntryLookup) => void = () => {};
  const slow = new Promise<EntryLookup>(resolve => (release = resolve));
  const { lookup, ask, text } = panel(input =>
    input === 'slow' ? slow : Promise.resolve({ status: 'failed', reason: 'not-an-identifier' }),
  );
  lookup.open();
  await ask('slow');
  await ask('hello');
  assert.match(text(), /not a DOI/);
  release(FOUND);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(text(), /not a DOI/);
});
