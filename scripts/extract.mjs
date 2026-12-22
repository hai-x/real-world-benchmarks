import { kibanaConfig } from './config/kibana.mjs';
import { upstream } from './config/source.mjs';
import assert from 'node:assert/strict';
import { grafanaEntries } from './grafana-entries.mjs';
import { grafanaConfig } from './config/grafana.mjs';
import { dependencies } from './dependencies.mjs';
import { discover } from './discover.mjs';
import { kibanaEntries } from './kibana-entries.mjs';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.argv.length !== 4) throw new Error('Usage: node extract.mjs <checkout> <new-project>');
const root = realpathSync(process.argv[2]);
const out = resolve(process.argv[3]);
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
const read = (file) => readFileSync(join(root, file), 'utf8');
const write = (name, value) => writeFileSync(join(out, name), value);
const json = (name, value) => write(name, JSON.stringify(value, null, 2) + '\n');
const { name: source } = JSON.parse(read('package.json'));
const kibana = source === 'kibana';
if (!kibana && source !== 'grafana') throw new Error('Expected a Kibana or Grafana root');
const revision = git('rev-parse', 'HEAD').trim();
const scopes = kibana
  ? [
      'src/core/packages',
      'src/platform/plugins',
      'src/platform/packages',
      'src/platform/kbn-ui',
      'packages',
      'x-pack/platform/packages',
      'x-pack/platform/plugins',
      'x-pack/solutions',
      'licenses',
      'LICENSE.txt',
      'NOTICE.txt',
    ]
  : ['public', 'packages', 'LICENSE', 'NOTICE.md'];
const tracked = git('ls-tree', '-r', '--name-only', '-z', revision, '--', ...scopes)
  .split('\0')
  .filter(Boolean);
const files = new Set(tracked);

const config = kibana
  ? 'packages/kbn-rspack-optimizer/src/config/create_single_compile_config.ts'
  : 'scripts/rspack/rspack.prod.ts';
const input = upstream(root, out, revision);
if (
  git(
    'diff',
    '--name-only',
    revision,
    '--',
    ...scopes,
    config,
    ...(kibana
      ? ['**/kibana.jsonc', '**/package.json']
      : ['scripts/rspack', 'scripts/cli/env-util.ts', '.browserslistrc', 'conf/defaults.ini']),
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'patches',
  ).trim()
) {
  throw new Error('Use a clean checkout for an exact source snapshot');
}

const discovery = kibana ? await kibanaEntries(root, revision) : null;
const aliases = discovery?.aliases ?? {};
const grafana = kibana ? null : grafanaEntries(input.read);
const targets = kibana
  ? discovery.entries.map((entry) => entry.path)
  : Object.values(grafana.compilers).flatMap((entries) =>
      Object.values(entries).map((file) => relative(root, resolve(root, file))),
    );
if (!kibana) {
  aliases.app = 'public/app';
  aliases.vendor = 'public/vendor';
  aliases.img = 'public/img';
  for (const file of tracked.filter((file) => /^packages\/[^/]+\/package\.json$/.test(file))) {
    const pkg = JSON.parse(read(file));
    if (pkg.name === 'get-document' || pkg.name === '@mapbox/jsonlint-lines-primitives') {
      aliases[pkg.name + '$'] = join(dirname(file), pkg.main);
    }
    for (const [key, spec] of Object.entries(pkg.exports ?? {})) {
      const target = spec?.['@grafana-app/source'] ?? spec?.import;
      if (typeof target !== 'string' || !target.startsWith('./src/')) continue;
      const request = pkg.name + key.slice(1);
      const path = join(dirname(file), target);
      if (!request.includes('*')) {
        aliases[request + '$'] = path;
        continue;
      }
      const [prefix, suffix] = path.split('*');
      for (const name of tracked) {
        if (!name.startsWith(prefix)) continue;
        const match = name.slice(prefix.length).split(suffix)[0];
        if (path.replaceAll('*', match) === name) aliases[request.replace('*', match) + '$'] = name;
      }
    }
  }
}

mkdirSync(out);
if (!kibana) grafanaConfig(input);
write('.gitignore', 'dist/\nnode_modules/\n.swc/\n');
const graph = await discover(root, targets, aliases, kibana);
dependencies(root, out, source, graph);

execFileSync(
  'corepack',
  ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline'],
  { cwd: out, stdio: 'inherit' },
);
if (kibana) {
  kibanaConfig(input);
  discovery.write(out, root);
}
const manifest = {
  source,
  revision,
  config,
  aliases,
  configSources: [...input.sources(), ...(discovery?.sources ?? [])].sort(),
};
json('fixture.json', manifest);
const { rspack } = createRequire(join(out, 'package.json'))('@rspack/core');
const { configure } = await import(pathToFileURL(join(out, 'rspack.config.mjs')));
const options = configure(root);
if (grafana) {
  assert.deepEqual(Object.fromEntries(options.map((c) => [c.name, c.entry])), grafana.compilers);
  manifest.compilers = options.map((c) => c.name);
  manifest.parallelism = options.parallelism;
  manifest.builtInPlugins = grafana.builtInPlugins.ids.length;
  manifest.pluginImports = grafana.builtInPlugins.imports.length;
  json('grafana-entries.json', grafana);
}
for (const option of Array.isArray(options) ? options : [options]) {
  if (option.externals) throw new Error('Third-party dependencies must be bundled');
  option.resolve.modules = option.resolve.modules.filter((dir) => dir !== 'node_modules');
  option.module.rules.unshift({
    test: /[\\/]node_modules[\\/]/,
    resolve: { modules: ['node_modules'] },
  });
  option.devtool = false;
  option.optimization.minimize = false;
}
const compiler = rspack(options);
for (const child of compiler.compilers ?? [compiler])
  child.hooks.shouldEmit.tap('Extract', () => false);
const stats = await new Promise((resolve, reject) => {
  compiler.run((error, stats) => (error ? reject(error) : resolve(stats)));
});
if (stats.hasErrors())
  throw new Error(stats.toString({ all: false, errors: true, errorsSpace: 50 }).slice(0, 8192));
const compilations = (stats.stats ?? [stats]).map((s) => s.compilation);
for (const compilation of compilations)
  for (const warning of compilation.warnings) console.warn(warning.message.slice(0, 220));
if (grafana) {
  const app = compilations.find((c) => c.name === 'grafana');
  const resources = new Set(Array.from(app.modules, (m) => m.resource));
  for (const request of grafana.builtInPlugins.imports) {
    const base = resolve(root, 'public', request);
    assert(
      app.options.resolve.extensions.some(
        (ext) => resources.has(base + ext) || resources.has(join(base, 'index' + ext)),
      ),
      'Built-in plugin missing from Grafana: ' + request,
    );
  }
}
const modules = compilations.flatMap((c) => [...c.modules]);
if (grafana)
  manifest.distinctModuleIdentifiers = new Set(modules.map((mod) => mod.identifier())).size;
const external = modules.filter((mod) => mod.identifier().startsWith('external '));
if (external.length) throw new Error('External module found: ' + external[0].identifier());
const vendorDir = join(realpathSync(out), 'node_modules') + sep;
let vendorModules = 0;
for (const { resource } of modules) {
  if (!resource || !isAbsolute(resource)) continue;
  if (resource.startsWith(vendorDir)) vendorModules++;
  else if (resource.includes(sep + 'node_modules' + sep))
    throw new Error('Non-local dependency: ' + resource);
}
if (!vendorModules) throw new Error('No third-party modules in the compilation');
const used = new Set();
for (const compilation of compilations) {
  for (const path of compilation.fileDependencies) {
    const file = relative(root, path);
    if (files.has(file) && statSync(path).isFile()) used.add(file);
  }
}
await new Promise((resolve, reject) =>
  compiler.close((error) => (error ? reject(error) : resolve())),
);
if (used.size < 2 || targets.some((file) => !used.has(file)))
  throw new Error('Incomplete source graph');
if (!kibana) used.add('public/app/extensions/.keep');
for (const file of tracked) {
  if (/^(licenses\/|(.+\/)?(LICENSE|NOTICE)([._].*)?$)/.test(file)) used.add(file);
}
for (const file of used) {
  const src = join(root, file);
  if (!files.has(file) || realpathSync(src) !== src) throw new Error(`Unexpected input ${file}`);
  const dest = join(out, 'fixture', file);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}
if (discovery) {
  discovery.write(out, join(out, 'fixture'));
  json('kibana-entries.json', discovery.entries);
  manifest.browserPlugins = discovery.pluginCount;
  manifest.pluginEntries = discovery.entries.length;
}
const dirs = new Set();
for (const name of used) {
  for (let dir = dirname(name); dir !== '.'; dir = dirname(dir)) dirs.add(dir);
}
manifest.aliases = Object.fromEntries(
  Object.entries(aliases).filter(([, name]) => dirs.has(name) || used.has(name)),
);
Object.assign(manifest, {
  files: used.size,
  bundledDependencies: true,
  vendorModules,
  externalModules: external.length,
});

json('fixture.json', manifest);
console.log(
  JSON.stringify({
    source,
    revision,
    files: used.size,
    vendorModules,
    externalModules: external.length,
    browserPlugins: manifest.browserPlugins,
    pluginEntries: manifest.pluginEntries,
    compilers: manifest.compilers,
    pluginImports: manifest.pluginImports,
    project: out,
  }),
);
