import assert from 'node:assert/strict';
import { test } from 'node:test';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
};
const { rememberViewMode, rememberedViewMode } = await import('../../packages/editor/src/session/view-modes.ts');

test('each file opens again in the view the writer left it in', () => {
  assert.equal(rememberedViewMode('/paper/main.tex'), undefined);
  rememberViewMode('/paper/main.tex', 'visual');
  rememberViewMode('/paper/notes.md', 'source');
  assert.equal(rememberedViewMode('/paper/main.tex'), 'visual');
  assert.equal(rememberedViewMode('/paper/notes.md'), 'source');
  rememberViewMode('/paper/main.tex', 'source');
  assert.equal(rememberedViewMode('/paper/main.tex'), 'source');
  // An untitled document has no file to remember it by.
  rememberViewMode(null, 'visual');
  assert.equal(rememberedViewMode(null), undefined);
  // Storage someone else wrote is read with care.
  store.set('editor.viewModes', '{"a":"sideways","b":"visual"');
  assert.equal(rememberedViewMode('b'), undefined);
});

test('a TeX file opened for the first time opens as the last one was left', () => {
  store.clear();
  assert.equal(rememberedViewMode('/paper/sections/method.tex'), undefined);
  rememberViewMode('/paper/main.tex', 'visual');
  assert.equal(rememberedViewMode('/paper/sections/method.tex'), 'visual');
  rememberViewMode('/paper/sections/method.tex', 'source');
  assert.equal(rememberedViewMode('/paper/main.tex'), 'visual');
  assert.equal(rememberedViewMode('/paper/sections/intro.tex'), 'source');
  // Notes keep their own default.
  rememberViewMode('/notes/a.md', 'source');
  assert.equal(rememberedViewMode('/notes/b.md'), undefined);
});

test('the files left longest ago are forgotten first', () => {
  store.clear();
  for (let index = 0; index < 505; index++) rememberViewMode(`/f${index}.md`, 'visual');
  assert.equal(rememberedViewMode('/f0.md'), undefined);
  assert.equal(rememberedViewMode('/f504.md'), 'visual');
  assert.equal(Object.keys(JSON.parse(store.get('editor.viewModes')!)).length, 500);
});
