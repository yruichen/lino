import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { selectedTheme } from '../themes/catalog.ts';
import { t } from '../localization/index.ts';

// Slides from a Markdown document: the exported page cut into one full-window slide per
// part. A line of `---` starts a new slide; a document with none gets a slide for each
// level-1 and level-2 heading instead. The front matter's title, subtitle, author and
// date make the first slide. The page needs no script, so the export's strict content
// policy stays: the browser's own scroll snapping moves one slide per arrow key, Page
// Down or Space, full screen is the browser's, and printing gives one slide per page.

export interface TitleSlide {
  title?: string;
  subtitle?: string;
  author?: string;
  date?: string;
}

/** The front matter fields a title slide shows, read as plain one-line values. */
export function titleFields(text: string): TitleSlide {
  const front = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!front) return {};
  const fields: TitleSlide = {};
  for (const line of front[1].split(/\r?\n/)) {
    const match = /^(title|subtitle|author|date):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!match || !match[2] || /^[|>[{]/.test(match[2])) continue;
    fields[match[1] as keyof TitleSlide] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return fields;
}

/** Moves the article's blocks into slides, in order, and returns how many there are. */
export function arrangeSlides(article: HTMLElement, title: TitleSlide): number {
  const document = article.ownerDocument;
  // The rule markdown-it puts above the footnotes is not a slide break.
  article.querySelector(':scope > hr.footnotes-sep')?.remove();
  const blocks = [...article.children];
  const ruled = blocks.some(block => block.tagName === 'HR');
  const groups: Element[][] = [[]];
  for (const block of blocks) {
    if (ruled ? block.tagName === 'HR' : /^H[12]$/.test(block.tagName) && groups.at(-1)!.length) groups.push([]);
    if (block.tagName !== 'HR') groups.at(-1)!.push(block);
  }
  // Footnotes belong with the last slide that has content; empty parts make no slide.
  const parts = groups.filter(group =>
    group.some(block => block.textContent?.trim() || block.querySelector('img,svg,math')),
  );
  const slides: HTMLElement[] = [];
  if (title.title) {
    const slide = document.createElement('section');
    slide.className = 'slide title-slide';
    const heading = document.createElement('h1');
    heading.textContent = title.title;
    slide.append(heading);
    for (const field of ['subtitle', 'author', 'date'] as const)
      if (title[field]) {
        const line = document.createElement('p');
        line.className = field;
        line.textContent = title[field]!;
        slide.append(line);
      }
    slides.push(slide);
  }
  for (const part of parts) {
    const slide = document.createElement('section');
    slide.className = 'slide';
    // A part that is only a heading (with perhaps a line under it) is a section divider.
    if (
      /^H[12]$/.test(part[0].tagName) &&
      part.length <= 2 &&
      part.every(block => !/^(UL|OL|TABLE|PRE|DIV)$/.test(block.tagName))
    )
      slide.classList.add('divider');
    slide.append(...part);
    slides.push(slide);
  }
  article.replaceChildren(...slides);
  slides.forEach((slide, index) => {
    const label = t('export.slide', { number: String(index + 1), total: String(slides.length) });
    slide.setAttribute('aria-roledescription', t('export.slideRole'));
    slide.setAttribute('aria-label', label);
    const number = document.createElement('span');
    number.className = 'slide-number';
    number.setAttribute('aria-hidden', 'true');
    number.textContent = `${index + 1} / ${slides.length}`;
    slide.append(number);
  });
  article.className = 'slides';
  return slides.length;
}

/** What slides add to the export's style: full-window parts, larger type, print pages. */
export function slidesStyle(preferences: EditorPreferences): string {
  const theme = selectedTheme(preferences),
    c = (preferences.theme === 'dark' ? theme.dark : theme.light).colors;
  return `html{scroll-snap-type:y mandatory}body{font-size:16px}article.slides{max-width:none;padding:0;margin:0;min-height:0;background:transparent}.slide{box-sizing:border-box;position:relative;width:100vw;height:100vh;height:100dvh;scroll-snap-align:start;scroll-snap-stop:always;display:flex;flex-direction:column;justify-content:safe center;padding:7vh 9vw;overflow:auto;font-size:clamp(16px,min(2.3vw,4.1vh),44px);line-height:1.45}.slide>:first-child{margin-top:0}.slide>:last-child{margin-bottom:0}.slide h1{font-size:2.1em;margin:0 0 .5em}.slide h2{font-size:1.65em;margin:0 0 .6em}.slide h3{font-size:1.25em}.slide li+li{margin-top:.35em}.slide img,.slide svg{max-height:62vh;width:auto}.slide pre{font-size:.75em}.slide table{font-size:.85em}.slide .export-image{margin:.4em 0}.title-slide,.divider{align-items:center;text-align:center}.title-slide h1{font-size:2.6em;margin-bottom:.4em}.title-slide p{margin:.25em 0;color:${c.muted}}.title-slide .subtitle{font-size:1.25em;color:${c.text}}.divider h1,.divider h2{font-size:2.4em}.slide-number{position:absolute;right:3vw;bottom:2.5vh;font-size:.55em;color:${c.muted};font-variant-numeric:tabular-nums}.slide+.slide{border-top:1px solid ${c.border}}@media print{@page{size:1280px 720px;margin:0}html{scroll-snap-type:none}.slide{width:1280px;height:720px;font-size:28px;padding:48px 72px;overflow:hidden;break-after:page;border:0!important}.slide img,.slide svg{max-height:440px}}`;
}
