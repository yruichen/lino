import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { CompletionContext } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { mathSyntax } from '../../packages/editor/src/features/media/syntax.ts';
import { referenceSyntax } from '../../packages/editor/src/features/references/syntax.ts';
import { citationKeys, citationSyntax } from '../../packages/editor/src/features/citations/syntax.ts';
import {
  citationCard,
  citationCompletionSource,
  citationExtension,
  citationInsertion,
  citationKeyAt,
  frontMatterBibliographies,
  loadCitations,
  type CitationList,
} from '../../packages/editor/src/features/citations/citations.ts';
import { setMediaHost } from '../../packages/editor/src/features/media/state.ts';
import { setupDOM } from './dom.mts';

const fixture = setupDOM();
after(() => fixture.dom.window.close());

const language = markdown({ base: markdownLanguage, extensions: [mathSyntax, referenceSyntax, citationSyntax] });
function keysIn(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: language });
  ensureSyntaxTree(state, state.doc.length, 1000);
  const keys: string[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'CitationKey') keys.push(state.sliceDoc(node.from, node.to));
    },
  });
  return keys;
}

test('bracketed Pandoc citations are parsed, links, notes, code and mail addresses are not', () => {
  assert.deepEqual(citationKeys('see @doe2020, p. 4; -@roe.'), [
    { from: 4, to: 12, key: 'doe2020' },
    { from: 21, to: 25, key: 'roe' },
  ]);
  assert.deepEqual(keysIn('As shown [see @doe2020, p. 4; -@roe:x] and [@smith].'), ['@doe2020', '@roe:x', '@smith']);
  assert.deepEqual(keysIn('[@a](https://x.org) [@b][ref] [^note] `[@code]` [write a@b.com] [[@wiki]]'), []);
  assert.deepEqual(keysIn('```\n[@fenced]\n```\n\n$[@math]$'), []);
  assert.deepEqual(keysIn('[@open\nclose]'), []);
  assert.deepEqual(keysIn('Shown [@a][^n].\n\n[^n]: note'), ['@a']);
});

test('the front matter names bibliographies as one value, a flow list or a block list', () => {
  assert.deepEqual(frontMatterBibliographies('---\nbibliography: refs.bib\n---\n'), ['refs.bib']);
  assert.deepEqual(frontMatterBibliographies('---\ntitle: x\nbibliography: ["a.bib", b.bib]\n---\n'), [
    'a.bib',
    'b.bib',
  ]);
  assert.deepEqual(frontMatterBibliographies("---\nbibliography:\n  - 'one.bib'\n  - two.bib\nauthor: me\n---\n"), [
    'one.bib',
    'two.bib',
  ]);
  assert.deepEqual(frontMatterBibliographies('# No metadata\nbibliography: refs.bib\n'), []);
});

test('suggestions, marks and cards come from the host list, the document’s own entries first', async () => {
  const list: CitationList = {
    complete: true,
    entries: [
      { key: 'doe2020', title: 'On Things', author: 'Doe', year: '2020', file: 'refs.bib', line: 3, library: false },
      { key: 'lib1999', title: null, author: 'Lib', year: null, file: '', line: 0, library: true },
    ],
  };
  const asked: string[] = [];
  const mount = fixture.mount();
  const doc = '---\nbibliography: refs.bib\n---\n\nSee [@doe2020; @nope] and [@';
  const view = new EditorView({
    parent: mount,
    state: EditorState.create({ doc, extensions: [language, citationExtension] }),
  });
  try {
    setMediaHost(view, {
      assets: {
        request: async (operation: string, payload: string) => {
          asked.push(`${operation} ${payload}`);
          return JSON.stringify(list);
        },
      } as never,
      copy: async () => {},
    });
    ensureSyntaxTree(view.state, view.state.doc.length, 1000);
    await loadCitations(view, true);
    assert.deepEqual(asked, ['list-citations ["refs.bib"]']);
    // A fresh list is not asked for again.
    await loadCitations(view);
    assert.equal(asked.length, 1);

    const result = await citationCompletionSource(new CompletionContext(view.state, doc.length, false, view));
    assert(result);
    assert.equal(result.from, doc.length);
    assert.deepEqual(
      result.options.map(option => [option.label, option.detail, option.boost]),
      [
        ['doe2020', 'Doe · 2020', 0],
        ['lib1999', 'Lib', -1],
      ],
    );
    // Outside a bracket nothing is suggested.
    const plain = EditorState.create({ doc: 'mail me @', extensions: [language, citationExtension] });
    assert.equal(await citationCompletionSource(new CompletionContext(plain, 9, false)), null);

    view.dispatch({});
    const missing = [...mount.querySelectorAll('.ot-citation-missing')].map(node => node.textContent);
    assert.deepEqual(missing, ['@nope']);
    assert.equal(mount.querySelectorAll('.ot-citation-key').length, 2);

    const known = citationKeyAt(view.state, doc.indexOf('doe2020') + 2)!;
    assert.equal(known.key, 'doe2020');
    const card = citationCard(view.state, known.key);
    assert.equal(card.querySelector('strong')!.textContent, 'On Things');
    assert.match(card.textContent!, /Doe · 2020/);
    assert.match(card.textContent!, /refs\.bib, line 3/);
    assert.match(citationCard(view.state, 'lib1999').textContent!, /From My References/);
    assert.equal(citationCard(view.state, 'nope').textContent, 'No bibliography entry has the key nope.');
  } finally {
    view.destroy();
    mount.remove();
  }
});

test("a bibliography's Cite writes a citation, or adds the key to the one the cursor is in", () => {
  const cite = (text: string, key = 'smith2020') => {
    const at = text.indexOf('|');
    const state = EditorState.create({ doc: text.replace('|', ''), selection: { anchor: at } });
    const next = state.update(citationInsertion(state, key)).state;
    const head = next.selection.main.head;
    return next.doc.sliceString(0, head) + '|' + next.doc.sliceString(head);
  };
  assert.equal(cite('As shown |.'), 'As shown [@smith2020]|.');
  assert.equal(cite('As shown|.'), 'As shown [@smith2020]|.');
  assert.equal(cite('As shown (|'), 'As shown ([@smith2020]|');
  assert.equal(cite('As shown [see @lee2019|].'), 'As shown [see @lee2019; @smith2020|].');
  assert.equal(cite('As shown [@|'), 'As shown [@smith2020|');
  assert.equal(cite('After [@lee2019] |'), 'After [@lee2019] [@smith2020]|');
});
