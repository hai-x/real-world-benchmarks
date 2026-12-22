import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const apps = ['gitlab', 'kibana', 'grafana'];
const [action, source = 'all', target, runs = '1'] = process.argv.slice(2);
const all = source === 'all';
if (
  !['generate', 'build'].includes(action) ||
  (!all && !apps.includes(source)) ||
  !/^[1-9]\d*$/.test(runs) ||
  process.argv.length > (action === 'build' ? 6 : 5)
) {
  throw new Error(
    'Usage: npm run generate|build -- [all|gitlab|kibana|grafana] [destination] [build-runs]',
  );
}
const output = target ? resolve(target) : join(root, 'output', all ? '' : source);
const plan = (all ? apps : [source]).map((app) => {
  const checkout = join(root, 'upstream', app);
  const out = all ? join(output, app) : output;
  if (!existsSync(join(checkout, '.git')))
    throw new Error('Initialize submodules with npm run setup');
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: checkout,
    encoding: 'utf8',
  }).trim();
  const generate = !existsSync(out);
  if (!generate) {
    if (action === 'generate' || !existsSync(join(out, 'fixture.json')))
      throw new Error(`Choose a new destination. Already exists: ${out}`);
    const saved = JSON.parse(readFileSync(join(out, 'fixture.json')));
    if (!saved.configSources?.includes(saved.config) || !existsSync(join(out, 'bench.mjs')))
      throw new Error(
        `Missing upstream Rspack configuration for ${app}. Regenerate in a new directory.`,
      );
    if (
      app !== 'gitlab' &&
      (!saved.bundledDependencies ||
        saved.externalModules !== 0 ||
        !saved.vendorModules ||
        saved.externals)
    )
      throw new Error(
        `Snapshot lacks a verified bundled dependency graph for ${app}. Choose a new destination.`,
      );
    if (app === 'grafana') {
      const list = join(out, 'grafana-entries.json');
      const entries = existsSync(list) && JSON.parse(readFileSync(list));
      if (
        !entries ||
        !saved.pluginImports ||
        !saved.builtInPlugins ||
        !['grafana', 'swagger', 'boot'].every(
          (name) => saved.compilers?.includes(name) && entries.compilers?.[name],
        ) ||
        entries.builtInPlugins?.imports?.length !== saved.pluginImports ||
        entries.builtInPlugins?.ids?.length !== saved.builtInPlugins
      )
        throw new Error('Missing full Grafana production entries. Regenerate in a new directory.');
    }
    if (app === 'kibana') {
      const list = join(out, 'kibana-entries.json');
      if (
        !saved.browserPlugins ||
        !existsSync(list) ||
        JSON.parse(readFileSync(list)).length !== saved.pluginEntries
      )
        throw new Error(
          'Missing full Kibana plugin discovery data. Regenerate in a new directory.',
        );
    }
    if (saved.source !== app || saved.revision !== revision)
      throw new Error(`Snapshot differs from ${app} at ${revision}. Choose a new destination.`);
  }
  return { app, checkout, revision, out, generate };
});

if (plan.some(({ generate }) => generate)) {
  execFileSync(
    'corepack',
    ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline'],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
}

for (const { app, checkout, revision, out, generate } of plan) {
  console.log(`${app} ${revision} -> ${out}`);
  if (generate) {
    mkdirSync(dirname(out), { recursive: true });
    const script = join(import.meta.dirname, app === 'gitlab' ? 'gitlab.mjs' : 'extract.mjs');
    execFileSync(process.execPath, ['--max-old-space-size=10240', script, checkout, out], {
      stdio: 'inherit',
    });
    copyFileSync(join(root, 'templates/bench.mjs'), join(out, 'bench.mjs'));
    const gitlab = app === 'gitlab';
    const install = gitlab
      ? 'corepack yarn install --immutable --mode=skip-build\ncorepack yarn patch-package --error-on-fail --error-on-warn'
      : 'corepack pnpm install --frozen-lockfile --ignore-scripts';
    const description = {
      gitlab:
        'Uses the GitLab production loaders, cache groups and minimizers. Scans the extracted source tree for Tailwind. Omits Rails manifests, gzip and static asset copies.',
      kibana:
        'Uses the production single-compile optimizer and both Borealis themes. See `kibana-entries.json` for all targets returned by upstream discovery, including X-Pack. A single Rspack entry loads the targets asynchronously. Bundles shared packages and server-only drivers directly. The browser fallback disables the Node built-in `async_hooks` and resolves `util/types` through the existing browser `util` package. Omits separate DLL and worker builds, release checks and metrics.',
      grafana:
        'Uses the upstream production array of Grafana, Swagger and Boot compilers, including CSS extraction, the text panel runtime, source maps and integrity manifests. See `grafana-entries.json` for entry points and built-in plugin imports. The app and boot.js share `dist/build/`. Swagger writes to `dist/build-swagger/`. Omits E2E selector generation and static asset copies. Separate plugin builds run outside the upstream production array. Module totals sum the work of each compiler, including repeated dependencies. Compile time spans the first start through the last finish.',
    }[app];
    writeFileSync(
      join(out, 'README.md'),
      [
        '## ' + app + ' Rspack benchmark',
        '',
        'Source commit `' + revision + '`. ' + description,
        'The configSources field in `fixture.json` lists upstream configuration files for this snapshot.',
        gitlab
          ? 'Keep the patches directory and apply the dependency patches after a fresh install.'
          : 'Third-party packages are bundled from the included pnpm lockfile. See `fixture.json` for graph counts.',
        '',
        'Use Node.js 24 and run these commands in the extracted project.',
        '',
        '```sh',
        install,
        'node bench.mjs 3',
        '```',
        '',
        'Each sample starts a new process, disables the Rspack cache and rewrites `dist/`.',
        'The runner reports compile time and wall time in milliseconds and peak process RSS in MiB.',
        'The final sample reports outputBytes and gzippedBytes for the emitted bundles, excluding source maps, license sidecars and JSON. Gzip runs after timing.',
        'Use the same source and settings for comparisons. This build only measures bundling.',
        '',
      ].join('\n'),
    );
  }
  if (action === 'build')
    execFileSync(process.execPath, ['bench.mjs', runs], { cwd: out, stdio: 'inherit' });
}
