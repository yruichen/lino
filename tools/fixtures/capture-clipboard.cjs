// Save the current macOS clipboard (HTML and plain text) as a paste fixture.
// Usage: copy something in the source app, then
//   npm run fixtures:clipboard -- <name> "<source app and version>"
// Review the saved file for personal content before committing it.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const [name, source] = process.argv.slice(2);
if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name) || !source) {
  console.error('Usage: npm run fixtures:clipboard -- <kebab-case-name> "<source app and version>"');
  process.exit(2);
}
const target = path.join(__dirname, '../../tests/fixtures/clipboard', `${name}.json`);
if (fs.existsSync(target) && !process.argv.includes('--force')) {
  console.error(`${path.relative(process.cwd(), target)} exists; pass --force to replace it.`);
  process.exit(2);
}
const script = `ObjC.import('AppKit');
const board = $.NSPasteboard.generalPasteboard;
const read = type => { const value = board.stringForType(type); return value.isNil() ? null : value.js; };
JSON.stringify({ types: ObjC.deepUnwrap(board.types), html: read('public.html'), text: read('public.utf8-plain-text') });`;
const result = spawnSync('osascript', ['-l', 'JavaScript', '-e', script], { encoding: 'utf8' });
if (result.status !== 0) {
  console.error(result.stderr || 'Could not read the clipboard.');
  process.exit(1);
}
const board = JSON.parse(result.stdout);
if (!board.html && !board.text) {
  console.error('The clipboard has no HTML or plain text.');
  process.exit(1);
}
const capture = { source, capturedAt: new Date().toISOString().slice(0, 10), synthetic: false, ...board };
fs.writeFileSync(target, JSON.stringify(capture, null, 2) + '\n');
console.log(
  `Saved ${path.relative(process.cwd(), target)} (${board.types.length} types). Review it for personal content before committing.`,
);
