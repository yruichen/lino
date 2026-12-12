import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM, settleDOM } from './dom.mts';
const fixture = setupDOM();
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
const { templateIds, templateText } = await import('../../packages/editor/src/features/templates/templates.ts');
after(() => fixture.dom.window.close());

test('each template has one caret mark and headings in the interface language', () => {
  for (const id of templateIds) {
    const text = templateText(id, 'en', '2026-12-12');
    assert.equal(text.split('\u0000').length, 2, id);
    assert(text.endsWith('\n'), id);
  }
  assert.equal(
    templateText('meeting', 'en', '2026-12-12').replace('\u0000', '|'),
    [
      '# Meeting notes · 2026-12-12',
      '',
      '**Attendees:** |',
      '',
      '## Agenda',
      '',
      '1. ',
      '',
      '## Notes',
      '',
      '## Decisions',
      '',
      '## Action items',
      '',
      '- [ ] ',
      '',
    ].join('\n'),
  );
  const paper = templateText('paper', 'zh-Hans', '2026-12-12');
  // Front matter keys stay in English for other tools; headings follow the interface.
  assert(paper.startsWith('---\ntitle: \u0000\nauthor: \ndate: 2026-12-12\n---\n\n## 摘要\n'));
});

test('an empty document offers templates, and choosing one fills it as one undo step', async () => {
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, '', () => {});
  const text = () => editor.view.state.doc.toString();
  try {
    await settleDOM();
    const buttons = [...mount.querySelectorAll<HTMLButtonElement>('.ot-template-starter button')];
    assert.deepEqual(
      buttons.map(button => button.textContent),
      ['Essay', 'Paper', 'Reading notes', 'Lecture notes', 'Meeting notes', 'Journal'],
    );
    buttons.find(button => button.dataset.template === 'reading')!.click();
    await settleDOM();
    assert(text().startsWith('---\ntitle: \nauthors: \nyear: \nsource: \n---\n\n## Summary\n'));
    assert.equal(editor.view.state.selection.main.head, '---\ntitle: '.length);
    assert.equal(mount.querySelector('.ot-template-starter'), null);
    assert(editor.command('undo'));
    await settleDOM();
    assert.equal(text(), '');
    assert(mount.querySelector('.ot-template-starter'));
    // A document with text is left alone, and the note says how to start a new one.
    editor.view.dispatch({ changes: { from: 0, insert: 'Draft' } });
    assert.equal(editor.command('template-essay'), false);
    await settleDOM();
    assert.equal(text(), 'Draft');
    assert.match(mount.querySelector('.ot-notice')?.textContent ?? '', /empty document/);
    // Blank lines alone count as empty, so the menu command works in a fresh document too.
    editor.view.dispatch({ changes: { from: 0, to: 5, insert: '\n\n' } });
    assert(editor.command('template-journal'));
    assert.match(text(), /^# \d{4}-\d\d-\d\d\n\n## Today\n\n\n\n## Notes/);
  } finally {
    editor.destroy();
  }
});

test('a read-only document offers no templates', async () => {
  const mount = fixture.mount();
  const editor = new MarkdownEditor(mount, '', () => {});
  try {
    editor.setReadOnly(true);
    await settleDOM();
    assert.equal(mount.querySelector('.ot-template-starter'), null);
    assert.equal(editor.command('template-essay'), false);
  } finally {
    editor.destroy();
  }
});
