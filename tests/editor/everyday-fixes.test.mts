import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileFolder } from '../../packages/shell/src/file-folder.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('Quick Open names a file by its folder within the open folder, not the whole path', () => {
  assert.equal(fileFolder('/home/a/papers/notes/ideas.md', '/home/a/papers'), 'notes');
  assert.equal(fileFolder('/home/a/papers/notes/deep/ideas.md', '/home/a/papers/'), 'notes/deep');
  assert.equal(fileFolder('/home/a/papers/ideas.md', '/home/a/papers'), '');
  assert.equal(fileFolder('/elsewhere/drafts/ideas.md', '/home/a/papers'), 'drafts');
  assert.equal(fileFolder('/elsewhere/drafts/ideas.md', ''), 'drafts');
});

test('the title keeps a space before its Edited mark, in the chosen language', () => {
  const titlebar = read('packages/shell/src/titlebar.ts');
  assert.match(titlebar, /t\('status\.edited', 'Edited'\)/);
  assert.doesNotMatch(titlebar, /' — Edited'/);
  assert.match(read('packages/shell/src/styles.css'), /\.document-title \.edited \{[^}]*margin-left/);
});

test('Linux and Windows hear of neither the Dock nor Finder', () => {
  const general = read('packages/shell/src/settings/general.ts');
  assert.match(general, /mac\s*\?\s*t\(\s*'settings\.openInDetail'/);
  for (const file of ['sidebar.ts', 'entries.ts', 'settings/latex.ts'])
    assert.doesNotMatch(read(`packages/shell/src/${file}`), /'Show in Finder'/);
  for (const language of ['en', 'de', 'es', 'fr', 'ja', 'ko', 'zh-Hans', 'zh-Hant']) {
    const strings = read(`apps/desktop/resources/${language}.lproj/Localizable.strings`);
    for (const key of ['settings.openInDetailFiles', 'workspace.revealFolder', 'palette.files', 'palette.recent'])
      assert.match(strings, new RegExp(`^"${key.replace('.', '\\.')}" = "`, 'm'), `${language} ${key}`);
  }
});

test('an entry in a bibliography is deleted with Ctrl+Backspace or Delete off a Mac', () => {
  const library = read('packages/editor/src/features/bibliography/library.ts');
  assert.match(library, /event\.metaKey \|\| event\.ctrlKey/);
  assert.match(library, /event\.key === 'Delete'/);
});

test('a folder holding only PDFs stays out of Notes, since the Library lists them', () => {
  assert.match(read('packages/shell/src/sidebar.ts'), /const papersOnly = /);
});

test('a project opened again shows the PDF its last build left', () => {
  assert.match(read('apps/desktop/src/projects.rs'), /self\.recall_build\(main\)/);
  assert.match(read('crates/adapters/src/compiler.rs'), /fn last_build\(/);
});

test('two tabs of one name also show their folders', () => {
  const host = read('apps/desktop/src/host/tabs.rs');
  assert.match(host, /"folder": folder/);
  assert.match(host, /labels\.iter\(\)\.filter\(\|\(_, other\)\| other == label\)\.count\(\) > 1/);
  const titlebar = read('packages/shell/src/titlebar.ts');
  assert.match(titlebar, /folder\.className = 'tab-folder'/);
  assert.match(read('packages/shell/src/styles.css'), /\.tab-folder \{/);
});

test('suggestions in a source document stay inside the editor, beside the PDF', () => {
  assert.match(read('packages/editor/src/profiles/source.ts'), /tooltipRoom,/);
  assert.match(read('packages/editor/src/features/code/code.css'), /width: max-content;/);
});
