// Builds the cross-platform shell: editor and sidebar pages, then the Rust binary that embeds them.
// `--run [args…]` starts it afterwards; `--debug` keeps an unoptimised build for development.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const args = process.argv.slice(2);
const debug = args.includes('--debug');
const runIndex = args.indexOf('--run');

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('node', ['tools/desktop/strings.cjs']);
run('npm', ['run', 'build', '--workspace', '@lino/editor']);
run('npm', ['run', 'build', '--workspace', '@lino/shell']);
run('cargo', ['build', '-p', 'lino-desktop', '--locked', ...(debug ? [] : ['--release'])]);
// On macOS, wrap the release binary in an app bundle so Finder and the Dock treat it as an app.
// This is the app the release ships, as Lino.app. It offers itself for Markdown and LaTeX
// as an alternate, so Open With and dropping on the Dock icon work without taking over
// whichever app opens those files by default.
if (process.platform === 'darwin' && !debug) {
  const fs = require('node:fs');
  const app = path.join(root, '.local/build/Lino Desktop.app');
  const contents = path.join(app, 'Contents');
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  fs.copyFileSync(path.join(root, 'target/release/lino-desktop'), path.join(contents, 'MacOS/lino-desktop'));
  require('./icon.cjs').writeAppIcon(
    path.join(root, 'assets/brand/lino.png'),
    path.join(contents, 'Resources/AppIcon.icns'),
  );
  // The licenses of everything the app is built from travel inside it.
  require('./licenses.cjs').writeLicenses(root, path.join(contents, 'Resources/Licenses'));
  const { version } = require(path.join(root, 'package.json'));
  fs.writeFileSync(
    path.join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>lino-desktop</string>
<key>CFBundleIdentifier</key><string>dev.lino.desktop</string>
<key>CFBundleName</key><string>Lino</string>
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array>
<dict>
<key>CFBundleTypeName</key><string>Markdown document</string>
<key>CFBundleTypeRole</key><string>Editor</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>net.daringfireball.markdown</string></array>
</dict>
<dict>
<key>CFBundleTypeName</key><string>LaTeX document</string>
<key>CFBundleTypeRole</key><string>Editor</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>org.lino.latex</string></array>
</dict>
<dict>
<key>CFBundleTypeName</key><string>BibTeX bibliography</string>
<key>CFBundleTypeRole</key><string>Editor</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>org.lino.bibtex</string></array>
</dict>
</array>
<key>UTImportedTypeDeclarations</key><array>
<dict>
<key>UTTypeIdentifier</key><string>net.daringfireball.markdown</string>
<key>UTTypeDescription</key><string>Markdown document</string>
<key>UTTypeConformsTo</key><array><string>public.plain-text</string></array>
<key>UTTypeTagSpecification</key><dict>
<key>public.filename-extension</key><array><string>md</string><string>markdown</string><string>mdown</string><string>mkd</string></array>
<key>public.mime-type</key><string>text/markdown</string>
</dict></dict>
<dict>
<key>UTTypeIdentifier</key><string>org.lino.latex</string>
<key>UTTypeDescription</key><string>LaTeX document</string>
<key>UTTypeConformsTo</key><array><string>public.plain-text</string></array>
<key>UTTypeTagSpecification</key><dict>
<key>public.filename-extension</key><array><string>tex</string></array>
<key>public.mime-type</key><string>text/x-tex</string>
</dict></dict>
<dict>
<key>UTTypeIdentifier</key><string>org.lino.bibtex</string>
<key>UTTypeDescription</key><string>BibTeX bibliography</string>
<key>UTTypeConformsTo</key><array><string>public.plain-text</string></array>
<key>UTTypeTagSpecification</key><dict>
<key>public.filename-extension</key><array><string>bib</string></array>
<key>public.mime-type</key><string>text/x-bibtex</string>
</dict></dict>
</array>
</dict></plist>\n`,
  );
  run('codesign', ['--force', '--sign', '-', app]);
  console.log(`Built ${app}`);
}
if (runIndex >= 0) {
  const binary = path.join(root, 'target', debug ? 'debug' : 'release', 'lino-desktop');
  run(
    binary,
    args.slice(runIndex + 1).filter(arg => arg !== '--debug'),
  );
}
