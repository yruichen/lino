// Generates the shell's translations from its string tables, one `<language>.lproj/Localizable.strings`
// per interface language. Output is generated and not committed.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const resources = path.join(root, 'apps/desktop/resources');
const output = path.join(root, '.local/generated/desktop/strings.json');

function parse(text) {
  const table = {};
  const pattern = /^"((?:[^"\\]|\\.)+)"\s*=\s*"((?:[^"\\]|\\.)*)";/gm;
  for (const [, key, value] of text.matchAll(pattern)) table[key] = JSON.parse(`"${value}"`);
  return table;
}

const strings = {};
for (const entry of fs.readdirSync(resources).sort()) {
  if (!entry.endsWith('.lproj')) continue;
  const file = path.join(resources, entry, 'Localizable.strings');
  if (fs.existsSync(file)) strings[entry.slice(0, -'.lproj'.length)] = parse(fs.readFileSync(file, 'utf8'));
}
const json = JSON.stringify(strings);
fs.mkdirSync(path.dirname(output), { recursive: true });
if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== json) fs.writeFileSync(output, json);
