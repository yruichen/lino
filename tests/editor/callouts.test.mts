import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { forceParsing } from '@codemirror/language';
import { readCalloutLine } from '../../packages/editor/src/features/markdown/callouts.ts';
import { setLocale } from '../../packages/editor/src/localization/index.ts';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
after(() => fixture.dom.window.close());

test('callout markers follow GitHub and Obsidian forms and reject look-alikes', () => {
  assert.deepEqual(readCalloutLine('[!NOTE]'), { kind: 'note', title: '', length: 7 });
  assert.deepEqual(readCalloutLine('[!warning]'), { kind: 'warning', title: '', length: 10 });
  assert.deepEqual(readCalloutLine('[!Tip]- Read *this* first  '), {
    kind: 'tip',
    title: 'Read *this* first',
    length: 8,
  });
  assert.deepEqual(readCalloutLine('[!CAUTION]   '), { kind: 'caution', title: '', length: 13 });
  for (const text of ['[!NOTES]', '[!NOTE]text', '[NOTE]', ' [!NOTE]', '[!note', 'Text [!NOTE]', '[!info]'])
    assert.equal(readCalloutLine(text), undefined, text);
});

const doc = (classes: string) => classes.split(' ');
test('a callout tints its quote, shows its label and keeps the source byte for byte', async () => {
  const raw =
    'Intro\n\n> [!NOTE]\n> Useful *context*.\n> Second line.\n\n> [!WARNING] Mind the gap\n> Body\n\n> Plain quote\n\n> Outer\n> > [!TIP]\n> > Nested\n';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(0);
    await settleDOM();
    const lines = [...mount.querySelectorAll<HTMLElement>('.cm-line')];
    const byText = (text: string) => lines.find(line => line.textContent!.includes(text))!;
    const note = byText('Useful'),
      noteTitle = lines[2];
    assert.deepEqual(
      ['ot-callout', 'ot-callout-note', 'ot-callout-title'].filter(name => doc(noteTitle.className).includes(name)),
      ['ot-callout', 'ot-callout-note', 'ot-callout-title'],
    );
    assert.equal(noteTitle.querySelector('.ot-callout-label')?.textContent, 'Note');
    assert(noteTitle.querySelector('.ot-callout-label svg.ot-callout-icon'));
    assert(!noteTitle.textContent!.includes('[!NOTE]'));
    assert(doc(note.className).includes('ot-callout-note'));
    assert(!doc(note.className).includes('ot-callout-title'));
    assert(doc(byText('Second line').className).includes('ot-callout-last'));
    // A title of its own replaces the label and keeps its text; only the icon stands in.
    const warning = byText('Mind the gap');
    assert(doc(warning.className).includes('ot-callout-warning'));
    assert.equal(warning.querySelector('.ot-callout-label')?.textContent, '');
    assert.equal(warning.textContent, 'Mind the gap');
    // Plain and nested quotes stay quotes.
    assert(doc(byText('Plain quote').className).includes('ot-quote-line'));
    assert(!byText('Plain quote').className.includes('ot-callout'));
    assert(!byText('Nested').className.includes('ot-callout'));
    assert(byText('[!TIP]'));
    assert.equal(editor.read(), raw);

    // With the cursor inside, the marker shows as written and the box stays.
    editor.select(raw.indexOf('Useful'));
    await settleDOM();
    const revealed = [...mount.querySelectorAll<HTMLElement>('.cm-line')][2];
    assert(revealed.textContent!.includes('[!NOTE]'));
    assert(doc(revealed.className).includes('ot-callout-note'));
    assert(!revealed.querySelector('.ot-callout-label'));

    // Labels follow the interface language.
    editor.select(0);
    setLocale('zh-Hans');
    await settleDOM();
    assert.equal(mount.querySelector('.ot-callout-label')?.textContent, '备注');

    // Source mode shows plain Markdown.
    editor.command('toggle-source');
    await settleDOM();
    assert.equal(mount.querySelectorAll('.ot-callout-label, .ot-callout').length, 0);
    assert.equal(editor.read(), raw);
  } finally {
    setLocale('en');
    editor.destroy();
    mount.remove();
  }
});

test('exported callouts carry their kind and title, drop the marker and leave other quotes alone', async () => {
  const raw =
    '> [!IMPORTANT]\n> Back up **first**.\n\n> [!caution] Do *not* rush\n> Slowly.\n\n> [!TIP]\n\n> Plain\n\n> > [!NOTE]\n> > Nested\n';
  const preferences = { theme: 'light', theme_family: 'paper', custom_themes: [], font_size: 17, line_height: 170 };
  const plan = new ExportPlan({
    job_id: '1',
    session_id: '1',
    revision: '1',
    text: raw,
    label: 'notes.md',
    preferences: preferences as never,
  });
  const html = await plan.render({});
  const page = new fixture.dom.window.DOMParser().parseFromString(html, 'text/html');
  const callouts = [...page.querySelectorAll('blockquote.callout')];
  assert.deepEqual(
    callouts.map(quote => quote.className),
    ['callout callout-important', 'callout callout-caution', 'callout callout-tip'],
  );
  assert.deepEqual(
    callouts.map(quote => quote.querySelector('.callout-title')?.textContent),
    ['Important', 'Do not rush', 'Tip'],
  );
  assert(callouts[0].querySelector('p:not(.callout-title) strong'));
  assert(callouts[1].querySelector('.callout-title em'));
  assert.equal(callouts[2].querySelectorAll('p').length, 1);
  assert(!page.body.textContent!.includes('[!IMPORTANT]'));
  assert(!page.body.textContent!.includes('[!caution]'));
  assert(page.body.textContent!.includes('[!NOTE]'));
  assert.equal(page.querySelectorAll('blockquote').length, 6);
  assert.match(html, /\.callout-important\{border-left-color:#8250df/);
});
