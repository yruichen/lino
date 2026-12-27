import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorSelection } from '@codemirror/state';
import { undoDepth } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { codeOptions } from '../../packages/editor/src/features/code/state.ts';
import { modeState } from '../../packages/editor/src/features/source-mode/state.ts';
import { writingOptions } from '../../packages/editor/src/features/writing/state.ts';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());
const values = {
  language: 'en',
  theme: 'dark',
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
  font_size: 20,
  line_height: 180,
  page_width: 960,
  content_width: 'fixed',
  spell_check: true,
  continue_lists: true,
  auto_pair: false,
  smart_punctuation: false,
  code_wrap: false,
  code_numbers: true,
  open_mode: 'visual',
  focus_mode: false,
  typewriter_mode: false,
  writing_check: false,
  show_word_count: true,
  highlight_current_line: true,
  keep_blank_lines: false,
  indent_unit: '2',
  open_in: 'tab',
  window_layout: 'focus',
  interface_density: 'comfortable',
  interface_text: 'standard',
  animations: true,
  show_status_bar: true,
  start_with: 'welcome',
  code_font: '',
  line_numbers: true,
  app_icon: 'system',
  latex_engine: 'xelatex',
  latex_auto_compile: false,
  auto_save_delay: 2,
  reopen_documents: false,
  latex_auto_compile_delay: 1500,
  latex_compile_on_save: true,
  library_path: '',
  snippets: [],
};
test('host viewport changes preserve text, selection and history', () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'Writing', () => {});
  try {
    editor.view.dispatch({ changes: { from: 7, insert: ' more' }, selection: EditorSelection.cursor(4) });
    const before = editor.snapshot(),
      history = undoDepth(editor.view.state);
    for (const width of [1080, 811, 970, 1080]) editor.setViewportWidth(width);
    assert.equal(editor.view.dom.style.width, '1080px');
    editor.setViewportWidth(NaN);
    editor.setViewportWidth(0);
    assert.equal(editor.view.dom.style.width, '1080px');
    assert.deepEqual(editor.snapshot(), before);
    assert.equal(undoDepth(editor.view.state), history);
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('empty page reuse rejects any undo or redo history even while frozen', () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '', () => {});
  try {
    editor.setReadOnly(true);
    assert.equal(editor.canReplaceEmpty(), true);
    editor.setReadOnly(false);
    editor.view.dispatch({ changes: { from: 0, insert: 'A thought' } });
    assert.equal(editor.canReplaceEmpty(), false);
    editor.command('undo');
    assert.equal(editor.read(), '');
    editor.setReadOnly(true);
    assert.equal(editor.canReplaceEmpty(), false);
    editor.setReadOnly(false);
    editor.command('redo');
    assert.equal(editor.read(), 'A thought');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('effective preferences change appearance/layout/input projection without editing or resetting history', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '- item\n', () => {});
  try {
    editor.view.dispatch({
      changes: { from: editor.view.state.doc.length, insert: 'body' },
      selection: EditorSelection.cursor(11),
    });
    const raw = editor.read(),
      selection = editor.view.state.selection.toJSON(),
      history = undoDepth(editor.view.state);
    await editor.applyPreferences(values);
    await settleDOM();
    assert.equal(getComputedStyle(editor.view.contentDOM).maxWidth, '960px');
    assert.equal(getComputedStyle(editor.view.contentDOM).marginLeft, 'auto');
    assert.equal(getComputedStyle(editor.view.contentDOM).marginRight, 'auto');
    assert.equal(getComputedStyle(editor.view.contentDOM).flexGrow, '0');
    assert.equal(getComputedStyle(editor.view.contentDOM).paddingTop, '40px');
    assert.equal(getComputedStyle(editor.view.scrollDOM).justifyContent, 'center');
    assert.equal(editor.view.dom.dataset.appearance, 'dark');
    assert.equal(editor.view.contentDOM.getAttribute('spellcheck'), 'true');
    assert.deepEqual(editor.view.state.field(codeOptions), { wrap: false, numbers: true });
    assert.equal(editor.read(), raw);
    assert.deepEqual(editor.view.state.selection.toJSON(), selection);
    assert.equal(undoDepth(editor.view.state), history);
    await editor.applyPreferences({ ...values, theme: 'light', spell_check: false, content_width: 'adaptive' });
    await settleDOM();
    assert.equal(getComputedStyle(editor.view.contentDOM).maxWidth, 'var(--ot-reading-width)');
    assert.equal(getComputedStyle(editor.view.contentDOM).marginLeft, 'auto');
    assert.equal(getComputedStyle(editor.view.contentDOM).marginRight, 'auto');
    assert.equal(editor.view.dom.dataset.appearance, 'light');
    assert.equal(editor.view.contentDOM.getAttribute('spellcheck'), 'false');
    editor.command('undo');
    assert.equal(editor.read(), '- item\n');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('Edit mode spaces blocks evenly unless blank lines are kept as typed', async () => {
  // Blank lines in the source, none between a paragraph, a heading and a code fence,
  // and blank lines inside the code that belong to it.
  const raw = 'one\n\n\n\ntwo\n#### Example:\n```sh\na\n\nb\n```\nend';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  const spacing = () =>
    [...mount.querySelectorAll('.cm-line')].map(line =>
      [...line.classList].filter(name => name.startsWith('ot-block-gap')).join(' '),
    );
  try {
    await editor.applyPreferences(values);
    editor.select(raw.length);
    await settleDOM();
    assert.deepEqual(spacing(), [
      '',
      'ot-block-gap',
      'ot-block-gap-folded',
      'ot-block-gap-folded',
      '',
      'ot-block-gap-before ot-block-gap-after',
      '',
      '',
      '',
      'ot-block-gap-before',
    ]);
    // The cursor among the blank lines shows them as typed, so it has a line to stand on.
    editor.select(raw.indexOf('\n\n') + 2);
    await settleDOM();
    assert.deepEqual(spacing().slice(1, 4), ['', '', '']);
    editor.select(raw.length);
    await editor.applyPreferences({ ...values, keep_blank_lines: true });
    await settleDOM();
    assert(spacing().every(name => name === ''));
    await editor.applyPreferences(values);
    editor.command('source');
    await settleDOM();
    assert(spacing().every(name => name === ''));
    assert.equal(editor.read(), raw);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('a quote spaces its paragraphs like the page, and HTML that shows nothing leaves no gap', async () => {
  const raw = '> one\n>\n>\n> two\n\n<!-- note -->\n\nend';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    await editor.applyPreferences(values);
    editor.select(raw.length);
    await settleDOM();
    const spacing = [...mount.querySelectorAll('.cm-line')].map(line =>
      [...line.classList].filter(name => name.startsWith('ot-block-gap')).join(' '),
    );
    // The comment draws no line of its own: the blank line before it folds, the one after it is the gap.
    assert.deepEqual(spacing, [
      '',
      'ot-block-gap',
      'ot-block-gap-folded',
      '',
      'ot-block-gap-folded',
      'ot-block-gap',
      '',
    ]);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('list continuation follows the effective preference without changing ordinary Enter or literal code', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '- item', () => {});
  try {
    await editor.applyPreferences(values);
    editor.select(editor.view.state.doc.length);
    editor.view.focus();
    editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    );
    assert.equal(editor.read(), '- item\n- ');
    editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    );
    assert.equal(editor.read(), '- item\n\n');
    editor.command('undo');
    assert.equal(editor.read(), '- item\n- ');
    editor.command('undo');
    assert.equal(editor.read(), '- item');
    await editor.applyPreferences({ ...values, continue_lists: false });
    editor.select(editor.view.state.doc.length);
    editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    );
    assert.equal(editor.read(), '- item\n');
    // The setting only governs Return; Backspace still removes list and quote markup.
    editor.view.dispatch({
      changes: { from: 0, to: editor.view.state.doc.length, insert: '> quoted' },
      selection: { anchor: 2 },
    });
    editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true }),
    );
    assert.equal(editor.read(), 'quoted');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('auto-pairing follows the preference for typed brackets and quotes', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'say ', () => {});
  const type = (text: string) => {
    const { view } = editor,
      { from, to } = view.state.selection.main;
    const handled = view.state
      .facet(EditorView.inputHandler)
      .some(handler => handler(view, from, to, text, () => view.state.update({ changes: { from, to, insert: text } })));
    if (!handled) view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
  };
  try {
    await editor.applyPreferences(values);
    editor.select(4);
    type('(');
    assert.equal(editor.read(), 'say (');
    await editor.applyPreferences({ ...values, auto_pair: true });
    type('"');
    assert.equal(editor.read(), 'say (""');
    type('hi');
    // Typing the closing quote steps over the one already inserted.
    type('"');
    assert.equal(editor.read(), 'say ("hi"');
    type('[');
    assert.equal(editor.read(), 'say ("hi"[]');
    await editor.applyPreferences({ ...values, auto_pair: false });
    editor.select(editor.view.state.doc.length);
    type('[');
    assert.equal(editor.read(), 'say ("hi"[][');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('indentation uses the chosen unit and the current line tint can be turned off', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'item\n', () => {});
  try {
    await editor.applyPreferences({ ...values, indent_unit: '4' });
    editor.select(0);
    editor.command('indent');
    assert.equal(editor.read(), '    item\n');
    await editor.applyPreferences({ ...values, indent_unit: 'tab' });
    editor.command('indent');
    // One more level is one tab; the spaces already there are left as typed.
    assert.equal(editor.read(), '\t    item\n');
    await settleDOM();
    assert.ok(mount.querySelector('.cm-activeLine'));
    await editor.applyPreferences({ ...values, highlight_current_line: false });
    await settleDOM();
    assert.equal(mount.querySelector('.cm-activeLine'), null);
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('settings from a host that predates the indentation key indent by two spaces', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'item\n', () => {});
  try {
    const { indent_unit: _omitted, ...older } = values;
    await editor.applyPreferences(older as typeof values);
    editor.select(0);
    editor.command('indent');
    assert.equal(editor.read(), '  item\n');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('LaTeX source follows the editing and appearance settings', async () => {
  const { LatexEditor } = await import('../../packages/editor/src/profiles/latex.ts');
  const mount = fixture.mount(),
    editor = new LatexEditor(mount, 'item\n', () => {});
  try {
    await editor.applyPreferences({ ...values, indent_unit: '4', font_size: 20 });
    editor.view.dispatch({ selection: { anchor: 0 } });
    editor.command('indent');
    assert.equal(editor.read(), '    item\n');
    await settleDOM();
    const content = mount.querySelector<HTMLElement>('.cm-content')!;
    const style = fixture.dom.window.getComputedStyle(content);
    assert.match(style.fontFamily, /monospace/);
    assert.match(style.fontSize, /18px/);
    // Source fills the pane from the line numbers to the right edge, not a centred column.
    assert.equal(style.maxWidth, 'none');
    assert.equal(style.flexGrow, '1');
    const scroller = fixture.dom.window.getComputedStyle(mount.querySelector('.cm-scroller')!);
    assert.equal(scroller.justifyContent, 'flex-start');
    // The scrollbar's room is kept, so the text's width never depends on whether it overflows.
    assert.equal(scroller.overflowY, 'scroll');
    assert.ok(mount.querySelector('.cm-activeLine'));
    await editor.applyPreferences({ ...values, highlight_current_line: false, body_font: 'Iosevka' });
    await settleDOM();
    assert.equal(mount.querySelector('.cm-activeLine'), null);
    assert.match(fixture.dom.window.getComputedStyle(content).fontFamily, /^"Iosevka"/);
    // A code font is for source, so it comes before the text's.
    await editor.applyPreferences({ ...values, body_font: 'Iosevka', code_font: 'Fira Code' });
    await settleDOM();
    assert.match(fixture.dom.window.getComputedStyle(content).fontFamily, /^"Fira Code"/);
    assert.ok(mount.querySelector('.cm-lineNumbers'));
    // The numbers go, and the fold marks beside them stay.
    await editor.applyPreferences({ ...values, line_numbers: false });
    await settleDOM();
    assert.equal(mount.querySelector('.cm-lineNumbers'), null);
    assert.ok(mount.querySelector('.cm-foldGutter'));
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('a document opens in the preferred mode and writing modes without losing per-document toggles', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '# Title\n\nBody\n', () => {});
  try {
    await editor.applyPreferences({ ...values, open_mode: 'source', focus_mode: true });
    assert.equal(editor.view.state.field(modeState), 'source');
    assert.equal(editor.view.state.field(writingOptions).focus, true);
    assert.equal(editor.view.state.field(writingOptions).typewriter, false);
    editor.command('visual');
    editor.command('focus-mode');
    assert.equal(editor.view.state.field(writingOptions).focus, false);
    // Unrelated changes keep this document's choices.
    await editor.applyPreferences({ ...values, open_mode: 'source', focus_mode: true, font_size: 22 });
    assert.equal(editor.view.state.field(modeState), 'visual');
    assert.equal(editor.view.state.field(writingOptions).focus, false);
    // Changing a writing-mode setting applies it; changing the opening mode does not switch an open document.
    await editor.applyPreferences({ ...values, open_mode: 'visual', focus_mode: true, typewriter_mode: true });
    assert.equal(editor.view.state.field(writingOptions).typewriter, true);
    assert.equal(editor.view.state.field(modeState), 'visual');
    assert.equal(undoDepth(editor.view.state), 0);
    assert.equal(editor.read(), '# Title\n\nBody\n');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
test('cancelling a temporary freeze cannot unlock a document lock or change its text/history', () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'body', () => {});
  try {
    editor.setDocumentReadOnly(true);
    editor.setReadOnly(true);
    editor.setReadOnly(false);
    assert(editor.view.state.readOnly);
    assert.equal(editor.command('bold'), false);
    assert.equal(editor.read(), 'body');
    assert.equal(undoDepth(editor.view.state), 0);
    editor.setDocumentReadOnly(false);
    editor.select(0, 4);
    assert(editor.command('bold'));
    assert.equal(editor.read(), '**body**');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('theme families, both appearances and a DIY palette keep the same writing session and explicit typography', async () => {
  const { builtinThemes } = await import('../../packages/editor/src/themes/catalog.ts');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '# Heading\n\nA paragraph.\n', () => {});
  try {
    editor.view.dispatch({
      changes: { from: editor.view.state.doc.length, insert: 'More.' },
      selection: EditorSelection.cursor(14),
    });
    const raw = editor.read(),
      selection = editor.view.state.selection.toJSON(),
      history = undoDepth(editor.view.state);
    for (const family of builtinThemes)
      for (const appearance of ['light', 'dark']) {
        await editor.applyPreferences({
          ...values,
          theme: appearance,
          theme_family: family.id,
          use_theme_font_size: true,
          use_theme_line_height: true,
        });
        await settleDOM();
        assert.equal(
          editor.view.dom.style.getPropertyValue('--ot-background'),
          (appearance === 'dark' ? family.dark : family.light).colors.bg,
        );
        assert.equal(
          editor.view.dom.style.getPropertyValue('--ot-reading-width'),
          `max(${family.reading_width}px, 61.80339887498948%)`,
        );
        assert.equal(editor.read(), raw);
        assert.deepEqual(editor.view.state.selection.toJSON(), selection);
        assert.equal(undoDepth(editor.view.state), history);
      }
    const custom = structuredClone(builtinThemes[0]);
    custom.id = 'custom-writing';
    custom.name = 'Writing';
    custom.dark.colors.bg = '#123456';
    await editor.applyPreferences({
      ...values,
      theme_family: custom.id,
      custom_themes: [custom],
      body_font: 'Georgia',
    });
    await settleDOM();
    assert.equal(editor.view.dom.style.getPropertyValue('--ot-background'), '#123456');
    assert.equal(getComputedStyle(editor.view.contentDOM).fontFamily.startsWith('"Georgia"'), true);
    assert.equal(getComputedStyle(editor.view.contentDOM).lineHeight, '1.8');
    assert.equal(editor.read(), raw);
    assert.deepEqual(editor.view.state.selection.toJSON(), selection);
    assert.equal(undoDepth(editor.view.state), history);
    editor.command('undo');
    assert.equal(editor.read(), '# Heading\n\nA paragraph.\n');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('page backdrop follows the active editor palette and appearance', async () => {
  const mount = fixture.mount();
  mount.id = 'editor';
  const editor = new MarkdownEditor(mount, 'Writing', () => {});
  try {
    await editor.applyPreferences({ ...values, theme_family: 'grove', theme: 'light' });
    await settleDOM();
    const page = mount.ownerDocument.documentElement;
    assert.equal(
      page.style.getPropertyValue('--ot-background'),
      editor.view.dom.style.getPropertyValue('--ot-background'),
    );
    assert.equal(page.style.colorScheme, 'light');
    await editor.applyPreferences({ ...values, theme_family: 'grove', theme: 'dark' });
    await settleDOM();
    assert.equal(
      page.style.getPropertyValue('--ot-background'),
      editor.view.dom.style.getPropertyValue('--ot-background'),
    );
    assert.equal(page.style.colorScheme, 'dark');
    assert.equal(editor.read(), 'Writing');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('documents open with the writing check when the setting is on, and the toggle still works per document', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'The the end.', () => {});
  try {
    await editor.applyPreferences(values);
    assert.equal(editor.status().writingCheck, false);
    await editor.applyPreferences({ ...values, writing_check: true });
    assert.equal(editor.status().writingCheck, true);
    assert(editor.command('check-writing'));
    assert.equal(editor.status().writingCheck, false);
    // Another preference change leaves this document's toggle alone.
    await editor.applyPreferences({ ...values, writing_check: true, spell_check: false });
    assert.equal(editor.status().writingCheck, false);
  } finally {
    editor.destroy();
  }
});

test('smart punctuation follows its setting', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '', () => {});
  const typeQuote = () => {
    const { from, to } = editor.view.state.selection.main;
    const insert = () => editor.view.state.update({ changes: { from, to, insert: '"' } });
    if (!editor.view.state.facet(EditorView.inputHandler).some(handler => handler(editor.view, from, to, '"', insert)))
      editor.view.dispatch(insert());
  };
  try {
    await editor.applyPreferences(values);
    typeQuote();
    assert.equal(editor.view.state.doc.toString(), '"');
    await editor.applyPreferences({ ...values, smart_punctuation: true });
    editor.view.dispatch({ changes: { from: 0, to: 1, insert: '' } });
    typeQuote();
    assert.equal(editor.view.state.doc.toString(), '\u201c');
  } finally {
    editor.destroy();
  }
});
