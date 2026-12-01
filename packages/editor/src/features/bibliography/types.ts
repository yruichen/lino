import { fieldOf, type BibEntry } from './parse.ts';

// The standard BibTeX entry types, with biblatex's `online`: the fields each needs and
// those it commonly has. A requirement with `/` is met by any one of its fields.

interface EntryType {
  required: string[];
  optional: string[];
}

export const ENTRY_TYPES: Record<string, EntryType> = {
  article: {
    required: ['author', 'title', 'journal', 'year'],
    optional: ['volume', 'number', 'pages', 'month', 'doi', 'url', 'note'],
  },
  book: {
    required: ['author/editor', 'title', 'publisher', 'year'],
    optional: ['volume', 'series', 'address', 'edition', 'month', 'isbn', 'doi', 'url', 'note'],
  },
  inproceedings: {
    required: ['author', 'title', 'booktitle', 'year'],
    optional: [
      'editor',
      'volume',
      'series',
      'pages',
      'address',
      'month',
      'organization',
      'publisher',
      'doi',
      'url',
      'note',
    ],
  },
  incollection: {
    required: ['author', 'title', 'booktitle', 'publisher', 'year'],
    optional: ['editor', 'volume', 'series', 'chapter', 'pages', 'address', 'edition', 'month', 'doi', 'note'],
  },
  inbook: {
    required: ['author/editor', 'title', 'chapter/pages', 'publisher', 'year'],
    optional: ['volume', 'series', 'address', 'edition', 'month', 'note'],
  },
  phdthesis: { required: ['author', 'title', 'school', 'year'], optional: ['type', 'address', 'month', 'url', 'note'] },
  mastersthesis: {
    required: ['author', 'title', 'school', 'year'],
    optional: ['type', 'address', 'month', 'url', 'note'],
  },
  techreport: {
    required: ['author', 'title', 'institution', 'year'],
    optional: ['type', 'number', 'address', 'month', 'url', 'note'],
  },
  misc: { required: [], optional: ['author', 'title', 'howpublished', 'month', 'year', 'doi', 'url', 'note'] },
  online: { required: ['author/editor', 'title', 'url', 'year'], optional: ['urldate', 'note'] },
  unpublished: { required: ['author', 'title', 'note'], optional: ['month', 'year'] },
  manual: { required: ['title'], optional: ['author', 'organization', 'address', 'edition', 'month', 'year', 'note'] },
  booklet: { required: ['title'], optional: ['author', 'howpublished', 'address', 'month', 'year', 'note'] },
  proceedings: {
    required: ['title', 'year'],
    optional: ['editor', 'volume', 'series', 'address', 'month', 'organization', 'publisher', 'note'],
  },
};
// BibTeX's other name for a paper in proceedings.
ENTRY_TYPES.conference = ENTRY_TYPES.inproceedings;

/** The types offered for a new entry, most used first. */
export const NEW_ENTRY_TYPES = [
  'article',
  'book',
  'inproceedings',
  'incollection',
  'phdthesis',
  'mastersthesis',
  'techreport',
  'online',
  'misc',
  'unpublished',
  'manual',
  'booklet',
  'inbook',
  'proceedings',
];

/** Fields often added to any entry. */
const COMMON = ['doi', 'url', 'note', 'abstract', 'keywords', 'isbn', 'issn', 'language'];

/** The requirements an entry does not meet, such as `journal` or `author/editor`. */
export function missingRequired(entry: BibEntry): string[] {
  const type = ENTRY_TYPES[entry.type];
  if (!type) return [];
  return type.required.filter(requirement => requirement.split('/').every(name => !fieldOf(entry, name)?.raw.trim()));
}

/** Fields the form offers to add: the type's own first, then common ones. */
export function addableFields(entry: BibEntry): string[] {
  const type = ENTRY_TYPES[entry.type];
  const names = [
    ...(type?.required.flatMap(requirement => requirement.split('/')) ?? []),
    ...(type?.optional ?? []),
    ...COMMON,
  ];
  return [...new Set(names)].filter(name => !fieldOf(entry, name));
}

/** The fields a new entry of `type` starts with. */
export function startingFields(type: string): string[] {
  return (ENTRY_TYPES[type]?.required ?? ['author', 'title', 'year']).map(requirement => requirement.split('/')[0]);
}
