import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { adapt, upstream } from './config/source.mjs';

export async function kibanaEntries(root, revision) {
  const scratch = mkdtempSync(join(tmpdir(), 'kibana-discovery-'));
  const require = createRequire(join(scratch, 'index.js'));
  const input = upstream(root, scratch, revision);
  const tracked = (...patterns) =>
    execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  try {
    const repo = 'src/platform/packages/private/kbn-repo-packages';
    for (const file of tracked(
      repo + '/index.js',
      repo + '/modern/*.js',
      repo + '/utils/*.js',
      repo + '/legacy/*.js',
    )) {
      input.write(join('node_modules/@kbn/repo-packages', relative(repo, file)), input.read(file));
    }
    const utils = 'packages/kbn-rspack-optimizer/src/utils/';
    input.emit('plugin_discovery.js', input.read(utils + 'plugin_discovery.ts'));
    input.emit(
      'entry_generation.js',
      adapt(input.read(utils + 'entry_generation.ts'), [
        [
          "'../rspack_runtime'",
          JSON.stringify(createRequire(import.meta.url).resolve('@rspack/core')),
        ],
      ]),
    );
    const { updatePackageMap, getPackages } = require('@kbn/repo-packages');
    updatePackageMap(
      root,
      tracked('**/kibana.jsonc').map((file) => resolve(root, file)),
    );
    const { discoverPlugins } = require('./plugin_discovery');
    const { collectPluginEntries, createUnifiedEntry } = require('./entry_generation');
    const plugins = await discoverPlugins({
      repoRoot: root,
      examples: false,
      testPlugins: false,
      devOnly: false,
    });
    const collect = (base) =>
      collectPluginEntries(
        base,
        plugins.map((plugin) => ({
          ...plugin,
          contextDir: resolve(base, relative(root, plugin.contextDir)),
        })),
      ).map((entry) => ({ ...entry, path: relative(base, entry.path) }));
    const entries = collect(root);
    assert(entries.length > 1 && entries[0].id === 'core', 'Missing Kibana browser targets');
    assert.equal(new Set(entries.map((e) => e.id)).size, entries.length, 'Duplicate Kibana target');
    const aliases = { src: 'src' };
    for (const pkg of getPackages(root)) {
      if (pkg.id.startsWith('@kbn/')) aliases[pkg.id] = pkg.normalizedRepoRelativeDir;
    }
    return {
      aliases,
      entries,
      pluginCount: plugins.length,
      sources: input.sources(),
      write(out, base) {
        const actual = collect(base);
        assert.deepEqual(actual, entries, 'Kibana entry IDs or paths changed during extraction');
        createUnifiedEntry(
          out,
          out,
          actual.map((entry) => ({ ...entry, path: resolve(base, entry.path) })),
        );
      },
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
