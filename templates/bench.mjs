import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';

export function bundleSizes(files) {
  let outputBytes = 0;
  let gzippedBytes = 0;
  for (const file of new Set(files)) {
    if (/\.(?:map|LICENSE\.txt|json)$/.test(file)) continue;
    const bytes = readFileSync(file);
    outputBytes += bytes.length;
    gzippedBytes += gzipSync(bytes, { level: 9 }).length;
  }
  if (!outputBytes) throw new Error('No bundle assets found');
  return { outputBytes, gzippedBytes };
}

async function sample(mode) {
  const require = createRequire(resolve('package.json'));
  const { rspack, rspackVersion } = require('@rspack/core');
  const { default: config } = await import(pathToFileURL(resolve('rspack.config.mjs')));
  const stats = await new Promise((resolve, reject) => {
    rspack(config, (error, result) => (error ? reject(error) : resolve(result)));
  });
  if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }));
  const builds = stats.stats ?? [stats];
  const compilers = builds.map(({ compilation, startTime, endTime }) => {
    const { name, entrypoints, chunks, modules, warnings } = compilation;
    if (!entrypoints.size || !chunks.size) throw new Error('Empty compilation');
    return {
      name,
      entries: entrypoints.size,
      chunks: chunks.size,
      warnings: warnings.length,
      compiledModules: modules.size,
      compileMs: endTime - startTime,
    };
  });
  const sum = (key) => compilers.reduce((value, c) => value + c[key], 0);
  const assets =
    mode === '--sample'
      ? undefined
      : builds.flatMap(({ compilation }) =>
          compilation.getAssets().map(({ name }) => resolve(compilation.outputOptions.path, name)),
        );
  if (mode === '--graph') {
    const vendor = resolve('node_modules') + sep;
    let vendorModules = 0;
    let externalModules = 0;
    const identifiers = new Set();
    for (const { compilation } of builds) {
      for (const mod of compilation.modules) {
        const id = mod.identifier();
        identifiers.add(id);
        if (mod.resource?.startsWith(vendor)) vendorModules++;
        if (id.startsWith('external ') || mod.constructor.name === 'ExternalModule')
          externalModules++;
      }
    }
    return {
      rspack: rspackVersion,
      compiledModules: sum('compiledModules'),
      assets,
      vendorModules,
      externalModules,
      distinctModuleIdentifiers: identifiers.size,
    };
  }
  return {
    rspack: rspackVersion,
    assets,
    entries: sum('entries'),
    chunks: sum('chunks'),
    warnings: sum('warnings'),
    compileMs:
      Math.max(...builds.map((s) => s.endTime)) - Math.min(...builds.map((s) => s.startTime)),
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    compiledModules: sum('compiledModules'),
    compilers: stats.stats ? compilers : undefined,
  };
}

export function measure(directory = import.meta.dirname, mode = '--sample') {
  const start = performance.now();
  const child = spawnSync(
    process.execPath,
    ['--max-old-space-size=10240', import.meta.filename, mode],
    {
      cwd: directory,
      env: { ...process.env, NODE_ENV: 'production' },
      encoding: 'utf8',
      maxBuffer: 16 << 20,
    },
  );
  const wallMs = Math.round(performance.now() - start);
  if (child.error) throw child.error;
  if (child.status !== 0) {
    process.stderr.write(child.stderr || child.stdout);
    throw new Error(`Build failed (${child.signal || child.status})`);
  }
  const { assets, ...data } = JSON.parse(child.stdout);
  if (assets) Object.assign(data, bundleSizes(assets));
  return mode === '--graph' ? data : { ...data, wallMs };
}

export function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

if (import.meta.main && ['--sample', '--graph', '--sample-assets'].includes(process.argv[2])) {
  console.log(JSON.stringify(await sample(process.argv[2])));
} else if (import.meta.main) {
  const runs = Number(process.argv[2] ?? 1);
  if (!Number.isSafeInteger(runs) || runs < 1 || process.argv.length > 3)
    throw new Error('Usage: node bench.mjs [positive integer]');
  const samples = [];
  for (let run = 1; run <= runs; run++) {
    const result = measure(import.meta.dirname, run === runs ? '--sample-assets' : '--sample');
    samples.push(result);
    console.log(JSON.stringify({ run, ...result }));
  }
  if (runs > 1) {
    const metrics = {};
    for (const key of ['compileMs', 'wallMs', 'peakRssMiB']) {
      metrics[key] = median(samples.map((sample) => sample[key]));
    }
    const { outputBytes, gzippedBytes } = samples.at(-1);
    console.log(JSON.stringify({ median: metrics, outputBytes, gzippedBytes }));
  }
}
