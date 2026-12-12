import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { richText } = await import('../../packages/editor/src/features/markdown/rich-copy.ts');
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('rich text keeps headings, emphasis, links, lists and tables as HTML', () => {
  const { html } = richText(
    '# Plan\n\nSome **bold**, *soft* and ==marked== words with [a link](https://example.com).\n\n- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |',
  );
  assert.match(html, /<h1>Plan<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>soft<\/em>/);
  assert.match(html, /<mark>marked<\/mark>/);
  assert.match(html, /<a href="https:\/\/example.com">a link<\/a>/);
  assert.match(html, /<ul>\s*<li>one<\/li>/);
  assert.match(html, /<table>[^]*<td>1<\/td>/);
});

test('the plain text beside it reads cleanly in apps that take no formatting', () => {
  const { text } = richText(
    '# Plan\n\nFirst line.\n\n- one\n- two\n\n1. first\n2. second\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n---\n\nEnd.',
  );
  assert.equal(text, 'Plan\n\nFirst line.\n\n• one\n• two\n\n1. first\n2. second\n\na\tb\n1\t2\n\n———\n\nEnd.');
});

test('math stays as written, task boxes become check marks and front matter is left out', () => {
  const { html, text } = richText(
    '---\ntitle: Notes\n---\n\nArea $\\pi r^2$ and $$E = mc^2$$\n\n- [ ] open\n- [x] done',
  );
  assert.match(html, /\$\\pi r\^2\$/);
  assert.match(text, /\$\\pi r\^2\$/);
  assert.match(text, /☐ open/);
  assert.match(text, /☑ done/);
  assert.doesNotMatch(text, /title: Notes/);
});

test('local pictures become their description, and active content never reaches the clipboard', () => {
  const { html } = richText(
    '![diagram](figures/a.png) ![web](https://example.com/b.png)\n\n<script>alert(1)</script><p style="color:red" onclick="x()">hi</p><iframe src="https://example.com"></iframe>',
  );
  assert.match(html, /\[diagram\]/);
  assert.match(html, /<img src="https:\/\/example.com\/b.png" alt="web">/);
  assert.doesNotMatch(html, /<script|onclick|style=|<iframe/);
});

test('footnotes keep their text but drop the links back into the note', () => {
  const { html } = richText('Claim.[^1]\n\n[^1]: Source.');
  assert.match(html, /Source\./);
  assert.doesNotMatch(html, /footnote-backref/);
});

test('the command copies the selection, or the whole note, and says so', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const written: [string, string?][] = [];
  const editor = new MarkdownEditor(
    mount,
    'Intro **bold**.\n\nSecond paragraph.',
    () => {},
    () => {},
    async (text, html) => {
      written.push([text, html]);
    },
  );
  try {
    assert.equal(editor.command('copy-rich-text'), true);
    await tick();
    assert.equal(written.length, 1);
    assert.equal(written[0][0], 'Intro bold.\n\nSecond paragraph.');
    assert.match(written[0][1] ?? '', /<strong>bold<\/strong>/);
    assert.equal(mount.querySelector('.ot-copy-hint')?.textContent, 'Copied as rich text');
    assert.equal(mount.querySelector('.ot-copy-hint')?.getAttribute('role'), 'status');

    editor.view.dispatch({ selection: { anchor: 0, head: 'Intro **bold**.'.length } });
    assert.equal(mount.querySelector('.ot-copy-hint'), null, 'moving the cursor clears the note');
    editor.command('copy-rich-text');
    await tick();
    assert.equal(written[1][0], 'Intro bold.');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('a failed copy says so, and an empty note copies nothing', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const editor = new MarkdownEditor(
    mount,
    'Text.',
    () => {},
    () => {},
    () => Promise.reject(new Error('busy')),
  );
  try {
    editor.command('copy-rich-text');
    await tick();
    assert.equal(mount.querySelector('.ot-copy-hint')?.textContent, 'Couldn’t copy as rich text');
    editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: '  ' } });
    assert.equal(editor.command('copy-rich-text'), false);
  } finally {
    editor.destroy();
    mount.remove();
  }
});
