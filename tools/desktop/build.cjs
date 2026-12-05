// Builds the cross-platform shell: editor and sidebar pages, then the Rust binary that embeds them.
// `--run [args…]` starts it afterwards; `--debug` keeps an unoptimised build for development.
// On macOS the release binary is wrapped as `.local/build/Lino Dev.app`, an app of its own
// beside the installed Lino (see app.cjs). `--release-app PATH` instead builds the released
// app at PATH, keeping its data in the installed app's folder; only desktop:package uses it.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const args = process.argv.slice(2);
const debug = args.includes('--debug');
const runIndex = args.indexOf('--run');
const releaseIndex = args.indexOf('--release-app');
const releaseApp = releaseIndex >= 0 ? path.resolve(args[releaseIndex + 1]) : null;
if (releaseApp && (debug || runIndex >= 0)) throw Error('--release-app builds the released app only.');

function run(command, commandArgs, env = process.env) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('node', ['tools/desktop/strings.cjs']);
run('npm', ['run', 'build', '--workspace', '@lino/editor']);
run('npm', ['run', 'build', '--workspace', '@lino/shell']);
// LINO_RELEASE gives the binary the installed app's data folder; every other build keeps
// its data apart (apps/desktop/src/main.rs). The released binary compiles into a target
// folder of its own, so `target/release/lino-desktop` is always the development one.
const env = { ...process.env };
delete env.LINO_RELEASE;
const target = path.join(root, releaseApp ? 'target/distribution' : 'target');
if (releaseApp) Object.assign(env, { LINO_RELEASE: '1', CARGO_TARGET_DIR: target });
run('cargo', ['build', '-p', 'lino-desktop', '--locked', ...(debug ? [] : ['--release'])], env);
const binary = path.join(target, debug ? 'debug' : 'release', 'lino-desktop');
if (process.platform === 'darwin' && !debug) {
  const app = releaseApp ?? path.join(root, '.local/build/Lino Dev.app');
  require('./app.cjs').writeApp(root, app, binary, Boolean(releaseApp));
  console.log(`Built ${app}`);
}
if (runIndex >= 0)
  run(
    binary,
    args.slice(runIndex + 1).filter(arg => arg !== '--debug'),
  );
