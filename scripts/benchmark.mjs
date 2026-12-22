import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { measure, median } from '../templates/bench.mjs';

const projects = {
  gitlab: ['GitLab', 'https://gitlab.com/gitlab-org/gitlab/-/commit/'],
  kibana: ['Kibana', 'https://github.com/elastic/kibana/commit/'],
  grafana: ['Grafana', 'https://github.com/grafana/grafana/commit/'],
};
const root = resolve(import.meta.dirname, '..');
const results = join(root, 'results');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const git = (ref) =>
  execFileSync('git', ['rev-parse', ref], { cwd: root, encoding: 'utf8' }).trim();
const metrics = ['compileMs', 'wallMs', 'peakRssMiB'];

export function summarize(app, samples, graph) {
  assert(samples.length, 'Missing samples for ' + app);
  assert.equal(graph.externalModules, 0, 'Unexpected external modules in ' + app);
  assert(graph.vendorModules > 0 && graph.compiledModules >= graph.vendorModules);
  assert(
    graph.distinctModuleIdentifiers > 0 && graph.distinctModuleIdentifiers <= graph.compiledModules,
  );
  for (const sample of samples) {
    assert.equal(sample.rspack, graph.rspack);
    assert.equal(sample.compiledModules, graph.compiledModules, 'Unstable module count for ' + app);
    assert.equal(sample.chunks, samples[0].chunks);
    assert.equal(sample.entries, samples[0].entries);
  }
  const stats = {};
  for (const key of metrics) {
    const values = samples.map((s) => s[key]);
    assert(
      values.every((v) => Number.isFinite(v) && v >= 0),
      'Invalid ' + key,
    );
    stats[key] = { median: median(values), min: Math.min(...values), max: Math.max(...values) };
  }
  return {
    app,
    ...graph,
    runs: samples.length,
    entries: samples[0].entries,
    chunks: samples[0].chunks,
    metrics: stats,
  };
}

function size(bytes) {
  assert(
    Number.isSafeInteger(bytes) && bytes > 0,
    'Missing or invalid bundle size. Rerun the benchmark.',
  );
  const kb = bytes / 1000;
  return kb.toFixed(kb < 1 ? 2 : 1) + 'kB';
}

function markdown(rows) {
  const first = rows[0];
  const number = (value) => value.toLocaleString('en-US');
  const seconds = (metric) => (metric.median / 1000).toFixed(3);
  const source = first.runURL ? '[GitHub Actions](' + first.runURL + ')' : 'Local run';
  const header = [
    '## Benchmark results',
    '',
    `${source} · ${first.measuredAt.slice(0, 10)} UTC · commit \`${first.commit.slice(0, 8)}\``,
    '',
    `Rspack ${first.rspack} · Node.js ${first.node} · ${first.platform} ${first.arch} · ${first.runs} measured build${first.runs === 1 ? '' : 's'} per project`,
    '',
    '| Project | Revision | Modules | Vendor modules | Chunks | Compile (s) | Wall (s) | Peak RSS (MiB) | Output size | Gzipped size |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const row of rows) {
    const [title, url] = projects[row.app];
    const revision = '[`' + row.revision.slice(0, 8) + '`](' + url + row.revision + ')';
    const values = [
      title,
      revision,
      number(row.compiledModules),
      number(row.vendorModules),
      number(row.chunks),
      seconds(row.metrics.compileMs),
      seconds(row.metrics.wallMs),
      number(row.metrics.peakRssMiB.median),
      size(row.outputBytes),
      size(row.gzippedBytes),
    ];
    header.push('| ' + values.join(' | ') + ' |');
  }
  header.push(
    '',
    'Times and peak RSS are medians. Each build runs in a fresh process with the Rspack cache disabled. One untimed build checks the module graph and measures output size.',
  );
  header.push(
    '',
    'Sizes exclude `.map`, `.LICENSE.txt`, and `.json` files. Each file is gzipped separately at level 9. 1 kB = 1,000 bytes.',
  );
  const grafana = rows.find((r) => r.app === 'grafana');
  if (grafana)
    header.push(
      '',
      'Grafana compiled ' +
        number(grafana.distinctModuleIdentifiers) +
        ' distinct module identifiers. The table counts shared modules once per compiler.',
    );
  return header.join('\n') + '\n';
}

function run(app, count) {
  const snapshot = join(root, 'output', app);
  const fixture = read(join(snapshot, 'fixture.json'));
  const dir = join(results, app);
  assert.equal(fixture.source, app);
  assert.equal(
    fixture.revision,
    git('HEAD:upstream/' + app),
    'Regenerate the snapshot for the pinned revision',
  );
  if (app === 'grafana') assert.deepEqual(fixture.compilers, ['grafana', 'swagger', 'boot']);
  if (app === 'kibana') assert(fixture.browserPlugins && fixture.pluginEntries);
  mkdirSync(dir, { recursive: true });
  console.log(app + ' | Inspecting the production module graph');
  const graph = measure(snapshot, '--graph');
  if (fixture.vendorModules !== undefined) assert.equal(graph.vendorModules, fixture.vendorModules);
  if (fixture.distinctModuleIdentifiers !== undefined)
    assert.equal(graph.distinctModuleIdentifiers, fixture.distinctModuleIdentifiers);
  const samples = [];
  for (let i = 1; i <= count; i++) {
    const sample = { run: i, ...measure(snapshot) };
    samples.push(sample);
    save(join(dir, 'runs.json'), samples);
    console.log(JSON.stringify(sample));
  }
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const row = {
    ...summarize(app, samples, graph),
    revision: fixture.revision,
    commit: git('HEAD'),
    measuredAt: new Date().toISOString(),
    runURL: GITHUB_RUN_ID
      ? GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '/actions/runs/' + GITHUB_RUN_ID
      : null,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0].model,
  };
  save(join(dir, 'summary.json'), row);
  const text = markdown([row]);
  writeFileSync(join(dir, 'summary.md'), text);
  console.log(text);
}

export function combine(rows) {
  assert.deepEqual(
    rows.map((r) => r.app),
    Object.keys(projects),
    'Expected one result per project',
  );
  for (const row of rows) {
    for (const key of ['commit', 'runURL', 'node', 'platform', 'arch', 'rspack', 'runs']) {
      assert.equal(row[key], rows[0][key], 'Mixed benchmark results for ' + key);
    }
  }
  return markdown(rows);
}

if (import.meta.main) {
  const [task = 'all', runs = '3'] = process.argv.slice(2);
  if (
    process.argv.length > (task === 'report' ? 3 : 4) ||
    !/^[1-9]\d*$/.test(runs) ||
    !Number.isSafeInteger(Number(runs)) ||
    !['all', 'report', ...Object.keys(projects)].includes(task)
  )
    throw new Error('Usage: npm run benchmark -- [all|gitlab|grafana|kibana|report] [runs]');
  if (task !== 'report') {
    for (const app of task === 'all' ? Object.keys(projects) : [task]) run(app, Number(runs));
  }
  if (task === 'report' || task === 'all') {
    const rows = Object.keys(projects).map((app) => read(join(results, app, 'summary.json')));
    const text = combine(rows);
    save(join(results, 'summary.json'), rows);
    writeFileSync(join(results, 'summary.md'), text);
    console.log(text);
  }
}
