import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authorLine,
  familyName,
  fieldOf,
  names,
  parseBibliography,
  plainTeX,
  plainValue,
  sameWorks,
  searchable,
  yearOf,
} from '../../packages/editor/src/features/bibliography/parse.ts';
import {
  balanced,
  entryText,
  insertEntry,
  removeEntry,
  removeField,
  renameKey,
  setField,
  uniqueKey,
} from '../../packages/editor/src/features/bibliography/edits.ts';
import { addableFields, missingRequired } from '../../packages/editor/src/features/bibliography/types.ts';

const LIBRARY = `% A comment line, as Biber allows: @not{an, entry}
@string{tub = "TUGboat"}
@book{knuth1984,
  author = {Donald E. Knuth},
  title = {The {\\TeX}book},
  publisher = "Addison-Wesley",
  year = 1984,
  month = jan,
}

Text between entries is a comment.
@article(lamport94,
  author = {Lamport, Leslie and Mittelbach, Frank and Goossens, Michel},
  title = {{\\LaTeX}: A Document Preparation System},
  journal = tub # " 15",
  year = {1994}
)
@comment{ignored = {this}}
@misc{ludwig, author = {Ludwig van Beethoven}, title = {M{\\"u}ller's {\\'E}tude}}
@misc{broken, title = {unclosed
@misc{after, title = {After}}
`;

test('a BibTeX file reads into entries with their places, skipping comments', () => {
  const file = parseBibliography(LIBRARY);
  assert.deepEqual(
    file.entries.map(entry => [entry.type, entry.key, entry.line]),
    [
      ['book', 'knuth1984', 3],
      ['article', 'lamport94', 12],
      ['misc', 'ludwig', 19],
      ['misc', 'after', 21],
    ],
  );
  assert.equal(file.strings.get('tub'), 'TUGboat');
  assert.deepEqual(
    file.problems.map(problem => [problem.kind, problem.line]),
    [['unclosed', 20]],
  );
  const knuth = file.entries[0];
  assert.equal(LIBRARY.slice(knuth.from, knuth.to).at(-1), '}');
  assert.deepEqual(
    knuth.fields.map(field => [field.name, field.delimiter, field.raw]),
    [
      ['author', 'braces', 'Donald E. Knuth'],
      ['title', 'braces', 'The {\\TeX}book'],
      ['publisher', 'quotes', 'Addison-Wesley'],
      ['year', 'bare', '1984'],
      ['month', 'bare', 'jan'],
    ],
  );
  const title = fieldOf(knuth, 'title')!;
  assert.equal(LIBRARY.slice(title.valueFrom, title.valueTo), '{The {\\TeX}book}');
});

test('values read as text: strings, months, accents, logos and dashes', () => {
  const file = parseBibliography(LIBRARY);
  const [knuth, lamport, ludwig] = file.entries;
  assert.equal(plainValue(fieldOf(knuth, 'title'), file.strings), 'The TeXbook');
  assert.equal(plainValue(fieldOf(knuth, 'month'), file.strings), 'January');
  assert.equal(plainValue(fieldOf(lamport, 'journal'), file.strings), 'TUGboat 15');
  assert.equal(plainValue(fieldOf(lamport, 'title'), file.strings), 'LaTeX: A Document Preparation System');
  assert.equal(plainValue(fieldOf(ludwig, 'title')), 'Müller’s Étude'.replace('’', "'"));
  assert.equal(
    plainTeX("pages 1--10, \\emph{see} ``this'' --- \\v{C}ech~\\&\\ {\\o}"),
    'pages 1–10, see "this" — Čech & ø',
  );
  assert.equal(searchable('Müller Étude'), 'muller etude');
});

test('authors read as family names', () => {
  const file = parseBibliography(LIBRARY);
  const [knuth, lamport, ludwig] = file.entries;
  assert.equal(authorLine(knuth), 'Knuth');
  assert.equal(authorLine(lamport), 'Lamport et al.');
  assert.equal(authorLine(ludwig), 'van Beethoven');
  assert.deepEqual(names('{Barnes and Noble} and Smith, J. AND Doe'), ['{Barnes and Noble}', 'Smith, J.', 'Doe']);
  assert.equal(familyName('{Barnes and Noble}'), 'Barnes and Noble');
  assert.equal(familyName('Jean de La Fontaine'), 'de La Fontaine');
  assert.equal(yearOf(knuth), '1984');
  assert.equal(yearOf(parseBibliography('@online{x, date = {2021-03-04}}').entries[0]), '2021');
});

const apply = (text: string, change: { from: number; to: number; insert: string }) =>
  text.slice(0, change.from) + change.insert + text.slice(change.to);

test('form edits change only what they touch', () => {
  const text = '@book{knuth,\n  author = {Knuth},\n  year = 1984,\n}\n\n@misc{solo}\n';
  let [book, solo] = parseBibliography(text).entries;
  // A value keeps how it was written while it can.
  assert.equal(apply(text, setField(text, book, 'year', '1986')), text.replace('1984', '1986'));
  assert.equal(apply(text, setField(text, book, 'year', '1986a')), text.replace('1984', '{1986a}'));
  assert.equal(apply(text, setField(text, book, 'year', 'tub', new Set(['tub']))), text.replace('1984', 'tub'));
  const joined = parseBibliography(LIBRARY).entries[1];
  assert.equal(setField(LIBRARY, joined, 'journal', 'tub # " 16"').insert, 'tub # " 16"');
  assert.equal(setField(LIBRARY, joined, 'journal', 'TUGboat 16').insert, '{TUGboat 16}');
  const added = apply(text, setField(text, book, 'title', 'The TeXbook'));
  assert.equal(added, text.replace('year = 1984,', 'year = 1984,\n  title = {The TeXbook},'));
  assert.equal(
    apply(text, setField(text, solo, 'note', 'n')),
    text.replace('@misc{solo}', '@misc{solo,\n  note = {n}\n}'),
  );
  // A field on its own line goes with its line; the last one without a comma takes the
  // comma before it.
  assert.equal(apply(text, removeField(text, fieldOf(book, 'author')!)), text.replace('  author = {Knuth},\n', ''));
  const tight = '@misc{a, title = {T}, year = {2}}';
  [book] = parseBibliography(tight).entries;
  assert.equal(apply(tight, removeField(tight, fieldOf(book, 'year')!)), '@misc{a, title = {T}}');
  assert.equal(apply(tight, removeField(tight, fieldOf(book, 'title')!)), '@misc{a, year = {2}}');
  [book, solo] = parseBibliography(text).entries;
  assert.equal(apply(text, renameKey(book, 'knuth84')), text.replace('{knuth,', '{knuth84,'));
  assert.equal(apply(text, removeEntry(text, book)), '@misc{solo}\n');
  assert.equal(apply(text, removeEntry(text, solo)), '@book{knuth,\n  author = {Knuth},\n  year = 1984,\n}\n\n');
});

test('new entries are written whole and set apart', () => {
  const entry = entryText('article', 'doe2020', [
    ['author', 'Doe, Jane'],
    ['title', ''],
  ]);
  assert.equal(entry, '@article{doe2020,\n  author = {Doe, Jane},\n  title = {}\n}');
  assert.equal(apply('', insertEntry('', entry).change), `${entry}\n`);
  const text = '@misc{a}\n';
  const { change, at } = insertEntry(text, entry);
  const result = apply(text, change);
  assert.equal(result, `@misc{a}\n\n${entry}\n`);
  assert.equal(result.slice(at, at + 8), '@article');
  assert.equal(uniqueKey('doe2020', new Set(['doe2020', 'doe2020b'])), 'doe2020c');
  assert.equal(balanced('The {\\TeX}book'), true);
  assert.equal(balanced('a } {'), false);
});

test('entry types name their missing fields and what can be added', () => {
  const [article, book, other] = parseBibliography(
    '@article{a, author = {A}, title = {T}, year = {2}}\n@book{b, editor = {E}, title = {T}, publisher = {P}, year = {1}}\n@dataset{c}',
  ).entries;
  assert.deepEqual(missingRequired(article), ['journal']);
  assert.deepEqual(missingRequired(book), []);
  assert.deepEqual(missingRequired(other), []);
  assert.equal(addableFields(article)[0], 'journal');
  assert.ok(!addableFields(article).includes('title'));
});

test('entries with the same DOI or the same long title are paired as the same work', () => {
  const file =
    parseBibliography(String.raw`@article{a, title = {Time, Clocks, and the Ordering of Events}, doi = {10.1145/359545.359563}}
@inproceedings{b, title = {Another paper entirely}, doi = {https://doi.org/10.1145/359545.359563}}
@misc{c, title = {time, clocks and the {ordering} of events}}
@misc{d, title = {Introduction}}
@misc{e, title = {Introduction}}
@misc{f, title = {Unrelated work on clocks}}`);
  const pairs = [...sameWorks(file)].map(([entry, twin]) => `${entry.key}→${twin.key}`).sort();
  // a and b share a DOI; c has a's title; one-word titles never pair.
  assert.deepEqual(pairs, ['a→b', 'b→a', 'c→a']);
});
