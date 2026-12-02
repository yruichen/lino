// Line icons for the library, drawn in the text's colour like the rest of the interface.

const PATHS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  quote:
    '<path d="M7 7h4v4c0 3-1.5 5-4 6"/><path d="M7 7a2 2 0 0 0-2 2v2h6"/><path d="M15 7h4v4c0 3-1.5 5-4 6"/><path d="M15 7a2 2 0 0 0-2 2v2h6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  trash: '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  text: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
  number: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M16 3v4M8 3v4M3.5 10h17"/>',
  select: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 10.5 3.5 3.5 3.5-3.5"/>',
  book: '<path d="M5 19V5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2 2 2 0 0 0 2 2h12"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.6-5.6l-1.4 1.4"/><path d="M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.6 5.6l1.4-1.4"/>',
  lines: '<path d="M5 7h14M5 12h14M5 17h9"/>',
  alert:
    '<path d="M12 9v4M12 16.5v.5"/><path d="M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/>',
  close: '<path d="M17 7 7 17M7 7l10 10"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
}

const FIELD_ICONS: Record<string, IconName> = {
  author: 'person',
  editor: 'person',
  translator: 'person',
  title: 'text',
  booktitle: 'text',
  subtitle: 'text',
  shorttitle: 'text',
  year: 'calendar',
  month: 'calendar',
  date: 'calendar',
  urldate: 'calendar',
  volume: 'number',
  number: 'number',
  pages: 'number',
  edition: 'number',
  chapter: 'number',
  isbn: 'number',
  issn: 'number',
  journal: 'book',
  journaltitle: 'book',
  publisher: 'book',
  school: 'book',
  institution: 'book',
  organization: 'book',
  series: 'book',
  howpublished: 'book',
  doi: 'link',
  url: 'link',
  eprint: 'link',
};

/** An icon for a field by what it holds: people, titles, dates, numbers, venues or links. */
export const fieldIcon = (name: string): IconName => FIELD_ICONS[name] ?? 'lines';
