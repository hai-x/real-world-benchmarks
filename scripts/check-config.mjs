import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { grafanaEntries } from './grafana-entries.mjs';
import { kibanaEntries } from './kibana-entries.mjs';
import { parse } from './config/source.mjs';

const root = resolve(import.meta.dirname, '..');
const output = resolve(process.argv[2] ?? resolve(root, 'output'));
const read = (path) => readFileSync(path, 'utf8');
const checkout = (app) => resolve(root, 'upstream', app);
const snapshot = (app) => resolve(output, app);
const source = (app, path) => parse(path, read(resolve(checkout(app), path)));
const generated = (app, path = 'rspack.config.mjs') =>
  parse(path, read(resolve(snapshot(app), path)));

function expression(node) {
  const compiled = ts.transpileModule('const value = ' + node.getText(), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
    },
  }).outputText;
  const scanner = ts.createScanner(
    ts.ScriptTarget.ES2022,
    true,
    ts.LanguageVariant.Standard,
    compiled,
  );
  const tokens = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) tokens.push(scanner.getTokenText());
  return tokens;
}

function compare(original, generated, keys) {
  for (const key of keys) {
    const field = (object) => object.properties.find((p) => p.name?.getText() === key)?.initializer;
    assert(
      field(original) && field(generated),
      'Missing ' + key + ' in ' + original.getSourceFile().fileName,
    );
    assert.deepEqual(
      expression(field(generated)),
      expression(field(original)),
      original.getSourceFile().fileName + ' differs at ' + key,
    );
  }
}

for (const app of ['gitlab', 'kibana', 'grafana']) {
  const manifest = JSON.parse(read(resolve(snapshot(app), 'fixture.json')));
  const { revision, config, configSources, browserPlugins, pluginEntries } = manifest;
  const git = (...args) =>
    execFileSync('git', args, { cwd: checkout(app), encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision, app + ' revision mismatch');
  assert(configSources.includes(config));
  assert.equal(
    git('diff', '--name-only', revision, '--', ...configSources),
    '',
    app + ' configuration has local edits',
  );
  if (app === 'kibana') {
    const { entries, pluginCount } = await kibanaEntries(checkout(app), revision);
    assert.equal(browserPlugins, pluginCount);
    assert.equal(pluginEntries, entries.length);
    assert.deepEqual(JSON.parse(read(resolve(snapshot(app), 'kibana-entries.json'))), entries);
    const wrappers = resolve(snapshot(app), 'plugin-entries');
    const unified = read(resolve(snapshot(app), 'kibana-unified-entry.js'));
    assert.equal(readdirSync(wrappers).length, entries.length);
    for (const entry of entries) {
      const name = entry.id.replaceAll('/', '__') + '.js';
      assert(unified.includes(JSON.stringify('./plugin-entries/' + name)), entry.id);
      assert(
        read(resolve(wrappers, name)).includes(JSON.stringify('../fixture/' + entry.path)),
        entry.path,
      );
      assert(existsSync(resolve(snapshot(app), 'fixture', entry.path)), entry.path);
    }
    console.log(app, pluginCount, 'browser plugins,', entries.length, 'verified async targets');
    compare(source(app, config).variable('config'), generated(app).variable('config'), [
      'mode',
      'target',
      'entry',
      'output',
      'module',
      'optimization',
      'devtool',
      'stats',
      'ignoreWarnings',
    ]);
  }
  if (app === 'grafana') {
    const generatedConfig = (name) => generated(app, 'scripts/rspack/rspack.' + name + '.mjs');
    assert.deepEqual(
      expression(generatedConfig('prod').defaultExport()),
      expression(source(app, config).defaultExport()),
      'Grafana production compiler array changed',
    );
    const swagger = source(app, 'scripts/rspack/rspack.swagger.ts').variable('config');
    assert.deepEqual(
      expression(generatedConfig('swagger').variable('config')),
      expression(swagger),
      'Swagger configuration changed',
    );
    assert.deepEqual(
      expression(generatedConfig('boot').defaultExport()),
      expression(source(app, 'scripts/rspack/rspack.boot.ts').defaultExport()),
      'Boot configuration changed',
    );
    const common = (tree) =>
      tree.defaultExport().body.statements.find(ts.isReturnStatement).expression;
    compare(
      common(source(app, 'scripts/rspack/rspack.common.ts')),
      common(generatedConfig('common')),
      ['target', 'entry', 'output', 'module', 'amd', 'experiments', 'node', 'ignoreWarnings'],
    );
  }
  process.env.NODE_ENV = 'production';
  process.chdir(snapshot(app));
  const { default: standalone } = await import(
    pathToFileURL(resolve(snapshot(app), 'rspack.config.mjs'))
  );
  if (app === 'grafana') {
    const fresh = grafanaEntries((file) => read(resolve(checkout(app), file)));
    assert.deepEqual(JSON.parse(read(resolve(snapshot(app), 'grafana-entries.json'))), fresh);
    assert.deepEqual(
      standalone.map((c) => c.name),
      manifest.compilers,
    );
    assert.equal(standalone.parallelism, manifest.parallelism);
    assert.equal(fresh.builtInPlugins.ids.length, manifest.builtInPlugins);
    assert.equal(fresh.builtInPlugins.imports.length, manifest.pluginImports);
    assert.deepEqual(Object.fromEntries(standalone.map((c) => [c.name, c.entry])), fresh.compilers);
    for (const c of standalone)
      for (const file of Object.values(c.entry)) assert(existsSync(resolve(c.context, file)), file);
    console.log(
      app,
      manifest.compilers.join(', '),
      manifest.pluginImports,
      'built-in plugin imports',
    );
  }
  for (const config of Array.isArray(standalone) ? standalone : [standalone]) {
    assert.equal(config.mode, 'production');
    assert.equal(config.cache, false);
    assert.equal(config.optimization.minimize, true);
    if (app !== 'gitlab') assert(!config.externals, app + ' must bundle third-party dependencies');
  }
  if (app === 'gitlab') {
    process.chdir(checkout(app));
    const { default: original } = await import(pathToFileURL(resolve(checkout(app), config)));
    const normalize = (obj) =>
      JSON.stringify(obj, (_, v) =>
        typeof v === 'function' || v instanceof RegExp ? String(v) : v,
      );
    assert.equal(normalize(standalone.optimization), normalize(original.optimization));
    assert.deepEqual(Object.keys(standalone.entry), Object.keys(original.entry));
    const tests = (config) => config.module.rules.map((rule) => String(rule.test));
    assert.deepEqual(tests(standalone), tests(original));
    for (const key of ['target', 'mode', 'devtool', 'performance', 'node', 'stats', 'bail'])
      assert.deepEqual(standalone[key], original[key]);
  }
  console.log(app, revision, 'production configuration checks passed');
}
