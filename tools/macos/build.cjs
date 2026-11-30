const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const buildRoot = path.join(root, '.local/build');
const app = path.join(buildRoot, 'Lino.app');
if (process.argv.includes('--preview'))
  throw new Error('Preview output was removed. Run npm run app:build to update .local/build/Lino.app.');
if (process.platform !== 'darwin') throw new Error('The AppKit host must be built on macOS.');
const currentApp = fs.existsSync(app) ? fs.realpathSync(app) : null;
fs.mkdirSync(buildRoot, { recursive: true });
const buildLog = path.join(buildRoot, 'build.log');
fs.writeFileSync(buildLog, '');
process.on('uncaughtExceptionMonitor', error => fs.appendFileSync(buildLog, error.stack + '\n'));
function requireClosedApp() {
  if (!currentApp) return;
  const relative = path.relative(buildRoot, currentApp);
  if (relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('Application output must stay inside .local/build.');
  const processes = spawnSync('ps', ['-axo', 'args='], { encoding: 'utf8' });
  if (processes.error) throw processes.error;
  if (processes.status !== 0) throw new Error('Could not check whether the current application is running.');
  const executables = [app, currentApp].map(bundle => path.join(bundle, 'Contents/MacOS/Lino'));
  if (
    processes.stdout
      .split('\n')
      .some(line =>
        executables.some(executable => line.trim() === executable || line.trim().startsWith(executable + ' ')),
      )
  ) {
    throw new Error('Quit Lino before rebuilding. The current application has been kept.');
  }
}
requireClosedApp();
const staging = fs.mkdtempSync(path.join(buildRoot, '.staging-'));
const stagedApp = path.join(staging, 'Lino.app');
let preserveStaging = false;
process.on('exit', () => {
  if (!preserveStaging) fs.rmSync(staging, { recursive: true, force: true });
});
process.env.MACOSX_DEPLOYMENT_TARGET = '14.0';
const rustBuild = path.join(root, 'target');
process.env.CARGO_TARGET_DIR = rustBuild;
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] });
  fs.appendFileSync(
    buildLog,
    (result.stdout ?? '') + (result.stderr ?? '') + (result.error ? result.error.message + '\n' : ''),
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run('npm', ['run', 'protocol:generate']);
run('cargo', ['build', '--target-dir', rustBuild, '--release', '--locked', '-p', 'lino-ffi']);
const generated = path.join(root, '.local/generated/swift');
run('cargo', [
  'run',
  '--locked',
  '-p',
  'lino-ffi',
  '--features',
  'bindgen',
  '--bin',
  'generate-swift',
  '--',
  'generate',
  '--library',
  path.join(rustBuild, 'release/liblino_ffi.dylib'),
  '--language',
  'swift',
  '--out-dir',
  generated,
]);
run('npm', ['run', 'typecheck', '--workspace', '@lino/editor']);
run('npm', ['run', 'build', '--workspace', '@lino/editor']);
const contents = path.join(stagedApp, 'Contents');
const resources = path.join(contents, 'Resources/Editor');
fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
fs.rmSync(resources, { recursive: true, force: true });
fs.mkdirSync(resources, { recursive: true });
fs.cpSync(path.join(root, 'packages/editor/dist'), resources, { recursive: true });
fs.copyFileSync(path.join(root, 'packages/editor/index.html'), path.join(resources, 'index.html'));
fs.cpSync(path.join(root, 'assets/themes'), path.join(contents, 'Resources/Themes'), { recursive: true });
fs.copyFileSync(
  path.join(root, 'packages/protocol/src/generated/shortcuts.json'),
  path.join(contents, 'Resources/EditorShortcuts.json'),
);
const nativeResources = path.join(root, 'apps/macos/Resources');
for (const entry of fs.readdirSync(nativeResources)) {
  fs.cpSync(path.join(nativeResources, entry), path.join(contents, 'Resources', entry), { recursive: true });
}
require('./icon.cjs').writeAppIcon(
  path.join(root, 'assets/brand/lino.png'),
  path.join(contents, 'Resources/AppIcon.icns'),
);
require('./licenses.cjs').writeLicenses(root, path.join(contents, 'Resources/Licenses'));
const sources = fs
  .readdirSync(path.join(root, 'apps/macos/Sources'), { recursive: true })
  .filter(file => file.endsWith('.swift'))
  .sort()
  .map(file => path.join(root, 'apps/macos/Sources', file));
// Keep the compiler input immutable while the generated binding directory is
// reused by other local tooling or an overlapping verification process.
const generatedSwift = path.join(staging, 'lino_ffi.swift');
fs.copyFileSync(path.join(generated, 'lino_ffi.swift'), generatedSwift);
run('xcrun', [
  'swiftc',
  '-swift-version',
  '6',
  '-warnings-as-errors',
  '-O',
  '-target',
  `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx14.0`,
  '-framework',
  'AppKit',
  '-framework',
  'WebKit',
  '-framework',
  'PDFKit',
  '-I',
  generated,
  '-Xcc',
  `-fmodule-map-file=${path.join(generated, 'lino_ffiFFI.modulemap')}`,
  generatedSwift,
  path.join(rustBuild, 'release/liblino_ffi.a'),
  ...sources,
  '-o',
  path.join(contents, 'MacOS/Lino'),
]);
// The bundle declares exactly the languages it ships, one .lproj folder each.
const localizations = fs
  .readdirSync(path.join(root, 'apps/macos/Resources'))
  .filter(entry => entry.endsWith('.lproj'))
  .map(entry => `<string>${entry.slice(0, -'.lproj'.length)}</string>`)
  .join('');
fs.writeFileSync(
  path.join(contents, 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Lino</string>
<key>CFBundleIdentifier</key><string>dev.open-typora.editor</string>
<key>CFBundleName</key><string>Lino</string>
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleLocalizations</key><array>${localizations}</array>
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
</array>
</dict></plist>\n`,
);
run('codesign', ['--force', '--sign', '-', stagedApp]);
requireClosedApp();
// Publish only a complete bundle. Retain the previous one if publication fails,
// then remove it on success instead of accumulating named review builds.
const previous = path.join(staging, 'previous.app');
const replacing = fs.existsSync(app);
if (replacing) fs.renameSync(app, previous);
try {
  fs.renameSync(stagedApp, app);
} catch (error) {
  if (replacing) {
    // A moved relative symlink is temporarily dangling; restore the directory
    // entry without testing whether its relocated target can be resolved.
    try {
      fs.renameSync(previous, app);
    } catch (restoreError) {
      preserveStaging = true;
      throw new AggregateError([error, restoreError], `Publication failed; previous output retained at ${previous}`);
    }
  }
  throw error;
}
// A local alias may point at the application that was already open during
// cleanup. Once it is closed and replaced, its old bundle is no longer needed.
if (currentApp && currentApp !== app) {
  fs.rmSync(currentApp, { recursive: true });
  const parent = path.dirname(currentApp);
  if (parent !== buildRoot && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
}
console.log(`Built ${app}`);
