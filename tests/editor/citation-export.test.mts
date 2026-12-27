import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
import {
  citationHTML,
  citationItems,
  references,
  referencesHTML,
} from '../../packages/editor/src/features/citations/render.ts';
import type { CitationEntry } from '../../packages/editor/src/features/citations/citations.ts';
const fixture = setupDOM();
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
};
const source = (text: string) => ({
  job_id: '1',
  session_id: '1',
  revision: '3',
  text,
  label: '测试.md',
  // Typed loosely so new preferences elsewhere don't make this fixture fall behind.
  preferences: prefs as never,
});

const entry = (key: string, fields: Partial<CitationEntry>): CitationEntry => ({
  key,
  title: null,
  author: null,
  year: null,
  names: null,
  source: null,
  file: 'refs.bib',
  line: 1,
  library: false,
  ...fields,
});
const entries = [
  entry('doe2020', { author: 'Doe', year: '2020', names: 'Doe, John', title: 'On Things', source: 'J. Things' }),
  entry('doe2020b', { author: 'Doe', year: '2020', names: 'Doe, John', title: 'More Things' }),
  entry('roe', { author: 'Roe & Poe', names: 'Roe, Jane, and Ed Poe', title: 'Why?' }),
  entry('unused', { author: 'Zed', year: '1999' }),
];

test('citation items keep prefixes, locators and suppressed authors', () => {
  assert.deepEqual(citationItems('see @doe2020, p. 4; -@roe'), [
    { prefix: 'see', key: 'doe2020', suppress: false, suffix: 'p. 4' },
    { prefix: '', key: 'roe', suppress: true, suffix: '' },
  ]);
});

test('cited entries are sorted, lettered when author and year repeat, and rendered author–date', () => {
  const list = references(entries, ['roe', 'doe2020b', 'doe2020', 'nope', 'doe2020']);
  assert.deepEqual(
    list.entries.map(item => item.key),
    ['doe2020b', 'doe2020', 'roe'],
  );
  assert.deepEqual(list.labels.get('doe2020b'), { author: 'Doe', year: '2020a' });
  assert.deepEqual(list.labels.get('roe'), { author: 'Roe & Poe', year: 'n.d.' });
  assert.equal(
    citationHTML('see @doe2020, p. 4; -@roe; @nope', list.labels),
    '(see <a class="citation" href="#ref-doe2020">Doe 2020b</a>, p. 4; <a class="citation" href="#ref-roe">n.d.</a>; <span class="citation-missing">nope?</span>)',
  );
  assert.equal(citationHTML('@nope', list.labels), null);
  const html = referencesHTML(list);
  assert.match(html, /<li id="ref-doe2020">Doe, John\. 2020b\. “On Things\.” <em>J\. Things<\/em>\.<\/li>/);
  assert.match(html, /<li id="ref-roe">Roe, Jane, and Ed Poe\. n\.d\. “Why\?”<\/li>/);
});

test('export renders citations and appends the reference list before the notes, under the writer’s own heading', async () => {
  const parse = (html: string) => new fixture.dom.window.DOMParser().parseFromString(html, 'text/html');
  const raw = 'As argued [see @doe2020, p. 4][^n], and [@roe].\n\n[^n]: A note.\n';
  let doc = parse(await new ExportPlan(source(raw), undefined, { citations: entries }).render({}));
  const links = [...doc.querySelectorAll('a.citation')];
  assert.deepEqual(
    links.map(link => [link.textContent, link.getAttribute('href')]),
    [
      ['Doe 2020', '#ref-doe2020'],
      ['Roe & Poe n.d.', '#ref-roe'],
    ],
  );
  const section = doc.querySelector('section.bibliography')!;
  assert.equal(section.querySelector('h2')?.textContent, 'References');
  assert.deepEqual(
    [...section.querySelectorAll('li')].map(item => item.id),
    ['ref-doe2020', 'ref-roe'],
  );
  assert.equal(section.nextElementSibling?.className, 'footnotes-sep');

  doc = parse(
    await new ExportPlan(source('Cited [@doe2020].\n\n## Bibliography\n'), undefined, { citations: entries }).render(
      {},
    ),
  );
  assert.equal(doc.querySelectorAll('h2').length, 1);
  assert.equal(doc.querySelector('h2')?.nextElementSibling?.className, 'bibliography');

  doc = parse(
    await new ExportPlan(source('---\nsuppress-bibliography: true\n---\n\n[@doe2020]'), undefined, {
      citations: entries,
    }).render({}),
  );
  assert(doc.querySelector('a.citation'));
  assert(!doc.querySelector('section.bibliography'));

  // Without entries the text stays as written.
  doc = parse(await new ExportPlan(source('[@doe2020]')).render({}));
  assert.equal(doc.querySelector('article')?.textContent?.trim(), '[@doe2020]');
});
