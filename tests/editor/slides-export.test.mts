import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupDOM } from './dom.mts';
const fixture = setupDOM();
const { ExportPlan } = await import('../../packages/editor/src/export/html.ts');
const { titleFields } = await import('../../packages/editor/src/export/slides.ts');
const { PreviewRenderer } = await import('../../packages/editor/src/renderers/previews.ts');
const { render: math } = await import('../../packages/editor/src/renderers/math.ts');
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
// Settings other changes add are not read here.
const source = (text: string) => ({
  job_id: '1',
  session_id: '1',
  revision: '3',
  text,
  label: 'Talk.md',
  preferences: prefs as never,
});
async function slides(text: string): Promise<Document> {
  const plan = new ExportPlan(source(text), new PreviewRenderer(math), { slides: true });
  const html = await plan.render({});
  return new fixture.dom.window.DOMParser().parseFromString(html, 'text/html');
}
const texts = (page: Document) =>
  [...page.querySelectorAll('section.slide')].map(slide =>
    [...slide.children]
      .filter(child => !child.classList.contains('slide-number'))
      .map(child => child.textContent!.trim())
      .join(' | '),
  );

test('a line of --- starts a new slide, and the front matter makes the title slide', async () => {
  const page = await slides(
    '---\ntitle: "Cells and energy"\nsubtitle: Lecture 3\nauthor: Dr. Rivera\ndate: 2026-12-12\nlang: en\n---\n\n## Outline\n\n- Membranes\n- ATP\n\n---\n\n## ATP\n\nEnergy: $E = mc^2$\n\n---\n\nThank you!\n',
  );
  assert.deepEqual(texts(page), [
    'Cells and energy | Lecture 3 | Dr. Rivera | 2026-12-12',
    'Outline | Membranes\nATP',
    'ATP | Energy: E=mc2E = mc^2E=mc2',
    'Thank you!',
  ]);
  assert.ok(page.querySelector('.title-slide h1'));
  assert.ok(page.querySelectorAll('section.slide')[2].querySelector('.katex'));
  assert.equal(page.title, 'Cells and energy');
  const numbers = [...page.querySelectorAll('.slide-number')].map(node => node.textContent);
  assert.deepEqual(numbers, ['1 / 4', '2 / 4', '3 / 4', '4 / 4']);
  assert.equal(page.querySelectorAll('section.slide')[1].getAttribute('aria-label'), 'Slide 2 of 4');
  assert.equal(page.querySelectorAll('hr').length, 0);
});

test('without rules, each level-1 and level-2 heading starts a slide; a heading alone is a divider', async () => {
  const page = await slides(
    '# Reading notes\n\nWhy this paper matters.\n\n## Method\n\nThey sampled 40 sites.\n\n### Detail\n\nStill the same slide.\n\n## Results\n',
  );
  assert.deepEqual(texts(page), [
    'Reading notes | Why this paper matters.',
    'Method | They sampled 40 sites. | Detail | Still the same slide.',
    'Results',
  ]);
  assert.ok(page.querySelectorAll('section.slide')[2].classList.contains('divider'));
  assert.ok(!page.querySelectorAll('section.slide')[1].classList.contains('divider'));
});

test('footnotes stay with the last slide, empty parts make no slide, and the page has no script', async () => {
  const page = await slides('One[^a]\n\n---\n\n---\n\nTwo\n\n[^a]: A note.\n');
  const all = [...page.querySelectorAll('section.slide')];
  assert.equal(all.length, 2);
  assert.ok(all[1].querySelector('.footnotes'));
  assert.equal(page.querySelectorAll('script').length, 0);
  assert.match(page.head.innerHTML, /scroll-snap-type:y mandatory/);
  assert.match(page.head.innerHTML, /@page\{size:1280px 720px/);
});

test('the title slide reads only plain one-line front matter values', () => {
  assert.deepEqual(titleFields('---\ntitle: Plain\nauthor: |\n  Block\n---\nText'), { title: 'Plain' });
  assert.deepEqual(titleFields("---\ntitle: 'Quoted'\n...\n"), { title: 'Quoted' });
  assert.deepEqual(titleFields('No front matter'), {});
});

test('a normal export is unchanged: no slides, no slide style', async () => {
  const plan = new ExportPlan(source('# A\n\n---\n\nB'), new PreviewRenderer(math));
  const html = await plan.render({});
  assert.doesNotMatch(html, /class="slide|scroll-snap/);
  assert.match(html, /<hr>/);
});
