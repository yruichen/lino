import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { DocumentClient, ProtocolError, TransportError } from '../../packages/protocol/src/client/documents.ts';
import { formatError } from '../../packages/editor/src/localization/errors.ts';
import { locales, setLocale, translations } from '../../packages/editor/src/localization/index.ts';
import { en, type MessageKey } from '../../packages/editor/src/localization/messages/en.ts';

const nativeArguments = /%(?:@|d|ld|llu)/g;

after(() => setLocale('en'));

test('known file errors translate without appending Chinese runtime diagnostics and retain the original evidence', () => {
  const detail = { code: 'changed_externally' as const, message: '文件已被外部修改。', retryable: false };
  const error = new ProtocolError(detail);
  setLocale('en');
  assert.match(formatError(error), /save to another file/);
  assert.doesNotMatch(error.message, /\p{Script=Han}/u);
  assert.equal(error.detail, detail);
  setLocale('zh-Hans');
  assert.match(error.message, /另存/);
  assert.equal(error.detail.message, '文件已被外部修改。');
});

test('a real timed-out save request shows an unconfirmed result and same-file retry in either language', async () => {
  const client = new DocumentClient(() => {}, 1);
  try {
    await client.request({ kind: 'commit_save', session_id: '1', epoch: '1', ticket_id: '1' });
    assert.fail('Expected timeout');
  } catch (error) {
    assert.ok(error instanceof TransportError);
    assert.equal(error.code, 'timeout');
    setLocale('en');
    assert.match(formatError(error), /unconfirmed.*same file/);
    assert.doesNotMatch(error.message, /\p{Script=Han}/u);
    setLocale('zh-Hans');
    assert.match(error.message, /尚未确认.*同一文件/);
    assert.match(error.diagnostic, /timed out/);
  } finally {
    client.destroy();
  }
});

test('every shell string table matches the English keys and format arguments', () => {
  const resourceRoot = new URL('../../apps/desktop/resources/', import.meta.url);
  const read = (locale: string) => {
    const source = readFileSync(new URL(`${locale}.lproj/Localizable.strings`, resourceRoot), 'utf8');
    const entries = [...source.matchAll(/^"([^"]+)" = "(.*)";$/gm)];
    assert.equal(new Set(entries.map(entry => entry[1])).size, entries.length, locale);
    return new Map(entries.map(entry => [entry[1], entry[2]]));
  };
  const english = read('en');
  for (const [key, value] of english) assert.doesNotMatch(value, /\p{Script=Han}/u, key);
  const translated = readdirSync(resourceRoot)
    .filter(name => name.endsWith('.lproj') && name !== 'en.lproj')
    .map(name => name.slice(0, -'.lproj'.length));
  assert.ok(translated.includes('zh-Hans'));
  for (const locale of translated) {
    const resource = read(locale);
    assert.deepEqual([...resource.keys()].sort(), [...english.keys()].sort(), locale);
    for (const [key, value] of english) {
      assert.deepEqual(resource.get(key)?.match(nativeArguments), value.match(nativeArguments), `${locale} ${key}`);
    }
  }
});

test('every editor translation keeps the English {placeholders} and CodeMirror $ markers', () => {
  for (const locale of locales) {
    for (const key of Object.keys(en) as MessageKey[]) {
      const placeholders = (text: string) => [...text.matchAll(/\{\w+\}|\$/g)].map(match => match[0]).sort();
      const translation = translations[locale][key];
      assert.ok(translation, `${locale} ${key}`);
      assert.deepEqual(placeholders(translation), placeholders(en[key]), `${locale} ${key}`);
    }
  }
});

test('the editor offers every interface language the app ships, so none falls back to English', () => {
  const resourceRoot = new URL('../../apps/desktop/resources/', import.meta.url);
  const shipped = readdirSync(resourceRoot)
    .filter(name => name.endsWith('.lproj'))
    .map(name => name.slice(0, -'.lproj'.length))
    .sort();
  assert.deepEqual([...locales].sort(), shipped);
});
