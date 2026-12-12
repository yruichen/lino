import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
after(() => fixture.dom.window.close());
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { suggestionCard, suggestions } = await import('../../packages/editor/src/features/markdown/critic.ts');
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');

after(() => fixture.dom.window.close());
const prefs = {
  language: 'en',
  theme: 'system',
  theme_family: 'paper',
  custom_themes: [],
  body_font: '',
  background_image: '',
  background_opacity: 20,
  surface_opacity: 100,
  glass_style: 'solid',
  image_insertion: 'reference',
  use_theme_font_size: false,
  use_theme_line_height: false,
  auto_save: false,
  automatic_update_checks: false,
  include_prerelease_updates: true,
  font_size: 17,
  line_height: 170,
  page_width: 820,
  content_width: 'adaptive',
  spell_check: false,
  continue_lists: true,
  auto_pair: false,
  code_wrap: true,
  code_numbers: false,
  open_mode: 'visual',
  focus_mode: false,
  typewriter_mode: false,
  show_word_count: true,
  highlight_current_line: true,
  keep_blank_lines: false,
  indent_unit: '2',
  open_in: 'tab',
  window_layout: 'focus',
  interface_density: 'comfortable',
  latex_engine: 'xelatex',
  latex_auto_compile: false,
  auto_save_delay: 2,
  reopen_documents: false,
  latex_auto_compile_delay: 1500,
  latex_compile_on_save: true,
  library_path: '',
};

const raw =
  'The {++quick ++}fox {--really --}jumps {~~over~>past~~} the {==lazy==}{>>is it, though?<<} dog. \\{++literal++}';

function open(text = raw) {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, text, () => {});
  cleanups.push(() => {
    editor.destroy();
    mount.remove();
  });
  return { editor };
}
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach(close => close()));

test('suggestions are parsed with what accepting and rejecting each one leaves', () => {
  const opened = open();
  assert.deepEqual(
    suggestions(opened.editor.view.state).map(item => [item.kind, item.accepted, item.rejected]),
    [
      ['Addition', 'quick ', ''],
      ['Deletion', '', 'really '],
      ['Substitution', 'past', 'over'],
      ['Highlight', 'lazy', 'lazy'],
      ['Comment', '', ''],
    ],
  );
});

test('accepting or rejecting every suggestion leaves clean text, and one undo brings the markup back', () => {
  for (const [command, expected] of [
    ['accept-suggestions', 'The quick fox jumps past the lazy dog. \\{++literal++}'],
    ['reject-suggestions', 'The fox really jumps over the lazy dog. \\{++literal++}'],
  ] as const) {
    const opened = open();
    assert(opened.editor.command(command));
    assert.equal(opened.editor.read(), expected);
    assert(opened.editor.command('undo'));
    assert.equal(opened.editor.read(), raw);
  }
});

test('a selection resolves only the suggestions it touches, and nothing to resolve is reported', () => {
  {
    const opened = open();
    const from = raw.indexOf('{~~');
    opened.editor.select(from + 4, from + 6);
    assert(opened.editor.command('accept-suggestions'));
    assert.equal(
      opened.editor.read(),
      'The {++quick ++}fox {--really --}jumps past the {==lazy==}{>>is it, though?<<} dog. \\{++literal++}',
    );
  }
  {
    const opened = open('No suggestions {+ here +}.');
    assert(!opened.editor.command('reject-suggestions'));
  }
  {
    const opened = open('Keep {--this --}one.');
    assert(opened.editor.command('accept-suggestions'));
    assert.equal(opened.editor.read(), 'Keep one.');
  }
});

test('edit mode shows suggestions as tracked changes and hides their marks away from the cursor', () => {
  const opened = open();
  const view = opened.editor.view;
  opened.editor.select(raw.length);
  view.dispatch({});
  const html = view.contentDOM.innerHTML;
  assert.match(view.contentDOM.querySelector('.ot-critic-add')!.textContent!, /quick/);
  assert.match(view.contentDOM.querySelector('.ot-critic-delete')!.textContent!, /really/);
  assert.equal(view.contentDOM.querySelector('.ot-critic-comment')?.textContent, 'is it, though?');
  assert.doesNotMatch(html, /\{\+\+/);
  assert.doesNotMatch(html, /~&gt;/);
});

test('exported HTML writes suggestions as ins, del, mark and a comment', async () => {
  const html = await new ExportPlan({
    job_id: '1',
    session_id: '1',
    revision: '1',
    text: raw,
    label: 'draft.md',
    preferences: prefs,
  }).render({});
  const doc = new fixture.dom.window.DOMParser().parseFromString(html, 'text/html');
  const article = doc.querySelector('article')!;
  assert.deepEqual(
    [...article.querySelectorAll('ins, del, mark, .critic-comment')].map(node => [
      node.tagName.toLowerCase(),
      node.textContent,
    ]),
    [
      ['ins', 'quick '],
      ['del', 'really '],
      ['del', 'over'],
      ['ins', 'past'],
      ['mark', 'lazy'],
      ['span', 'is it, though?'],
    ],
  );
  assert.match(article.textContent!, /\{\+\+literal\+\+\}/);
});

test('hovering a suggestion offers to settle just that one', () => {
  const opened = open(),
    view = opened.editor.view;
  const card = (at: number) => suggestionCard(view, at)!.create(view).dom;
  const substitution = card(raw.indexOf('over'));
  const buttons = [...substitution.querySelectorAll('button')];
  assert.deepEqual(
    buttons.map(button => button.textContent),
    ['Accept', 'Reject'],
  );
  buttons[1].click();
  assert.match(opened.editor.read(), /jumps over the \{==lazy/);
  assert.match(opened.editor.read(), /\{\+\+quick/);
  assert.deepEqual(
    [...card(opened.editor.read().indexOf('is it')).querySelectorAll('button')].map(button => button.textContent),
    ['Delete Comment'],
  );
  assert.equal(suggestionCard(view, 1), null);
});
