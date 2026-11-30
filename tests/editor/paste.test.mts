import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { htmlToMarkdown } = await import('../../packages/editor/src/features/markdown/paste.ts');
const { MarkdownEditor } = await import('../../packages/editor/src/engine/editor.ts');
after(() => fixture.dom.window.close());

test('rich clipboard markup converts to safe Markdown without carrying active content', () => {
  const result = htmlToMarkdown(
    '<h2>Title</h2><p><strong>bold</strong> and <a href="javascript:alert(1)">unsafe</a></p><ul><li>one</li><li><em>two</em></li></ul><script>alert(1)</script>',
  );
  assert.equal(result, '## Title\n\n**bold** and unsafe\n\n- one\n- *two*');
});

test('ordinary prose keeps its punctuation; only text that would become Markdown syntax is escaped', () => {
  assert.equal(
    htmlToMarkdown('<p>Version 1.2-beta is out! See file_name.txt (2+2=4). C:\\Users\\me</p>'),
    'Version 1.2-beta is out! See file_name.txt (2+2=4). C:\\Users\\me',
  );
  assert.equal(
    htmlToMarkdown('<p>*not bold* _x_ `tick` [link] ~~gone~~ &lt;div&gt; a\\*b</p>'),
    '\\*not bold\\* \\_x\\_ \\`tick\\` \\[link\\] \\~\\~gone\\~\\~ \\<div> a\\\\\\*b',
  );
  assert.equal(
    htmlToMarkdown('<p># not a heading</p><p>- not a list</p><p>1. not ordered</p><p>&gt; not a quote</p><p>---</p>'),
    '\\# not a heading\n\n\\- not a list\n\n1\\. not ordered\n\n\\> not a quote\n\n\\---',
  );
});

test('inline fragments copied from a page stay in one paragraph and HTML source whitespace collapses', () => {
  assert.equal(htmlToMarkdown('<span>Hello </span><b>world</b><span>, again.</span>'), 'Hello **world**, again.');
  assert.equal(htmlToMarkdown('<p>wrapped\n   source   text<br>next line</p>'), 'wrapped source text\nnext line');
  // Google Docs wraps the whole copy in a normal-weight <b>.
  assert.equal(
    htmlToMarkdown('<b style="font-weight:normal;" id="docs-internal-guid-1"><p>one</p><p>two</p></b>'),
    'one\n\ntwo',
  );
});

test('code copied from an editor keeps its lines and indentation; a single copied line stays plain text', () => {
  const vscode =
    '<div style="color: #d4d4d4;font-family: Menlo;white-space: pre;"><div><span>function f() {</span></div><div><span>    return a.b - 1;</span></div><div><br></div><div><span>}</span></div></div>';
  assert.equal(htmlToMarkdown(vscode), '```\nfunction f() {\n    return a.b - 1;\n\n}\n```');
  assert.equal(
    htmlToMarkdown(
      '<meta charset="utf-8"><!--StartFragment--><div style="white-space: pre;"><span>variable_name</span></div><!--EndFragment-->',
    ),
    undefined,
  );
  assert.equal(
    htmlToMarkdown('<p>intro</p><pre><code>a ```fence``` b\n  indented\n</code></pre>'),
    'intro\n\n````\na ```fence``` b\n  indented\n````',
  );
  assert.equal(htmlToMarkdown('<p>use <code>a`b</code> here</p>'), 'use ``a`b`` here');
});

test('nested lists, multi-paragraph quotes, images and tables keep their structure', () => {
  assert.equal(
    htmlToMarkdown('<ul><li>parent<ul><li>child</li></ul></li><li>sibling</li></ul>'),
    '- parent\n  - child\n- sibling',
  );
  assert.equal(
    htmlToMarkdown('<ol start="3"><li><p>three</p><ol><li>inner</li></ol></li><li>four</li></ol>'),
    '3. three\n   1. inner\n4. four',
  );
  assert.equal(htmlToMarkdown('<blockquote><p>one</p><p>two</p></blockquote>'), '> one\n>\n> two');
  assert.equal(
    htmlToMarkdown(
      '<p><img src="https://example.com/a b.png" alt="logo"> and <img src="https://example.com/x.png"></p>',
    ),
    '![logo](https://example.com/a%20b.png) and ![](https://example.com/x.png)',
  );
  assert.equal(htmlToMarkdown('<p><img src="javascript:alert(1)" alt="kept alt"></p>'), 'kept alt');
  assert.equal(
    htmlToMarkdown('<table><tr><th>a|b</th><th>c</th></tr><tr><td><p>x</p><p>y</p></td></tr></table>'),
    '| a\\|b | c |\n| --- | --- |\n| x<br>y |  |',
  );
});

function paste(editor: InstanceType<typeof MarkdownEditor>, data: Record<string, string>, image = false) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const items = [
    ...Object.keys(data).map(type => ({ kind: 'string', type })),
    ...(image ? [{ kind: 'file', type: 'image/png' }] : []),
  ];
  Object.defineProperty(event, 'clipboardData', { value: { items, getData: (type: string) => data[type] ?? '' } });
  editor.view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

test('pastes inside code, front matter and source mode use the plain clipboard text', () => {
  const html = '<p>a.b - <b>c</b></p>';
  for (const [raw, at, mode] of [
    ['```js\nx\n```', 7, 'visual'],
    ['---\ntitle: x\n---\nbody', 6, 'visual'],
    ['body', 4, 'source'],
  ] as const) {
    const mount = fixture.mount(),
      editor = new MarkdownEditor(mount, raw, () => {});
    try {
      if (mode === 'source') editor.command('source');
      editor.select(at);
      paste(editor, { 'text/html': html, 'text/plain': 'a.b - c' });
      assert.equal(editor.read(), raw.slice(0, at) + 'a.b - c' + raw.slice(at), raw);
    } finally {
      editor.destroy();
      mount.remove();
    }
  }
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, 'body ', () => {});
  try {
    editor.select(5);
    assert.equal(paste(editor, { 'text/html': html, 'text/plain': 'a.b - c' }), true);
    assert.equal(editor.read(), 'body a.b - **c**');
  } finally {
    editor.destroy();
    mount.remove();
  }
});

test('text copied from Office apps wins over their rendered picture; an image-only clipboard still imports the image', () => {
  const mount = fixture.mount(),
    editor = new MarkdownEditor(mount, '', () => {});
  try {
    assert.equal(
      paste(editor, { 'text/html': '<table><tr><td>1</td><td>2</td></tr></table>', 'text/plain': '1\t2' }, true),
      true,
    );
    assert.equal(editor.read(), '| 1 | 2 |\n| --- | --- |');
    editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: '' } });
    // Without a host the image import is still claimed by the editor, not pasted as text.
    assert.equal(paste(editor, { 'text/html': '<img src="https://example.com/a.png">' }, true), true);
    assert.equal(editor.read(), '');
  } finally {
    editor.destroy();
    mount.remove();
  }
});
