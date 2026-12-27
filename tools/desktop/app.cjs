// Wraps the release binary in a macOS app bundle. There are two identities:
//
// - The released app, `Lino` (`dev.lino.desktop`), offers itself for Markdown, LaTeX and
//   BibTeX as an alternate, so Open With and dropping on the Dock icon work without taking
//   over whichever app opens those files by default. Only `desktop:package` writes it, in
//   its staging folder, so no copy with this identity stays in the repository for macOS to
//   pick when a file is double-clicked.
// - The development app, `Lino Dev` (`dev.lino.desktop.dev`), which `desktop:build` writes.
//   It claims no file types, and the binary inside keeps its data in its own folder, so a
//   build being tried never changes the installed app's settings, drafts or file handling.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const documentTypes = [
  ['Markdown document', 'net.daringfireball.markdown', ['md', 'markdown', 'mdown', 'mkd'], 'text/markdown'],
  ['LaTeX document', 'org.lino.latex', ['tex'], 'text/x-tex'],
  ['BibTeX bibliography', 'org.lino.bibtex', ['bib'], 'text/x-bibtex'],
];

function fileTypes() {
  const claims = documentTypes
    .map(
      ([name, type]) => `<dict>
<key>CFBundleTypeName</key><string>${name}</string>
<key>CFBundleTypeRole</key><string>Editor</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>${type}</string></array>
</dict>`,
    )
    .join('\n');
  const declarations = documentTypes
    .map(
      ([name, type, extensions, mime]) => `<dict>
<key>UTTypeIdentifier</key><string>${type}</string>
<key>UTTypeDescription</key><string>${name}</string>
<key>UTTypeConformsTo</key><array><string>public.plain-text</string></array>
<key>UTTypeTagSpecification</key><dict>
<key>public.filename-extension</key><array>${extensions.map(extension => `<string>${extension}</string>`).join('')}</array>
<key>public.mime-type</key><string>${mime}</string>
</dict></dict>`,
    )
    .join('\n');
  return `<key>CFBundleDocumentTypes</key><array>
${claims}
</array>
<key>UTImportedTypeDeclarations</key><array>
${declarations}
</array>`;
}

/** Writes `app` around `binary`, as the released app when `release`, else as Lino Dev. */
function writeApp(root, app, binary, release) {
  const contents = path.join(app, 'Contents');
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  fs.copyFileSync(binary, path.join(contents, 'MacOS/lino-desktop'));
  const { writeAppIcon } = require('./icon.cjs');
  writeAppIcon(path.join(root, 'assets/brand/lino.png'), path.join(contents, 'Resources/AppIcon.icns'));
  // The running app shows this one in the Dock while the Mac is dark.
  writeAppIcon(path.join(root, 'assets/brand/lino-dark.png'), path.join(contents, 'Resources/AppIconDark.icns'));
  // The licenses of everything the app is built from travel inside it.
  require('./licenses.cjs').writeLicenses(root, path.join(contents, 'Resources/Licenses'));
  const { version } = require(path.join(root, 'package.json'));
  fs.writeFileSync(
    path.join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>lino-desktop</string>
<key>CFBundleIdentifier</key><string>${release ? 'dev.lino.desktop' : 'dev.lino.desktop.dev'}</string>
<key>CFBundleName</key><string>${release ? 'Lino' : 'Lino Dev'}</string>
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
${release ? fileTypes() : ''}
</dict></plist>\n`,
  );
  const signed = spawnSync('codesign', ['--force', '--sign', '-', app], { stdio: 'inherit' });
  if (signed.status !== 0) throw Error(`codesign failed (${signed.status}).`);
}

module.exports = { writeApp };
