import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { bundleSizes } from '../templates/bench.mjs';
import { combine, summarize } from '../scripts/benchmark.mjs';

const graph = {
  rspack: '2.4.0-rc.0',
  compiledModules: 10000,
  distinctModuleIdentifiers: 9500,
  vendorModules: 1500,
  externalModules: 0,
  outputBytes: 142576,
  gzippedBytes: 842,
};
const sample = (time) => ({
  rspack: graph.rspack,
  entries: 5,
  chunks: 88,
  compiledModules: graph.compiledModules,
  compileMs: time,
  wallMs: time + 100,
  peakRssMiB: 1200,
});
const rows = ['gitlab', 'kibana', 'grafana'].map((app) => ({
  ...summarize(app, [sample(2000), sample(1000), sample(1100)], graph),
  revision: 'a'.repeat(40),
  commit: 'b'.repeat(40),
  measuredAt: '2026-01-31T12:00:00Z',
  runURL: 'https://github.com/example/bench/actions/runs/123',
  node: 'v24.12.0',
  platform: 'darwin',
  arch: 'arm64',
}));

test('summarizes a single run, even sample counts and outliers', () => {
  assert.deepEqual(summarize('gitlab', [sample(20)], graph).metrics.compileMs, {
    median: 20,
    min: 20,
    max: 20,
  });
  assert.equal(summarize('gitlab', [sample(14), sample(11)], graph).metrics.compileMs.median, 12.5);
  assert.deepEqual(rows[0].metrics.compileMs, { median: 1100, min: 1000, max: 2000 });
});

test('renders a combined README table with provenance and Grafana overlap', () => {
  const result = combine(rows);
  assert(result.includes(rows[0].runURL));
  assert(result.includes('9,500 distinct module identifiers'));
  assert.deepEqual(
    result
      .split('\n')
      .filter((line) => line.startsWith('| '))
      .slice(2)
      .map((line) => line.split('|')[1].trim()),
    ['GitLab', 'Kibana', 'Grafana'],
  );
  assert(result.includes('| Output size | Gzipped size |'));
  assert(result.includes('| 10,000 | 1,500 | 88 | 1.100 | 1.200 | 1,200 | 142.6kB | 0.84kB |'));
});

test('rejects incomplete and mixed reports', () => {
  assert.throws(() => combine(rows.slice(0, 2)));
  assert.throws(() => combine([rows[0], rows[0], rows[2]]));
  for (const key of ['commit', 'runURL', 'rspack', 'node', 'platform', 'arch', 'runs']) {
    assert.throws(() => combine([rows[0], { ...rows[1], [key]: 'different' }, rows[2]]));
  }
});

test('rejects missing measurements, unstable module graphs and externalized dependencies', () => {
  assert.throws(() => summarize('gitlab', [], graph));
  assert.throws(() => summarize('gitlab', [sample(NaN)], graph));
  assert.throws(() => summarize('gitlab', [{ ...sample(250), compiledModules: 12 }], graph));
  assert.throws(() => summarize('gitlab', [sample(250)], { ...graph, externalModules: 1 }));
});

test('counts binary and text assets once per output path and gzips files separately', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rspack-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function asset(file, bytes) {
    const path = join(dir, file);
    writeFileSync(path, bytes);
    return path;
  }
  mkdirSync(join(dir, 'build'));
  mkdirSync(join(dir, 'build-swagger'));
  const script = Buffer.from('const label = "你好";'.repeat(500));
  const image = Buffer.from([0, 255, 128, 253, 0]);
  const style = Buffer.from('.link{color:blue}');
  const app = asset('build/app.js', script);
  const files = [
    app,
    app,
    asset('build-swagger/app.js', script),
    asset('build/logo.png', image),
    asset('build/app.css', style),
    asset('build/app.js.map', 'map'),
    asset('build/app.js.LICENSE.txt', 'license'),
    asset('assets-manifest.json', '{}'),
  ];
  asset('build/old.js', 'stale');
  const expected = [script, script, image, style];
  assert.deepEqual(bundleSizes(files), {
    outputBytes: expected.reduce((sum, buf) => sum + buf.length, 0),
    gzippedBytes: expected.reduce((sum, buf) => sum + gzipSync(buf, { level: 9 }).length, 0),
  });
  assert.throws(() => bundleSizes([join(dir, 'assets-manifest.json')]), /No bundle assets/);
});

test('requires valid byte counts in every project summary', () => {
  for (const value of [null, undefined, -1, 0, NaN]) {
    assert.throws(
      () => combine([{ ...rows[0], outputBytes: value }, rows[1], rows[2]]),
      /bundle size/,
    );
    assert.throws(
      () => combine([rows[0], rows[1], { ...rows[2], gzippedBytes: value }]),
      /bundle size/,
    );
  }
});
