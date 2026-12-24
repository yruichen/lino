import assert from 'node:assert/strict';
import { test } from 'node:test';

test('Version History lists earlier saves, compares one and restores it as one undo step', async () => {
  const { setupDOM, settleDOM } = await import('./dom.mts');
  const fixture = setupDOM();
  const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
  const { changeAt, changeCard } = await import('../../packages/editor/src/features/compare/compare.ts');
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const versions: Record<string, string> = {
    // Seconds ago, so the save is still today's just after midnight.
    [now - 1000]: 'The dog sat.\n',
    [now - 3 * 24 * hour]: 'A cat sat.\n',
  };
  const asked: string[] = [];
  const assets = {
    request: async (operation: string, payload = '') => {
      asked.push(`${operation} ${payload}`.trim());
      if (operation === 'list-versions')
        return JSON.stringify(
          Object.entries(versions).map(([saved, text]) => ({ saved: Number(saved), bytes: text.length })),
        );
      if (operation === 'read-version') return versions[payload] ?? null;
      throw new Error('unexpected');
    },
    imageURL: () => '',
  };
  const mount = fixture.mount();
  const editor = new MarkdownEditor(
    mount,
    'The cat sat.\n',
    () => {},
    undefined,
    async () => {},
    assets as never,
  );
  const text = () => editor.view.state.doc.toString();
  const panel = () => mount.querySelector<HTMLElement>('.ot-history');
  try {
    // Unsaved, the panel explains that versions start with the first save.
    assert(editor.command('version-history'));
    await settleDOM();
    assert.match(panel()!.textContent!, /Save this document to start keeping its earlier versions/);
    panel()!.querySelectorAll('button')[1].click();
    assert.equal(panel(), null);
    assert.deepEqual(asked, []);

    editor.setBaseline(text());
    await settleDOM();
    assert(editor.command('version-history'));
    await settleDOM();
    await settleDOM();
    const select = panel()!.querySelector('select')!;
    assert.deepEqual(asked, ['list-versions']);
    // Newest first, after a placeholder, with when and how big.
    assert.equal(select.options.length, 3);
    assert.match(select.options[1].textContent!, /^Today /);
    assert.equal(select.value, '');

    select.value = String(now - 3 * 24 * hour);
    select.dispatchEvent(new fixture.dom.window.Event('change'));
    await settleDOM();
    await settleDOM();
    assert.equal(asked.at(-1), `read-version ${now - 3 * 24 * hour}`);
    assert.equal(mount.querySelector('.ot-notice')?.textContent, 'Changes since this version: 1');
    assert.equal(mount.querySelector('.ot-change-added')?.textContent, 'The');
    const card = changeCard(editor.view, changeAt(editor.view.state, 0)!);
    assert.equal(card.querySelector('p')?.textContent, 'Changed since this version');

    // Restore replaces the text, closes the panel and can be undone.
    const restore = [...panel()!.querySelectorAll('button')].find(button => button.textContent === 'Restore')!;
    assert.equal(restore.disabled, false);
    restore.click();
    await settleDOM();
    assert.equal(text(), 'A cat sat.\n');
    assert.equal(panel(), null);
    assert.equal(mount.querySelectorAll('.ot-change-added, .ot-change-removed').length, 0);
    assert.match(
      mount.querySelector('.ot-notice')!.textContent!,
      /^Restored the version from .*Undo brings your text back\.$/,
    );
    assert(editor.command('undo'));
    assert.equal(text(), 'The cat sat.\n');

    // Done goes back to how it was: Show Changes off, comparing with the last save.
    assert(editor.command('version-history'));
    await settleDOM();
    await settleDOM();
    const again = panel()!.querySelector('select')!;
    again.value = String(now - 1000);
    again.dispatchEvent(new fixture.dom.window.Event('change'));
    await settleDOM();
    await settleDOM();
    assert.equal(editor.status().showChanges, true);
    panel()!.dispatchEvent(new fixture.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settleDOM();
    assert.equal(panel(), null);
    assert.equal(editor.status().showChanges, false);
    assert.equal(text(), 'The cat sat.\n');
  } finally {
    editor.destroy();
    fixture.dom.window.close();
  }
});

test('earlier saves are labelled by day and the host list is checked', async () => {
  const { versionTime, parseVersions } = await import('../../packages/editor/src/features/compare/history.ts');
  const now = new Date(2026, 11, 12, 15, 0);
  assert.match(versionTime('en', new Date(2026, 11, 12, 9, 5).getTime(), now), /^Today 9:05/);
  assert.match(versionTime('en', new Date(2026, 11, 11, 18, 30).getTime(), now), /^Yesterday 6:30/);
  assert.match(versionTime('en', new Date(2026, 10, 2, 8, 0).getTime(), now), /Nov 2, 2026/);
  assert.match(versionTime('zh-Hans', new Date(2026, 11, 12, 9, 5).getTime(), now), /^今天 /);
  assert.deepEqual(parseVersions('[{"saved":1,"bytes":2},{"saved":3,"bytes":4},{"saved":"x"}]'), [
    { saved: 3, bytes: 4 },
    { saved: 1, bytes: 2 },
  ]);
  assert.deepEqual(parseVersions(null), []);
  assert.deepEqual(parseVersions('{}'), []);
});
