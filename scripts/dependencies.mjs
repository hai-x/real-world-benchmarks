import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isBuiltin } from 'node:module';
import { parse, stringify } from 'yaml';

const read = (file) => parse(readFileSync(file, 'utf8').split(/^---$/m).at(-1));

export function dependencies(root, out, source, { requests, workspaces }) {
  const upstream = read(join(root, 'pnpm-lock.yaml'));
  const tools = read(join(import.meta.dirname, '../pnpm-lock.yaml'));
  const { importers } = upstream;
  const packages = { ...tools.packages, ...upstream.packages };
  const snapshots = { ...tools.snapshots, ...upstream.snapshots };
  const direct = Object.assign(
    {},
    ...Object.entries(importers)
      .filter(([dir]) => dir.startsWith('packages/'))
      .map(([, entry]) => entry.dependencies),
    importers['.'].devDependencies,
    importers['.'].dependencies,
  );
  const selected = { '@rspack/core': tools.importers['.'].dependencies['@rspack/core'] };
  const settings = { nodeLinker: 'hoisted', autoInstallPeers: false };
  const lock = {
    lockfileVersion: '9.0',
    settings: { autoInstallPeers: false, excludeLinksFromLockfile: false },
    importers: { '.': { dependencies: selected } },
    packages: {},
    snapshots: {},
  };
  function include(name, version) {
    const id = snapshots[version] ? version : name + '@' + version;
    if (lock.snapshots[id]) return;
    const base = id.split('(')[0];
    if (!snapshots[id] || !packages[base]) throw new Error('Missing pinned package ' + id);
    const entry = snapshots[id];
    lock.snapshots[id] = entry;
    lock.packages[base] = packages[base];
    for (const deps of [entry.dependencies, entry.optionalDependencies]) {
      for (const [key, ref] of Object.entries(deps ?? {})) {
        if (ref.startsWith('link:')) {
          if (!workspaces.has(key)) throw new Error('Missing workspace alias for ' + key);
          delete deps[key];
        } else include(key, ref);
      }
    }
  }
  const extras =
    source === 'kibana'
      ? [
          'node-stdlib-browser',
          'peggy',
          'style-loader',
          'css-loader',
          'sass-loader',
          'sass-embedded',
          '@swc/plugin-emotion',
          '@swc/helpers',
          '@openfeature/core',
          '@codemirror/autocomplete',
        ]
      : [
          'buffer',
          'css-loader',
          'expose-loader',
          'webpack-merge',
          'esbuild',
          'ini',
          'rspack-manifest-plugin',
          'jquery',
          '@openfeature/core',
          '@codemirror/theme-one-dark',
          'msw',
          'chance',
        ];
  for (const name of [...new Set([...requests, ...extras])].sort()) {
    if (isBuiltin(name) && name !== 'buffer') continue;
    const ref = direct[name];
    if (ref?.version.startsWith('link:'))
      throw new Error('Unresolved workspace dependency ' + name);
    if (ref) selected[name] = ref;
    else {
      const versions = Object.keys(snapshots).filter((id) => id.startsWith(name + '@'));
      const id =
        name === 'buffer'
          ? versions.find((v) => v.startsWith('buffer@6.'))
          : versions.length === 1 && versions[0];
      if (!id) throw new Error('No unique upstream version for ' + name);
      const version = id.slice(name.length + 1);
      selected[name] = { specifier: version.split('(')[0], version };
    }
  }
  for (const [name, ref] of Object.entries(selected)) include(name, ref.version);
  const {
    patchedDependencies: patches,
    minimumReleaseAge,
    minimumReleaseAgeExclude,
  } = read(join(root, 'pnpm-workspace.yaml'));
  if (minimumReleaseAge) settings.minimumReleaseAge = minimumReleaseAge;
  const toolSettings = read(join(import.meta.dirname, '../pnpm-workspace.yaml'));
  settings.minimumReleaseAgeExclude = [
    ...(minimumReleaseAgeExclude ?? []),
    ...toolSettings.minimumReleaseAgeExclude,
  ];
  for (const [id, path] of Object.entries(patches ?? {})) {
    if (!lock.packages[id]) continue;
    if (!path.startsWith('patches/') || path.includes('..'))
      throw new Error('Unexpected patch: ' + path);
    (settings.patchedDependencies ??= {})[id] = path;
    (lock.patchedDependencies ??= {})[id] = upstream.patchedDependencies[id];
    mkdirSync(join(out, dirname(path)), { recursive: true });
    copyFileSync(join(root, path), join(out, path));
  }
  const { packageManager, engines } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../package.json')),
  );
  const manifest = {
    name: source + '-rspack-bench',
    private: true,
    packageManager,
    engines,
    scripts: { bench: 'node bench.mjs' },
    dependencies: Object.fromEntries(
      Object.entries(selected).map(([key, ref]) => [key, ref.specifier]),
    ),
  };
  writeFileSync(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(out, 'pnpm-workspace.yaml'), stringify(settings));
  writeFileSync(join(out, 'pnpm-lock.yaml'), stringify(lock, { lineWidth: 0 }));
  console.log(
    source,
    Object.keys(selected).length,
    'direct,',
    Object.keys(lock.packages).length,
    'locked',
  );
}
