import { upstream } from './config/source.mjs';
import { gitlabConfig } from './config/gitlab.mjs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = fs.realpathSync(process.argv[2]);
const out = path.resolve(process.argv[3]);
const fixture = path.join(out, 'fixture');
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 << 20 });
const revision = git('rev-parse', 'HEAD').trim();
const inputs = [
  'app',
  'ee/app',
  'vendor/assets',
  'fixtures/emojis',
  'config',
  'patches',
  'package.json',
  'yarn.lock',
  'scripts/frontend/lib/compile_css.mjs',
  '.browserslistrc',
  'LICENSE',
  'ee/LICENSE',
];
if (git('diff', '--name-only', revision, '--', ...inputs).trim())
  throw new Error('Use a clean GitLab checkout');
const tracked = new Set(
  git('ls-tree', '-r', '-z', '--name-only', revision, '--', ...inputs).split('\0'),
);
const yarn = fs.globSync('.yarn/releases/yarn-*.cjs', { cwd: root });
if (yarn.length !== 1) throw new Error('Check the Yarn release in the GitLab submodule');
const install = (cwd) =>
  execFileSync(
    process.execPath,
    [path.join(root, yarn[0]), 'install', '--immutable', '--mode=skip-build'],
    { cwd, stdio: 'inherit' },
  );
install(root);
execFileSync(process.execPath, ['scripts/frontend/postinstall.js'], {
  cwd: root,
  stdio: 'inherit',
});
fs.mkdirSync(out);
fs.cpSync(path.resolve(import.meta.dirname, '../templates/gitlab'), out, { recursive: true });
install(out);
const patches = [];
for (const name of tracked) {
  if (!name.startsWith('patches/') || !name.endsWith('.patch') || name.endsWith('.dev.patch'))
    continue;
  const source = path.join(root, name);
  const target = fs
    .readFileSync(source, 'utf8')
    .match(/^diff --git a\/node_modules\/((?:@[^/]+\/)?[^/]+)\//m);
  if (!target) throw new Error('Review GitLab dependency patch ' + name);
  if (!fs.existsSync(path.join(out, 'node_modules', target[1], 'package.json'))) continue;
  fs.mkdirSync(path.join(out, 'patches'), { recursive: true });
  fs.copyFileSync(source, path.join(out, name));
  patches.push(name);
}
execFileSync(
  process.execPath,
  [path.join(out, 'node_modules/patch-package/index.js'), '--error-on-fail', '--error-on-warn'],
  { cwd: out, stdio: 'inherit' },
);
process.chdir(root);
process.env.NODE_ENV = 'production';
const { default: config } = await import(
  pathToFileURL(path.join(root, 'config/rspack.config.mjs'))
);
const { rspack } = createRequire(path.join(root, 'package.json'))('@rspack/core');
const skipped = new Set([
  'StatsWriterPlugin',
  'CopyRspackPlugin',
  'GraphqlKnownOperationsPlugin',
  'GzipAssetsPlugin',
]);
config.plugins = config.plugins.filter((plugin) => !skipped.has(plugin.constructor.name));
config.optimization.minimize = false;
config.devtool = false;
config.output.path = path.join(out, 'dist');

const compiler = rspack(config);
compiler.hooks.shouldEmit.tap('Snapshot', () => false);
const stats = await new Promise((resolve, reject) => {
  compiler.run((error, result) => (error ? reject(error) : resolve(result)));
});
if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }));

const files = new Set([
  'LICENSE',
  'ee/LICENSE',
  'config/rspack/vue_loader_plugin.js',
  'config/vue3migration/compilers/vue3_template.js',
  'config/tailwind.config.js',
]);
for (const file of stats.compilation.fileDependencies) {
  const name = path.relative(root, file);
  if (
    /^(app|ee\/app|vendor\/assets|fixtures\/emojis|config\/rspack)\//.test(name) &&
    fs.statSync(file).isFile()
  ) {
    files.add(name);
  }
}
await new Promise((resolve, reject) =>
  compiler.close((error) => (error ? reject(error) : resolve())),
);
fs.mkdirSync(fixture);
for (const name of files) {
  if (!tracked.has(name) || fs.realpathSync(name) !== path.join(root, name))
    throw new Error(`Unexpected GitLab input ${name}`);
  const target = path.join(fixture, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(name, target);
}

const aliases = {};
for (const [key, value] of Object.entries(config.resolve.alias)) {
  if (!path.isAbsolute(value)) {
    aliases[key] = value;
    continue;
  }
  const name = path.relative(root, value);
  if (name.startsWith('node_modules/')) aliases[key] = `./${name}`;
  else if (fs.existsSync(path.join(fixture, name))) aliases[key] = `./fixture/${name}`;
}
const entries = Object.entries(config.entry).map(([key, value]) => [
  key,
  typeof value === 'string' && path.isAbsolute(value)
    ? path.relative(config.context, value)
    : value,
]);
fs.writeFileSync(
  path.join(fixture, 'entries.json'),
  JSON.stringify(Object.fromEntries(entries), null, 2),
);
fs.writeFileSync(path.join(fixture, 'aliases.json'), JSON.stringify(aliases, null, 2));
const input = upstream(root, out, revision);
gitlabConfig(input, root);
const manifest = {
  configSources: input.sources(),
  patches,
  source: 'gitlab',
  revision,
  config: 'config/rspack.config.mjs',
  files: files.size,
  entries: entries.length,
};
fs.writeFileSync(path.join(out, 'fixture.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(out, '.gitignore'), '.yarn/\nnode_modules/\ndist/\n');
console.log(`Exported ${files.size} files and ${entries.length} entries.`);
