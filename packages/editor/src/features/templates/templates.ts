// Templates: a few starting points for common kinds of writing, such as an essay, notes
// on a paper or a meeting. An empty document offers them under the caret; choosing one
// fills the document and puts the caret where the first thing goes. Headings are in the
// interface language; front matter keys stay in English, because other tools read them.
import { EditorSelection, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { localeFacet } from '../../localization/editor.ts';
import { tFor, type Locale } from '../../localization/index.ts';
import { showNotice } from '../notice/notice.ts';

export const templateIds = ['essay', 'paper', 'reading', 'lecture', 'meeting', 'journal'] as const;
export type TemplateId = (typeof templateIds)[number];
export const templateCommands = templateIds.map(id => `template-${id}` as const);
export type TemplateCommand = (typeof templateCommands)[number];

/** The caret goes where this mark is, and the mark is removed. */
const CARET = '\u0000';

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type Heading =
  | 'introduction'
  | 'mainPoints'
  | 'conclusion'
  | 'references'
  | 'abstract'
  | 'relatedWork'
  | 'method'
  | 'results'
  | 'discussion'
  | 'summary'
  | 'keyPoints'
  | 'questions'
  | 'quotes'
  | 'keyIdeas'
  | 'notes'
  | 'agenda'
  | 'decisions'
  | 'actionItems'
  | 'today'
  | 'tomorrow';

/** The text of a template, with CARET where the caret goes. */
export function templateText(id: TemplateId, locale: Locale, date = today()): string {
  const h = (heading: Heading) => `## ${tFor(locale, `templates.${heading}`)}`;
  const label = (key: 'templates.attendees' | 'templates.course') => `**${tFor(locale, key)}:** `;
  const meta = (fields: string[]) => `---\n${fields.join('\n')}\n---`;
  const sections = (...parts: string[]) => `${parts.join('\n\n')}\n`;
  switch (id) {
    case 'essay':
      return sections(
        meta([`title: ${CARET}`, 'author: ', `date: ${date}`]),
        h('introduction'),
        h('mainPoints'),
        h('conclusion'),
        h('references'),
      );
    case 'paper':
      return sections(
        meta([`title: ${CARET}`, 'author: ', `date: ${date}`]),
        h('abstract'),
        h('introduction'),
        h('relatedWork'),
        h('method'),
        h('results'),
        h('discussion'),
        h('conclusion'),
        h('references'),
      );
    case 'reading':
      return sections(
        meta([`title: ${CARET}`, 'authors: ', 'year: ', 'source: ']),
        h('summary'),
        h('keyPoints'),
        '- ',
        h('method'),
        h('questions'),
        h('quotes'),
        '> ',
      );
    case 'lecture':
      return sections(
        `# ${tFor(locale, 'templates.lectureTitle', { date })}`,
        `${label('templates.course')}${CARET}`,
        h('keyIdeas'),
        '- ',
        h('notes'),
        h('questions'),
        h('summary'),
      );
    case 'meeting':
      return sections(
        `# ${tFor(locale, 'templates.meetingTitle', { date })}`,
        `${label('templates.attendees')}${CARET}`,
        h('agenda'),
        '1. ',
        h('notes'),
        h('decisions'),
        h('actionItems'),
        '- [ ] ',
      );
    case 'journal':
      return sections(`# ${date}`, `${h('today')}\n\n${CARET}`, h('notes'), h('tomorrow'), '- [ ] ');
  }
}

/** Fills an empty document with a template. A document with text is left alone, with a note. */
export function applyTemplate(view: EditorView, id: TemplateId): boolean {
  const state = view.state;
  if (state.readOnly) return false;
  const locale = state.facet(localeFacet);
  if (state.doc.toString().trim()) {
    showNotice(view, tFor(locale, 'templates.notEmpty'));
    return false;
  }
  const text = templateText(id, locale);
  const caret = Math.max(0, text.indexOf(CARET));
  view.dispatch({
    changes: { from: 0, to: state.doc.length, insert: text.replace(CARET, '') },
    selection: EditorSelection.cursor(caret),
    scrollIntoView: true,
    userEvent: 'input.template',
  });
  view.focus();
  return true;
}

export function runTemplateCommand(view: EditorView, command: TemplateCommand): boolean {
  return applyTemplate(view, command.slice('template-'.length) as TemplateId);
}

class Starter extends WidgetType {
  readonly locale: Locale;
  constructor(locale: Locale) {
    super();
    this.locale = locale;
  }
  eq(other: Starter) {
    return other.locale === this.locale;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'ot-template-starter';
    dom.contentEditable = 'false';
    const lead = document.createElement('p');
    lead.textContent = tFor(this.locale, 'templates.start');
    const list = document.createElement('div');
    list.className = 'ot-template-list';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', lead.textContent);
    for (const id of templateIds) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.template = id;
      button.textContent = tFor(this.locale, `templates.${id}`);
      // Keep the caret in the document until the click lands.
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => applyTemplate(view, id));
      list.append(button);
    }
    dom.append(lead, list);
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}

function starter(state: EditorState): DecorationSet {
  if (state.doc.length || state.readOnly) return Decoration.none;
  return Decoration.set(
    Decoration.widget({ widget: new Starter(state.facet(localeFacet)), block: true, side: 1 }).range(0),
  );
}

// An empty document shows the templates under the caret; the first keystroke hides them.
const starterField = StateField.define<DecorationSet>({
  create: starter,
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.startState.readOnly !== tr.state.readOnly ||
      tr.startState.facet(localeFacet) !== tr.state.facet(localeFacet)
    )
      return starter(tr.state);
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

export const templateExtension: Extension = starterField;
