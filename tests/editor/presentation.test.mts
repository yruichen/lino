import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { showTooltip } from '@codemirror/view';
import { undoDepth } from '@codemirror/commands';
import { forceParsing } from '@codemirror/language';
import { changeComposition } from '../../packages/editor/src/features/source-mode/state.ts';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

test('repeated composition keeps heading sizes and surrounding rendered Markdown stable while mapping input', async () => {
  const raw =
    '# Heading\n\n> Quote\n\n- Bullet\n\n- [ ] Task\n\n---\n\n[label](https://example.com) and [^note]\n\n[^note]: Footnote\n\n[TOC]\n\nbody';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.indexOf('Heading') + 'Heading'.length);
    const classes = () => [...mount.querySelectorAll('.cm-line')].map(line => line.className);
    const baseline = classes();
    for (const character of ['甲', '🙂', '乙']) {
      const task = mount.querySelector<HTMLInputElement>('.ot-task-checkbox');
      const rule = mount.querySelector('hr.ot-horizontal-rule');
      const note = mount.querySelector('.ot-footnote-ref');
      const toc = mount.querySelector('.ot-document-toc');
      assert(task && rule && note && toc);
      editor.view.contentDOM.dispatchEvent(
        new fixture.dom.window.CompositionEvent('compositionstart', { bubbles: true }),
      );
      assert.equal(editor.composing(), true);
      assert.deepEqual(classes(), baseline);
      const from = editor.view.state.selection.main.head;
      editor.view.dispatch({
        changes: { from, insert: character },
        selection: { anchor: from + character.length },
        userEvent: 'input.type.compose',
      });
      assert.deepEqual(classes(), baseline);
      assert(mount.querySelector('.ot-task-checkbox') === task, 'task DOM survives provisional input');
      assert(mount.querySelector('hr.ot-horizontal-rule') === rule, 'rule DOM survives provisional input');
      assert(mount.querySelector('.ot-footnote-ref') === note, 'footnote DOM survives provisional input');
      assert(mount.querySelector('.ot-document-toc') === toc, 'TOC DOM survives provisional input');
      assert(!editor.view.contentDOM.textContent!.includes('https://example.com'));
      editor.view.contentDOM.dispatchEvent(
        new fixture.dom.window.CompositionEvent('compositionend', { bubbles: true, data: character }),
      );
      await settleDOM();
      assert.equal(editor.composing(), false);
      assert.deepEqual(classes(), baseline);
      assert.equal(editor.view.state.selection.main.head, from + character.length);
    }
    assert.equal(editor.read(), raw.replace('Heading', 'Heading甲🙂乙'));
    // The checkbox callback must use its new source offset after composition.
    mount.querySelector<HTMLInputElement>('.ot-task-checkbox')!.click();
    assert.equal(editor.read(), raw.replace('Heading', 'Heading甲🙂乙').replace('[ ]', '[x]'));
    assert(editor.command('undo'));
    assert.equal(editor.read(), raw.replace('Heading', 'Heading甲🙂乙'));
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('composition defers new Markdown structure until commit and source mode stays literal', () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'title', () => {});
  try {
    editor.view.dispatch({ effects: changeComposition.of(true) });
    editor.view.dispatch({
      changes: { from: 0, insert: '# ' },
      selection: { anchor: 2 },
      userEvent: 'input.type.compose',
    });
    assert.equal(mount.querySelector('.ot-heading'), null);
    editor.view.dispatch({ effects: changeComposition.of(false) });
    assert(mount.querySelector('.ot-heading-1'));
    editor.command('source');
    editor.view.dispatch({ effects: changeComposition.of(true) });
    assert.equal(mount.querySelector('.ot-heading'), null);
    assert.equal(editor.view.contentDOM.textContent, '# title');
    editor.view.dispatch({ effects: changeComposition.of(false) });
    assert.equal(mount.querySelector('.ot-heading'), null);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('visual lists mark depth, task items show only their checkbox, and inline code and front matter are styled', () => {
  const raw = '---\ntitle: Notes\n---\n\nUse `code` here.\n\n- Outer\n  - Inner\n\n- [x] Done\n- [ ] Open\n\nend';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    const bullets = [...mount.querySelectorAll('.ot-list-bullet')].map(bullet => bullet.textContent);
    assert.deepEqual(bullets, ['•', '◦']);
    const tasks = [...mount.querySelectorAll('.ot-task-checkbox')];
    assert.equal(tasks.length, 2);
    for (const task of tasks) assert.equal(task.closest('.cm-line')!.textContent!.trim().startsWith('-'), false);
    assert.equal(mount.querySelectorAll('.cm-line.ot-task-done').length, 1);
    assert.equal(mount.querySelector('.ot-inline-code')!.textContent, 'code');
    assert.equal(mount.querySelectorAll('.cm-line.ot-frontmatter-line').length, 3);
    assert(mount.querySelector('.cm-line.ot-frontmatter-first.ot-frontmatter-line'));
    assert.equal(editor.read(), raw);
    editor.select(raw.indexOf('Done'));
    // Editing inside a task reveals its source marker again.
    assert(mount.querySelector('.ot-task-done')!.textContent!.startsWith('- '));
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('visual headings, quotes, lists and rules render while source mode and literal code retain their actual text', () => {
  const raw =
    'start\n\n# Title\n\n## Subtitle\n\n> Quoted text\n\n- Bullet\n\n---\n\n```text\n# literal\n> literal\n```';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    // Parsing is incremental. Complete this small fixture before asserting
    // decorations, rather than depending on the constructor's time slice.
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    assert(mount.querySelector('.ot-heading-1'));
    assert(mount.querySelector('.ot-heading-2'));
    assert(mount.querySelector('.ot-quote-line'));
    assert(mount.querySelector('.ot-list-bullet'));
    assert(mount.querySelector('hr.ot-horizontal-rule'));
    assert(mount.querySelector('.ot-code-first'));
    assert(mount.querySelector('.ot-code-last'));
    assert.equal(mount.querySelectorAll('.ot-heading').length, 2);
    assert.equal(editor.read(), raw);
    assert.equal(undoDepth(editor.view.state), 0);
    editor.command('source');
    assert.equal(mount.querySelector('.ot-heading, .ot-quote-line, .ot-horizontal-rule, .ot-code-framed'), null);
    assert.equal(editor.read(), raw);
    assert(mount.querySelector('.cm-content')!.textContent!.includes('# literal'));
    editor.command('visual');
    assert(mount.querySelector('.ot-heading-1'));
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('selection formatting toolbar edits the same document history and stays keyboard accessible', async () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'hello world', () => {});
  try {
    editor.select(0, 5);
    await settleDOM();
    const toolbar = mount.querySelector<HTMLElement>('.ot-selection-toolbar');
    assert(toolbar);
    const bold = toolbar.querySelector<HTMLButtonElement>('.ot-format-bold');
    assert(bold);
    assert.equal(bold.getAttribute('aria-label'), 'Bold');
    bold.click();
    assert.equal(editor.read(), '**hello** world');
    assert.equal(undoDepth(editor.view.state), 1);
    assert(editor.command('undo'));
    assert.equal(editor.read(), 'hello world');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('safe HTML renders in visual mode, keeps source editing available and never executes active content', async () => {
  const raw = '<div class="callout"><strong>Block HTML</strong></div>\n\nInline <u>HTML</u> <script>alert(1)</script>';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-html-block strong')?.textContent, 'Block HTML');
    assert.equal(mount.querySelector('.ot-html-inline u')?.textContent, 'HTML');
    assert.equal(mount.querySelectorAll('script').length, 0);
    assert.equal(editor.read(), raw);
    mount
      .querySelector<HTMLElement>('.ot-html-block')!
      .dispatchEvent(new fixture.dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(editor.view.state.selection.main.head, 0);
    assert.equal(mount.querySelector('.ot-html-block'), null);
    editor.command('source');
    assert(mount.querySelector('.cm-content')?.textContent?.includes('<div class="callout">'));
    editor.command('visual');
    editor.select(raw.length);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-html-block strong')?.textContent, 'Block HTML');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('a README with HTML wrappers and links keeps rendering the Markdown that follows them', async () => {
  // The shape of many project READMEs: a centred header split by blank lines into
  // separate HTML blocks, inline links in a paragraph, then ordinary Markdown.
  const raw = [
    '<div align="center">',
    '',
    '# Title',
    '<font size="4">',
    ' <a href="https://example.com/a">Author</a><sup>1</sup>',
    '<br>',
    '<sup>1</sup>Place',
    '</font>',
    '',
    '<a href="https://example.com/page">Page</a> | <a href="https://example.com/paper">Paper</a>',
    '',
    '<p><strong>Accepted at a conference</strong></p>',
    '',
    '</div>',
    '',
    '## Installation',
    '',
    'Weights ```model.pth``` go in *place*.',
    '',
    '>```',
    '>import x',
    '>```',
    '',
    'end',
  ].join('\n');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    await settleDOM();
    const line = (text: string) => [...mount.querySelectorAll('.cm-line')].find(row => row.textContent === text);
    assert(line('Installation')?.classList.contains('ot-heading-2'));
    assert(line('Weights model.pth go in place.'));
    assert.deepEqual(
      [...mount.querySelectorAll('.ot-code-line')].map(row => row.textContent),
      ['import x'],
    );
    assert.equal(mount.querySelector('.ot-html-suppressed'), null);
    // The wrapper's opening and closing tags show nothing on their own.
    assert.equal(mount.querySelectorAll('.ot-html-empty').length, 2);
    assert.equal(mount.querySelector('.ot-html-block a')?.textContent, 'Author');
    // The wrapper's alignment reaches the Markdown and HTML between its two blocks only.
    assert(line('Title')?.classList.contains('ot-align-center'));
    assert(mount.querySelector('.ot-html-block a')?.closest('.ot-html-block')?.classList.contains('ot-align-center'));
    assert(!line('Installation')?.classList.contains('ot-align-center'));
    assert.equal(editor.read(), raw);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('a document opens rendered at its first line until the cursor is placed there', async () => {
  const raw = '<div class="intro"><strong>Top</strong></div>\n\n# Heading\n\ntext';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    await settleDOM();
    assert.equal(editor.view.state.selection.main.head, 0);
    assert.equal(mount.querySelector('.ot-html-block strong')?.textContent, 'Top');
    editor.select(0);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-html-block'), null);
    assert(mount.querySelector('.cm-content')?.textContent?.includes('<div class="intro">'));
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('HTML comments hide in visual mode until the cursor reaches them', async () => {
  const raw = '<!-- block note -->\n\nbefore <!-- inline note --> after\n\nend';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    await settleDOM();
    assert.equal(mount.querySelectorAll('.ot-html-empty').length, 1);
    assert(!mount.querySelector('.cm-content')?.textContent?.includes('note'));
    editor.select(raw.indexOf('inline'));
    await settleDOM();
    assert(mount.querySelector('.cm-content')?.textContent?.includes('<!-- inline note -->'));
    assert.equal(editor.read(), raw);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('HTML that renders to nothing is shown as source only when something unsafe was removed', async () => {
  const raw = '</div>\n\n<div></div>\n\n<custom-tag />\n\n<iframe src="https://example.com"></iframe>\n\nend';
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    await settleDOM();
    assert.equal(mount.querySelectorAll('.ot-html-empty').length, 3);
    assert.deepEqual(
      [...mount.querySelectorAll('.ot-html-suppressed')].map(block => block.textContent),
      ['<iframe src="https://example.com"></iframe>'],
    );
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('escapes, entities, quoted HTML, collapsed references and other untidy Markdown render as text', async () => {
  const raw = [
    '# Title   ##',
    '\\*not italic\\* &copy; &bogus; &amp;',
    'line\\',
    'next',
    '',
    '> quoted',
    '>',
    '> <div align="center"><b>Inside</b></div>',
    '',
    '[ref][] and $$x^2$$ inline',
    '',
    '- item',
    '',
    '  ```js',
    '  code',
    '  ```',
    '',
    'multi <span',
    'title="x">line</span> tag',
    '',
    '[ref]: https://example.com',
  ].join('\n');
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  const lines = () => [...mount.querySelectorAll('.cm-line')];
  const text = (line: Element) => line.textContent?.replace(/​/g, '') ?? '';
  try {
    assert(forceParsing(editor.view, editor.view.state.doc.length, 50));
    editor.select(raw.length);
    await settleDOM();
    assert.equal(text(lines()[0]!), 'Title');
    assert.deepEqual(
      [...mount.querySelectorAll('.ot-literal')].map(literal => literal.textContent),
      ['*', '*', '©', '&bogus;', '&'],
    );
    assert.equal(text(lines()[1]!), '*not italic* © &bogus; &');
    assert.equal(text(lines()[2]!), 'line');
    const quoted = mount.querySelector('.ot-html-quoted');
    assert.equal(quoted?.textContent, 'Inside');
    assert(!lines().some(line => line.contains(quoted) && text(line).includes('>')));
    assert.equal(mount.querySelector('.ot-document-link')?.textContent, 'ref');
    assert(mount.querySelector('.ot-preview-inline'));
    assert(!lines().some(line => /^[ >]+$/.test(text(line))));
    assert.equal(editor.read(), raw);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('properties follow their mapped image range, occupy a local tooltip and preserve the draft and document', async () => {
  const raw = 'start\n\n![alt](local.png)\n\nend',
    mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    editor.select(raw.indexOf('alt'));
    editor.command('image-properties');
    const form = mount.querySelector('.ot-media-panel')!;
    assert(form.classList.contains('cm-tooltip'));
    assert(!form.closest('.cm-panels'));
    assert.equal(editor.view.state.facet(showTooltip).filter(Boolean)[0]!.pos, raw.indexOf('!'));
    const input = form.querySelector<HTMLInputElement>('input[name=image-alt]')!;
    input.value = 'draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    editor.view.dispatch({ changes: { from: 0, insert: 'prefix\n' } });
    await settleDOM();
    assert.equal(editor.view.state.facet(showTooltip).filter(Boolean)[0]!.pos, raw.indexOf('!') + 7);
    assert.equal(mount.querySelector<HTMLInputElement>('input[name=image-alt]')!.value, 'draft');
    assert.equal(editor.read(), 'prefix\n' + raw);
    form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(mount.querySelector('.ot-media-panel'), null);
    assert.equal(editor.read(), 'prefix\n' + raw);
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('explicit insertion takes precedence over automatic code tools; Escape dismisses tools without interrupting composition', () => {
  const raw = '```js\nlet x = 1\n```',
    mount = fixture.mount(),
    editor = new MarkdownEditor(mount, raw, () => {});
  try {
    editor.select(8);
    assert.equal(mount.querySelector('.ot-code-tools'), null);
    assert(editor.command('code-language'));
    assert(mount.querySelector('.ot-code-tools'));
    assert.equal(document.activeElement, mount.querySelector('[data-code-language-input]'));
    assert(editor.command('insert-table'));
    assert(mount.querySelector('.ot-table-insert'));
    assert.equal(mount.querySelector('.ot-code-tools'), null);
    assert.equal(editor.view.state.facet(showTooltip).filter(Boolean).length, 1);
    mount
      .querySelector('.ot-table-insert')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    editor.command('code-language');
    const form = mount.querySelector('.ot-code-tools')!;
    editor.view.dispatch({ effects: changeComposition.of(true) });
    form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert(mount.querySelector('.ot-code-tools'));
    editor.view.dispatch({ effects: changeComposition.of(false) });
    form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(mount.querySelector('.ot-code-tools'), null);
    assert.equal(editor.read(), raw);
    assert.equal(undoDepth(editor.view.state), 0);
  } finally {
    editor.destroy();
    mount.remove();
  }
});
